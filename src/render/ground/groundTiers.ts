import type { CoverTier } from './cover/groundCover';
import { SCAR_HIGH, SCAR_LOW, SCAR_MEDIUM, type ScarConfig } from './scarMap';

/** What the 5.0 ground keeps per render quality tier (0 high, 1 medium, 2 low). */
export interface GroundTier {
  /** Scar map sizes (allocated once, for the tier the match starts on). */
  readonly scar: ScarConfig;
  /** Layer stacks are loaded at this fraction of their 1024 px size. */
  readonly textureScale: number;
  /** Fine scar level drawn (it can be switched off at runtime when auto mode steps down). */
  readonly fine: boolean;
  /** Infantry trampling recorded. */
  readonly trample: boolean;
  /** Ground cover: hedgerows, grass tuft density, crater clods kept. */
  readonly cover: CoverTier;
}

export const GROUND_TIERS: readonly GroundTier[] = [
  { scar: SCAR_HIGH, textureScale: 1, fine: true, trample: true, cover: { hedges: true, tufts: 1, clods: 12000 } },
  { scar: SCAR_MEDIUM, textureScale: 0.5, fine: true, trample: true, cover: { hedges: true, tufts: 0.5, clods: 6000 } },
  { scar: SCAR_LOW, textureScale: 0.5, fine: false, trample: false, cover: { hedges: false, tufts: 0, clods: 0 } },
];

export function groundTier(level: number): GroundTier {
  return GROUND_TIERS[Math.min(GROUND_TIERS.length - 1, Math.max(0, Math.round(level)))];
}
