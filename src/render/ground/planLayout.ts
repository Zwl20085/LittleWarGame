/**
 * Layout of the static ground plan (planBake.ts): one RGBA8 texel per `texel` metres, baked
 * once at load from the terrain attributes, read by the ground shader instead of evaluating the
 * field patchwork and the ground-type masks per pixel.
 *
 *   R  layer pair: the two strongest static layers (types; BASE_ID = grass or the field's crop),
 *      low id in the low nibble. Read with texelFetch (nearest).
 *   G  field info: colour index (3 bits), rows across (1 bit), quantised block angle (4 bits).
 *      Read with texelFetch.
 *   B  hedge distance: signed metres to the hedge edge (negative inside), PLAN.distRange wide.
 *      Read bilinear: a distance field, so the edge stays sub-texel after the noise offset.
 *   A  pair balance: strength(low id) - strength(high id) in [-1, 1], linear ramps. Read bilinear;
 *      the edge between the two layers is where it crosses zero.
 *
 * The GLSL side mirrors these encodings (groundShaderLib.ts, planBake.ts).
 */

export const PLAN = {
  /** Preferred texel (m): 1.4 m keeps hedge and verge edges sub-metre after the noise offset. */
  texel: 1.4,
  /** Largest side (texels): 2600² x 4 B = 25.8 MB. Bigger maps get coarser texels. */
  maxSize: 2600,
  /** Signed distance range (m) of the B channel: -distRange/2 .. +distRange/2. */
  distRange: 12,
  /** Block angles span this (rad) either side of 0 (fieldAt: (hash - 0.5) * 1.6). */
  angleSpan: 0.8,
  angleSteps: 16,
} as const;

/** Layer id standing for "base ground": grass, or the field's crop where it is farmland. */
export const BASE_ID = 15;

export interface PlanSize {
  readonly w: number;
  readonly h: number;
  readonly texel: number;
}

export function planSize(mapW: number, mapD: number): PlanSize {
  const texel = Math.max(PLAN.texel, Math.max(mapW, mapD) / PLAN.maxSize);
  return { w: Math.min(PLAN.maxSize, Math.ceil(mapW / texel)), h: Math.min(PLAN.maxSize, Math.ceil(mapD / texel)), texel };
}

export function encodePair(low: number, high: number): number {
  return (low & 15) | ((high & 15) << 4);
}

export function decodePair(v: number): [number, number] {
  return [v & 15, (v >> 4) & 15];
}

export function encodeFieldInfo(ci: number, across: boolean, q: number): number {
  return (ci & 7) | (across ? 8 : 0) | ((q & 15) << 4);
}

export function decodeFieldInfo(v: number): { ci: number; across: boolean; q: number } {
  return { ci: v & 7, across: (v & 8) !== 0, q: (v >> 4) & 15 };
}

/** Quantise a block angle to the plan's steps; returns the step and the angle it stands for. */
export function quantizeAngle(a: number): { q: number; angle: number } {
  const s = PLAN.angleSteps - 1;
  const q = Math.round(((Math.min(PLAN.angleSpan, Math.max(-PLAN.angleSpan, a)) + PLAN.angleSpan) / (2 * PLAN.angleSpan)) * s);
  return { q, angle: (q / s) * 2 * PLAN.angleSpan - PLAN.angleSpan };
}

/** Signed metres to a byte (0.5 = 0). */
export function encodeDist(d: number): number {
  return Math.round(Math.min(1, Math.max(0, 0.5 + d / PLAN.distRange)) * 255);
}

export function decodeDist(b: number): number {
  return (b / 255 - 0.5) * PLAN.distRange;
}

/** GLSL constants and decoders matching this layout. */
export const GLSL_PLAN = /* glsl */ `
const float PLAN_DIST = ${PLAN.distRange.toFixed(1)};
const float PLAN_ANGLE_SPAN = ${PLAN.angleSpan.toFixed(3)};
const float PLAN_ANGLE_STEPS = ${(PLAN.angleSteps - 1).toFixed(1)};
const int PLAN_BASE = ${BASE_ID};
float planAngle(float q) { return q / PLAN_ANGLE_STEPS * 2.0 * PLAN_ANGLE_SPAN - PLAN_ANGLE_SPAN; }
float planQuant(float a) { return floor((clamp(a, -PLAN_ANGLE_SPAN, PLAN_ANGLE_SPAN) + PLAN_ANGLE_SPAN) / (2.0 * PLAN_ANGLE_SPAN) * PLAN_ANGLE_STEPS + 0.5); }
`;
