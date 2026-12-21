/**
 * 5.1 ambient beds (sealed loops): wind (summer / winter), birds, river, town murmur, rain,
 * snow hush, and the two battle beds that stand in for fighting too far or too dense to
 * voice shot by shot (distant small arms, distant artillery). ambience.ts crossfades them
 * by season, by what lies around the camera and by the amount of fighting in view.
 */
import { alloc, loopSeal, rng } from './dsp';
import { heavy, HEAVY } from './recipesArtillery';
import type { Recipe } from './recipes';
import { shot, SHOT } from './recipesGuns';
import { Biquad, dc, master, ping, pinkSource, tail, type Rng } from './synth';

const SEAL = 0.8;
const seal = (b: Float32Array, sr: number, peak: number): Float32Array => master(loopSeal(dc(b, sr, 30), sr, SEAL), peak, 1, false);

/** Slow random gust curve in [lo, hi] (sum of three incommensurate sines + seeded phase). */
function gusts(r: Rng, lo: number, hi: number): (t: number) => number {
  const ph = [r() * 6.28, r() * 6.28, r() * 6.28];
  return (t) => {
    const g = 0.5 + 0.25 * Math.sin(t * 0.41 + ph[0]) + 0.15 * Math.sin(t * 0.93 + ph[1]) + 0.1 * Math.sin(t * 2.3 + ph[2]);
    return lo + (hi - lo) * g;
  };
}

/** Wind through grass and trees; v1 = winter: colder, with a thin whistle and more hush. */
const wind: Recipe = (sr, v) => {
  const r = rng(10101 + v * 41);
  const len = 10;
  const b = alloc(sr, len + SEAL);
  const pink = pinkSource(r);
  const g = gusts(r, 0.3, 1);
  const bp = new Biquad('bp', sr, 500, 0.6);
  const whistle = new Biquad('bp', sr, 900, 14);
  for (let i = 0; i < b.length; i++) {
    const t = i / sr;
    const gi = g(t);
    if ((i & 127) === 0) {
      bp.set('bp', sr, 300 + 700 * gi, 0.6);
      whistle.set('bp', sr, 750 + 500 * gi, 14);
    }
    const p = pink();
    b[i] = bp.tick(p) * gi * 1.4 + (v ? whistle.tick(p) * gi * gi * 0.5 : 0);
  }
  return seal(b, sr, 0.6);
};

/** Summer birdsong: a few species-like patterns (trills, two-note calls, warbles), sparse. */
const birds: Recipe = (sr, v) => {
  const r = rng(10201 + v * 43);
  const len = 12;
  const b = alloc(sr, len + SEAL);
  const n = 14 + Math.floor(r() * 6);
  for (let k = 0; k < n; k++) {
    const t0 = r() * (len - 1);
    const kind = Math.floor(r() * 3);
    const f = 2600 + r() * 2600;
    const near = 0.4 + r() * 0.6;
    const syl = kind === 0 ? 6 + Math.floor(r() * 8) : kind === 1 ? 2 : 4 + Math.floor(r() * 4);
    for (let s = 0; s < syl; s++) {
      const ts = t0 + s * (kind === 0 ? 0.055 : kind === 1 ? 0.22 : 0.11 + r() * 0.05);
      const dur = kind === 0 ? 0.04 : kind === 1 ? 0.16 : 0.07 + r() * 0.05;
      const f0 = kind === 1 ? (s === 0 ? f : f * 0.8) : f * (0.85 + r() * 0.3);
      chirp(b, sr, ts, dur, f0, f0 * (kind === 2 ? 1.3 : 0.9), 0.1 * near);
    }
  }
  // A far, hazy bed of other birds.
  const pink = pinkSource(r);
  const haze = new Biquad('bp', sr, 4200, 3);
  for (let i = 0; i < b.length; i++) b[i] += haze.tick(pink()) * 0.02;
  return seal(b, sr, 0.5);
};

function chirp(b: Float32Array, sr: number, t: number, dur: number, f0: number, f1: number, amp: number): void {
  const s0 = Math.floor(t * sr);
  const n = Math.floor(dur * sr);
  let ph = 0;
  for (let i = 0; i < n && s0 + i < b.length; i++) {
    const x = i / n;
    const f = f0 + (f1 - f0) * x + 300 * Math.sin(x * Math.PI * 6);
    ph += (2 * Math.PI * f) / sr;
    b[s0 + i] += Math.sin(ph + 0.8 * Math.sin(ph * 0.5)) * amp * Math.sin(Math.PI * x);
  }
}

/** River: low flowing wash and many small bubbles rising in pitch. */
const river: Recipe = (sr) => {
  const r = rng(10301);
  const len = 8;
  const b = alloc(sr, len + SEAL);
  const pink = pinkSource(r);
  const lp = new Biquad('lp', sr, 1100, 0.6);
  const g = gusts(r, 0.7, 1);
  for (let i = 0; i < b.length; i++) b[i] = lp.tick(pink()) * 1.6 * g(i / sr * 3);
  for (let k = 0; k < 900; k++) {
    const t = r() * (len + SEAL - 0.05);
    const f = 350 + Math.pow(r(), 2) * 1800;
    const s0 = Math.floor(t * sr);
    const n = Math.floor((0.01 + r() * 0.03) * sr);
    const a = 0.02 + r() * 0.05;
    let ph = 0;
    for (let i = 0; i < n; i++) {
      const x = i / n;
      ph += (2 * Math.PI * f * (1 + 0.8 * x)) / sr;
      b[s0 + i] += Math.sin(ph) * a * Math.exp(-x * 4) * Math.min(1, i / 20);
    }
  }
  return seal(b, sr, 0.55);
};

/** Town: a murmur of distant voices (no words), clatter, a hammer far off. */
const town: Recipe = (sr) => {
  const r = rng(10401);
  const len = 10;
  const b = alloc(sr, len + SEAL);
  for (let s = 0; s < 6; s++) {
    const bp = new Biquad('bp', sr, 350 + r() * 600, 2.5);
    const rate = 3 + r() * 2.5;
    const ph = r() * 6.28;
    const amp = 0.25 + r() * 0.3;
    for (let i = 0; i < b.length; i++) {
      const t = i / sr;
      const am = Math.max(0, Math.sin(t * rate * 6.28 + ph + Math.sin(t * 1.7 + s) * 2));
      b[i] += bp.tick(r() * 2 - 1) * am * am * amp;
    }
  }
  for (let k = 0; k < 14; k++) ping(b, sr, r() * len, 300 + r() * 900, [1, 2.2, 3.4], 0.05 * r(), 0.04, r);
  const th = 2 + r() * 4;
  for (let k = 0; k < 6; k++) ping(b, sr, th + k * 0.42, 1500, [1, 2.76], 0.04, 0.03, r);
  const pink = pinkSource(r);
  const hum = new Biquad('lp', sr, 300, 0.7);
  for (let i = 0; i < b.length; i++) b[i] += hum.tick(pink()) * 0.3;
  return seal(b, sr, 0.5);
};

/** Rain: dense droplets on leaves and earth over a soft hiss. */
const rain: Recipe = (sr) => {
  const r = rng(10501);
  const len = 8;
  const b = alloc(sr, len + SEAL);
  const pink = pinkSource(r);
  const hp = new Biquad('hp', sr, 900, 0.6);
  for (let i = 0; i < b.length; i++) b[i] = hp.tick(pink()) * 0.6;
  for (let k = 0; k < 5000; k++) {
    const s0 = Math.floor(r() * (b.length - 200));
    const a = 0.03 + r() * 0.1;
    const n = 20 + Math.floor(r() * 60);
    for (let i = 0; i < n; i++) b[s0 + i] += (r() * 2 - 1) * a * Math.exp(-i / 12);
  }
  return seal(b, sr, 0.5);
};

/** Snow: near-silence, a muffled low wind and a faint high hush. */
const snow: Recipe = (sr) => {
  const r = rng(10601);
  const len = 10;
  const b = alloc(sr, len + SEAL);
  const pink = pinkSource(r);
  const g = gusts(r, 0.2, 0.8);
  const lp = new Biquad('lp', sr, 380, 0.6);
  const hi = new Biquad('bp', sr, 6000, 0.8);
  for (let i = 0; i < b.length; i++) {
    const p = pink();
    b[i] = lp.tick(p) * g(i / sr) * 1.5 + hi.tick(p) * 0.04;
  }
  return seal(b, sr, 0.45);
};

/** A firefight a long way off: scattered far cracks and the odd MG burst, all darkened. */
const bedSmallArms: Recipe = (sr, v) => {
  const r = rng(10701 + v * 47);
  const len = 8;
  const b = alloc(sr, len + SEAL + 1);
  const n = 50 + v * 30;
  for (let k = 0; k < n; k++) shot(b, sr, r, r() * (len + SEAL), 0.15 + r() * 0.35, SHOT.rifle, 0.75 + r() * 0.25);
  for (let m = 0; m < 3 + v * 2; m++) {
    const t0 = r() * (len - 1);
    const rounds = 4 + Math.floor(r() * 8);
    for (let i = 0; i < rounds; i++) shot(b, sr, r, t0 + i * 0.06, 0.25, SHOT.mgFast, 0.85 + r() * 0.15);
  }
  return seal(b.subarray(0, Math.ceil((len + SEAL) * sr)).slice(), sr, 0.5);
};

/** Artillery far away: rolling booms and an unbroken low rumble. */
const bedArtillery: Recipe = (sr) => {
  const r = rng(10801);
  const len = 10;
  const b = alloc(sr, len + SEAL + 3);
  for (let k = 0; k < 6; k++) heavy(b, sr, r, r() * (len + SEAL), 0.25 + r() * 0.4, k % 2 ? HEAVY.burstHeavy : HEAVY.howitzer, 0.95);
  for (let k = 0; k < 5; k++) tail(b, sr, r, r() * len, 0.14, 0.6, 400, 120, 0.3);
  return seal(b.subarray(0, Math.ceil((len + SEAL) * sr)).slice(), sr, 0.6);
};

export const AMBIENT_RECIPES = {
  ambWind: { make: wind, variants: 2 },
  /** Synth fallbacks for the recorded-only beds (5.1 ambience from recordings). */
  ambWindWinter: { make: ((sr) => wind(sr, 1)) as Recipe, variants: 1 },
  ambForest: { make: ((sr) => birds(sr, 1)) as Recipe, variants: 1 },
  ambBirds: { make: birds, variants: 2 },
  ambRiver: { make: river, variants: 1 },
  ambTown: { make: town, variants: 1 },
  ambRain: { make: rain, variants: 1 },
  ambSnow: { make: snow, variants: 1 },
  bedSmallArms: { make: bedSmallArms, variants: 2 },
  bedArty: { make: bedArtillery, variants: 1 },
} as const;
