import type { GameData, Rules } from '../data/types';

/**
 * Army scale (user decision 2026-10-02: "at least 10× units"). Multiplies every
 * quantity that bounds force size — population, income, stock, production slots,
 * caps, initial forces and campaign resolve — so per-unit balance (costs, damage,
 * build times) stays exactly as in BALANCE_SPEC while armies are k times larger.
 */
export function scaleRules(rules: Rules, k: number): Rules {
  if (k === 1) {
    return rules.proposed_defaults.army_scale === 1
      ? rules
      : { ...rules, proposed_defaults: { ...rules.proposed_defaults, army_scale: 1 } };
  }
  const e = rules.economy;
  // 5.1: the large-army overrides live in rules.json proposed_defaults.large_scale (were constants here).
  const ls = rules.proposed_defaults.large_scale;
  const big = ls !== undefined && k > ls.above;
  const ref = ls?.above ?? 10;
  const incomeFactor = big ? ls.income_factor : (rules.proposed_defaults.army_scale_income_factor ?? 1);
  const stockFactor = big ? ls.stock_factor : (rules.proposed_defaults.army_scale_stock_factor ?? 1);
  const ks = k * stockFactor;
  const kr = k * (rules.proposed_defaults.army_scale_resolve_factor ?? 1);
  const ki = k * incomeFactor;
  const truckCountMul = big ? ref * Math.pow(k / ref, ls.truck_count_exponent) : k;
  const truckCapMul = big ? k / truckCountMul : 1;
  const mulRec = (r: Record<string, number>): Record<string, number> =>
    Object.fromEntries(
      Object.entries(r).map(([key, v]) => [key, Math.round(v * (key === 'supply_truck' ? truckCountMul : k))]),
    );
  return {
    ...rules,
    proposed_defaults: {
      ...rules.proposed_defaults,
      army_scale: k,
      army_scale_income_factor: incomeFactor,
      army_scale_stock_factor: stockFactor,
      production_unit_caps: mulRec(rules.proposed_defaults.production_unit_caps),
    },
    territory:
      big && rules.territory ? { ...rules.territory, ...ls.territory } : rules.territory,
    transport:
      big && rules.transport
        ? {
            ...rules.transport,
            off_road: { ...rules.transport.off_road, tracked: ls.off_road_tracked },
          }
        : rules.transport,
    economy: {
      ...e,
      starting_p: e.starting_p * ks,
      starting_m: e.starting_m * ks,
      cap_p: e.cap_p * ks,
      cap_m: e.cap_m * ks,
      population_cap: e.population_cap * k,
      // Income scales less than force size: armies are bounded by money, so losses matter.
      base_income_p_per_min: e.base_income_p_per_min * ki,
      base_income_m_per_min: e.base_income_m_per_min * ki,
      allocated_income_per_min: e.allocated_income_per_min * ki,
      logistics_base: e.logistics_base * k,
      logistics_per_allocation: e.logistics_per_allocation * k,
      facilities: mulRec(e.facilities),
      node_p_per_min: e.node_p_per_min * k,
      node_m_per_min: e.node_m_per_min * k,
      node_p_bonus_cap: e.node_p_bonus_cap * k,
      node_m_bonus_cap: e.node_m_bonus_cap * k,
      initial_units: mulRec(e.initial_units),
    },
    logistics:
      big && rules.logistics
        ? {
            ...rules.logistics,
            crowd_free: Math.round(rules.logistics.crowd_free * Math.sqrt(k / ref)),
            truck_capacity: Math.round((rules.logistics.truck_capacity ?? 25) * truckCapMul),
            truck_unload_per_second: +((rules.logistics.truck_unload_per_second ?? 4) * truckCapMul).toFixed(2),
          }
        : rules.logistics,
    victory: {
      ...rules.victory,
      initial_resolve: rules.victory.initial_resolve * kr,
      majority_control_enemy_bleed_per_second: rules.victory.majority_control_enemy_bleed_per_second * kr,
    },
  };
}

export function scaledData(data: GameData, k: number): GameData {
  return { ...data, rules: scaleRules(data.rules, k) };
}

/** The data a match of `config` is played with: at its army scale (without one: the rules' own; in tests 10). */
export function matchData(base: GameData, config: { readonly armyScale?: number }): GameData {
  const isTest = !!(globalThis as { process?: { env?: Record<string, string> } }).process?.env?.VITEST;
  return scaledData(base, config.armyScale ?? (isTest ? 10 : (base.rules.proposed_defaults.army_scale ?? 1)));
}
