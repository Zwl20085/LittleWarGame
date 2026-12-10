import { hashFinal, hashMix } from './rng';

/**
 * Long-running emitters: burning wrecks, patches of burning ground, smouldering craters. Each
 * stream runs per-tick recipes at rates that follow its intensity over its life; ticks are
 * counted with accumulators and seeded from the stream's seed and tick number, so a stream is
 * deterministic for a given frame sequence. Pure logic: emission goes through a callback.
 */

export type StreamKind = 'wreck' | 'groundFire' | 'smoulder';

/** Per-kind schedules: rate (ticks/s) of each recipe as a function of intensity k (1 → 0). */
export const STREAM = {
  wreck: {
    /** Seconds a wreck burns (unitViews keeps the hull 75 s). */
    life: 75,
    flameRate: 7,
    flameUntil: 0.25,
    /** The first seconds burn as a tall roiling blaze (wreck.blaze) on top of the steady fire. */
    blazeFor: 12,
    blazeRate: 9,
    smokeRate: 2,
    smokeRateK: 2,
    smokeUntil: 0.2,
    smoulderRate: 0.8,
    popRate: 0.12,
    popFrom: 0.55,
  },
  groundFire: { flameRate: 4, smokeRate: 0.6 },
  smoulder: { rate: 0.7 },
  /** Most streams alive at once (oldest replaced). */
  max: 64,
} as const;

export interface Stream {
  kind: StreamKind;
  x: number;
  y: number;
  z: number;
  start: number;
  life: number;
  seed: number;
  ticks: number;
  acc: Float32Array;
}

/** (recipe id, x, y, z, scale = intensity, seed) */
export type StreamEmit = (recipe: string, x: number, y: number, z: number, scale: number, seed: number) => void;
/** A fire light at (x, y, z) of intensity k. */
export type StreamLight = (x: number, y: number, z: number, k: number) => void;

/** Intensity 1 → 0 over the stream's life. */
export function streamIntensity(s: Stream, now: number): number {
  return Math.max(0, 1 - (now - s.start) / s.life);
}

export class Streams {
  readonly list: Stream[] = [];
  private next = 0;
  /** Wreck smoke rate multiplier (battle look: COLUMN.wreckRateK for continuous columns; 1 = old). */
  smokeRateK = 1;

  add(kind: StreamKind, x: number, y: number, z: number, now: number, life: number, seed: number): void {
    const s: Stream = { kind, x, y, z, start: now, life, seed, ticks: 0, acc: new Float32Array(5) };
    if (this.list.length < STREAM.max) this.list.push(s);
    else {
      this.list[this.next] = s;
      this.next = (this.next + 1) % STREAM.max;
    }
  }

  private tick(s: Stream, slot: number, rate: number, dt: number, recipe: string, k: number, emit: StreamEmit): void {
    if (rate <= 0) return;
    s.acc[slot] += rate * dt;
    while (s.acc[slot] >= 1) {
      s.acc[slot] -= 1;
      s.ticks++;
      emit(recipe, s.x, s.y, s.z, k, hashFinal(hashMix(s.seed, s.ticks * 4 + slot)));
    }
  }

  /** Advance every stream by `dt` at effect time `now`. */
  update(now: number, dt: number, emit: StreamEmit, light: StreamLight): void {
    if (dt <= 0) return;
    let w = 0;
    for (const s of this.list) {
      const k = streamIntensity(s, now);
      if (k <= 0) continue;
      this.list[w++] = s;
      if (s.kind === 'wreck') {
        const c = STREAM.wreck;
        const burning = k > c.flameUntil;
        this.tick(s, 0, burning ? c.flameRate * Math.min(1, 0.4 + k) : 0, dt, 'wreck.flame', k, emit);
        this.tick(s, 1, k > c.smokeUntil ? (c.smokeRate + c.smokeRateK * k) * this.smokeRateK : 0, dt, 'wreck.smoke', k, emit);
        this.tick(s, 2, k <= c.smokeUntil ? c.smoulderRate : 0, dt, 'wreck.smoulder', k, emit);
        this.tick(s, 3, k > c.popFrom ? c.popRate : 0, dt, 'wreck.pop', k, emit);
        this.tick(s, 4, now - s.start < c.blazeFor ? c.blazeRate : 0, dt, 'wreck.blaze', k, emit);
        if (burning) light(s.x, s.y, s.z, k);
      } else if (s.kind === 'groundFire') {
        this.tick(s, 0, STREAM.groundFire.flameRate * Math.min(1, 0.3 + k), dt, 'ground.fire', k, emit);
        light(s.x, s.y, s.z, k * 0.3);
      } else {
        this.tick(s, 0, STREAM.smoulder.rate, dt, 'smoulder', k, emit);
      }
    }
    this.list.length = w;
    if (this.next >= w) this.next = 0;
  }

  clear(): void {
    this.list.length = 0;
    this.next = 0;
  }
}

/**
 * Battlefield haze: smoke "mass" from impacts accumulates in coarse ground cells and leaves the
 * cell as one huge, faint, slow puff once enough has gathered, so a barrage leaves a drifting
 * haze made of a few large sprites instead of thousands of small old puffs.
 */
export const HAZE = {
  cellM: 60,
  /** Mass (≈ field-gun shells) per haze puff, and the shortest time between puffs of a cell (s). */
  threshold: 1.8,
  minGap: 5,
  /** Mass decays with this time constant (s): scattered single shots never build haze. */
  decayS: 45,
  maxCells: 256,
} as const;

interface Cell {
  mass: number;
  touched: number;
  last: number;
  sx: number;
  sz: number;
  sw: number;
}

export interface HazePuff {
  x: number;
  z: number;
  /** Mass that went into the puff (sizes it). */
  mass: number;
}

export class HazeField {
  private readonly cells = new Map<number, Cell>();
  private readonly out: HazePuff = { x: 0, z: 0, mass: 0 };

  /** Add `mass` of smoke at (x, z); returns a puff to spawn, or null. The puff object is reused. */
  add(x: number, z: number, mass: number, now: number): HazePuff | null {
    if (!(mass > 0)) return null;
    const ix = Math.floor(x / HAZE.cellM);
    const iz = Math.floor(z / HAZE.cellM);
    const key = (ix + 32768) * 65536 + (iz + 32768);
    let c = this.cells.get(key);
    if (!c) {
      if (this.cells.size >= HAZE.maxCells) this.prune(now);
      c = { mass: 0, touched: now, last: -Infinity, sx: 0, sz: 0, sw: 0 };
      this.cells.set(key, c);
    }
    const decay = Math.exp(-(now - c.touched) / HAZE.decayS);
    c.mass *= decay;
    c.sx *= decay;
    c.sz *= decay;
    c.sw *= decay;
    c.touched = now;
    c.mass += mass;
    c.sx += x * mass;
    c.sz += z * mass;
    c.sw += mass;
    if (c.mass < HAZE.threshold || now - c.last < HAZE.minGap) return null;
    this.out.x = c.sx / c.sw;
    this.out.z = c.sz / c.sw;
    this.out.mass = c.mass;
    c.last = now;
    c.mass = 0;
    c.sx = c.sz = c.sw = 0;
    return this.out;
  }

  private prune(now: number): void {
    for (const [k, c] of this.cells) if (now - c.touched > HAZE.decayS * 3) this.cells.delete(k);
    if (this.cells.size >= HAZE.maxCells) this.cells.clear();
  }

  clear(): void {
    this.cells.clear();
  }
}
