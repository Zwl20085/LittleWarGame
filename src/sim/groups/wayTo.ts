import { STAND } from '../goalTable';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import type { Area, BattleGroup } from './contracts';
import { GROUP_EXEC } from './groupExec';

/** The place on a stretch of ground nearest to `p`. */
const nearOn = (p: V2, a: Area): V2 => {
  const len = dist(a.a, a.b);
  const t = len < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t };
};

/**
 * IS THERE A WAY for a group to this ground? Read from the connected ground of the nav grid (a river without a bridge, a
 * bridge that is blown, a ford that vehicles cannot use), so the answer changes by an event, when the ground or the
 * crossings change, and not after a number of tries. Asked of every kind of unit in the group: there is a way when half of the members have one.
 * Who stands on an island of a few cells (squeezed in at a corner) is taken to have one, as movement does.
 */
export function wayTo(world: World, g: Pick<BattleGroup, 'members'>, area: Area): boolean {
  let all = 0;
  let can = 0;
  for (const id of g.members) {
    const u = world.unitAlive(id);
    if (!u || u.routing || u.fixed) continue;
    all++;
    const nav = world.navFor(u);
    const own = nav.regionFrom(u.pos);
    if (own === 0 || nav.regionCells(own) < STAND.minCells || nav.reachableNear(nearOn(u.pos, area), own, Math.max(GROUP_EXEC.areaMinM, area.depthM))) can++;
  }
  return can * 2 >= all;
}
