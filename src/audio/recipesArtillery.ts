/**
 * 5.1b artillery weight (owner: "now it is like a toy"). The v1 reports put ~80 % of their
 * energy in a clean 26–32 Hz sine that small speakers cannot play, with almost nothing in the
 * 80–500 Hz body where "weight" is heard, short tidy tails and no grit. This model builds a
 * heavy report or burst from:
 * - a hard broadband transient and a pressure push (a low half-cycle under the crack);
 * - a rough low body: a pitch-dropping sub plus low noise, driven through saturation so its
 *   harmonics (100–250 Hz) carry the weight on speakers without a subwoofer;
 * - a dense mid "tear": noise through asymmetric shaping with a random rattle;
 * - grit: soft clipping of the whole direct sound;
 * - a long rolling tail that swells after the crack, with irregular late slap-backs (terrain).
 * Size (mortar < medium < heavy) differs in body pitch, body length, tail length and debris,
 * not just level.
 */
import { alloc, rng } from './dsp';
import type { Recipe } from './recipes';
import { Biquad, burst, dc, debris, filt, master, mixIn, nwave, tail, type Rng } from './synth';

/** One heavy event's character. */
export interface HeavySpec {
  /** Transient N-wave width (s). */
  readonly shock: number;
  /** Sub body: start / end Hz and length (s, to about -30 dB). */
  readonly sub: readonly [number, number, number];
  /** Low-noise body cutoff (Hz) and level. */
  readonly lowNoise: number;
  readonly lowAmp: number;
  /** Mid tear: centre Hz, length (s), level. */
  readonly tear: readonly [number, number, number];
  /** Saturation drive of the direct sound (grit, low harmonics). */
  readonly drive: number;
  /** Rolling tail: swell (s), time constant (s), level, start / end cutoff (Hz). */
  readonly roll: readonly [number, number, number, number, number];
  /** Late slap-backs: count, spread (s). */
  readonly slaps: number;
  readonly spread: number;
  /** Debris: grain count, span (s), level (0 = a gun report, no debris). */
  readonly debris: readonly [number, number, number];
  /** Dust / air hiss after the blast (close detail). */
  readonly hiss: number;
}

export const HEAVY: Record<'howitzer' | 'cannonH' | 'cannonM' | 'cannonL' | 'at' | 'burstHeavy' | 'burstMedium' | 'burstMortar', HeavySpec> = {
  howitzer: { shock: 0.011, sub: [78, 36, 0.42], lowNoise: 220, lowAmp: 0.9, tear: [650, 0.32, 0.7], drive: 2.4, roll: [0.22, 0.95, 0.5, 900, 140], slaps: 5, spread: 2.6, debris: [0, 0, 0], hiss: 0.12 },
  cannonH: { shock: 0.0075, sub: [92, 44, 0.3], lowNoise: 260, lowAmp: 0.75, tear: [800, 0.22, 0.6], drive: 2.1, roll: [0.15, 0.6, 0.4, 1200, 180], slaps: 4, spread: 1.8, debris: [0, 0, 0], hiss: 0.08 },
  cannonM: { shock: 0.0058, sub: [105, 52, 0.24], lowNoise: 300, lowAmp: 0.65, tear: [950, 0.18, 0.55], drive: 1.9, roll: [0.12, 0.5, 0.36, 1400, 200], slaps: 4, spread: 1.5, debris: [0, 0, 0], hiss: 0.06 },
  cannonL: { shock: 0.0042, sub: [125, 62, 0.17], lowNoise: 360, lowAmp: 0.5, tear: [1150, 0.13, 0.5], drive: 1.7, roll: [0.1, 0.38, 0.3, 1700, 240], slaps: 3, spread: 1.2, debris: [0, 0, 0], hiss: 0.05 },
  at: { shock: 0.0045, sub: [118, 58, 0.18], lowNoise: 340, lowAmp: 0.5, tear: [1300, 0.12, 0.6], drive: 1.9, roll: [0.1, 0.42, 0.3, 1900, 260], slaps: 3, spread: 1.3, debris: [0, 0, 0], hiss: 0.06 },
  burstHeavy: { shock: 0.013, sub: [62, 34, 0.52], lowNoise: 200, lowAmp: 1.0, tear: [520, 0.45, 0.8], drive: 2.6, roll: [0.25, 1.0, 0.55, 800, 120], slaps: 5, spread: 2.8, debris: [170, 2.8, 0.09], hiss: 0.14 },
  burstMedium: { shock: 0.009, sub: [80, 44, 0.32], lowNoise: 260, lowAmp: 0.8, tear: [700, 0.3, 0.7], drive: 2.2, roll: [0.18, 0.62, 0.45, 1000, 160], slaps: 4, spread: 1.9, debris: [110, 2.0, 0.08], hiss: 0.1 },
  burstMortar: { shock: 0.005, sub: [118, 70, 0.17], lowNoise: 380, lowAmp: 0.55, tear: [1100, 0.18, 0.65], drive: 1.9, roll: [0.12, 0.36, 0.36, 1500, 240], slaps: 3, spread: 1.2, debris: [60, 1.2, 0.09], hiss: 0.07 },
};

/** Noise with a random "rattle" (amplitude roughness at 25–80 Hz): what makes a blast tear, not hiss. */
function roughNoise(n: number, sr: number, r: Rng): Float32Array {
  const out = new Float32Array(n);
  let am = 1;
  let target = 1;
  const k = 1 - Math.exp(-1 / (0.006 * sr));
  for (let i = 0; i < n; i++) {
    if ((i & 511) === 0 || r() < 50 / sr) target = 0.25 + r() * 1.5;
    am += (target - am) * k;
    out[i] = (r() * 2 - 1) * am;
  }
  return out;
}

/** The direct sound: transient, push, rough low body, tear, all saturated together. */
function direct(sr: number, r: Rng, s: HeavySpec, dist: number): Float32Array {
  const len = Math.max(s.sub[2], s.tear[1]) * 3 + 0.2;
  const n = Math.ceil(len * sr);
  const b = new Float32Array(n);
  nwave(b, sr, 0, 1.2 * (1 - 0.6 * dist), s.shock * (0.9 + r() * 0.2));
  burst(b, sr, r, 0, 0.6 * (1 - 0.8 * dist), 0.003, 'hp', 2500);
  // Pressure push: one low half-cycle (≈12–18 Hz) under the crack.
  const pushN = Math.floor(sr / (2 * (12 + r() * 6)));
  for (let i = 0; i < pushN && i < n; i++) b[i] += 0.55 * Math.sin((Math.PI * i) / pushN);
  // Rough low body: pitch-dropping sub (with a little random wobble) plus lowpassed noise.
  const [f0, f1, subLen] = s.sub;
  const tcSub = subLen / 3.4;
  const lowN = roughNoise(n, sr, r);
  const lp1 = new Biquad('lp', sr, s.lowNoise, 0.7);
  const lp2 = new Biquad('lp', sr, s.lowNoise, 0.7);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const f = f1 + (f0 - f1) * Math.exp(-t / (subLen * 0.35)) + 3 * Math.sin(t * 23 + ph * 0.001);
    ph += (2 * Math.PI * f) / sr;
    const env = Math.min(1, t / 0.004) * Math.exp(-t / tcSub);
    b[i] += Math.sin(ph) * env * 1.1 + lp2.tick(lp1.tick(lowN[i])) * env * s.lowAmp * 3;
  }
  // Mid tear: rough band noise, shaped asymmetrically, darker with distance.
  const [tc, tlen, tamp] = s.tear;
  const tear = roughNoise(n, sr, r);
  const bp = new Biquad('bp', sr, tc * (1 - 0.5 * dist), 0.8);
  const ttc = tlen / 3;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const x = bp.tick(tear[i]) * 2.2;
    const shaped = x > 0 ? Math.tanh(x * 1.6) : Math.tanh(x * 0.9) * 0.8;
    b[i] += shaped * tamp * Math.min(1, t / 0.002) * Math.exp(-t / ttc) * (1 - 0.4 * dist);
  }
  // Grit: soft clipping of the whole direct sound (keeps the low harmonics for small speakers).
  const d = s.drive;
  const norm = Math.tanh(d);
  for (let i = 0; i < n; i++) b[i] = Math.tanh(b[i] * d) / norm;
  return filt(b, 'lp', sr, 9000 - 7500 * dist, 0.6);
}

/**
 * One heavy event (report or burst) at `t` into `buf`. `dist` 0 (close) … 1 (far): darker,
 * less transient, more rumble; the far end becomes a deep double boom and a rolling tail.
 */
export function heavy(buf: Float32Array, sr: number, r: Rng, t: number, amp: number, s: HeavySpec, dist: number): void {
  const dry = direct(sr, r, s, dist);
  mixIn(buf, dry, sr, t, amp * (1 - 0.45 * dist));
  // Late slap-backs off terrain: irregular, each darker and quieter, each with its own rumble.
  const low = filt(filt(dry.slice(), 'lp', sr, 700 - 300 * dist, 0.6), 'hp', sr, 30, 0.6);
  for (let k = 0; k < s.slaps; k++) {
    const at = t + 0.18 + Math.pow(r(), 0.9) * s.spread;
    const g = amp * (0.42 - 0.05 * k + 0.25 * dist) * (0.6 + r() * 0.4);
    mixIn(buf, low, sr, at, g);
    tail(buf, sr, r, at, g * 0.25, 0.35 + r() * 0.3, 500, 120, 0.05);
  }
  const [swell, rtc, ramp, c0, c1] = s.roll;
  tail(buf, sr, r, t + 0.01, amp * ramp * (1 + 0.6 * dist), rtc * (1 + 0.35 * dist), c0 * (1 - 0.4 * dist), c1, swell);
  if (dist < 0.6) {
    // Close detail: dust / air hiss and the falling earth.
    tail(buf, sr, r, t + 0.05, amp * s.hiss * (1 - dist), 0.45, 7000, 3000, 0.08);
    const [cnt, span, dl] = s.debris;
    if (cnt > 0) {
      const k = 1 - dist / 0.6;
      debris(buf, sr, r, t + 0.25 + r() * 0.1, span, Math.round(cnt * k), amp * dl * k, 200, 2600);
      debris(buf, sr, r, t + 0.6, span * 1.2, Math.round(cnt * 0.5 * k), amp * dl * 0.35 * k, 1000, 5500);
    }
  }
}

const out = (b: Float32Array, sr: number, peak = 0.95): Float32Array => master(dc(b, sr, 22), peak);

function report(seed: number, len: number, s: HeavySpec): Recipe {
  return (sr, v) => {
    const r = rng(seed + v * 131);
    const b = alloc(sr, len);
    heavy(b, sr, r, 0.005, 1, s, (v % 3) * 0.12);
    return out(b, sr);
  };
}

export const howitzerReport = report(12101, 6.5, HEAVY.howitzer);
export const cannonH = report(12201, 5, HEAVY.cannonH);
export const cannonM = report(12301, 4.5, HEAVY.cannonM);
export const cannonL = report(12401, 3.5, HEAVY.cannonL);
export const atGun = report(12501, 4, HEAVY.at);
export const burstHeavy = report(12601, 7, HEAVY.burstHeavy);
export const burstMedium = report(12701, 5.5, HEAVY.burstMedium);
export const burstMortar = report(12801, 4, HEAVY.burstMortar);

/** Howitzer from far away: deep report, its echo off the hills, and a long rolling rumble. */
export const howitzerFar: Recipe = (sr, v) => {
  const r = rng(12901 + v * 137);
  const b = alloc(sr, 7.5);
  heavy(b, sr, r, 0.005, 1, HEAVY.howitzer, 1);
  heavy(b, sr, r, 0.45 + r() * 0.5, 0.6, HEAVY.howitzer, 1);
  for (let i = 0; i < 4; i++) tail(b, sr, r, 0.3 + i * (0.5 + r() * 0.5), 0.22 / (1 + i * 0.3), 0.6, 500, 120, 0.15);
  filt(b, 'lp', sr, 650, 0.6);
  return out(b, sr);
};

/**
 * Big shell arriving: a rising, tearing rush whose band sweeps up as it nears and drops
 * (Doppler) in the last quarter second; it ends right where the burst begins.
 */
export const shellArrival: Recipe = (sr, v) => {
  const r = rng(13001 + v * 139);
  const dur = 1.6 + v * 0.12;
  const n = Math.ceil(dur * sr);
  const b = new Float32Array(n);
  const noise = roughNoise(n, sr, r);
  const bp = new Biquad('bp', sr, 800, 1.1);
  const low = new Biquad('lp', sr, 300, 0.7);
  for (let i = 0; i < n; i++) {
    const x = i / n;
    const drop = x > 0.82 ? (x - 0.82) / 0.18 : 0;
    const fc = (700 + 1900 * x * x) * (1 - 0.55 * drop);
    if ((i & 63) === 0) bp.set('bp', sr, fc, 1.1);
    const env = Math.pow(x, 2.4) * (x > 0.992 ? (1 - x) / 0.008 : 1);
    b[i] = (bp.tick(noise[i]) * 1.6 + low.tick(noise[i]) * 0.9 * x) * env;
  }
  for (let i = 0; i < n; i++) b[i] = Math.tanh(b[i] * 1.8);
  return out(b, sr, 0.75);
};

/**
 * A rocket leaving its tube: a soft thump, then the motor's roar with a wavering howl in it that falls as
 * the rocket draws away. Several overlap in a salvo (battleCats 'salvo').
 */
export const salvoLaunch: Recipe = (sr, v) => {
  const r = rng(13101 + v * 149);
  const dur = 2.1 + r() * 0.4;
  const n = Math.ceil(dur * sr);
  const b = new Float32Array(n);
  const noise = roughNoise(n, sr, r);
  const roar = new Biquad('bp', sr, 420, 0.6);
  const howl = new Biquad('bp', sr, 900, 5);
  const low = new Biquad('lp', sr, 170, 0.7);
  const f0 = 760 + r() * 260;
  const wob = 5 + r() * 3;
  for (let i = 0; i < n; i++) {
    const t = i / sr;
    const x = i / n;
    if ((i & 63) === 0) {
      howl.set('bp', sr, f0 * (1.35 - 0.85 * x) * (1 + 0.05 * Math.sin(t * wob * 6.283)), 5);
      roar.set('bp', sr, 620 - 340 * x, 0.6);
    }
    const env = Math.min(1, t / 0.05) * Math.pow(1 - x, 1.6);
    const thump = Math.exp(-t / 0.07);
    b[i] = (roar.tick(noise[i]) * 1.3 + howl.tick(noise[i]) * 2.2 * Math.min(1, t / 0.2)) * env + low.tick(noise[i]) * (thump * 2.4 + env * 0.8);
  }
  for (let i = 0; i < n; i++) b[i] = Math.tanh(b[i] * 1.9);
  return out(b, sr, 0.8);
};
