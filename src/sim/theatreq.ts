import { unitValue } from './strength';
import { hostileMask } from './spatial';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * Small value / position queries shared by the HQ's modules. Leaf module: no sim-system imports, so no cycles.
 */

/** Known hostile value within `r` of `at` (fixed weapons count at a flat 1400 hp scale). */
export function enemyWorthNear(world: World, f: number, at: V2, r: number): number {
  let v = 0;
  for (const u of world.spatial.queryOwners(at.x, at.z, r, hostileMask(world, f))) {
    if (u.hp > 0 && world.knows(f, u)) v += unitValue(u);
  }
  return v;
}

