/**
 * 5.1 detonations and destruction: explosions by size (mortar bomb, small, medium, heavy
 * shell) with a falling-earth debris tail, armour hits, building hits and collapses, a
 * bridge demolition, a vehicle brewing up, and the "unit lost" report. Same physical
 * vocabulary as the gun reports (synth.ts): shock N-wave, body, thump, reflections, tail.
 */
import { alloc, rng } from './dsp';
import { burstHeavy, burstMedium, burstMortar, heavy, HEAVY } from './recipesArtillery';
import type { Recipe } from './recipes';
import { burst, dc, debris, filt, master, mixIn, nwave, ping, reflections, tail, thump, type Rng } from './synth';

export interface BlastSpec {
  /** Shock width (s). */
  readonly shock: number;
  /** Broadband blast colour (Hz) and decay (s). */
  readonly blastLp: number;
  readonly blastDecay: number;
  readonly thump: readonly [number, number, number, number];
  /** Rumble tail decay (s), level. */
  readonly tail: number;
  readonly tailAmp: number;
  /** Falling earth: grain count, span (s), level. */
  readonly clods: number;
  readonly span: number;
  readonly clodAmp: number;
  readonly refl: number;
}

export const BLAST: Record<'mortar' | 'small' | 'medium' | 'heavy', BlastSpec> = {
  mortar: { shock: 0.0035, blastLp: 3200, blastDecay: 0.05, thump: [130, 50, 0.9, 0.1], tail: 0.3, tailAmp: 0.4, clods: 45, span: 1.1, clodAmp: 0.09, refl: 3 },
  small: { shock: 0.005, blastLp: 2400, blastDecay: 0.08, thump: [110, 42, 1.0, 0.13], tail: 0.36, tailAmp: 0.44, clods: 60, span: 1.4, clodAmp: 0.08, refl: 4 },
  medium: { shock: 0.0075, blastLp: 1700, blastDecay: 0.14, thump: [85, 32, 1.2, 0.17], tail: 0.5, tailAmp: 0.5, clods: 90, span: 2.0, clodAmp: 0.075, refl: 5 },
  heavy: { shock: 0.011, blastLp: 1200, blastDecay: 0.22, thump: [62, 24, 1.4, 0.24], tail: 0.72, tailAmp: 0.58, clods: 140, span: 2.8, clodAmp: 0.07, refl: 6 },
};

/** One detonation at `t`; `dist` 0..1 darkens it and favours the tail. */
export function blast(buf: Float32Array, sr: number, r: Rng, t: number, amp: number, s: BlastSpec, dist: number): void {
  const dry = alloc(sr, s.thump[3] * 6 + 0.3);
  nwave(dry, sr, 0, 1, s.shock * (0.9 + r() * 0.2));
  burst(dry, sr, r, 0, 0.9, s.blastDecay * (0.85 + r() * 0.3), 'lp', s.blastLp * (1 - 0.6 * dist), 0.7, 0.001);
  burst(dry, sr, r, 0, 0.5, s.blastDecay * 2.5, 'lp', 520, 0.7, 0.01);
  const [f0, f1, ta, td] = s.thump;
  thump(dry, sr, 0, f0 * (0.9 + r() * 0.2), f1, 0.06, ta, td);
  filt(dry, 'lp', sr, 6500 - 5200 * dist, 0.6);
  mixIn(buf, dry, sr, t, amp * (1 - 0.5 * dist));
  reflections(buf, dry, sr, r, s.refl, t + 0.07 + r() * 0.06, 0.6 + s.tail * 0.5, amp * (0.2 + 0.2 * dist), 1800 - 900 * dist);
  tail(buf, sr, r, t + 0.004, amp * s.tailAmp * (1 + 0.6 * dist), s.tail * (1 + 0.4 * dist), 1400 - 700 * dist, 160, 0.03);
  if (dist < 0.7) {
    // Falling earth and stones (fading out with distance), then a soft dust patter.
    const k = 1 - dist / 0.7;
    debris(buf, sr, r, t + 0.22 + r() * 0.1, s.span, Math.round(s.clods * k), amp * s.clodAmp * k, 250, 2600);
    debris(buf, sr, r, t + 0.5, s.span * 1.3, Math.round(s.clods * 0.6 * k), amp * s.clodAmp * 0.35 * k, 900, 5000);
  }
}

const out = (b: Float32Array, sr: number, peak = 0.93): Float32Array => master(dc(b, sr, 25), peak);

function explosion(seed: number, len: number, s: BlastSpec): Recipe {
  return (sr, v) => {
    const r = rng(seed + v * 79);
    const b = alloc(sr, len);
    blast(b, sr, r, 0.005, 1, s, (v % 3) * 0.12);
    return out(b, sr);
  };
}

const expSmall = explosion(7201, 5, BLAST.small);
/** Armour-piercing round striking steel: clang of the plate, spall, a short thud. */
const armourHit: Recipe = (sr, v) => {
  const r = rng(7501 + v * 89);
  const b = alloc(sr, 2.6);
  nwave(b, sr, 0.004, 0.8, 0.0012);
  ping(b, sr, 0.004, 420 + v * 85 + r() * 40, [1, 2.32, 3.91, 5.4, 7.1], 0.45, 0.35, r);
  burst(b, sr, r, 0.004, 0.5, 0.02, 'hp', 3000);
  thump(b, sr, 0.004, 160, 70, 0.03, 0.6, 0.06);
  debris(b, sr, r, 0.03, 0.4, 14, 0.12, 1500, 6000);
  tail(b, sr, r, 0.01, 0.14, 0.18, 2500, 600);
  return out(b, sr, 0.85);
};

/** Bullet off stone or steel: crack, falling whine. */
const ricochet: Recipe = (sr, v) => {
  const r = rng(7601 + v * 97);
  const b = alloc(sr, 0.9);
  nwave(b, sr, 0.002, 0.5, 0.0005);
  const f0 = 3400 + v * 380 + r() * 300;
  let ph = 0;
  for (let i = 0; i < b.length; i++) {
    const x = i / sr;
    const f = f0 * Math.pow(0.4, x / 0.55);
    ph += (2 * Math.PI * f * (1 + 0.04 * Math.sin(2 * Math.PI * 37 * x))) / sr;
    b[i] += Math.sin(ph) * 0.4 * Math.min(1, x / 0.008) * Math.exp(-x / 0.18);
  }
  tail(b, sr, r, 0.01, 0.06, 0.12, 4000, 1200);
  return out(b, sr, 0.55);
};

/** HE round into masonry: impact, crunch of brick, fragments raining down. */
const buildingHit: Recipe = (sr, v) => {
  const r = rng(7701 + v * 101);
  const b = alloc(sr, 5);
  blast(b, sr, r, 0.005, 0.8, BLAST.small, 0.1);
  for (let i = 0; i < 18; i++) burst(b, sr, r, 0.02 + r() * 0.25, 0.25 * r(), 0.01 + r() * 0.02, 'bp', 900 + r() * 2200, 2);
  debris(b, sr, r, 0.3, 1.8, 70, 0.14, 500, 3500);
  return out(b, sr);
};

/** Building collapse: groaning timber, masonry cascade, long settling rumble and dust. */
const collapse: Recipe = (sr, v) => {
  const r = rng(7801 + v * 103);
  const b = alloc(sr, 8);
  heavy(b, sr, r, 0.005, 0.75, HEAVY.burstMedium, 0.15);
  // Timber snaps: sharp resonant cracks scattered over the first two seconds.
  for (let i = 0; i < 7; i++) {
    const t = 0.2 + r() * 2;
    nwave(b, sr, t, 0.35 * (0.5 + r()), 0.0009);
    burst(b, sr, r, t, 0.3, 0.03, 'bp', 700 + r() * 600, 5);
  }
  // Cascades of masonry in waves.
  for (let k = 0; k < 3; k++) {
    const t0 = 0.4 + k * (0.6 + r() * 0.5);
    tail(b, sr, r, t0, 0.4 / (1 + k * 0.4), 0.4, 900, 200, 0.15);
    debris(b, sr, r, t0, 1.6, 90, 0.16 / (1 + k * 0.3), 300, 3000);
  }
  debris(b, sr, r, 2.2, 2.8, 80, 0.05, 1500, 6000);
  return out(b, sr);
};

/** Bridge blown: demolition charge, steel girders groaning down, the span hitting the water. */
const bridgeDemolition: Recipe = (sr, v) => {
  const r = rng(7901 + v * 107);
  const b = alloc(sr, 10);
  heavy(b, sr, r, 0.005, 1, HEAVY.burstHeavy, 0.05);
  nwave(b, sr, 0.03 + r() * 0.03, 0.6, 0.008);
  // Girders: inharmonic metal partials bending down in pitch as the span sags.
  for (let g = 0; g < 3; g++) {
    const t0 = 0.6 + g * 0.5 + r() * 0.3;
    const f0 = 180 + r() * 220;
    const n = Math.floor(2.2 * sr);
    const s0 = Math.floor(t0 * sr);
    let ph1 = 0;
    let ph2 = 0;
    for (let i = 0; i < n && s0 + i < b.length; i++) {
      const x = i / n;
      const f = f0 * (1 - 0.35 * x);
      ph1 += (2 * Math.PI * f) / sr;
      ph2 += (2 * Math.PI * f * 2.76) / sr;
      const env = Math.sin(Math.PI * x) * 0.12;
      b[s0 + i] += (Math.sin(ph1) + 0.5 * Math.sin(ph2) + 0.3 * (r() - 0.5)) * env;
    }
  }
  // Splash: the span hits the river: broad wash with bubbling.
  const ts = 3 + r() * 0.4;
  burst(b, sr, r, ts, 0.7, 0.35, 'bp', 900, 0.6, 0.02);
  tail(b, sr, r, ts, 0.45, 0.5, 2500, 400, 0.05);
  for (let i = 0; i < 60; i++) ping(b, sr, ts + 0.1 + Math.pow(r(), 1.5) * 2.5, 400 + r() * 900, [1], 0.04 * r(), 0.02, r);
  debris(b, sr, r, ts + 0.2, 3, 120, 0.06, 300, 2500);
  return out(b, sr);
};

/** Tank or truck brewing up: the hit, the blast, steel clatter, ammunition cooking off, fire. */
const brewUp: Recipe = (sr, v) => {
  const r = rng(8001 + v * 109);
  const b = alloc(sr, 8);
  heavy(b, sr, r, 0.005, 1, HEAVY.burstMedium, 0.05);
  for (let i = 0; i < 5; i++) ping(b, sr, 0.1 + r() * 0.5, 250 + r() * 700, [1, 2.4, 3.9], 0.08, 0.25, r);
  for (let i = 0; i < 7; i++) {
    const t = 1 + Math.pow(r(), 0.7) * 3.6;
    nwave(b, sr, t, 0.3 + r() * 0.4, 0.002 + r() * 0.002);
    tail(b, sr, r, t, 0.1, 0.15, 2500, 600);
  }
  // Fire crackle under it all.
  debris(b, sr, r, 0.6, 5, 260, 0.03, 1500, 7000);
  return out(b, sr);
};

/** Own unit lost: a dull distant thud and a clipped radio squelch (no gore, no voices). */
const unitLost: Recipe = (sr, v) => {
  const r = rng(8101 + v * 113);
  const b = alloc(sr, 1.8);
  thump(b, sr, 0.01, 90, 45, 0.05, 0.6, 0.18);
  tail(b, sr, r, 0.02, 0.15, 0.15, 600, 200);
  const sq = alloc(sr, 1.8);
  burst(sq, sr, r, 0.35, 0.5, 0.04, 'bp', 1600, 1.4, 0.004);
  for (let i = Math.floor(0.4 * sr); i < Math.floor(0.75 * sr); i++) sq[i] += (r() * 2 - 1) * 0.25 * Math.max(0, Math.sin(i / sr * 2 * Math.PI * 9));
  burst(sq, sr, r, 0.78, 0.45, 0.03, 'bp', 1900, 1.4, 0.003);
  filt(sq, 'bp', sr, 1700, 1.2);
  mixIn(b, sq, sr, 0, 0.9);
  return out(b, sr, 0.6);
};

/** Small-arms rounds striking earth and brush near their target. */
const bulletHit: Recipe = (sr, v) => {
  const r = rng(8201 + v * 127);
  const b = alloc(sr, 0.5);
  thump(b, sr, 0.004, 210, 90, 0.02, 0.5, 0.03);
  debris(b, sr, r, 0.01, 0.35, 24, 0.2, 700, 4000);
  return out(b, sr, 0.7);
};

export const BLAST_RECIPES = {
  expMortar: { make: burstMortar, variants: 4 },
  expSmall: { make: expSmall, variants: 4 },
  expMedium: { make: burstMedium, variants: 4 },
  expHeavy: { make: burstHeavy, variants: 3 },
  armourHit: { make: armourHit, variants: 4 },
  ricochet: { make: ricochet, variants: 4 },
  bulletHit: { make: bulletHit, variants: 4 },
  buildingHit: { make: buildingHit, variants: 3 },
  collapse: { make: collapse, variants: 3 },
  bridgeBlow: { make: bridgeDemolition, variants: 2 },
  brewUp: { make: brewUp, variants: 3 },
  unitLost: { make: unitLost, variants: 2 },
} as const;
