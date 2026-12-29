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
  // (nothing for a gun whose price is there: it may wait for its time)
  const gun = f.railFund.want ? world.data.units.get(f.railFund.want) : undefined;
  const rail = { p: gun && f.railFund.p < gun.costP ? left.p * RAIL_SHARE : 0, m: gun && f.railFund.m < gun.costM ? left.m * RAIL_SHARE : 0 };
  if (who === 'rail') return rail;
  left.p -= rail.p;
  left.m -= rail.m;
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

/** A sum of P and M: a price, or what has been set aside for one. */
export interface Money { p: number; m: number }
export const priceOf = (def: { readonly costP: number; readonly costM: number }): Money => ({ p: def.costP, m: def.costM });

/*
 * SAVING UP, the same for all who do it: aircraft (airPlan.ts), ships (naval/fleetPlan.ts), the next railway gun (production.ts), buildings (econai.ts) and
 * research (upgrades.ts). A second's `saveUp`, `payFrom` when the fund `covers` the price, `giveBack` when nothing is wanted any more. What differs
 * between them is what they want and how much they may set aside (`setAside`). (What is saved for a unit, `Faction.saving`, stays in the stock and is only marked.)
 */

/** Sets aside for `price`: at most `put` now, what is free in the stock, and what is still missing. */
export function saveUp(f: Faction, fund: Money, price: Money, put: Money): void {
  const p = Math.min(put.p, freeP(f), Math.max(0, price.p - fund.p));
  const m = Math.min(put.m, freeM(f), Math.max(0, price.m - fund.m));
  f.p -= p; f.m -= m;
  fund.p += p; fund.m += m;
}

/** Is the price there? */
export const covers = (fund: Money, price: Money): boolean => fund.p + 1e-6 >= price.p && fund.m + 1e-6 >= price.m;

/** Pays `price` out of the fund, if it is there. */
export function payFrom(f: Faction, fund: Money, price: Money): boolean {
  if (!covers(fund, price)) return false;
  fund.p = Math.max(0, fund.p - price.p); fund.m = Math.max(0, fund.m - price.m);
  f.spentTotalP += price.p; f.spentTotalM += price.m;
  return true;
}

/** Fund and stock pay together: the whole fund goes into the stock, whatever its cap, for the purchase `buys`, and comes out again if nothing was bought. */
export function payWithStock(f: Faction, fund: Money, buys: () => boolean): boolean {
  const { p, m } = fund;
  f.p += p; f.m += m;
  const done = buys();
  if (done) fund.p = fund.m = 0;
  else { f.p -= p; f.m -= m; }
  return done;
}

/** What was set aside goes back to the stock, as much as the stock has room for. The rest stays set aside (over the cap it would be lost). */
export function giveBack(f: Faction, fund: Money, rules: Rules): void {
  const p = Math.min(fund.p, Math.max(0, rules.economy.cap_p - f.p));
  const m = Math.min(fund.m, Math.max(0, rules.economy.cap_m - f.m));
  f.p += p; f.m += m;
  fund.p -= p; fund.m -= m;
}
