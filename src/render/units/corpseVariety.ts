/**
 * How a fallen soldier lies (units stage 12, render only, deterministic from his seed). A squad
 * that died together used to lie as parallel rows on its formation grid, alternating two poses
 * (fx town-close still, 2026-12-09). Now each body:
 *   - falls a seeded angle away from the way he faced (up to ±FALL_SPREAD; any way in a blast),
 *   - lies a seeded 0.3..1 m off his formation slot (a blast throws him 1..2 m from the burst),
 *   - plays a death clip chosen by a hash of the seed, not its parity.
 * A jittered spot inside a building or on water is refused: the body stays on its slot.
 */

/** Stage 12 corpse variety (fall angle, spot, hashed pose, per-area cap); `?corpsevar=off` for A/B shots. */
export const CORPSE_VARIETY = !/[?&]corpsevar=off/.test(typeof location === 'undefined' ? '' : location.search);

/** Largest fall angle from the facing for an ordinary death (rad, ±). */
export const FALL_SPREAD = 2.6;
/** Off-slot distance of an ordinary death (m). */
export const JITTER_MIN = 0.3;
export const JITTER_MAX = 1.0;
/** Throw of a blast death, away from the burst (m). */
export const THROW_MIN = 1.0;
export const THROW_MAX = 2.0;

/** Where a body may not lie (inside a building, on water). */
export type BlockedAt = (x: number, z: number) => boolean;

/** The ground bodies lie on (UnitViews provides it from the world terrain). */
export interface CorpseGround {
  readonly blocked: BlockedAt;
  height(x: number, z: number): number;
}

/** Result of fallPose (reused by the caller). */
export interface FallPose {
  x: number;
  z: number;
  /** Lying yaw (rad). */
  face: number;
  /** 0 / 1: the two ordinary falls (deathA / deathB); ignored for blast deaths. */
  pick: number;
}

/** 32-bit integer hash (lowbias32): every output bit depends on every input bit. */
export function hash32(x: number): number {
  let h = x | 0;
  h ^= h >>> 16;
  h = Math.imul(h, 0x7feb352d);
  h ^= h >>> 15;
  h = Math.imul(h, 0x846ca68b);
  h ^= h >>> 16;
  return h >>> 0;
}

/** The death clip of a body with this seed (the pose it ends in): blast deaths are thrown, else a hashed fall. */
export function deathClipFor(seed: number, blast: boolean): 'deathA' | 'deathB' | 'deathBlast' {
  if (blast) return 'deathBlast';
  return u01(seed, 4) < 0.5 ? 'deathA' : 'deathB';
}

/** Bodies closer than this (m) overlap: a new one moves to a free spot (spreadSpot). */
export const BODY_GAP = 0.75;
/** Rings searched for a free spot (m) and spots per ring. */
const SPREAD_RINGS = [0.8, 1.15, 1.5] as const;
const SPREAD_SPOTS = 8;

/**
 * A body would land within BODY_GAP of another (a formation dying in place): move it to the first
 * free spot on rings of 0.8-1.5 m around (out.x, out.z), starting at a seeded angle; a spot that
 * is blocked (building, water) or crowded is skipped. No free spot: it stays (the heap is real).
 * Writes out.x / out.z; true if it moved.
 */
export function spreadSpot(seed: number, crowded: (x: number, z: number) => boolean, blocked: BlockedAt | null, out: FallPose): boolean {
  if (!crowded(out.x, out.z)) return false;
  const a0 = u01(seed, 5) * Math.PI * 2;
  for (const r of SPREAD_RINGS) {
    for (let i = 0; i < SPREAD_SPOTS; i++) {
      const a = a0 + (i * Math.PI * 2) / SPREAD_SPOTS;
      const x = out.x + Math.cos(a) * r;
      const z = out.z + Math.sin(a) * r;
      if ((blocked && blocked(x, z)) || crowded(x, z)) continue;
      out.x = x;
      out.z = z;
      return true;
    }
  }
  return false;
}

/** Uniform 0..1 from seed and channel. */
function u01(seed: number, ch: number): number {
  return hash32(seed * 0x9e3779b1 + ch * 0x85ebca77) / 4294967296;
}

/**
 * Pose of a body falling at (x, z) facing `face`. `blast`: the burst point when the death is a
 * blast death, else null. Writes `out` and returns it.
 */
export function fallPose(seed: number, x: number, z: number, face: number, blast: { x: number; z: number } | null, blocked: BlockedAt | null, out: FallPose): FallPose {
  const a = u01(seed, 1);
  const b = u01(seed, 2);
  const c = u01(seed, 3);
  out.pick = u01(seed, 4) < 0.5 ? 0 : 1;
  let dx: number;
  let dz: number;
  if (blast) {
    out.face = a * Math.PI * 2;
    const ex = x - blast.x;
    const ez = z - blast.z;
    const d = Math.sqrt(ex * ex + ez * ez);
    // Away from the burst (a random way when standing on it), a little spread.
    const away = d > 1e-3 ? Math.atan2(ez, ex) + (c - 0.5) * 0.8 : c * Math.PI * 2;
    const r = THROW_MIN + (THROW_MAX - THROW_MIN) * b;
    dx = Math.cos(away) * r;
    dz = Math.sin(away) * r;
  } else {
    out.face = face + (a * 2 - 1) * FALL_SPREAD;
    const ang = c * Math.PI * 2;
    const r = JITTER_MIN + (JITTER_MAX - JITTER_MIN) * b;
    dx = Math.cos(ang) * r;
    dz = Math.sin(ang) * r;
  }
  const nx = x + dx;
  const nz = z + dz;
  if (blocked && blocked(nx, nz)) {
    out.x = x;
    out.z = z;
  } else {
    out.x = nx;
    out.z = nz;
  }
  return out;
}
