/**
 * Building levels per render quality tier (5.0 Phase 5): the pixels-per-metre thresholds between
 * modules / detailed shell / simple shell and the most buildings drawn from modules. Medium draws
 * fewer, later; low draws shells only.
 */

export interface BuildingTier {
  readonly ppm: readonly [number, number];
  readonly cap: number;
}

const TIERS: readonly BuildingTier[] = [
  { ppm: [6.0, 2.2], cap: 160 },
  { ppm: [9.0, 3.0], cap: 70 },
  { ppm: [Infinity, 3.5], cap: 0 },
];

/** Tier settings for a quality level (0 high, 1 medium, 2 low). */
export function buildingTier(level: number): BuildingTier {
  return TIERS[Math.max(0, Math.min(TIERS.length - 1, Math.floor(level)))];
}

/**
 * `tier` with its module-to-shell threshold replaced (pixels per metre; null: unchanged). For the
 * hand-over A/B: a higher value hands buildings to the level-1 shell nearer the camera. A tier
 * without modules (low) is returned as it is. Throws when the value would not keep the levels
 * ordered above the shell threshold.
 */
export function withLevel0Ppm(tier: BuildingTier, ppm: number | null): BuildingTier {
  if (ppm === null || !Number.isFinite(tier.ppm[0])) return tier;
  if (!Number.isFinite(ppm) || ppm <= tier.ppm[1]) throw new Error(`level-0 threshold ${ppm} must be finite and above ${tier.ppm[1]} px/m`);
  return { ppm: [ppm, tier.ppm[1]], cap: tier.cap };
}
