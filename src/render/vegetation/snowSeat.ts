/**
 * Winter seating (5.0 vegetation, stage 7): how deep the ground's snow lies under each plant,
 * sampled once at placement from the ground's accessor (terrainView.snowAt, ground/groundSnow.ts)
 * and stored as a small level in the plant's existing level-scale channel (aTree.w = scale + 8 ×
 * level: no bytes added). The winter mesh shader reads it back for the drift skirt's size and
 * opacity and the snow line on the lowest trunk. Level 0 leaves the channel as it was, so summer
 * data and programs are untouched.
 */

export type SnowAt = (x: number, z: number) => number;

/** Snow levels above bare (0 = no skirt, SNOW_LEVELS = the full stage-6 skirt). */
export const SNOW_LEVELS = 7;
/** Step of a level in the packed channel (larger than any level scale). */
const STEP = 8;

/** Level (0..SNOW_LEVELS) of a ground snow amount (0..1). */
export function snowLevel(amount: number): number {
  if (!(amount > 0)) return 0;
  return Math.min(SNOW_LEVELS, Math.round(amount * SNOW_LEVELS));
}

/** Level under a plant at (x, z); without a field every plant keeps the full skirt (stage 6). */
export function seatLevelAt(snowAt: SnowAt | null, x: number, z: number): number {
  return snowAt ? snowLevel(snowAt(x, z)) : SNOW_LEVELS;
}

/** The level-scale channel with a snow level folded in. */
export function packSeat(scale: number, level: number): number {
  return scale + STEP * level;
}

export function unpackSeat(w: number): { scale: number; level: number } {
  const level = Math.floor(w / STEP);
  return { scale: w - STEP * level, level };
}

/** GLSL twin of unpackSeat (winter programs only). */
export const SEAT_GLSL = /* glsl */ `
float vegSeatLevel(float w) { return floor(w / ${STEP.toFixed(1)}); }
float vegSeatScale(float w) { return w - ${STEP.toFixed(1)} * vegSeatLevel(w); }
float vegSeatSnow(float w) { return vegSeatLevel(w) / ${SNOW_LEVELS.toFixed(1)}; }
`;
