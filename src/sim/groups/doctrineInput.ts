import { HQ } from '../commandTable';
import { autoCommandActive, chooseDirective } from '../directive';
import { DOCTRINE_IDS, doctrinesOn, profileById, profileOf, type DoctrineProfile } from '../doctrines';
import { populationCap } from '../production';
import type { Faction } from '../types';
import type { World } from '../world';

/**
 * 6.0 THE HQ'S OWN DIRECTIVE AND THE FOUR DOCTRINES AS INPUTS OF THE FORCE PLAN (docs/CUTOVER_6.md section 8).
 *
 * The doctrine profiles (rules.json `doctrines`) and the choice of directive (directive.chooseDirective, doctrineai.ts) are
 * those of the old command; only what they act on is new. The whole mapping:
 *   directive kind         defend, fortify, contract: no operation is begun (PlanInput.noAttack), nothing is invested (econai.ts)
 *   its point              the OFFENSIVE of the HQ itself: the operation that leads there first (directiveInput.ts). Blitz,
 *                          builder and attrition name a capital, maneuver the place where an enemy body stands alone
 *   attack_ratio           how superior an effort must be, against the mean of the four doctrines (`ratio`)
 *   main_share             what the main effort gets more of is not kept in reserve (`reserve`)
 * Production weights, caps, investment and upgrades read the profile themselves, as before.
 */
export interface PlanStyle {
  /** x FORCE.ratio and FORCE.minRatio. */
  ratio: number;
  /** x FORCE.reserveShare. */
  reserve: number;
}
export const NEUTRAL: PlanStyle = { ratio: 1, reserve: 1 };

/** The doctrine that steers the side now: an AI's own; the player's only while his HQ commands by itself. */
export function profileNow(world: World, f: Faction): DoctrineProfile | null {
  return f.isPlayer ? (doctrinesOn(world) && autoCommandActive(world, f) ? profileById(world, f.doctrine) : null) : profileOf(world, f);
}

export function planStyle(world: World, f: Faction): PlanStyle {
  const p = profileNow(world, f);
  if (!p) return NEUTRAL;
  const all = DOCTRINE_IDS.map((id) => profileById(world, id)?.attack_ratio ?? p.attack_ratio);
  return { ratio: p.attack_ratio / (all.reduce((a, b) => a + b, 0) / all.length), reserve: 1 / p.main_share };
}

/** Before the plan, at the HQ's rhythm (command6.ts): what the choice reads, then the choice. A player's directive stands. */
export function thinkDirective(world: World, f: Faction): void {
  if (Math.floor(world.time) % HQ.everySeconds !== 0) return;
  f.command.fullness = (f.popPresent + f.popReserved) / Math.max(1, populationCap(world, f));
  chooseDirective(world, f);
}
