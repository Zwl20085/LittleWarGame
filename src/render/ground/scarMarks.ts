/**
 * Scar marks: the persistent record of what the war did to the ground. Every mark is eight
 * floats, the same layout in the CPU log (scarLog.ts) and in the stamp shader's instance buffer
 * (scarStamp.ts), so a tile can be redrawn from the log at any time with identical results.
 *
 * Layout: [kind, x0, z0, x1, z1, p0, p1, seed]
 *   crater: centre (x0, z0), radius x1, soot p0, thrown earth p1
 *   rut:    segment (x0, z0) -> (x1, z1), gauge p0 (m between track centres), strength p1
 *   scorch: centre (x0, z0), radius x1, soot p0, churn p1
 *   trample: segment (x0, z0) -> (x1, z1), width p0, strength p1
 */

export const MARK_FLOATS = 8;

export const MarkKind = {
  Crater: 0,
  RutTracked: 1,
  RutWheeled: 2,
  Scorch: 3,
  Trample: 4,
} as const;
export type MarkKind = (typeof MarkKind)[keyof typeof MarkKind];

/** Shape constants shared with the stamp shader (scarStamp.ts reads these when it builds GLSL). */
export const MARK_SHAPE = {
  /** A crater's quad reaches this many radii (thrown-earth rays end inside it). */
  craterReach: 2.4,
  /** A scorch blob's quad reaches this many radii. */
  scorchReach: 1.4,
  /** Track / tyre width (m) of tracked and wheeled ruts (the models are drawn 1.75x scale). */
  trackWidth: 0.95,
  tyreWidth: 0.45,
  /** Rut quads overlap their neighbours by this much (m) at each end; linear ramps sum to 1. */
  rutOverlap: 0.15,
  /** Extra margin (m) beside the outer groove (berm of pushed-up soil). */
  rutMargin: 0.35,
} as const;

/** Seeds are kept to 24 bits so they survive the float32 instance buffer exactly. */
export const SEED_MASK = 0xffffff;

export interface Crater {
  readonly x: number;
  readonly z: number;
  readonly radius: number;
  readonly soot: number;
  readonly earth: number;
  readonly seed: number;
}

export interface Segment {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

/** Axis-aligned bounds of a mark's quad: [minX, minZ, maxX, maxZ]. */
export type Bounds = readonly [number, number, number, number];

const clamp01 = (v: number): number => Math.min(1, Math.max(0, v));

export function packCrater(c: Crater, out: Float32Array, o = 0): Float32Array {
  out[o] = MarkKind.Crater;
  out[o + 1] = c.x;
  out[o + 2] = c.z;
  out[o + 3] = Math.max(0, c.radius);
  out[o + 4] = 0;
  out[o + 5] = clamp01(c.soot);
  out[o + 6] = clamp01(c.earth);
  out[o + 7] = (c.seed >>> 0) & SEED_MASK;
  return out;
}

export function packScorch(x: number, z: number, radius: number, soot: number, churn: number, seed: number, out: Float32Array, o = 0): Float32Array {
  out[o] = MarkKind.Scorch;
  out[o + 1] = x;
  out[o + 2] = z;
  out[o + 3] = Math.max(0, radius);
  out[o + 4] = 0;
  out[o + 5] = clamp01(soot);
  out[o + 6] = clamp01(churn);
  out[o + 7] = (seed >>> 0) & SEED_MASK;
  return out;
}

export function packSegment(kind: MarkKind, s: Segment, width: number, strength: number, seed: number, out: Float32Array, o = 0): Float32Array {
  out[o] = kind;
  out[o + 1] = s.x0;
  out[o + 2] = s.z0;
  out[o + 3] = s.x1;
  out[o + 4] = s.z1;
  out[o + 5] = Math.max(0, width);
  out[o + 6] = clamp01(strength);
  out[o + 7] = (seed >>> 0) & SEED_MASK;
  return out;
}

/** Half width (m) of a segment mark's quad, measured from its centre line. */
export function segmentHalfWidth(kind: number, width: number): number {
  if (kind === MarkKind.Trample) return width / 2;
  const tread = kind === MarkKind.RutTracked ? MARK_SHAPE.trackWidth : MARK_SHAPE.tyreWidth;
  return width / 2 + tread / 2 + MARK_SHAPE.rutMargin;
}

/** Bounds of the mark at `o` in `m` (the area its stamp can write). */
export function markBounds(m: Float32Array, o = 0): Bounds {
  const kind = m[o];
  const x0 = m[o + 1];
  const z0 = m[o + 2];
  if (kind === MarkKind.Crater || kind === MarkKind.Scorch) {
    const r = m[o + 3] * (kind === MarkKind.Crater ? MARK_SHAPE.craterReach : MARK_SHAPE.scorchReach);
    return [x0 - r, z0 - r, x0 + r, z0 + r];
  }
  const x1 = m[o + 3];
  const z1 = m[o + 4];
  const e = segmentHalfWidth(kind, m[o + 5]) + MARK_SHAPE.rutOverlap;
  return [Math.min(x0, x1) - e, Math.min(z0, z1) - e, Math.max(x0, x1) + e, Math.max(z0, z1) + e];
}

/** Is the mark a line (rut, trample) rather than a blob (crater, scorch)? */
export function isSegmentKind(kind: number): boolean {
  return kind === MarkKind.RutTracked || kind === MarkKind.RutWheeled || kind === MarkKind.Trample;
}
