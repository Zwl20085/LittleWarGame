/**
 * 5.0 Phase 1a "overview diet": the level-of-detail and shadow cuts that buy back frame budget
 * before new visuals are added, with their tuning in one place. Every cut is gated on pixels per
 * metre (ppm, `renderer.pixelsPerMetre()`) like the rest of the renderer's LOD, and can be turned
 * off at runtime with `?diet=off` (the "before" for same-sitting A/B measurements).
 */

/** `?diet=off` disables every Phase 1a cut (the 4.x / Phase 0 behaviour). */
export function dietFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('diet') !== 'off';
}

export const DIET = {
  /** Below this ppm trees are 3-5 px: the far vegetation (one low-poly canopy per tree) is drawn. */
  vegFarBelowPpm: 1,
  /** Side (m) of the near vegetation tiles (fine enough for the camera and shadow frusta to cull). */
  vegNearTile: 400,
  /** Side (m) of the far vegetation tiles (coarse: few draw calls over the whole table). */
  vegFarTile: 800,
  /** Side (m) of the town-prop tiles (props only show close in, so they are culled finely). */
  propTile: 300,
  /** Below this ppm rails (8 cm) and sleepers (26 cm) are well under a pixel: not drawn. */
  railDetailBelowPpm: 1,
  /** Side (m) of the rail / sleeper tiles. */
  railTile: 800,
} as const;

/** Which vegetation set is drawn: the far low-poly set or the full trees in near tiles. */
export type VegLevel = 'far' | 'near';

export function vegLevel(ppm: number): VegLevel {
  return ppm < DIET.vegFarBelowPpm ? 'far' : 'near';
}

/** World size (m) of one shadow-map texel for a box of half-extent `half` m on a `mapSize` map. */
export function shadowTexel(half: number, mapSize: number): number {
  return (2 * half) / Math.max(1, mapSize);
}

/**
 * Cap a perspective shadow box at the orthographic camera's square box (`cap` = 300 / zoom
 * half-extent): the box keeps its centre on the footprint, only its half-extents shrink.
 */
export function capHalfExtents(hx: number, hy: number, cap: number): { hx: number; hy: number } {
  return { hx: Math.min(hx, cap), hy: Math.min(hy, cap) };
}

/** Steps per octave of the quantised shadow half-extent (<= 1/16 = 6.25 % larger box). */
const EXTENT_STEPS = 16;

/**
 * Round a shadow half-extent up to a coarse step (1/16 of its power of two), so the texel size
 * stays fixed while the view pans over uneven ground and texel snapping can hold.
 */
export function quantizeExtent(h: number): number {
  if (!(h > 0)) return h;
  const step = 2 ** Math.floor(Math.log2(h)) / EXTENT_STEPS;
  return Math.ceil(h / step - 1e-9) * step;
}

/**
 * Snap a light-space coordinate to whole shadow texels, so the shadow map samples the world at
 * the same points while the camera pans (no shimmer of shadow edges).
 */
export function snapToTexel(v: number, texel: number): number {
  return texel > 0 ? Math.round(v / texel) * texel : v;
}

/** Tile key of a point for square tiles of side `tile` metres. */
export function tileOf(x: number, z: number, tile: number): string {
  return `${Math.floor(x / tile)},${Math.floor(z / tile)}`;
}
