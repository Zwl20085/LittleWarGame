import { DRAWN, polyLength, sideNormal } from './drawnOrders';
import type { V2 } from './vec';
import type { World } from './world';

/** What is drawn on the map, an attack arrow or a defence line: may it be given at all? (What follows from it: groups/playerOrders.ts.) */
export type AxisOrderFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'AXIS_SHORT' | 'UNREACHABLE' | 'NO_FORCE';

const finite = (p: V2 | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Shape, map and length of an axis (before the ground and the force are asked). */
export function checkAxis(world: World, points: readonly V2[]): AxisOrderFail | null {
  if (!Array.isArray(points) || points.length < 2 || points.length > DRAWN.maxAxisPoints || !points.every(finite)) return 'BAD_VALUE';
  if (points.some((p) => !world.terrain.inBounds(p.x, p.z))) return 'OUT_OF_BOUNDS';
  if (polyLength(points) < DRAWN.minAxisM) return 'AXIS_SHORT';
  return null;
}

export type LineOrderFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'LINE_SHORT' | 'LINE_LONG' | 'UNREACHABLE';

/** Shape, map and length of a defence line. */
export function checkLine(world: World, points: readonly V2[]): LineOrderFail | null {
  if (!Array.isArray(points) || points.length < 2 || points.length > DRAWN.maxPoints || !points.every(finite)) return 'BAD_VALUE';
  if (points.some((p) => !world.terrain.inBounds(p.x, p.z))) return 'OUT_OF_BOUNDS';
  const len = polyLength(points);
  return len < DRAWN.minLineM ? 'LINE_SHORT' : len > DRAWN.maxLineM ? 'LINE_LONG' : null;
}

/** The enemy side of a line: away from the capital, seen from its middle point; `flip` reverses. */
export function lineSide(world: World, owner: number, pts: readonly V2[], flip = false): 1 | -1 {
  const hq = world.hqPos(owner);
  const mid = pts[pts.length >> 1];
  const n = sideNormal(pts[0], pts[pts.length - 1], 1);
  const away = n.x * (mid.x + pts[0].x - 2 * hq.x) + n.z * (mid.z + pts[0].z - 2 * hq.z) >= 0;
  return away !== flip ? 1 : -1;
}
