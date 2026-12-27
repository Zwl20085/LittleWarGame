import type { BeltFireRule, BeltLevelRule, BeltRules } from '../data/types';
import { nearestStock } from './settlements';
import type { Fort } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 trench levels (owner: "trenches get levels; upgraded, they carry bunkers firing guns and machine
 * guns; the fortified zone itself becomes a barrier of fire"). Rules: rules.json
 * `construction.defensive.belts`. Level = Fort.tier + 1 of a trench bay:
 *   1 the 5.1 trench; 2 revetted (what 3.0 called the fortified trench) with MG nests; 3 with gun
 *   casemates; 4 a concrete belt with wire.
 * Files: beltSites.ts (what a section gets and costs), beltWorks.ts (the built-in works: crew, fire,
 * assault, capture, wire), beltLines.ts (bays chained into lines, beltStrength), beltPlan.ts (HQ).
 */

/** Switch: off = the 3.0 / 5.1 trench tiers exactly. */
export const BELT_AB = { on: true };

export function beltRules(world: World): BeltRules | null {
  if (!BELT_AB.on) return null;
  const b = world.data.rules.construction.defensive.belts;
  return b && b.enabled ? b : null;
}

/** Trench level of a bay (1 = as dug). */
export const levelOf = (bay: Fort): number => (bay.tier ?? 0) + 1;

/** Rule of level `level` (1-based), or null beyond the table. */
export const levelRule = (r: BeltRules, level: number): BeltLevelRule | null => r.levels[level - 1] ?? null;

/** A work built into a trench line (standing, unfinished or knocked out). */
export const isBuiltIn = (f: Fort): boolean => f.bayId !== undefined;

/** Finished and damaged, and engineers may mend it: built-in works and bays of level 2 and up. */
export function repairable(f: Fort): boolean {
  if (!BELT_AB.on || f.hp <= 0 || f.progress < 1 || f.hp >= f.maxHp * 0.999) return false;
  return isBuiltIn(f) || (f.kind === 'trench' && (f.tier ?? 0) >= 1);
}

/** Is `p` on ground connected to faction `f`'s supply (sim.ts inSupply)? */
export type Connected = (f: number, p: V2) => boolean;

/**
 * Is a built-in work supplied? The ONE place that decides it (the 5.2 supply redesign replaces this body):
 * its ground is connected to its owner's and an own place with stock is within `crew.stock_reach_m`.
 */
export function beltSupplied(world: World, work: Fort, connected: Connected): boolean {
  const r = beltRules(world);
  if (!r) return true;
  return connected(work.owner, work.pos) && nearestStock(world, work.owner, work.pos, 1, r.crew.stock_reach_m) !== null;
}

/** Rate and accuracy of a built-in weapon for its state. */
export function beltFire(r: BeltRules, manned: boolean, supplied: boolean): BeltFireRule {
  const c = manned ? r.crew.manned : r.crew.unmanned;
  return { interval_mul: c.interval_mul * (supplied ? 1 : r.crew.unsupplied_interval_mul), accuracy_mul: c.accuracy_mul };
}
