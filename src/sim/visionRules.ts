import type { Rules } from '../data/types';

/**
 * 5.1 vision tables (rules.json block `vision`; vision.ts, visionSettlements.ts). Read through
 * `visionRules`, which validates the block once per rules object and falls back to the defaults
 * below when the block is absent (old saves / lab rule sets).
 */
export interface VisionHeightRules {
  /** Look distance (m) for heightAdvantageAt when the caller gives none. */
  readonly default_look_m: number;
  /** Sample rings as fractions of the look distance (8 bearings each). */
  readonly ring_fracs: readonly number[];
  readonly bearings: number;
  /** |advantage| below this many metres: no change. */
  readonly dead_band_m: number;
  /** Vision gained per 10 m of advantage above the dead band, lost per 10 m below it. */
  readonly gain_up_per_10m: number;
  readonly gain_down_per_10m: number;
  readonly max_mul: number;
  readonly min_mul: number;
  /** A unit's cached factor is recomputed once it has moved this far (or changed type). */
  readonly recompute_move_m: number;
}

export interface VisionArtilleryRules {
  /** Unit ids whose crews observe with optics from a height and spot for every battery of the faction. */
  readonly units: readonly string[];
  /** Advantage (m, over the optics ring) from which the optics count (below it: none, whatever the curve says). */
  readonly min_advantage_m: number;
  /** Observation base (m) of the optics, scaled by the artillery height factor (optics_curve). */
  readonly optics_m: Readonly<Record<string, number>>;
  /**
   * Graded optics: [advantage m, factor of optics_m] points, ascending, linear between them; no optics
   * below the first point (or below min_advantage_m), the last factor beyond the last point.
   */
  readonly optics_curve: readonly (readonly [number, number])[];
}

export interface VisionSettlementRules {
  /** Standing vision radius (m) of a held settlement by kind. The capital uses capital_defence.observation.radius_m. */
  readonly village_m: number;
  readonly town_m: number;
  readonly city_m: number;
  /** Capital watch radius (m). capital_defence.observation (the 3.0 perimeter's ring), when enabled, may only extend it. */
  readonly capital_m: number;
  /** A unit is in dense forest interior (hidden from settlement watch until it fires) when the ground this far out on 4 bearings is forest too. */
  readonly forest_interior_probe_m: number;
}

export interface VisionRules {
  readonly height: VisionHeightRules;
  readonly artillery: VisionArtilleryRules;
  readonly settlement: VisionSettlementRules;
}

export const VISION_DEFAULTS: VisionRules = {
  height: {
    default_look_m: 140, ring_fracs: [0.5, 1], bearings: 8, dead_band_m: 2,
    gain_up_per_10m: 0.3, gain_down_per_10m: 0.3, max_mul: 2.3, min_mul: 0.6, recompute_move_m: 8,
  },
  artillery: {
    units: ['howitzer', 'mortar'], min_advantage_m: 3, optics_m: { howitzer: 230, mortar: 170 },
    optics_curve: [[3, 0.75], [6, 1.24], [35, 2.4]],
  },
  settlement: { village_m: 120, town_m: 220, city_m: 320, capital_m: 900, forest_interior_probe_m: 24 },
};

const cache = new WeakMap<Rules, VisionRules>();

function need(ok: boolean, what: string): void {
  if (!ok) throw new Error(`rules.json vision: ${what}`);
}

function validate(v: VisionRules): VisionRules {
  const h = v.height;
  need(h.default_look_m > 0 && h.bearings >= 4 && h.ring_fracs.length > 0 && h.ring_fracs.every((f) => f > 0), 'height rings / bearings / look must be positive');
  need(h.min_mul > 0 && h.min_mul <= 1 && h.max_mul >= 1, 'height.min_mul in (0,1], max_mul >= 1');
  need(h.dead_band_m >= 0 && h.gain_up_per_10m >= 0 && h.gain_down_per_10m >= 0 && h.recompute_move_m > 0, 'height gains / dead band / recompute must be >= 0');
  const a = v.artillery;
  need(a.min_advantage_m >= 0 && a.optics_curve.length > 0, 'artillery.min_advantage_m >= 0 and a non-empty optics_curve');
  need(a.optics_curve.every(([adv, k], i) => k > 0 && (i === 0 || adv > a.optics_curve[i - 1][0])), 'artillery.optics_curve: factors > 0, advantages ascending');
  for (const id of a.units) need((a.optics_m[id] ?? 0) > 0, `artillery.optics_m missing for "${id}"`);
  const s = v.settlement;
  need(s.village_m >= 0 && s.town_m >= 0 && s.city_m >= 0 && s.capital_m >= 0 && s.forest_interior_probe_m > 0, 'settlement radii must be >= 0');
  return v;
}

/** The match's vision tables (validated once per rules object). */
export function visionRules(rules: Rules): VisionRules {
  let v = cache.get(rules);
  if (!v) {
    const raw = (rules as Rules & { readonly vision?: Partial<VisionRules> }).vision;
    // Per sub-block merge: a rule set written before a field existed (old saves, lab sets) keeps the default for it.
    const D = VISION_DEFAULTS;
    v = validate(raw ? { height: { ...D.height, ...raw.height }, artillery: { ...D.artillery, ...raw.artillery }, settlement: { ...D.settlement, ...raw.settlement } } : D);
    cache.set(rules, v);
  }
  return v;
}
