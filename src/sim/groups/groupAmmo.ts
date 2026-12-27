import { weaponOf } from '../structures';
import type { Unit } from '../types';
import type { World } from '../world';
import type { BattleGroup } from './contracts';

/**
 * The ammunition of a group as the force plan and the player's orders read it. No number of its own: a unit is worth what
 * combat.ts lets it fire (intervalMul: slower below the low and the critical level, not at all without one round).
 */
export function fireShare(world: World, u: Unit): number {
  if (!u.primary) return 1; // (engineers, trucks: their worth is not their fire)
  if (u.ammo + 1e-9 < weaponOf(u)!.ammoCost) return 0; // (in a pillbox it fires the gun of the pillbox)
  const s = world.data.rules.supply;
  return 1 / (u.ammo < s.critical_ammo_threshold ? s.critical_ammo_interval_multiplier : u.ammo < s.low_ammo_threshold ? s.low_ammo_interval_multiplier : 1);
}

/** Most of the group's armed units cannot fire one round. */
export function isDry(world: World, g: BattleGroup): boolean {
  const armed = g.members.map((id) => world.units.get(id)).filter((u): u is Unit => !!u && u.hp > 0 && !!u.primary);
  return armed.length > 0 && armed.filter((u) => fireShare(world, u) === 0).length * 2 > armed.length;
}
