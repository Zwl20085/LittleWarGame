import { musterSlotOf } from './muster';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 home-defence helpers (homeguard.ts is at its size limit).
 *
 * Garrison (Lead decision): with every unit rolling out at a capital gate and mustering beside it
 * (muster.ts) and the 5.1 opening, most own units within HOME.garrisonM of the HQ in the first
 * minutes were on their way OUT (seed 11: 21 of 26 at 60 s, 41 of 46 at 120 s; 5.0: 7 of 20), and the
 * forecast counted them as the capital's garrison, so a raid the 5.0 HQ answered (8 units at 60 s,
 * level 0.44) stayed under the alarm. Only units that would actually defend count: not a unit in
 * muster, nor one whose destination (or the end of its route) lies outside the radius.
 */
export function staysHome(world: World, u: Unit, hq: V2, radiusM: number): boolean {
  if (musterSlotOf(world, u) !== null) return false;
  const end = u.dest ?? (u.path.length > 0 ? u.path[u.path.length - 1] : null);
  return end === null || dist(end, hq) < radiusM;
}

/**
 * 5.1 (Lead decision): the player's FORCED directive (other than `advance`, the hand-back to the
 * commanders' own 2.1 orders) overrides the home-defence recall of the fronts it addresses
 * (theatre.leaveRecall releases it, homeguard.recallable does not recall them again).
 */
export const forcedDirective = (f: Faction): boolean => f.directive.manual && !!f.directive.forced && f.directive.kind !== 'advance';
