/**
 * Take editing for the recorded-audio tool (pure): hum and rumble filters, a gentle
 * downward expander for tape hiss, raised-cosine fades and trimming. Functions return new
 * arrays and never touch their inputs.
 */
import { Biquad } from '../../biquad';

export const EDIT = {
  /** Expander: threshold above the floor (dB), ratio, deepest cut (dB), detector / attack / release (s). */
  expandAboveDb: 6,
  expandRatio: 2,
  expandMaxDb: 10,
  detectS: 0.02,
  /** Look-ahead (s): the gain opens this early so a transient is never clipped by the expander. */
  lookS: 0.015,
  attackS: 0.003,
  releaseS: 0.15,
  /** Notch depth (dB) and Q for mains hum. */
  notchDb: -30,
  notchQ: 10,
} as const;

/** High-pass (rumble, DC) then notches (mains hum); a new array. */
export function cleanFilter(x: Float32Array, sr: number, highpass: number, notches: readonly number[]): Float32Array {
  const y = x.slice();
  if (highpass > 0) {
    new Biquad('hp', sr, highpass, 0.6).run(y);
    new Biquad('hp', sr, highpass, 0.6).run(y);
  }
  for (const hz of notches) new Biquad('peak', sr, hz, EDIT.notchQ, EDIT.notchDb).run(y);
  return y;
}

/**
 * Gain curve of a downward expander driven by the linked (mono) level of `chs`: below
 * floor + expandAboveDb the level is pushed down `expandRatio`:1, at most expandMaxDb, with a
 * slow release so hiss fades smoothly between shots instead of pumping.
 */
export function expanderGain(chs: readonly Float32Array[], sr: number, floorDb: number): Float32Array {
  const n = chs[0].length;
  const g = new Float32Array(n);
  const kd = Math.exp(-1 / (EDIT.detectS * sr));
  const ka = Math.exp(-1 / (EDIT.attackS * sr));
  const kr = Math.exp(-1 / (EDIT.releaseS * sr));
  const thr = floorDb + EDIT.expandAboveDb;
  let p = Math.pow(10, thr / 10);
  let gs = 1;
  for (let i = 0; i < n; i++) {
    let s = 0;
    for (const c of chs) s += c[i] * c[i];
    p = kd * p + (1 - kd) * (s / chs.length);
    const L = 10 * Math.log10(Math.max(1e-18, p));
    const cut = L < thr ? Math.min(EDIT.expandMaxDb, (thr - L) * (EDIT.expandRatio - 1)) : 0;
    const target = Math.pow(10, -cut / 20);
    const k = target > gs ? ka : kr;
    gs = k * gs + (1 - k) * target;
    g[i] = gs;
  }
  return lookAhead(g, Math.round(EDIT.lookS * sr));
}

/** Sliding maximum over the next `w` samples (monotonic deque): opens the gain ahead of a rise. */
function lookAhead(g: Float32Array, w: number): Float32Array {
  const out = new Float32Array(g.length);
  const dq = new Int32Array(g.length);
  let h = 0, t = 0;
  for (let i = g.length - 1; i >= 0; i--) {
    while (t > h && g[dq[t - 1]] <= g[i]) t--;
    dq[t++] = i;
    while (dq[h] > i + w) h++;
    out[i] = g[dq[h]];
  }
  return out;
}

export function applyGain(x: Float32Array, g: Float32Array): Float32Array {
  const y = new Float32Array(x.length);
  for (let i = 0; i < x.length; i++) y[i] = x[i] * g[i];
  return y;
}

/** Raised-cosine fade in over `inS` and out over `outS` seconds; a new array. */
export function fade(x: Float32Array, sr: number, inS: number, outS: number): Float32Array {
  const y = x.slice();
  const a = Math.min(y.length, Math.round(inS * sr));
  for (let i = 0; i < a; i++) y[i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / a);
  const b = Math.min(y.length, Math.round(outS * sr));
  for (let i = 0; i < b; i++) y[y.length - 1 - i] *= 0.5 - 0.5 * Math.cos((Math.PI * i) / b);
  return y;
}

/** Peak (linear) over all channels. */
export function peakOf(chs: readonly Float32Array[]): number {
  let p = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) p = Math.max(p, Math.abs(c[i]));
  return p;
}

/** Scale all channels so the joint peak sits at `peakDb` dBFS; new arrays. */
export function normalise(chs: readonly Float32Array[], peakDb: number): Float32Array[] {
  const p = peakOf(chs);
  const g = p > 0 ? Math.pow(10, peakDb / 20) / p : 1;
  return chs.map((c) => c.map((v) => v * g));
}

/** Mono mix (new array). */
export function monoOf(chs: readonly Float32Array[]): Float32Array {
  const out = new Float32Array(chs[0].length);
  for (const c of chs) for (let i = 0; i < out.length; i++) out[i] += c[i] / chs.length;
  return out;
}
