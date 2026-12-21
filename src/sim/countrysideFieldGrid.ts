import type { V2 } from './vec';

/**
 * 5.1 mirror of the ground's field patchwork geometry (render/ground/groundShaderLib.ts
 * GLSL_FIELD_CELL with planLayout.ts PLAN angles), so farm lanes can run along the painted field
 * boundaries: farm blocks of ~260 m (warped) with one quantised orientation each, fields in rows
 * 48 m deep along the block's axis. Only the block angle and the row lines are mirrored (the
 * row lines are continuous across a block; the field ends within a row are not). float32 maths
 * via Math.fround as on the GPU; a rare hash rounding difference only shifts a lane, it never
 * touches the sim. If the GLSL changes, change this too (tests/countryside.test.ts pins values).
 */

const BLOCK = 260;
export const FIELD_ROW_M = 48;
/** planLayout.ts PLAN.angleSpan / angleSteps. */
const SPAN = 0.8;
const STEPS = 15;

const f32 = Math.fround;
const fract = (v: number): number => f32(v - Math.floor(v));

/** glslNoise.ts hash12, in float32. */
export function hash12(x: number, y: number): number {
  let px = fract(f32(x * f32(0.1031)));
  let py = fract(f32(y * f32(0.1031)));
  let pz = fract(f32(x * f32(0.1031)));
  const d = f32(f32(px * f32(py + 33.33)) + f32(py * f32(pz + 33.33)) + f32(pz * f32(px + 33.33)));
  px = f32(px + d);
  py = f32(py + d);
  pz = f32(pz + d);
  return fract(f32(f32(px + py) * pz));
}

/** Orientation (rad) of the farm block holding (x, z): rows run along (cos a, sin a). */
export function fieldBlockAngle(x: number, z: number): number {
  const wx = x + Math.sin(z / 230) * 9;
  const wz = z + Math.sin(x / 260) * 9;
  const bx = Math.floor(wx / BLOCK);
  const bz = Math.floor(wz / BLOCK);
  const a = (hash12(bx + 17, bz + 17) - 0.5) * 1.6;
  const q = Math.floor(((Math.min(SPAN, Math.max(-SPAN, a)) + SPAN) / (2 * SPAN)) * STEPS + 0.5);
  return (q / STEPS) * 2 * SPAN - SPAN;
}

/** Signed metres from p to the nearest row line of its block, measured across the rows. */
export function toRowLine(p: V2, angle: number): number {
  const py = -Math.sin(angle) * p.x + Math.cos(angle) * p.z;
  return Math.round(py / FIELD_ROW_M) * FIELD_ROW_M - py;
}
