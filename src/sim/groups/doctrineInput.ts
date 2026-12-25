import { HQ } from '../commandTable';
import { AI_DIRECTIVE, autoCommandActive, directiveChoice, initialDirective } from '../directive';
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

/** Before the plan, at the HQ's rhythm (command6.ts): the side's STANCE (Faction.stance), which the plan reads while no directive of the player stands (directiveName.leading). The directive itself is the plan's name. */
export function thinkDirective(world: World, f: Faction): void {
  if (Math.floor(world.time) % HQ.everySeconds !== 0) return;
  f.command.fullness = (f.popPresent + f.popReserved) / Math.max(1, populationCap(world, f));
  // the player's directive goes back to his HQ when its time is up (an `advance`, the hand-back order: at once; with a point named, after the time any directive stands)
  const d = f.directive;
  if (d.manual && autoCommandActive(world, f) && (d.kind !== 'advance' || !d.axis || world.time - d.issuedAt >= AI_DIRECTIVE.keepS)) f.directive = { ...d, manual: false, forced: false };
  if (f.isPlayer && !autoCommandActive(world, f)) {
    // (he switched his HQ off with no directive of his own in force: what stands from now on is the last STANCE. The directive
    // shown was only the name of what the plan did at that moment, directiveName.ts: a "defend" of one bad minute would have led it for good)
    if (!f.directive.manual && f.stance) f.directive = { ...f.stance, axis: f.stance.axis && { ...f.stance.axis }, issuedAt: world.time };
    delete f.stance;
    return;
  }
  const cur = (f.stance ??= initialDirective(false));
  const next = directiveChoice(world, f, cur);
  if (next && next !== 'same') f.stance = { kind: next.kind, axis: next.axis && { ...next.axis }, line: null, issuedAt: world.time, manual: false };
}
