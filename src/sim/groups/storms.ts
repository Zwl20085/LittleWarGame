import { capitalTownRadius } from '../capitalGates';
import type { Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { groupOf } from './battleGroups';

/** Does `u` storm a capital: its group attacks, or follows an attack, whose ground lies in the town of an enemy capital? (stormGate.ts STORM.of) */
export function stormsCapital(world: World, u: Unit): boolean {
  const t = groupOf(world, u)?.task;
  if (!t || (t.kind !== 'attack' && t.kind !== 'exploit')) return false;
  const at = { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 };
  return world.factions.some((e) => e.alive && world.isHostile(u.owner, e.id) && dist(at, world.hqPos(e.id)) <= capitalTownRadius(world, world.cityOf(e.id)));
}
