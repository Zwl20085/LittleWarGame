import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { scaleRules } from '../src/sim/scale';

/** 5.1 roster cut and unit count (roster & numbers engineer). */
const data = loadGameData();
const RETIRED = ['recon', 'motor_inf'];
const KEPT = ['infantry', 'mg', 'engineer', 'at_gun', 'mortar', 'howitzer', 'light_tank', 'medium_tank', 'heavy_tank', 'supply_truck'];

describe('5.1 roster', () => {
  it('retired types stay defined (old code paths) but are never producible', () => {
    for (const id of RETIRED) expect(data.units.get(id)?.producible).toBe(false);
    for (const id of KEPT) expect(data.units.get(id)?.producible).toBe(true);
  });

  it('no production mix, cap, doctrine or starting force asks for a retired type', () => {
    const pd = data.rules.proposed_defaults;
    for (const id of RETIRED) {
      expect(pd.production_unit_weights[id] ?? 0).toBe(0);
      expect(pd.production_unit_caps[id] ?? 0).toBe(0);
      expect(data.rules.economy.initial_units[id] ?? 0).toBe(0);
      for (const p of Object.values(data.rules.doctrines!.profiles)) {
        expect(p.production[id]).toBeUndefined();
        expect(p.caps[id]).toBeUndefined();
      }
    }
  });

  it('three tank classes remain in the production mix', () => {
    const w = data.rules.proposed_defaults.production_unit_weights;
    for (const id of ['light_tank', 'medium_tank', 'heavy_tank']) expect(w[id]).toBeGreaterThan(0);
  });
});

describe('5.1 unit count', () => {
  it('the default army scale is 36 (60 % of 4.0/5.0) and scales population and income together', () => {
    const k = data.rules.proposed_defaults.army_scale ?? 1;
    expect(k).toBe(36);
    const at60 = scaleRules(data.rules, 60);
    const atK = scaleRules(data.rules, k);
    const ratio = k / 60;
    expect(atK.economy.population_cap / at60.economy.population_cap).toBeCloseTo(ratio, 6);
    expect(atK.economy.base_income_m_per_min / at60.economy.base_income_m_per_min).toBeCloseTo(ratio, 6);
    expect(atK.economy.allocated_income_per_min / at60.economy.allocated_income_per_min).toBeCloseTo(ratio, 6);
  });
});

describe('5.1 large-scale overrides moved to rules.json', () => {
  it('rules.json large_scale holds the former scale.ts constants, and scaleRules applies them above 10', () => {
    const ls = data.rules.proposed_defaults.large_scale!;
    expect(ls).toEqual({
      comment: expect.any(String), above: 10, income_factor: 0.34, stock_factor: 0.5, truck_count_exponent: 0.45, off_road_tracked: 0.78,
      territory: {
        income_p_per_min: { village: 1.6, town: 4.8, city: 8.5, point: 2.4 },
        income_m_per_min: { village: 0.65, town: 6.4, city: 15.5, point: 1.9 },
        capital_pop_share: 0.22, pop_cap_max_multiplier: 1.6,
        pop_per_place: { village: 0.2, town: 0.85, city: 1.8, point: 0.4 },
      },
    });
    const r = scaleRules(data.rules, 36);
    expect(r.proposed_defaults.army_scale_income_factor).toBe(0.34);
    expect(r.proposed_defaults.army_scale_stock_factor).toBe(0.5);
    expect(r.territory!.pop_per_place).toEqual({ village: 0.2, town: 0.85, city: 1.8, point: 0.4 });
    expect(r.territory!.capital_pop_share).toBe(0.22);
    expect(r.transport!.off_road.tracked).toBe(0.78);
    expect([r.economy.initial_units.mortar, r.economy.initial_units.howitzer]).toEqual([4, 1]); // 6.0: the opening battery (OPENING_GUNS_AB, off)
    expect(r.economy.initial_units.supply_truck).toBe(Math.round(10 * Math.pow(3.6, 0.45)));
    // At or below 10 the plain rules apply.
    const r10 = scaleRules(data.rules, 10);
    expect(r10.proposed_defaults.army_scale_income_factor).toBe(data.rules.proposed_defaults.army_scale_income_factor);
    expect(r10.territory!.pop_per_place).toEqual(data.rules.territory!.pop_per_place);
  });
});

describe('5.1 soak: artillery share', () => {
  it('howitzer cap is ~4 % of a ~320-unit army at scale 36 (doctrines x1.5), mortars more common than 5.0', () => {
    const r = scaleRules(data.rules, 36);
    expect(r.proposed_defaults.production_unit_caps.howitzer).toBe(14);
    for (const id of ['attrition', 'maneuver'] as const) expect(data.rules.doctrines!.profiles[id].caps.howitzer).toBe(1.5);
    expect(data.rules.proposed_defaults.production_unit_weights.mortar).toBe(8);
  });
});
