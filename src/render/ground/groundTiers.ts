import * as THREE from 'three';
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
  /**
   * 6.0: zoom band (px/m) over which the layers' fine texture detail fades in (groundShaderLib.ts
   * sampleLayer). 5.0 had 9-14 everywhere: grass was a flat tint at the zoom battles are watched at.
   */
  readonly fineFadePpm: readonly [number, number];
}

/** The ground programs' `uFineFade` (one shared uniform; setGroundFineFade writes the tier's band). */
export const GROUND_FINE_FADE: { value: THREE.Vector2 } = { value: new THREE.Vector2(4, 8) };

export const GROUND_TIERS: readonly GroundTier[] = [
  { scar: SCAR_HIGH, textureScale: 1, fine: true, trample: true, cover: { hedges: true, tufts: 1, clods: 12000 }, fineFadePpm: [4, 8] },
  { scar: SCAR_MEDIUM, textureScale: 0.5, fine: true, trample: true, cover: { hedges: true, tufts: 0.5, clods: 6000 }, fineFadePpm: [4, 8] },
  { scar: SCAR_LOW, textureScale: 0.5, fine: false, trample: false, cover: { hedges: false, tufts: 0.25, clods: 1500 }, fineFadePpm: [6, 10] },
];

export function groundTier(level: number): GroundTier {
  return GROUND_TIERS[Math.min(GROUND_TIERS.length - 1, Math.max(0, Math.round(level)))];
}

/** Point the ground's fine-detail fade at a quality tier's band. */
export function setGroundFineFade(level: number): void {
  const [lo, hi] = groundTier(level).fineFadePpm;
  GROUND_FINE_FADE.value.set(lo, hi);
}
