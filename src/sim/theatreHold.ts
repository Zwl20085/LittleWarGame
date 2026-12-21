import { isCommander } from './formulas';
import { hostileMask } from './spatial';
import { centroid, segDist } from './theatreq';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 defence lines that get manned (theatre.ts holdStance / defendPoint). Evidence (.probe/5.1/soak/hl,
 * holdlife51): a fall-back order was released to attack after stanceMinS 60 s because its new line,
 * ~400 m behind the contact, was calm at once while the riflemen were still marching back (median 479 m
 * from their slots); and defend lines were drawn 650-1000 m from every rifleman of the front with an
 * enemy front between (seed 7 t=1340, f2 fronts 1/2/3/5: 1077 s, never manned).
 *  1. A fall-back is not released before `arriveShare` of the front's line riflemen stand within
 *     `arriveM` of their slots (or `arriveMaxS` has passed); a calm fall-back then becomes a `defend`
 *     of the same line (stance clock reset) so the squads dig and man it; the defend release rules follow.
 *  2. A defend line is drawn at the threatened place only when the riflemen's centroid is within
 *     `reachM` of it and no known hostile front (≥ `blockUnits` armed units within `corridorM` of the
 *     way, short of the line's last `endPadM`) lies between; else the front defends where it stands.
 */
export const LINE_HOLD = {
  arriveShare: 0.5,
  arriveM: 40,
  arriveMaxS: 150,
  reachM: 400,
  corridorM: 60,
  blockUnits: 3,
  endPadM: 80,
} as const;

/** A/B switches (scripts and tests): off = the pre-fix release / defend-line placement. */
export const LINE_HOLD_AB = { fallBackArrive: true, defendReach: true };

/** Line riflemen of a front (infantry on the line, not routing). */
export function lineRiflemen(units: readonly Unit[]): Unit[] {
  return units.filter((u) => u.def.id === 'infantry' && u.opRole === 'line' && !u.routing && u.hp > 0);
}

/** At least arriveShare of the line riflemen are within arriveM of their slots (no riflemen: true). */
export function fallBackArrived(s: Front, units: readonly Unit[]): boolean {
  const rif = lineRiflemen(units);
  if (rif.length === 0) return true;
  let near = 0;
  for (const u of rif) {
    const p = s.slots[u.id];
    if (p && dist(p, u.pos) <= LINE_HOLD.arriveM) near++;
  }
  return near >= rif.length * LINE_HOLD.arriveShare;
}

/** Known hostile armed units lie across the way from `from` to `to` (short of the line's own ground). */
export function hostileBetween(world: World, f: number, from: V2, to: V2): boolean {
  const len = dist(from, to);
  const reach = Math.max(0, len - LINE_HOLD.endPadM);
  if (reach <= 0) return false;
  const mid = { x: (from.x + to.x) / 2, z: (from.z + to.z) / 2 };
  const end = { x: from.x + ((to.x - from.x) / len) * reach, z: from.z + ((to.z - from.z) / len) * reach };
  let n = 0;
  for (const u of world.spatial.queryOwners(mid.x, mid.z, len / 2 + LINE_HOLD.corridorM, hostileMask(world, f))) {
    if (u.hp <= 0 || u.fixed || isCommander(u.def) || u.def.id === 'supply_truck' || !world.knows(f, u)) continue;
    if (segDist(u.pos, from, end) <= LINE_HOLD.corridorM && ++n >= LINE_HOLD.blockUnits) return true;
  }
  return false;
}

/** The front can reach a defend line at `p`: its riflemen are within reachM and no hostile front lies between. */
export function reachableLine(world: World, f: number, s: Front, units: readonly Unit[], p: V2): boolean {
  const rif = lineRiflemen(units);
  const c = centroid(rif.length > 0 ? rif : [...units], s.front);
  return dist(c, p) <= LINE_HOLD.reachM && !hostileBetween(world, f, c, p);
}
