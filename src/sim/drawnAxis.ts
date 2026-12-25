import { DRAWN, polyLength } from './drawnOrders';
import type { V2 } from './vec';
import type { World } from './world';

/** An attack arrow drawn on the map: may it be given at all? (What follows from it: groups/playerOrders.ts.) */
export type AxisOrderFail = 'BAD_VALUE' | 'OUT_OF_BOUNDS' | 'AXIS_SHORT' | 'UNREACHABLE' | 'NO_FORCE' | 'DRAW_OFF';

const finite = (p: V2 | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/** Shape, map and length of an axis (before the ground and the force are asked). */
export function checkAxis(world: World, points: readonly V2[]): AxisOrderFail | null {
  if (!Array.isArray(points) || points.length < 2 || points.length > DRAWN.maxAxisPoints || !points.every(finite)) return 'BAD_VALUE';
  if (points.some((p) => !world.terrain.inBounds(p.x, p.z))) return 'OUT_OF_BOUNDS';
  if (polyLength(points) < DRAWN.minAxisM) return 'AXIS_SHORT';
  return null;
}
