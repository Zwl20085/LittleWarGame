import { forestConcealed } from './terrainrules';
import type { Unit } from './types';
import { unitSight } from './vision';
import { visionRules } from './visionRules';
import type { World } from './world';

/**
 * 5.1 artillery on high ground (owner: "artillery on the high ground can see lots of the space
 * nearby"). A gun crew of the faction (rules vision.artillery.units) whose position stands at least
 * min_advantage_m above its optics ring observes with optics out to its optics radius
 * (vision.ts artilleryOpticsR). When such a crew sees the target (in radius, not concealed, clear
 * line of sight from its eye), every battery of the faction fires at it as an observed target with
 * a spotter: combat.indirectSigma applies DISPERSION.reconMul, the same as a front commander's staff.
 */
export function artilleryObserves(world: World, f: number, t: Unit): boolean {
  const v = visionRules(world.data.rules);
  if (v.artillery.units.length === 0) return false;
  for (const o of world.unitsOf(f)) {
    if (o.hp <= 0 || o.routing || o.moraleState !== 'normal' || !v.artillery.units.includes(o.def.arm)) continue;
    const s = unitSight(world, o);
    if (s.opticsR <= 0) continue;
    const dx = t.pos.x - o.pos.x;
    const dz = t.pos.z - o.pos.z;
    if (dx * dx + dz * dz > s.opticsR * s.opticsR || forestConcealed(world, o.pos, t)) continue;
    if (world.terrain.los(o.pos.x, o.y + 1.8, o.pos.z, t.pos.x, t.y + 1, t.pos.z)) return true;
  }
  return false;
}
