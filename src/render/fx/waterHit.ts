/**
 * Is a hit at (x, z) on open water? (5.0 water stage 1.) The water must cover the drawn ground
 * there by more than `minDepth` (eased dry banks and bridge decks carry a water surface in the sim
 * grid but are not water), and a burst must be at most `above` m over the surface.
 * Returns the water surface height, or NaN when the hit is not on water.
 */
export interface WaterHitGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  readonly waterSurface: ArrayLike<number>;
}

export const WATER_HIT = { minDepth: 0.15, above: 1.5 } as const;

export function waterHitAt(t: WaterHitGrid, groundAt: (x: number, z: number) => number, x: number, z: number, y = Number.NaN): number {
  const i = Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
  const j = Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell)));
  const surf = t.waterSurface[j * t.nx + i];
  if (Number.isNaN(surf)) return NaN;
  if (groundAt(x, z) > surf - WATER_HIT.minDepth) return NaN;
  if (!Number.isNaN(y) && y > surf + WATER_HIT.above) return NaN;
  return surf;
}
