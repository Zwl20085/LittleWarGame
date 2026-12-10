/**
 * Analytic particle motion, mirrored by `MOTION_GLSL` (shaders/common.ts): linear drag toward
 * the wind plus gravity, solved in closed form so a particle's position at any age is a pure
 * function of its spawn record. dv/dt = -k (v - c W) - g ŷ.
 */

/** Drag below this (1/s) is treated as none (the closed form divides by k). */
export const MIN_DRAG = 1e-3;
/** Landing search: coarse step (s), horizon (s) and bisection steps. */
const LAND_STEP = 0.04;
const LAND_HORIZON = 12;
const LAND_BISECT = 18;
/** Terrain refinements of the landing point (re-sample the ground under the predicted landing). */
const LAND_REFINE = 5;

export interface MotionParams {
  readonly drag: number;
  readonly grav: number;
  /** Wind coupling 0..1. */
  readonly wind: number;
}

export interface Vec3 {
  x: number;
  y: number;
  z: number;
}

/** Position at age `t` (s) of a particle spawned at p0 with velocity v0 in wind W. Writes `out`. */
export function positionAt(p0: Vec3, v0: Vec3, m: MotionParams, W: Vec3, t: number, out: Vec3): Vec3 {
  const k = m.drag;
  if (k < MIN_DRAG) {
    out.x = p0.x + v0.x * t;
    out.y = p0.y + v0.y * t - 0.5 * m.grav * t * t;
    out.z = p0.z + v0.z * t;
    return out;
  }
  const tx = m.wind * W.x;
  const ty = m.wind * W.y - m.grav / k;
  const tz = m.wind * W.z;
  const e = (1 - Math.exp(-k * t)) / k;
  out.x = p0.x + tx * t + (v0.x - tx) * e;
  out.y = p0.y + ty * t + (v0.y - ty) * e;
  out.z = p0.z + tz * t + (v0.z - tz) * e;
  return out;
}

/** Velocity at age `t`. Writes `out`. */
export function velocityAt(v0: Vec3, m: MotionParams, W: Vec3, t: number, out: Vec3): Vec3 {
  const k = m.drag;
  if (k < MIN_DRAG) {
    out.x = v0.x;
    out.y = v0.y - m.grav * t;
    out.z = v0.z;
    return out;
  }
  const tx = m.wind * W.x;
  const ty = m.wind * W.y - m.grav / k;
  const tz = m.wind * W.z;
  const d = Math.exp(-k * t);
  out.x = tx + (v0.x - tx) * d;
  out.y = ty + (v0.y - ty) * d;
  out.z = tz + (v0.z - tz) * d;
  return out;
}

const _p: Vec3 = { x: 0, y: 0, z: 0 };
const _v: Vec3 = { x: 0, y: 0, z: 0 };

/** Below `ground` and coming down at age t (monotone in t: vertical velocity only decreases). */
function down(p0: Vec3, v0: Vec3, m: MotionParams, W: Vec3, ground: number, t: number): boolean {
  return positionAt(p0, v0, m, W, t, _p).y <= ground && velocityAt(v0, m, W, t, _v).y <= 0;
}

/** First age at which the particle comes down through `ground`, or Infinity within the horizon. */
function crossing(p0: Vec3, v0: Vec3, m: MotionParams, W: Vec3, ground: number): number {
  if (down(p0, v0, m, W, ground, 0)) return 0;
  let lo = 0;
  let hi = -1;
  for (let t = LAND_STEP; t <= LAND_HORIZON; t += LAND_STEP) {
    if (down(p0, v0, m, W, ground, t)) {
      hi = t;
      break;
    }
    lo = t;
  }
  if (hi < 0) return Infinity;
  for (let i = 0; i < LAND_BISECT; i++) {
    const mid = (lo + hi) / 2;
    if (down(p0, v0, m, W, ground, mid)) hi = mid;
    else lo = mid;
  }
  return hi;
}

/**
 * Age (s) at which a falling particle meets the ground under it: the crossing against the
 * height at the spawn point, refined against the height under the predicted landing point.
 * Infinity if it never comes down within the search horizon (buoyant smoke).
 */
export function landingTime(p0: Vec3, v0: Vec3, m: MotionParams, W: Vec3, heightAt: (x: number, z: number) => number): number {
  let ground = heightAt(p0.x, p0.z);
  let t = crossing(p0, v0, m, W, ground);
  for (let i = 0; i < LAND_REFINE && Number.isFinite(t) && t > 0; i++) {
    positionAt(p0, v0, m, W, t, _p);
    const g2 = heightAt(_p.x, _p.z);
    if (Math.abs(g2 - ground) < 0.02) break;
    ground = g2;
    t = crossing(p0, v0, m, W, ground);
  }
  return t;
}

/** Growth curve: size at life fraction x (0..1). */
export function sizeAt(s0: number, s1: number, grow: number, x: number): number {
  const f = Math.min(1, Math.max(0, x));
  return s0 + (s1 - s0) * (1 - (1 - f) ** Math.max(0.05, grow));
}

/** Opacity multiplier at age `age` of a particle with lifetime `life`, fade-in (s) and fade-out exponent. */
export function fadeAt(age: number, life: number, fadeIn: number, fadeOut: number): number {
  if (age < 0 || age >= life) return 0;
  const a = fadeIn > 0 ? Math.min(1, age / fadeIn) : 1;
  return a * (1 - age / life) ** fadeOut;
}
