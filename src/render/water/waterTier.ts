/**
 * What the water draws on each render quality tier (0 high, 1 medium, 2 low; water stage 2), and
 * when the screen-space features run. They need the post chain's scene copy and are pointless
 * below SCREEN_PPM pixels per metre (the overview), where they would only cost the copy.
 */
export type ScreenFeatures = 'full' | 'refract' | 'off';

export interface WaterTier {
  /** Ripple detail (1: two ripple scales; below 0.75 one). */
  readonly detail: number;
  /** full: refraction, soft depth edges and screen-space reflections; refract: without reflections. */
  readonly screen: ScreenFeatures;
  /** Share of the reed clumps drawn. */
  readonly reeds: number;
}

export const SCREEN_PPM = 2.5;

export function waterTier(level: number): WaterTier {
  // High tier: refraction and soft edges; the reflection march (`full`) cost about 0.2 ms at
  // river-close and is left off until the budget allows it.
  if (level <= 0) return { detail: 1, screen: 'refract', reeds: 1 };
  if (level === 1) return { detail: 0.7, screen: 'refract', reeds: 0.5 };
  return { detail: 0.5, screen: 'off', reeds: 0 };
}

/** Shader screen mode for this frame: 0 off (stage-1 path), 1 refraction + soft edges, 2 also reflections. */
export function screenMode(f: ScreenFeatures, ppm: number, canCopy: boolean, mapMode: boolean): number {
  if (f === 'off' || !canCopy || mapMode || ppm < SCREEN_PPM) return 0;
  return f === 'full' ? 2 : 1;
}
