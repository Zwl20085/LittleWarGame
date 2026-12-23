import type { NavGrid, PathResult } from './nav';
import type { V2 } from './vec';

/**
 * 5.2 the last leg of a long route. A flow field ends at a shared lattice node (goalLattice.ts); the rest is a short search.
 * When that search ran out, or the goal's cell is closed on the shared grid, the route ended short and was reported
 * complete: the unit stood there with a goal that never came true and asked again every think. Now such a route is
 * `partial`, `bestEffort` and `tail`; the mover tries to finish it, and else the goal fails (goalState.ts) and is not asked again
 * unchanged before GOAL.retryS.
 */
export const ROUTE_TAIL_AB = { on: true };

/** Search budget of the last leg on the unit's own grid (8 m cells; nav.ts uses the same on the shared one). */
const TAIL_CELLS = 3000;

/** A unit this near a goal whose last leg is missing searches the whole way round (m): the farthest a lattice node may lie from its goal. */
export const TAIL_SEARCH_M = 200;

type Found = Extract<PathResult, { ok: true }>;

/** `res`, short of `dest` on the shared grid, finished on the unit's own grid `nav`; `res` itself when that does not reach either. Pure. */
export function completeTail(nav: Pick<NavGrid, 'findPath' | 'passable'>, res: Found, dest: V2): Found {
  const end = res.points[res.points.length - 1];
  if (!end || !nav.passable(dest)) return res;
  const leg = nav.findPath(end, dest, TAIL_CELLS);
  return leg.ok && !leg.partial ? { ok: true, points: [...res.points, ...leg.points], partial: false } : res;
}
