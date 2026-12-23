import { goalState } from './goalState';
import { FLANK_GOAL } from './rearTable';
import { standPoint } from './standPoint';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 the waypoint of a flank or pincer is a commitment. It was worked out again every front step from the moving
 * front anchor and never checked, so a group marched after a sliding point, or for one over the river, back across the
 * home bridge and out again (seed 11). Now it is a point the group can get to without a long way round, it is kept while
 * the anchor stays about where it was, and an operation without one is not started or is dropped.
 */
export interface FlankGoal {
  readonly wp: V2;
  /** The front anchor and target it was worked out for, and when. */
  readonly anchor: V2;
  readonly target: V2;
  readonly at: number;
}

export function routeLength(from: V2, pts: readonly V2[]): number {
  let d = 0;
  let p = from;
  for (const q of pts) {
    d += dist(p, q);
    p = q;
  }
  return d;
}

/** Is a route of `lengthM` for a straight `d` a flank move and no detour? Pure. */
export const flankWay = (lengthM: number, d: number): boolean => lengthM <= d * FLANK_GOAL.detourMul + FLANK_GOAL.detourPadM;

/** The point near `wanted` that `u` can march to without a long way round, or null. */
export function flankPoint(world: World, u: Unit, wanted: V2): V2 | null {
  const s = standPoint(world, u, wanted, { withinM: FLANK_GOAL.withinM });
  if (s.verdict === 'unreachable') return null;
  const way = world.navFor(u).pathByField(u.pos, s.point);
  if (!way.ok || way.partial || way.bestEffort) return null;
  return flankWay(routeLength(u.pos, way.points), dist(u.pos, s.point)) ? s.point : null;
}

/** Does goal `g` still stand for a front anchor at `anchor` and a target at `target`? Pure. */
export function goalStands(g: FlankGoal, anchor: V2, target: V2, now: number): boolean {
  if (dist(g.target, target) > 1) return false;
  return dist(g.anchor, anchor) <= FLANK_GOAL.anchorMovedM || now - g.at < FLANK_GOAL.recheckS;
}

/** Has so much of the group reported that it cannot get there that the operation is lost? */
export function flankLost(world: World, group: readonly Unit[], startedAt: number): boolean {
  if (group.length === 0 || world.time - startedAt < FLANK_GOAL.recheckS) return false;
  const lost = group.filter((u) => { const s = goalState(u).state; return s === 'unreachable' || s === 'blocked'; }).length;
  return lost >= group.length * FLANK_GOAL.lostShare;
}
