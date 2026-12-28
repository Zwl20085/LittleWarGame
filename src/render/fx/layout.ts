/**
 * One particle's spawn record: 32 floats written once at spawn into an interleaved instanced
 * buffer. Everything the particle does afterwards (motion, size, colour, fade, flipbook frame)
 * is computed in the vertex shader from these values and the effect clock. The same record
 * drives sprites, streaks and mesh debris; each shader reads the fields it needs.
 */
export const REC = {
  /** Spawn position (m) and spawn time (effect clock, s; may lie in the future = a delayed stage). */
  px: 0, py: 1, pz: 2, t0: 3,
  /** Initial velocity (m/s) and lifetime (s). */
  vx: 4, vy: 5, vz: 6, life: 7,
  /** Linear drag (1/s), gravity (m/s², negative = buoyant), wind coupling (0..1), turbulence (m). */
  drag: 8, grav: 9, wind: 10, turb: 11,
  /** Size at birth and at death (m; debris: length and width), initial rotation (rad), spin (rad/s). */
  size0: 12, size1: 13, rot: 14, spin: 15,
  /** Colour at birth (linear HDR) and opacity. */
  r0: 16, g0: 17, b0: 18, alpha: 19,
  /** Colour reached after `colT` seconds. */
  r1: 20, g1: 21, b1: 22, colT: 23,
  /** Age (s) at which the particle hits the ground and stops (1e9 = never). */
  land: 24,
  /** Fade-in time (s) and fade-out exponent on (1 - age / life). */
  fadeIn: 25, fadeOut: 26,
  /** Flipbook: variant index (integer part; first frame = variant × frames per variant) + random phase (fraction). */
  frame: 27,
  /** Fire under-light at birth (0..), decaying in ~0.2-0.3 s: lights a plume's or a spike's base orange. */
  heat: 28,
  /** Streaks: length per m/s of speed (s). Sprites: flipbook fps (0 = one pass over the life). Debris: thickness (m). */
  aux: 29,
  /** Growth curve exponent: size = s0 + (s1 - s0) * (1 - (1 - age / life)^grow). */
  grow: 30,
  /** 0 = alpha-blended (lit), 1 = purely additive (emissive); premultiplied blend in between. */
  add: 31,
} as const;

/** Floats per particle record. */
export const REC_FLOATS = 32;

/** Age used for "never lands". */
export const NEVER = 1e9;

/** Clear a record slot to a dead particle (spawn time far in the past, life 0). */
export function killRecord(buf: Float32Array, slot: number): void {
  const o = slot * REC_FLOATS;
  buf.fill(0, o, o + REC_FLOATS);
  buf[o + REC.t0] = -NEVER;
}

/** An upright sprite's `rot`: this, or this + 1 for its mirror image (it does not turn). */
export const UPRIGHT = 100;
/** Drawn quad of a smoke sprite per unit of a recipe's size: the pictures fill their cells to the edge (assets-src/fx/bake), so little of a quad is drawn for nothing. */
export const SMOKE_FILL = 0.66;

/** Smoke `heat`: the brightness (0 .. 9.9) and, in tens, how long it glows (tenths of a second). */
export const packHeat = (heat: number, s: number): number => Math.min(9.9, Math.max(0, heat)) + 10 * Math.max(1, Math.round(s * 10));
