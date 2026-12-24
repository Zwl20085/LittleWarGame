/**
 * 6.0 stage D (docs/SUPPLY_DESIGN.md 2.2, 5.8): what the stewards of the economy must know now that supply is BOUGHT.
 *
 * Every side pays `SUPPLY_ECON.mPerSp` M for each SP of intake above the free base (settlements.stockSecond). The
 * stewards that spend M (econai, econZoneAi, upgrades, the production scheduler) knew nothing of it: they spent the
 * treasury down to their own reserves and the shells were bought with what was left. This file keeps, per faction,
 * - the smoothed supply spend (M per second) and from it the RESERVE the stewards leave for the next `reserveS`
 *   seconds of shells (`supplyReserveM`), and
 * - whether supply is the BINDING constraint (`supplyBinds`): the army's ammunition is low AND the stocks are low,
 *   for `bindHoldS`. Then the investor builds what raises intake (a depot where there is none, else a factory: paid
 *   intake is capped at a share of the M income) and the scheduler orders no more of the heavy consumers.
 *
 * Read-only for everyone else; one writer (`supplyBudgetSecond`, from sim.step once a second, after stockSecond).
 * Off with SUPPLY_AB.economy or SUPPLY_AB.budget: reserve 0, never binding.
 */
import { stockCap, totalStock } from './settlements';
import { SUPPLY_AB } from './supplyTable';
import type { Faction } from './types';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

export const SUPPLY_BUDGET = {
  /** Seconds of the current supply spend the stewards leave in the treasury. */
  reserveS: 60,
  /** Smoothing of the spend (s). */
  smoothS: 30,
  /** Supply binds when the mean ammunition of the armed mobile units is below this ... */
  bindAmmo: 0.5,
  /** ... and the stocks hold less than this share of their caps ... */
  bindStock: 0.25,
  /** ... for this long (s); it stops binding as soon as either is above. */
  bindHoldS: 20,
  /** Unit types the scheduler does not order while supply binds (the heavy consumers; SUPPLY_DESIGN section 3). */
  heavy: ['mg'] as readonly string[],
} as const;

interface Budget { rate: number; lastPaid: number; lowSince: number; binds: boolean; ammo: number; fill: number }
const budgets = new WeakMap<Faction, Budget>();
const on = (): boolean => SUPPLY_AB.economy && SUPPLY_AB.budget;

export function supplyBudgetSecond(world: World): void {
  if (!on()) return;
  for (const f of world.factions) {
    if (!f.alive) continue;
    let b = budgets.get(f);
    if (!b) budgets.set(f, (b = { rate: 0, lastPaid: f.supplyPaid ?? 0, lowSince: -1, binds: false, ammo: 1, fill: 1 }));
    const paid = f.supplyPaid ?? 0;
    b.rate += (Math.max(0, paid - b.lastPaid) - b.rate) / SUPPLY_BUDGET.smoothS;
    b.lastPaid = paid;
    let sum = 0;
    let n = 0;
    for (const u of world.unitsOf(f.id)) {
      if (u.hp <= 0 || u.fixed || u.primary === null || isSupplyTruck(u.def)) continue;
      sum += u.ammo;
      n++;
    }
    b.ammo = n > 0 ? sum / n : 1;
    let cap = 0;
    for (const p of world.places) if (p.lastOwner === f.id) cap += stockCap(world, p);
    b.fill = cap > 0 ? totalStock(world, f.id) / cap : 1;
    const low = b.ammo < SUPPLY_BUDGET.bindAmmo && b.fill < SUPPLY_BUDGET.bindStock;
    if (!low) { b.lowSince = -1; b.binds = false; } else {
      if (b.lowSince < 0) b.lowSince = world.time;
      b.binds = world.time - b.lowSince >= SUPPLY_BUDGET.bindHoldS;
    }
  }
}

/** M the stewards leave for the shells of the next `reserveS` seconds (0 with the switches off). */
export const supplyReserveM = (f: Faction): number => (on() ? (budgets.get(f)?.rate ?? 0) * SUPPLY_BUDGET.reserveS : 0);
/** The smoothed supply spend, M per minute (the lab and the report). */
export const supplySpendPerMin = (f: Faction): number => (budgets.get(f)?.rate ?? 0) * 60;
/** Supply is the binding constraint of `f`'s army now. */
export const supplyBinds = (f: Faction): boolean => on() && (budgets.get(f)?.binds ?? false);
/** The scheduler does not order this unit type now: a heavy consumer while supply binds. */
export const supplyDefers = (f: Faction, unitId: string): boolean => supplyBinds(f) && SUPPLY_BUDGET.heavy.includes(unitId);
