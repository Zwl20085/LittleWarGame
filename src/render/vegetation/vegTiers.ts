/**
 * What the vegetation keeps per render quality tier (0 high, 1 medium, 2 low; as groundTiers.ts).
 * Medium and low drop the forest-floor detail (understory, ferns, edge shrubs, fallen wood) and the
 * full level 0 (level 1 is drawn instead); low also drops the hedgerows, as the 4.x low tier did.
 */
export interface VegTier {
  readonly understory: boolean;
  readonly ferns: boolean;
  readonly edgeShrubs: boolean;
  readonly debris: boolean;
  readonly level0: boolean;
  readonly hedges: boolean;
  /** Boulders on slopes and crests (the 4.x scatter rocks showed on the high tier only). */
  readonly rocks: boolean;
}

const TIERS: readonly VegTier[] = [
  { understory: true, ferns: true, edgeShrubs: true, debris: true, level0: true, hedges: true, rocks: true },
  { understory: false, ferns: false, edgeShrubs: false, debris: false, level0: false, hedges: true, rocks: false },
  { understory: false, ferns: false, edgeShrubs: false, debris: false, level0: false, hedges: false, rocks: false },
];

export function vegTier(level: number): VegTier {
  return TIERS[Math.min(TIERS.length - 1, Math.max(0, Math.round(level)))];
}
