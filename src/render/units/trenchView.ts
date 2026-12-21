import { TRENCH_POSE } from '../trenchPose';
import { SOLDIER_SCALE } from '../unitModels';

/**
 * 5.1: a halted squad standing in a finished trench bay is drawn IN the cut (squadView.ts): men
 * laid along the drawn floor of the bay chain (trenchPose.ts layBay), facing the enemy side, lowered
 * by the drawn sink, not opened out by the mid-zoom spread. The layout is cached per view until the
 * squad moves, its head count changes, or the trench token changes (trenchPose.ts trenchToken: the
 * finished bays and who stands in them; the unit stamp carries the same token, so a squad already
 * halted when the bay under it is finished is drawn again and takes the pose).
 */
export interface TrenchDraw {
  readonly sinkM: number;
  readonly maxSinkShare: number;
  readonly figureM: number;
}

export const TRENCH_DRAW: TrenchDraw = {
  /**
   * Drawn depth (m) a man in a bay stands below the ground. The cut is a painted sheet over
   * uncarved ground, so the ground line is where the figure is cut off from every side: about
   * belt height of the 2.9x figure (waist-deep), head, shoulders and arms over the lip.
   */
  sinkM: 2.4,
  /** Never lower more than this share of the drawn standing height (heads and shoulders stay visible). */
  maxSinkShare: 0.5,
  /** Drawn standing height of a soldier (m): 1.75 m x SOLDIER_SCALE. */
  figureM: 1.75 * SOLDIER_SCALE,
};

/** How far (m) a man in a bay is drawn below the ground (sinkM, clamped by maxSinkShare). */
export function trenchSink(t: TrenchDraw = TRENCH_DRAW): number {
  return Math.min(t.sinkM, t.maxSinkShare * t.figureM);
}

/** Cache slots of UnitView.bay: place, key, head count, facing (NaN: not in a bay), then the men's (x, z). */
const BX = 0; const BZ = 1; const KEY = 2; const N = 3; const FACE = 4; const MEN = 5;
export const BAY_CACHE_SIZE = MEN + 2 * TRENCH_POSE.maxMen;

export function newBayCache(): Float64Array {
  return new Float64Array(BAY_CACHE_SIZE).fill(NaN);
}

/** Lays n men at (x, z) into out[o ..] (x, z pairs); returns their facing, or NaN when not in a bay. */
export type BayLayout = (x: number, z: number, n: number, out: Float64Array, o: number) => number;

/**
 * Is the halted squad at (x, z) with n men in a bay? Through its cache `c` (a view's bay record):
 * laid out again only when the place, the head count or `key` (trenchToken) changed. The facing
 * and the men's places are then bayFacing(c) and bayManX / bayManZ(c, k).
 */
export function cachedBay(c: Float64Array, x: number, z: number, key: number, n: number, lay: BayLayout): boolean {
  if (!bayCurrent(c, x, z, key, n)) {
    c[BX] = x; c[BZ] = z; c[KEY] = key; c[N] = n;
    c[FACE] = lay(x, z, Math.min(n, TRENCH_POSE.maxMen), c, MEN);
  }
  return c[FACE] === c[FACE];
}

/** Is the cached layout the one for (x, z), `key` and n men (cachedBay would not lay it out again)? */
export function bayCurrent(c: Float64Array, x: number, z: number, key: number, n: number): boolean {
  return c[BX] === x && c[BZ] === z && c[KEY] === key && c[N] === n;
}

export function bayFacing(c: Float64Array): number { return c[FACE]; }

/** Man k's place in the bay (men past TRENCH_POSE.maxMen stand where the last laid one does). */
export function bayManX(c: Float64Array, k: number): number { return c[MEN + 2 * Math.min(k, TRENCH_POSE.maxMen - 1)]; }
export function bayManZ(c: Float64Array, k: number): number { return c[MEN + 2 * Math.min(k, TRENCH_POSE.maxMen - 1) + 1]; }

/** Forget the bay (the squad is moving). */
export function clearBay(c: Float64Array): void {
  c[BX] = NaN;
}
