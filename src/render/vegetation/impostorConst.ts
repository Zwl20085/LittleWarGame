/**
 * Impostor atlas layout constants. No imports on purpose: impostor.ts, vegMaterial.ts and crownAtlas.ts
 * all read these, and a leaf module keeps them out of an import cycle (bundle evaluation order).
 */
export const IMPOSTOR = { frames: 8, framePx: 128, elevation: (50 * Math.PI) / 180 } as const;
