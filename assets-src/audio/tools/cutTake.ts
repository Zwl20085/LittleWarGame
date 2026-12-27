/**
 * Cutting one take from a decoded raw recording (Node side of the audio tool): one-shots
 * start at the refined onset minus a short lead and end where the tail meets the noise floor
 * (never past the next foreign event or the family cap); hiss is gently expanded down; loops
 * sit on the steadiest stretch with a phase-matched crossfade; babble beds layer offset copies
 * so single voices blur into a murmur; composed beds scatter cleaned takes at distance.
 */
import { countOnsets, refineStart, tailEnd, EVENT } from '../../../src/audio/samples/analysis/events';
import { applyGain, cleanFilter, expanderGain, fade, monoOf, normalise } from '../../../src/audio/samples/analysis/edit';
import { findSteady, matchEnd, sealAt } from '../../../src/audio/samples/analysis/loops';
import { longFade, tailFade } from '../../../src/audio/samples/analysis/review';
import { cutoffAt, levelAt } from '../../../src/audio/distance';
import { Biquad } from '../../../src/audio/biquad';
import type { Pcm } from './lib';

/** One-shot take: [start, limit] seconds, or an exact cut (compound sounds split at a boundary). */
export type TakeSpec = [number, number] | { at: number; end: number; exact: true; fadeIn?: number; fadeOut?: number; note?: string };

export interface LoopSpec {
  len: number;
  from?: number;
  to?: number;
  at?: number;
  /** Crossfade (s). */
  fade?: number;
  /** Extra copies at these offsets (s) mixed in (babble: voices blur into murmur). */
  babble?: number[];
  /** Low-pass (Hz) after mixing. */
  lowpass?: number;
  /**
   * Mono source in a stereo bed: the right channel is the sealed loop rotated by this fraction
   * of its length (circular, so the seam stays sealed); diffuse noise such as wind decorrelates
   * into a wide image.
   */
  widen?: number;
}

export interface Cut {
  readonly chs: Float32Array[];
  /** Raw-file times (s) of the cut. */
  readonly t0: number;
  readonly t1: number;
  /** Gain applied by normalisation (dB). */
  readonly gainDb: number;
  readonly endReason: string;
  readonly note: string;
  /** Fade-out applied (s). */
  readonly fadeOut: number;
}

/** Filtered copies of every channel (rumble + hum). */
export function cleaned(p: Pcm, highpass: number, notch: readonly number[]): Pcm {
  return { sr: p.sr, chs: p.chs.map((c) => cleanFilter(c, p.sr, highpass, notch)) };
}

const gainDbOf = (before: readonly Float32Array[], after: readonly Float32Array[]): number => {
  let a = 0, b = 0;
  for (const c of before) for (const v of c) a = Math.max(a, Math.abs(v));
  for (const c of after) for (const v of c) b = Math.max(b, Math.abs(v));
  return 20 * Math.log10(Math.max(1e-9, b) / Math.max(1e-9, a));
};

/**
 * Start sample of the event's main onset: quiet ticks can trigger the reel survey before the
 * real event, so the first onset within EVENT.mainRelDb of the loudest in the first 1.5 s wins.
 */
function mainStart(m: Float32Array, sr: number, s0: number, limit: number, floorDb: number): number {
  const seg = m.subarray(s0, Math.min(limit, s0 + Math.round(1.5 * sr)));
  const oc = countOnsets(seg, sr, floorDb);
  if (!oc.main) return s0;
  const at = refineStart(seg, sr, oc.first);
  return at > Math.round(0.02 * sr) ? s0 + at - Math.round(EVENT.preRoll * sr) : s0;
}

/** A one-shot cut (see module doc). `cap` is the family's longest take (s). */
export function oneShot(p: Pcm, floorDb: number, spec: TakeSpec, cap: number, stereo: boolean, sustained = false): Cut {
  const sr = p.sr;
  const m = monoOf(p.chs);
  const src = stereo ? p.chs : [m];
  let s0: number, end: number, reason: string, fin = 0.004, fout: number, note = '';
  if (Array.isArray(spec)) {
    s0 = mainStart(m, sr, Math.max(0, refineStart(m, sr, spec[0]) - Math.round(EVENT.preRoll * sr)), Math.round(spec[1] * sr), floorDb);
    const lim = Math.min(Math.round(spec[1] * sr), s0 + Math.round(cap * sr), m.length);
    const t = tailEnd(m, sr, s0, lim, floorDb);
    end = t.end;
    reason = t.reason === 'floor' ? 'decayed' : lim === s0 + Math.round(cap * sr) ? 'cap' : 'next-event';
    // A sustained sound that has not decayed by its cap / the next event fades slowly instead of stopping.
    fout = sustained && reason !== 'decayed' ? longFade((end - s0) / sr) : tailFade((end - s0) / sr);
  } else {
    s0 = Math.round(spec.at * sr);
    end = Math.round(spec.end * sr);
    reason = 'exact';
    fin = spec.fadeIn ?? 0.05;
    fout = spec.fadeOut ?? 0.03;
    note = spec.note ?? '';
  }
  const seg = src.map((c) => c.slice(s0, end));
  const g = expanderGain(seg, sr, floorDb);
  const shaped = seg.map((c) => fade(applyGain(c, g), sr, fin, fout));
  const out = normalise(shaped, -1);
  return { chs: out, t0: s0 / sr, t1: end / sr, gainDb: gainDbOf(shaped, out), endReason: reason, note, fadeOut: fout };
}

/** Low-pass a loop without breaking its seam: filter two cycles, keep the second. */
function circularLowpass(x: Float32Array, sr: number, hz: number): Float32Array {
  const y = new Float32Array(x.length * 2);
  y.set(x, 0);
  y.set(x, x.length);
  new Biquad('lp', sr, hz, 0.707).run(y);
  return y.slice(x.length);
}

/** Sum of `x` and copies offset by `offs` seconds (circular), equal-power scaled. */
function babbleOf(x: Float32Array, sr: number, offs: readonly number[]): Float32Array {
  const out = x.slice();
  for (const o of offs) {
    const k = Math.round(o * sr);
    for (let i = 0; i < x.length; i++) out[i] += x[(i + k) % x.length];
  }
  const g = 1 / Math.sqrt(1 + offs.length);
  return out.map((v) => v * g);
}

/** `x` read from `frac` of its length onwards, wrapping (a seamless loop stays seamless). */
function rotated(x: Float32Array, frac: number): Float32Array {
  const k = Math.round(frac * x.length) % x.length;
  const out = new Float32Array(x.length);
  out.set(x.subarray(k), 0);
  out.set(x.subarray(0, k), x.length - k);
  return out;
}

/** A sealed loop (see module doc). */
export function loopCut(p: Pcm, spec: LoopSpec, stereo: boolean, ambience = false): Cut & { steady: boolean; corr: number } {
  const sr = p.sr;
  const m = monoOf(p.chs);
  const fadeS = spec.fade ?? 0.5;
  const pick = spec.at !== undefined ? { start: spec.at, steady: true } : findSteady(m, sr, spec.len, spec.from ?? 0, spec.to ?? Infinity, fadeS, ambience);
  const me = matchEnd(m, sr, pick.start, spec.len);
  const s0 = Math.round(pick.start * sr);
  const src = stereo ? p.chs : [m];
  let chs = src.map((c) => sealAt(c, s0, me.end, Math.round(fadeS * sr), me.corr));
  if (spec.babble?.length) chs = chs.map((c) => babbleOf(c, sr, spec.babble!));
  if (spec.lowpass) chs = chs.map((c) => circularLowpass(c, sr, spec.lowpass!));
  if (stereo && chs.length === 1 && spec.widen) chs = [chs[0], rotated(chs[0], spec.widen)];
  const out = normalise(chs, -1);
  return { chs: out, t0: pick.start, t1: me.end / sr, gainDb: gainDbOf(chs, out), endReason: `loop corr ${me.corr.toFixed(2)}`, note: '', fadeOut: 0, steady: pick.steady, corr: me.corr };
}

export interface Layer {
  /** Cleaned mono takes to scatter. */
  readonly takes: readonly Float32Array[];
  /** Events per loop. */
  readonly count: number;
  /** Distance range (m) through the game's distance model. */
  readonly dist: readonly [number, number];
  readonly gainDb: number;
}

/** Deterministic PRNG for composition. */
function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => { s = (s * 1664525 + 1013904223) >>> 0; return s / 4294967296; };
}

/** Low-pass a copy with the distance cutoff (2 poles). */
function distant(x: Float32Array, sr: number, d: number): Float32Array {
  const y = x.slice();
  const f = cutoffAt(d);
  new Biquad('lp', sr, f, 0.6).run(y);
  new Biquad('lp', sr, f * 1.3, 0.6).run(y);
  return y;
}

/**
 * A seamless stereo bed of `len` s: each layer's takes are placed at random times (wrapping
 * around the end, so the loop has no seam), at random distances (level, air absorption) and
 * pans, then a decaying-noise outdoor reverb is added (also circular).
 */
export function composeBed(sr: number, len: number, layers: readonly Layer[], seed: number, reverbS = 2.2): Float32Array[] {
  const n = Math.round(len * sr);
  const L = new Float32Array(n), R = new Float32Array(n);
  const r = rng(seed);
  for (const ly of layers) {
    for (let k = 0; k < ly.count; k++) {
      const take = ly.takes[Math.floor(r() * ly.takes.length)];
      const d = ly.dist[0] + r() * (ly.dist[1] - ly.dist[0]);
      const x = distant(take, sr, d);
      const g = levelAt(d) * Math.pow(10, ly.gainDb / 20) * (0.7 + 0.6 * r());
      const pan = (r() * 2 - 1) * 0.8;
      const gl = g * Math.cos(((pan + 1) * Math.PI) / 4), gr = g * Math.sin(((pan + 1) * Math.PI) / 4);
      // Stratified times: even density over the loop (no clumps or holes), random within each slot.
      const at = Math.floor(((k + r()) / ly.count) * n);
      for (let i = 0; i < x.length; i++) { const j = (at + i) % n; L[j] += x[i] * gl; R[j] += x[i] * gr; }
    }
  }
  return [L, R].map((c, ci) => addReverb(c, sr, reverbS, seed + ci * 77));
}

/** Circular convolution with a sparse decaying-noise impulse response (wet 50 %). */
function addReverb(x: Float32Array, sr: number, seconds: number, seed: number): Float32Array {
  const r = rng(seed);
  const n = x.length;
  const out = x.slice();
  const taps = 300;
  for (let t = 0; t < taps; t++) {
    const d = Math.floor(Math.pow(r(), 1.6) * seconds * sr) + Math.round(0.02 * sr);
    const g = (r() * 2 - 1) * Math.exp((-6.9 * d) / (seconds * sr)) * 0.14;
    for (let i = 0; i < n; i++) out[(i + d) % n] += x[i] * g;
  }
  return circularLowpass(out, sr, 3500);
}
