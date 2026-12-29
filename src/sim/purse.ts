import type { Rules } from '../data/types';
import type { Faction } from './types';
import { tradeIncome } from './naval/seaTrade';
import { supplySpendPerMin } from './supplyBudget';
import { steering } from './template';
import { SUPPLY_ECON } from './supplyTable';
import type { World } from './world';

/**
 * THE PURSE OF A SIDE (BALANCE_SPEC 2.4): what its automatic spenders may spend, and who sets how much of the income aside.
 * His own commands are no automatic: they spend what is there (economy.trySpend).
 */

/** P and M in stock that are not saved for a unit. Every automatic spender but the scheduler asks this, never `f.p` / `f.m`. */
export const freeP = (f: Faction): number => Math.max(0, f.p - (f.saving?.p ?? 0));
export const freeM = (f: Faction): number => Math.max(0, f.m - (f.saving?.m ?? 0));

/** The railway guns' share of what the unit that is saved for leaves of the income, while one is missing: a gun comes when its time has come, and the army is made up meanwhile. */
export const RAIL_SHARE = 0.2;
/** The fleet's share of what units and research leave of the income, while it saves for a ship. */
export const FLEET_SHARE = 0.3;
/** The aircraft's share of the income once supply is paid, while there is one to buy or to refit; times the template's `air`. */
export const AIR_SHARE = 0.12;
/** The sea keeps its ships: this part of what trade by sea brings goes to the next ship before anything but aircraft is saved for. */
export const TRADE_SHARE = 0.8;
/** At least this share of the income goes first to the next destroyer of a fleet that shelters in its home port (fleetPlan.ts): without trade it would not come up again. */
export const SHELTER_SHARE = 0.15;
/** While a ship waits that the player has ordered, this share of the income goes to it before anything automatic is saved for. */
export const HIS_SHIP_SHARE = 0.5;

const airShare = (world: World, f: Faction): number => AIR_SHARE * steering(world, f).air;

/** Who sets income aside, in the order of precedence; supply is bought as it goes and comes before them. */
type Saver = 'air' | 'unit' | 'rail' | 'research' | 'navy' | 'building';

/**
 * P and M that `who` may set aside this second. Each takes its share of what those before it LEAVE of the income (supply, aircraft, the unit
 * that is saved for, the next railway gun, research, the next ship, buildings), so all of them together never ask for more than there is and the cheap units always
 * have a part. `share`: of a building (econai.ts: it goes by the appetite) ; the fleet's is FLEET_SHARE, or HIS_SHIP_SHARE of the whole, before all others, for a ship the player has ordered.
 */
export function setAside(world: World, f: Faction, who: Saver, share = 0): { p: number; m: number } {
  const left = { p: Math.max(0, f.incomeP) / 60, m: Math.max(0, f.incomeM) / 60 };
  left.m -= Math.min(left.m * SUPPLY_ECON.paidShareOfIncome, supplySpendPerMin(f) / 60);
  if (f.navy?.orders.some((o) => !o.paid)) {
    if (who === 'navy') return { p: left.p * HIS_SHIP_SHARE, m: left.m * HIS_SHIP_SHARE };
    left.p *= 1 - HIS_SHIP_SHARE;
    left.m *= 1 - HIS_SHIP_SHARE;
  }
  // (a small part, but a sure one: at the end of the row nothing was left for it)
  const air = airShare(world, f);
  if (who === 'air') return { p: left.p * air, m: left.m * air };
  if (f.airFund.want) { left.p *= 1 - air; left.m *= 1 - air; }
  const trade = tradeIncome(f);
  // (nothing for a ship whose price is there, or while one the player has ordered takes the fleet's part)
  const n = f.navy;
  const ship = n?.want && !n.orders.some((o) => !o.paid) ? world.data.units.get(n.want) : undefined;
  const least = n?.shelter && n.want === 'destroyer' ? SHELTER_SHARE : 0;
  const sea = {
    p: ship && n!.fund.p < ship.costP ? Math.min(left.p, Math.max(left.p * least, (trade.p * TRADE_SHARE) / 60)) : 0,
    m: ship && n!.fund.m < ship.costM ? Math.min(left.m, Math.max(left.m * least, (trade.m * TRADE_SHARE) / 60)) : 0,
  };
  left.p -= sea.p;
  left.m -= sea.m;
  const s = f.saving;
  const def = s?.for ? world.data.units.get(s.for) : undefined;
  const k = world.data.rules.economy.saving_income_share;
  const unit = { p: def && s!.p < def.costP ? left.p * k : 0, m: def && s!.m < def.costM ? left.m * k : 0 };
  if (who === 'unit') return unit;
  left.p -= unit.p;
  left.m -= unit.m;
  const rail = f.railFund.want ? RAIL_SHARE : 0;
  if (who === 'rail') return { p: left.p * rail, m: left.m * rail };
  left.p *= 1 - rail;
  left.m *= 1 - rail;
  const r = world.data.rules.upgrades?.ai.fund_share ?? 0;
  if (who === 'research') return { p: left.p * r, m: left.m * r };
  const waits = f.upgrades.want && !f.upgrades.research ? 1 - r : 1;
  left.p *= waits;
  left.m *= waits;
  if (who === 'navy') return { p: sea.p + left.p * FLEET_SHARE, m: sea.m + left.m * FLEET_SHARE };
  // (the fleet takes its share only while there is a ship to be paid for)
  const rest = f.navy?.want ? 1 - FLEET_SHARE : 1;
  return { p: left.p * rest * share, m: left.m * rest * share };
}

/** Money that was set aside goes back to the stock, as much as the stock has room for. Returns what is left over: it stays set aside (over the cap it would be lost). */
export function backToStock(f: Faction, p: number, m: number, rules: Rules): { p: number; m: number } {
  const dp = Math.min(p, Math.max(0, rules.economy.cap_p - f.p));
  const dm = Math.min(m, Math.max(0, rules.economy.cap_m - f.m));
  f.p += dp;
  f.m += dm;
  return { p: p - dp, m: m - dm };
}
