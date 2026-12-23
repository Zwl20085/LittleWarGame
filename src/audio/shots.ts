/**
 * Which shots are heard, and how loud (pure, unit-tested).
 * - `placeShot`: a shot's level follows the screen. Anything in view plays at (nearly) the
 *   zoom's full level and at once; beyond the view edge it falls off, the slower the more
 *   powerful the source, and arrives late like thunder.
 * - `ShotQueue`: every event is a candidate for its own voice. Each category keeps its few
 *   best candidates for a moment (shots in view first, then the loudest) and hands them out one
 *   by one, so a burst of simultaneous events becomes a ragged exchange instead of one voice.
 */
import { cutoffAt, delayAt, DISTANCE, type Ear } from './distance';

export const SHOTS = {
  /** On-screen level by visible half-height (m), log-interpolated: the default zoom is 160 m. */
  zoomLevel: [[45, 1], [160, 0.8], [350, 0.6], [900, 0.35]] as readonly (readonly [number, number])[],
  /** Level at the edge of the view relative to its centre. */
  edgeLevel: 0.7,
  /** Smallest half-extent of "the view" (m): fully zoomed in, the surroundings are still near. */
  minReachM: 60,
  /** Beyond the edge: level ~ reach ^ -(offRolloff / sqrt(source power)). */
  offRolloff: 2.6,
  /** Longest sound delay for a shot in view (s): it must match the flash. */
  maxViewDelayS: 0.08,
  /** Candidates kept per category, and how long one stays worth playing (s). */
  slots: 6,
  staleS: 0.35,
} as const;

/** Where and how a shot is heard (caller-owned scratch object). */
export interface Placed {
  gain: number;
  pan: number;
  cutoff: number;
  delay: number;
  inView: boolean;
}

export const newPlaced = (): Placed => ({ gain: 0, pan: 0, cutoff: 20000, delay: 0, inView: false });

/** On-screen level at a visible half-height (m). */
export function zoomLevel(halfH: number): number {
  const t = SHOTS.zoomLevel;
  if (halfH <= t[0][0]) return t[0][1];
  for (let i = 1; i < t.length; i++) {
    const [h1, l1] = t[i];
    if (halfH > h1) continue;
    const [h0, l0] = t[i - 1];
    return l0 + ((l1 - l0) * Math.log(halfH / h0)) / Math.log(h1 / h0);
  }
  return t[t.length - 1][1];
}

/** 0 at the view centre, 1 at its edge, above 1 outside (ground offsets in metres). */
export function viewReach(ear: Ear, dx: number, dz: number): number {
  const side = Math.abs(dx * ear.rightX + dz * ear.rightZ) / Math.max(SHOTS.minReachM, ear.halfH * ear.aspect);
  const depth = Math.abs(dx * ear.rightZ - dz * ear.rightX) / Math.max(SHOTS.minReachM, ear.halfH * ear.depth);
  return Math.max(side, depth);
}

/** Place a shot of the given source power (rifle = 1). Writes into and returns `out`. */
export function placeShot(ear: Ear, x: number, z: number, power: number, out: Placed): Placed {
  const dx = x - ear.x;
  const dz = z - ear.z;
  const reach = viewReach(ear, dx, dz);
  const h = ear.halfH * DISTANCE.earHeight;
  const d = Math.sqrt(dx * dx + dz * dz + h * h);
  const zoom = zoomLevel(ear.halfH);
  out.inView = reach <= 1;
  out.cutoff = cutoffAt(d);
  if (out.inView) {
    out.gain = zoom * (1 - (1 - SHOTS.edgeLevel) * reach * reach);
    out.delay = Math.min(SHOTS.maxViewDelayS, delayAt(d));
  } else {
    out.gain = zoom * SHOTS.edgeLevel * Math.pow(reach, -SHOTS.offRolloff / Math.sqrt(Math.max(0.25, power)));
    out.delay = Math.max(SHOTS.maxViewDelayS * Math.min(1, reach - 1), delayAt(d) * Math.min(1, reach - 1));
  }
  const lateral = (dx * ear.rightX + dz * ear.rightZ) / Math.max(1, ear.halfH * ear.aspect);
  out.pan = Math.max(-DISTANCE.panMax, Math.min(DISTANCE.panMax, lateral * DISTANCE.panMax));
  return out;
}

/** Best candidates per category, in fixed arrays (no allocation per event). */
export class ShotQueue {
  private readonly rank: Float64Array;
  private readonly age: Float64Array;
  private readonly gain: Float64Array;
  private readonly pan: Float64Array;
  private readonly cutoff: Float64Array;
  private readonly delay: Float64Array;

  constructor(readonly cats: number, readonly slots: number = SHOTS.slots) {
    const n = cats * slots;
    this.rank = new Float64Array(n).fill(-1);
    this.age = new Float64Array(n);
    this.gain = new Float64Array(n);
    this.pan = new Float64Array(n);
    this.cutoff = new Float64Array(n);
    this.delay = new Float64Array(n);
  }

  /** Offer a shot; false when the category is full of better ones. */
  push(c: number, p: Placed): boolean {
    const r = p.gain + (p.inView ? 10 : 0);
    let at = c * this.slots;
    for (let i = at; i < (c + 1) * this.slots; i++) if (this.rank[i] < this.rank[at]) at = i;
    if (this.rank[at] >= r) return false;
    this.rank[at] = r;
    this.age[at] = 0;
    this.gain[at] = p.gain;
    this.pan[at] = p.pan;
    this.cutoff[at] = p.cutoff;
    this.delay[at] = p.delay;
    return true;
  }

  /** Index of the best waiting shot of a category (-1 = none). */
  best(c: number): number {
    let at = -1;
    for (let i = c * this.slots; i < (c + 1) * this.slots; i++) if (this.rank[i] >= 0 && (at < 0 || this.rank[i] > this.rank[at])) at = i;
    return at;
  }

  read(i: number, out: Placed): Placed {
    out.gain = this.gain[i];
    out.pan = this.pan[i];
    out.cutoff = this.cutoff[i];
    out.delay = this.delay[i];
    out.inView = this.rank[i] >= 10;
    return out;
  }

  drop(i: number): void {
    this.rank[i] = -1;
  }

  /** Age every candidate; a shot nobody could play in time is forgotten. */
  tick(dt: number): void {
    for (let i = 0; i < this.rank.length; i++) {
      if (this.rank[i] < 0) continue;
      this.age[i] += dt;
      if (this.age[i] > SHOTS.staleS) this.rank[i] = -1;
    }
  }
}
