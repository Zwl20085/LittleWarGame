import { ARMOUR_FACING, ARMOUR_FACING_AB, plated } from '../sim/armourFacing';
import type { Unit } from '../sim/types';
import { DEG, type V2 } from '../sim/vec';
import type { RouteSpec } from './overlay/routeInk';

/**
 * 6.0 stage E: thin ink on a selected plated vehicle showing its front arc (pale) and rear arc (red), from the
 * arcs of sim/armourFacing.ts and the hull heading the snapshot already carries. Two short polylines a vehicle
 * into the route ink that selectionOverlays.ts rebuilds four times a second: no mesh, material or asset of its own.
 */
export const ARC_INK = { maxVehicles: 12, frontR: 13, rearR: 10, tickM: 4, stepDeg: 15, front: '#f4ecd9', rear: '#c8463c', alpha: 0.85, halfPx: 0.8 } as const;

/** The polyline of an arc of half angle `half` round bearing `mid`: a tick inward at each end, the arc between. */
export function arcLine(at: V2, mid: number, half: number, r: number): V2[] {
  const p = (a: number, d: number): V2 => ({ x: at.x + Math.cos(a) * d, z: at.z + Math.sin(a) * d });
  const n = Math.max(2, Math.ceil((2 * half) / (ARC_INK.stepDeg * DEG)));
  const pts: V2[] = [p(mid - half, r - ARC_INK.tickM)];
  for (let i = 0; i <= n; i++) pts.push(p(mid - half + (2 * half * i) / n, r));
  pts.push(p(mid + half, r - ARC_INK.tickM));
  return pts;
}

/** Push the arcs of the selected plated vehicles (at most ARC_INK.maxVehicles) onto `routes`. */
export function facingArcs(unitOf: (id: number) => Unit | null | undefined, selected: ReadonlySet<number>, routes: RouteSpec[]): void {
  if (!ARMOUR_FACING_AB.on) return;
  let n = 0;
  for (const id of selected) {
    const u = unitOf(id);
    if (!u || u.ship || !plated(u.def)) continue;
    if (++n > ARC_INK.maxVehicles) return;
    const base = { dashed: false, alpha: ARC_INK.alpha, anchored: false, halfPx: ARC_INK.halfPx } as const;
    routes.push({ ...base, pts: arcLine(u.pos, u.heading, ARMOUR_FACING.frontArcDeg * DEG, ARC_INK.frontR), color: ARC_INK.front });
    routes.push({ ...base, pts: arcLine(u.pos, u.heading + Math.PI, ARMOUR_FACING.rearArcDeg * DEG, ARC_INK.rearR), color: ARC_INK.rear });
  }
}
