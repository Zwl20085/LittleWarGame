/**
 * 5.1 movement loops: tank engines (light / medium / heavy, idle and under load), track
 * clatter, the truck, the train (chuff, rail joints, whistle), marching feet and digging.
 * Each loop is rendered at a reference speed and sealed (loopSeal) so it repeats without a
 * seam; the live layer (vehicles.ts) follows speed with playbackRate and level.
 */
import { alloc, loopSeal, rng } from './dsp';
import type { Recipe } from './recipes';
import { Biquad, burst, dc, debris, filt, master, nwave, ping, pinkSource, tail, thump, type Rng } from './synth';

/** Seconds of crossfade used to seal loops. */
const SEAL = 0.35;

interface EngineSpec {
  /** Firing frequency at the reference rpm (Hz). */
  readonly fire: number;
  readonly cylinders: number;
  /** Exhaust resonance (Hz). */
  readonly exhaust: number;
  readonly muffler: number;
  /** Gearbox whine (Hz) under load. */
  readonly whine: number;
  readonly rough: number;
}

const ENGINES: readonly EngineSpec[] = [
  { fire: 46, cylinders: 6, exhaust: 210, muffler: 1800, whine: 620, rough: 0.12 },
  { fire: 38, cylinders: 8, exhaust: 160, muffler: 1400, whine: 480, rough: 0.1 },
  { fire: 31, cylinders: 12, exhaust: 120, muffler: 1100, whine: 370, rough: 0.09 },
];
const TRUCK: EngineSpec = { fire: 34, cylinders: 6, exhaust: 240, muffler: 2200, whine: 900, rough: 0.16 };

/**
 * Engine from first principles: a train of combustion pulses (uneven per cylinder, small
 * jitter), shaped by the exhaust resonance and the muffler, plus valve-train clatter,
 * intake roar and gearbox whine that grow with `load` (0 idle … 1 pulling hard).
 */
function engine(sr: number, r: Rng, len: number, s: EngineSpec, load: number): Float32Array {
  const n = Math.ceil(len * sr);
  const pulses = new Float32Array(n);
  const cyl = Array.from({ length: s.cylinders }, () => 0.7 + r() * 0.3);
  const fire = s.fire * (1 + load * 0.55);
  let t = 0;
  for (let k = 0; t < len; k++) {
    const i = Math.floor(t * sr);
    if (i < n) pulses[i] += cyl[k % s.cylinders] * (1 + (r() - 0.5) * s.rough);
    t += (1 / fire) * (1 + (r() - 0.5) * 0.012);
  }
  // Each pulse is a short decaying pressure wave (one-pole decay of the impulse train).
  const env = new Float32Array(n);
  let e = 0;
  const kd = Math.exp(-1 / (0.006 * sr));
  for (let i = 0; i < n; i++) {
    e = e * kd + pulses[i];
    env[i] = e;
  }
  const b = alloc(sr, len);
  const ex1 = new Biquad('bp', sr, s.exhaust, 2.2);
  const ex2 = new Biquad('bp', sr, s.exhaust * 2.3, 3);
  const body = new Biquad('lp', sr, fire * 3, 0.9);
  const valve = new Biquad('bp', sr, 3200, 1.2);
  const intake = new Biquad('bp', sr, 700 + 500 * load, 1.4);
  let wh = 0;
  for (let i = 0; i < n; i++) {
    const x = env[i];
    const noise = r() * 2 - 1;
    let y = body.tick(x) * 1.2 + ex1.tick(x + noise * 0.08 * x) * 0.7 + ex2.tick(x) * 0.25;
    y += valve.tick(noise) * x * (0.05 + 0.05 * load);
    y += intake.tick(noise) * (0.02 + 0.08 * load);
    // Gear whine: faint, wandering in pitch and level (a steady sine reads as a synth).
    wh += (2 * Math.PI * s.whine * (1 + load * 0.5) * (1 + 0.012 * Math.sin(i / sr * 1.3) + 0.004 * Math.sin(i / sr * 9))) / sr;
    y += Math.sin(wh) * 0.007 * load * (0.6 + 0.4 * Math.sin(i / sr * 0.7));
    b[i] = y;
  }
  filt(b, 'lp', sr, s.muffler * (1 + 0.5 * load), 0.7);
  return dc(b, sr, 25);
}

/** 6.1 aircraft: a light engine (v0, the observation machine) and a big radial (v1), with the beat of the propeller over it. */
const PLANES: readonly EngineSpec[] = [
  { fire: 78, cylinders: 4, exhaust: 260, muffler: 1700, whine: 940, rough: 0.08 },
  { fire: 92, cylinders: 9, exhaust: 170, muffler: 1500, whine: 760, rough: 0.07 },
];

const seal = (b: Float32Array, sr: number, peak: number): Float32Array => master(loopSeal(b, sr, SEAL), peak, 1, false);

/** Tank engine idle; variant = class (0 light, 1 medium, 2 heavy). */
const tankIdle: Recipe = (sr, v) => seal(engine(sr, rng(9101 + v * 17), 3.2, ENGINES[v % 3], 0), sr, 0.8);
/** Tank engine pulling; variant = class. */
const tankDrive: Recipe = (sr, v) => seal(engine(sr, rng(9201 + v * 17), 3.2, ENGINES[v % 3], 1), sr, 0.8);
/** Truck engine: v0 idle, v1 driving (body rattle on top). */
const truck: Recipe = (sr, v) => {
  const r = rng(9301 + v * 19);
  const b = engine(sr, r, 3, TRUCK, v);
  if (v) debris(b, sr, r, 0, 3, 50, 0.05, 300, 1800);
  return seal(b, sr, 0.75);
};

/**
 * Track clatter at the reference speed: link impacts on the sprocket and road wheels
 * (metal clank + thud), an idler squeal now and then, ground rumble. v0 light, v1 heavy.
 */
const tracks: Recipe = (sr, v) => {
  const r = rng(9401 + v * 23);
  const len = 3;
  const b = alloc(sr, len + SEAL);
  const rate = v ? 11 : 15;
  const base = v ? 700 : 1050;
  for (let side = 0; side < 2; side++) {
    for (let t = side * 0.031; t < len + SEAL; t += (1 / rate) * (0.96 + r() * 0.08)) {
      const a = 0.35 + r() * 0.5;
      ping(b, sr, t, base * (0.9 + r() * 0.25), [1, 2.63, 4.2], 0.06 * a, 0.025, r);
      burst(b, sr, r, t, 0.12 * a, 0.006, 'bp', 2200 + r() * 1500, 1.5);
      thump(b, sr, t, 140, 80, 0.01, 0.12 * a, 0.03);
    }
  }
  for (let k = 0; k < 2; k++) {
    const t0 = r() * (len - 0.4);
    const f = 1700 + r() * 1300;
    const n = Math.floor(0.35 * sr);
    const s0 = Math.floor(t0 * sr);
    let ph = 0;
    for (let i = 0; i < n; i++) {
      ph += (2 * Math.PI * f * (1 + 0.02 * Math.sin(i / sr * 40))) / sr;
      b[s0 + i] += Math.sin(ph) * 0.03 * Math.sin((Math.PI * i) / n);
    }
  }
  const pink = pinkSource(r);
  const rum = new Biquad('lp', sr, 180, 0.7);
  for (let i = 0; i < b.length; i++) b[i] += rum.tick(pink()) * 0.6;
  return seal(dc(b, sr, 30), sr, 0.75);
};

/** Steam locomotive: four exhaust chuffs per wheel turn, accented, at the reference speed. */
const trainChuff: Recipe = (sr) => {
  const r = rng(9501);
  const len = 4;
  const b = alloc(sr, len + SEAL);
  const acc = [1, 0.62, 0.84, 0.58];
  let k = 0;
  for (let t = 0; t < len + SEAL; t += 0.25, k++) {
    const a = acc[k % 4] * (0.9 + r() * 0.2);
    burst(b, sr, r, t, 0.6 * a, 0.09, 'bp', 900 + r() * 200, 0.9, 0.012);
    burst(b, sr, r, t, 0.35 * a, 0.12, 'lp', 300, 0.7, 0.01);
  }
  const pink = pinkSource(r);
  const hiss = new Biquad('hp', sr, 3000, 0.7);
  for (let i = 0; i < b.length; i++) b[i] += hiss.tick(pink()) * 0.06;
  return seal(dc(b, sr), sr, 0.75);
};

/** Wheels over rail joints: "ta-dum … ta-dum" of the bogies plus rolling rumble. */
const trainWheels: Recipe = (sr) => {
  const r = rng(9601);
  const len = 3.6;
  const b = alloc(sr, len + SEAL);
  for (let t = 0.05; t < len + SEAL; t += 0.9) {
    for (const off of [0, 0.16, 0.45, 0.61]) {
      const a = 0.6 + r() * 0.3;
      ping(b, sr, t + off, 620 + r() * 120, [1, 2.9, 4.6], 0.08 * a, 0.03, r);
      thump(b, sr, t + off, 110, 60, 0.01, 0.3 * a, 0.05);
    }
  }
  const pink = pinkSource(r);
  const rum = new Biquad('lp', sr, 220, 0.7);
  const sing = new Biquad('bp', sr, 1250, 8);
  for (let i = 0; i < b.length; i++) {
    const p = pink();
    b[i] += rum.tick(p) * 0.7 + sing.tick(p) * 0.05;
  }
  return seal(dc(b, sr), sr, 0.75);
};

/** Steam whistle: three breathy pipes that speak with a small scoop, held, released. */
const trainWhistle: Recipe = (sr, v) => {
  const r = rng(9701 + v * 29);
  const dur = v ? 2.6 : 1.4;
  const b = alloc(sr, dur + 0.6);
  const pipes = [1, 1.26, 1.5].map((k) => 480 * k * (v ? 0.9 : 1));
  const n = Math.floor(dur * sr);
  for (const f of pipes) {
    let ph = r() * 6.28;
    const air = new Biquad('bp', sr, f, 12);
    for (let i = 0; i < n; i++) {
      const t = i / sr;
      const env = Math.min(1, t / 0.08) * (t > dur - 0.2 ? (dur - t) / 0.2 : 1);
      ph += (2 * Math.PI * f * (1 - 0.03 * Math.exp(-t / 0.06))) / sr;
      b[i] += (Math.sin(ph) * 0.18 + air.tick(r() * 2 - 1) * 0.9) * env;
    }
  }
  tail(b, sr, r, 0.05, 0.1, 0.25, 2500, 800, 0.2);
  return master(dc(b, sr), 0.7);
};

/** A column on the march: ~30 men in route step, boots on a dirt road (v1: on cobbles). */
const march: Recipe = (sr, v) => {
  const r = rng(9801 + v * 31);
  const len = 6;
  const b = alloc(sr, len + SEAL);
  for (let m = 0; m < 30; m++) {
    const period = 0.56 + (r() - 0.5) * 0.04;
    const amp = 0.25 + r() * 0.35;
    for (let t = r() * period; t < len + SEAL; t += period * (0.98 + r() * 0.04)) {
      burst(b, sr, r, t, amp * 0.6, 0.025, 'lp', v ? 900 : 450, 0.8, 0.002);
      burst(b, sr, r, t + 0.008, amp * (v ? 0.35 : 0.22), 0.015, 'bp', v ? 3200 : 2200, 1.3);
      if (r() < 0.12) ping(b, sr, t + 0.02, 2400 + r() * 1800, [1, 2.7], 0.02 * amp, 0.02, r);
    }
  }
  return seal(dc(b, sr, 40), sr, 0.7);
};

/** Entrenching: shovels biting into soil, earth thrown, a pick striking stone now and then. */
const dig: Recipe = (sr, v) => {
  const r = rng(9901 + v * 37);
  const len = 8;
  const b = alloc(sr, len + SEAL);
  for (let d = 0; d < 3; d++) {
    const cycle = 1.6 + r() * 0.5;
    for (let t = r() * cycle; t < len + SEAL - 1; t += cycle * (0.9 + r() * 0.2)) {
      const a = 0.4 + r() * 0.4;
      nwave(b, sr, t, 0.15 * a, 0.0012);
      burst(b, sr, r, t, 0.5 * a, 0.05, 'lp', 900, 0.8, 0.003);
      debris(b, sr, r, t, 0.15, 10, 0.12 * a, 600, 2500);
      // Throw: a swish of earth leaving the blade, then the patter where it lands.
      const tt = t + 0.55 + r() * 0.2;
      burst(b, sr, r, tt, 0.15 * a, 0.12, 'bp', 700, 0.8, 0.05);
      debris(b, sr, r, tt + 0.18, 0.5, 18, 0.08 * a, 400, 2000);
      if (r() < 0.15) ping(b, sr, t, 2100 + r() * 900, [1, 2.4, 3.8], 0.12 * a, 0.08, r);
    }
  }
  return seal(dc(b, sr, 40), sr, 0.7);
};

/** The engine pulling, beaten by the blades (three to a turn on the big one, two on the light one). */
const plane: Recipe = (sr, v) => {
  const s = PLANES[v % 2];
  const b = engine(sr, rng(9401 + v * 23), 4, s, 0.8);
  const beat = v % 2 ? 31 : 27;
  for (let i = 0; i < b.length; i++) b[i] *= 0.68 + 0.32 * Math.sin((2 * Math.PI * beat * i) / sr) + 0.06 * Math.sin((2 * Math.PI * 0.75 * i) / sr);
  return seal(b, sr, 0.8);
};

export const LOOP_RECIPES = {
  engPlane: { make: plane, variants: 2 },
  engTankIdle: { make: tankIdle, variants: 3 },
  engTankDrive: { make: tankDrive, variants: 3 },
  engTruck: { make: truck, variants: 2 },
  tracks: { make: tracks, variants: 2 },
  trainChuff: { make: trainChuff, variants: 1 },
  trainWheels: { make: trainWheels, variants: 1 },
  trainWhistle: { make: trainWhistle, variants: 2 },
  march: { make: march, variants: 2 },
  dig: { make: dig, variants: 2 },
} as const;

