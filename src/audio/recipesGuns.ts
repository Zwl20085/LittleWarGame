/**
 * 5.1 gun reports: rifles (single cracks, scattered volleys), two machine-gun cadences,
 * tank guns by calibre, the anti-tank gun, the howitzer (report, far rumble, shell arrival)
 * and the mortar (tube, descent whistle). Each report is modelled as the listener hears a
 * real shot outdoors: supersonic crack (downrange), muzzle-blast N-wave, a resonant body,
 * a ground thump, the ground reflection a few ms later, discrete reflections from the
 * surroundings and a darkening diffuse tail. Variant `v` seeds every random choice.
 */
import { alloc, rng } from './dsp';
import type { Recipe } from './recipes';
import { atGun, cannonH, cannonL, cannonM, howitzerFar, howitzerReport, salvoLaunch, shellArrival } from './recipesArtillery';
import { burst, dc, filt, master, mixIn, nwave, reflections, tail, thump, type Rng } from './synth';

/** One weapon's report, in physical-ish terms. */
export interface ShotSpec {
  /** N-wave width (s): longer = bigger bore, deeper bang. */
  readonly blast: number;
  /** Body resonance (Hz), Q and decay (s). */
  readonly body: number;
  readonly bodyQ: number;
  readonly bodyDecay: number;
  /** Supersonic crack level (0 = subsonic / none). */
  readonly crack: number;
  /** Ground thump: start / end Hz, level, decay (s). */
  readonly thump: readonly [number, number, number, number];
  /** Diffuse tail decay (s) and level. */
  readonly tail: number;
  readonly tailAmp: number;
  /** Discrete reflections: count, spread (s). */
  readonly refl: number;
  readonly spread: number;
  /** Direct-sound brightness (Hz). */
  readonly lp: number;
}

export const SHOT: Record<'rifle' | 'mgFast' | 'mgSlow' | 'cannonL' | 'cannonM' | 'cannonH' | 'at' | 'howitzer', ShotSpec> = {
  rifle: { blast: 0.0016, body: 950, bodyQ: 1.3, bodyDecay: 0.012, crack: 0.55, thump: [230, 110, 0.35, 0.03], tail: 0.17, tailAmp: 0.22, refl: 3, spread: 0.45, lp: 9000 },
  mgFast: { blast: 0.0013, body: 1100, bodyQ: 1.2, bodyDecay: 0.009, crack: 0.45, thump: [250, 120, 0.3, 0.025], tail: 0.15, tailAmp: 0.14, refl: 2, spread: 0.35, lp: 8000 },
  mgSlow: { blast: 0.0019, body: 760, bodyQ: 1.1, bodyDecay: 0.016, crack: 0.5, thump: [200, 95, 0.42, 0.035], tail: 0.16, tailAmp: 0.16, refl: 2, spread: 0.4, lp: 7500 },
  cannonL: { blast: 0.003, body: 520, bodyQ: 0.9, bodyDecay: 0.03, crack: 0.5, thump: [150, 60, 0.8, 0.1], tail: 0.32, tailAmp: 0.42, refl: 4, spread: 0.9, lp: 7000 },
  cannonM: { blast: 0.0045, body: 340, bodyQ: 0.85, bodyDecay: 0.045, crack: 0.45, thump: [115, 45, 1.0, 0.14], tail: 0.4, tailAmp: 0.48, refl: 5, spread: 1.2, lp: 6000 },
  cannonH: { blast: 0.0062, body: 240, bodyQ: 0.8, bodyDecay: 0.06, crack: 0.45, thump: [88, 32, 1.25, 0.18], tail: 0.5, tailAmp: 0.52, refl: 6, spread: 1.5, lp: 5200 },
  at: { blast: 0.0034, body: 640, bodyQ: 1.0, bodyDecay: 0.025, crack: 1.0, thump: [135, 55, 0.7, 0.09], tail: 0.35, tailAmp: 0.4, refl: 4, spread: 0.9, lp: 8500 },
  howitzer: { blast: 0.0095, body: 160, bodyQ: 0.7, bodyDecay: 0.07, crack: 0.2, thump: [66, 26, 1.45, 0.24], tail: 0.72, tailAmp: 0.6, refl: 7, spread: 1.9, lp: 3600 },
};

/**
 * Add one report at `t` (s). `dist` 0 (at the gun) … 1 (far across the field) darkens the
 * direct sound, delays nothing (the live mixer adds travel time) and favours the tail.
 */
export function shot(buf: Float32Array, sr: number, r: Rng, t: number, amp: number, s: ShotSpec, dist: number): void {
  const dry = alloc(sr, Math.max(0.3, s.thump[3] * 6));
  const lead = s.crack > 0 ? 0.003 + r() * 0.012 : 0;
  if (s.crack > 0) {
    nwave(dry, sr, 0, s.crack * (1 - 0.7 * dist), 0.00035 + r() * 0.0001);
  }
  const width = s.blast * (0.9 + r() * 0.2);
  nwave(dry, sr, lead, 1, width);
  burst(dry, sr, r, lead, 0.9, s.bodyDecay * (0.85 + r() * 0.3), 'bp', s.body * (0.9 + r() * 0.2), s.bodyQ);
  burst(dry, sr, r, lead, 0.35, 0.0025, 'hp', 2600);
  const [f0, f1, ta, td] = s.thump;
  thump(dry, sr, lead, f0 * (0.95 + r() * 0.1), f1, 0.05, ta, td);
  filt(dry, 'lp', sr, s.lp * (1 - 0.82 * dist) + 300, 0.6);
  // Ground reflection: a quieter, darker copy 2–6 ms later colours the report (comb).
  const ground = dry.slice();
  filt(ground, 'lp', sr, 2500, 0.6);
  mixIn(dry, ground, sr, 0.002 + r() * 0.004, 0.45);
  mixIn(buf, dry, sr, t, amp * (1 - 0.55 * dist));
  reflections(buf, dry, sr, r, s.refl, t + 0.05 + r() * 0.05, s.spread, amp * (0.22 + 0.2 * dist), 2600 - 1400 * dist);
  tail(buf, sr, r, t + lead + 0.002, amp * s.tailAmp * (1 + 0.8 * dist), s.tail * (1 + 0.5 * dist), 3200 - 1800 * dist, 500);
}

const out = (b: Float32Array, sr: number, peak = 0.9): Float32Array => master(dc(b, sr, 30), peak);

/** One rifle crack, at a different range per variant. */
const rifleSingle: Recipe = (sr, v) => {
  const r = rng(5101 + v * 37);
  const b = alloc(sr, 2.6);
  shot(b, sr, r, 0.005, 1, SHOT.rifle, (v % 4) * 0.12 + r() * 0.08);
  return out(b, sr, 0.85);
};

/** A squad's scattered fire: 4–9 cracks over ~1.6 s from different ranges. */
const rifleVolley: Recipe = (sr, v) => {
  const r = rng(5201 + v * 41);
  const b = alloc(sr, 4);
  const n = 4 + Math.floor(r() * 6);
  for (let i = 0; i < n; i++) {
    const d = r() * 0.6;
    shot(b, sr, r, 0.005 + Math.pow(r(), 1.3) * 1.6, (0.55 + r() * 0.45) * (1 - 0.4 * d), SHOT.rifle, d);
  }
  return out(b, sr, 0.85);
};

/** A machine-gun burst: `period` s between rounds, with small human / mechanical jitter. */
function mgBurst(sr: number, r: Rng, s: ShotSpec, period: number, rounds: number, dist: number): Float32Array {
  const b = alloc(sr, rounds * period + 2.6);
  let t = 0.005;
  for (let i = 0; i < rounds; i++) {
    // The first round is the loudest; the gun climbs a little as the burst goes on.
    const a = (i === 0 ? 1 : 0.78 + r() * 0.2) * (1 - 0.15 * (i / rounds));
    shot(b, sr, r, t, a, s, dist + (r() - 0.5) * 0.05);
    t += period * (0.94 + r() * 0.12);
  }
  return b;
}

/** Fast belt-fed MG (≈1,100 rounds/min): a tearing burst. */
const mgFast: Recipe = (sr, v) => {
  const r = rng(5301 + v * 43);
  return out(mgBurst(sr, r, SHOT.mgFast, 0.052 + r() * 0.006, 6 + Math.floor(r() * 9), 0.1 + (v % 3) * 0.12), sr, 0.85);
};

/** Slow, heavy MG (≈550 rounds/min): separate, thudding reports. */
const mgSlow: Recipe = (sr, v) => {
  const r = rng(5401 + v * 47);
  return out(mgBurst(sr, r, SHOT.mgSlow, 0.105 + r() * 0.012, 4 + Math.floor(r() * 6), 0.1 + (v % 3) * 0.12), sr, 0.85);
};

/** Mortar tube: a hollow "toonk" with the tube ring, short outdoor tail. */
const mortarTube: Recipe = (sr, v) => {
  const r = rng(6101 + v * 67);
  const b = alloc(sr, 2.6);
  nwave(b, sr, 0.005, 0.45, 0.0022);
  thump(b, sr, 0.005, 230 + r() * 30, 115, 0.02, 1.0, 0.05);
  // 5.1b weight: a short saturated sub kick under the hollow tube (heard as 100–200 Hz harmonics).
  const kick = alloc(sr, 0.4);
  thump(kick, sr, 0, 95 + r() * 10, 58, 0.04, 1.6, 0.07);
  for (let i = 0; i < kick.length; i++) kick[i] = Math.tanh(kick[i] * 2.2) * 0.6;
  mixIn(b, kick, sr, 0.005, 1);
  burst(b, sr, r, 0.005, 0.5, 0.035, 'bp', 360 + r() * 50, 4);
  burst(b, sr, r, 0.005, 0.18, 0.02, 'bp', 780 + r() * 80, 6);
  tail(b, sr, r, 0.01, 0.16, 0.18, 2400, 500);
  return out(b, sr, 0.85);
};

/** Mortar bomb descending: thin falling whistle with tumbling flutter and an air rush. */
const mortarWhistle: Recipe = (sr, v) => {
  const r = rng(6201 + v * 71);
  const dur = 1.6;
  const b = alloc(sr, dur);
  const f0 = 2300 - v * 140 + r() * 120;
  const f1 = f0 * (0.42 + r() * 0.06);
  const flut = 9 + r() * 6;
  const air = alloc(sr, dur);
  let ph = 0;
  for (let i = 0; i < b.length; i++) {
    const x = i / b.length;
    const f = f0 * Math.pow(f1 / f0, x);
    ph += ((Math.PI * 2) * f) / sr;
    const env = Math.pow(x, 1.6) * (x > 0.97 ? (1 - x) / 0.03 : 1);
    const fl = 1 + 0.15 * Math.sin((Math.PI * 2 * flut * i) / sr);
    b[i] = (Math.sin(ph) + 0.12 * Math.sin(2 * ph)) * env * fl * 0.6;
    air[i] = (r() * 2 - 1) * env;
  }
  filt(air, 'bp', sr, f1 * 1.2, 0.8);
  mixIn(b, air, sr, 0, 0.35);
  return out(b, sr, 0.6);
};

export const GUN_RECIPES = {
  rifleCrack: { make: rifleSingle, variants: 6 },
  rifleVolley: { make: rifleVolley, variants: 5 },
  mgFast: { make: mgFast, variants: 5 },
  mgSlow: { make: mgSlow, variants: 4 },
  cannonL: { make: cannonL, variants: 3 },
  cannonM: { make: cannonM, variants: 3 },
  cannonH: { make: cannonH, variants: 3 },
  atGun: { make: atGun, variants: 3 },
  howReport: { make: howitzerReport, variants: 3 },
  howFar: { make: howitzerFar, variants: 2 },
  salvoLaunch: { make: salvoLaunch, variants: 5 },
  mortarTube: { make: mortarTube, variants: 3 },
  mortarWhistle: { make: mortarWhistle, variants: 3 },
  shellArrival: { make: shellArrival, variants: 3 },
} as const;
