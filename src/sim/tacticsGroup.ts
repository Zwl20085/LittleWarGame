import { spread } from './behaviorUtil';
import { disperseFront } from './formation';
import type { Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1: op groups (spearheads, manoeuvre and infiltration parties, raid parties) used to send every
 * member to its goal plus a small per-unit spread, so they converged on one point. Their goal slots
 * now go through MOVEMENT's spacing pass (formation.disperseFront, as fronts.planFront does),
 * cached per group and rebuilt every GROUP_REBUILD_S or when a new member asks.
 */
const GROUP_REBUILD_S = 3;
/** Initial per-unit spread around the goal before spacing (as the old code). */
const GROUP_SPREAD_M = 24;

interface GroupSlots { t: number; goal: V2; slots: Record<number, V2> }
const groups = new WeakMap<World, Map<string, GroupSlots>>();

function rebuild(world: World, owner: number, goal: V2, members: (o: Unit) => boolean): Record<number, V2> {
  const list = world.unitsOf(owner).filter((o) => o.hp > 0 && members(o)).sort((a, b) => a.id - b.id);
  const slots: Record<number, V2> = {};
  let cx = 0;
  let cz = 0;
  for (const o of list) {
    const off = spread(o, GROUP_SPREAD_M);
    slots[o.id] = { x: goal.x + off.x, z: goal.z + off.z };
    cx += o.pos.x;
    cz += o.pos.z;
  }
  if (list.length === 0) return slots;
  const facing = headingTo({ x: cx / list.length, z: cz / list.length }, goal);
  return disperseFront(world, world.factions[owner], list, slots, facing);
}

/** `u`'s spaced slot at `goal` within the group `key` (members = the group's predicate). */
export function groupSlot(world: World, u: Unit, key: string, goal: V2, members: (o: Unit) => boolean): V2 {
  let m = groups.get(world);
  if (!m) groups.set(world, (m = new Map()));
  const k = `${u.owner}:${key}`;
  let g = m.get(k);
  if (!g || world.time - g.t > GROUP_REBUILD_S || dist(g.goal, goal) > 10 || !g.slots[u.id]) {
    g = { t: world.time, goal: { x: goal.x, z: goal.z }, slots: rebuild(world, u.owner, goal, members) };
    m.set(k, g);
    if (m.size > 512) for (const [key2, v] of m) if (world.time - v.t > 60) m.delete(key2);
  }
  return g.slots[u.id] ?? goal;
}
