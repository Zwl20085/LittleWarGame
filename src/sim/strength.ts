import { STRENGTH } from './rearTable';
import { hostileMask } from './spatial';
import { fullValue, isCommander } from './formulas';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** What a unit is worth as it stands: its price by its remaining strength; a commander is no fighting strength. At full strength: formulas.fullValue. */
export const unitValue = (u: Unit): number => (isCommander(u.def) ? 0 : fullValue(u.def) * (u.hp / (u.fixed ? STRENGTH.fixedHp : u.def.maxHp)));

/**
 * 5.2 strength `f` knows of against it within `r` of `at`: units and manned pillboxes (the crews of the capital's ring are
 * units). Nothing sighted there = 0: works alone are not reported through the fog.
 */
export function strengthAt(world: World, f: number, at: V2, r: number): number {
  let units = 0;
  let seen = false;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp <= 0 || !world.knows(f, u)) continue;
    seen = true;
    units += unitValue(u);
  }
  if (!seen) return 0;
  let works = 0;
  for (const w of world.forts) {
    if (w.kind === 'pillbox' && w.occupant !== null && w.hp > 0 && w.owner >= 0 && world.isHostile(f, w.owner) && dist(w.pos, at) <= r) works += STRENGTH.pillbox;
  }
  return units + works;
}
