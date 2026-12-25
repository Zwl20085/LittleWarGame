import { TACTICS } from './tacticsTable';
import { bestObservationSpot, type ObservationSpot } from './vision';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 high ground for tactics: infantry under observed shelling prefers a reverse slope. Height queries come from VISION
 * (vision.ts). A battery's post weighs the view itself (groups/groupFires.ts layPost).
 */

export { heightAdvantageAt, bestObservationSpot } from './vision';
export type { ObservationSpot } from './vision';

const SPOT: ObservationSpot = { x: 0, z: 0, advantage: 0, mul: 1 };

/**
 * Observation post for `u` within `leash` of `want`: the best height there if it reaches
 * obsMinAdvantageM and the unit can stand on it, else `want`.
 */
export function observationPost(world: World, u: Unit, want: V2, leash: number): V2 {
  if (leash <= 0) return want;
  const s = bestObservationSpot(world, want, leash, undefined, SPOT); // VISION's default look radius
  return acceptSpot(world, u, want, s, TACTICS.obsMinAdvantageM);
}

function acceptSpot(world: World, u: Unit, want: V2, s: ObservationSpot, minAdv: number): V2 {
  if (s.advantage < minAdv || world.terrain.buildingH(s.x, s.z) > 0) return want;
  const p = { x: s.x, z: s.z };
  return world.navFor(u).passable(p) ? p : want;
}

/** Ground toward `threat` rises at least crestM above p within crestLookM: p is masked from it. */
export function reverseSlope(world: World, p: V2, threat: V2): boolean {
  const t = world.terrain;
  const l = Math.max(1, dist(p, threat));
  const ux = (threat.x - p.x) / l;
  const uz = (threat.z - p.z) / l;
  const h = t.heightAt(p.x, p.z);
  for (let s = 10; s <= TACTICS.crestLookM; s += 10) {
    if (t.heightAt(p.x + ux * s, p.z + uz * s) >= h + TACTICS.crestM) return true;
  }
  return false;
}

/** Nearest reverse-slope spot to `around` within reverseSlopeR (passable, no house), or null. */
export function reverseSlopeSpot(world: World, u: Unit, around: V2, threat: V2): V2 | null {
  const t = world.terrain;
  const r = TACTICS.reverseSlopeR;
  const step = 10;
  let best: V2 | null = null;
  let bd = Infinity;
  for (let dx = -r; dx <= r; dx += step) {
    for (let dz = -r; dz <= r; dz += step) {
      const d = Math.hypot(dx, dz);
      if (d > r || d >= bd) continue;
      const p = { x: around.x + dx, z: around.z + dz };
      if (!t.inBounds(p.x, p.z) || t.buildingH(p.x, p.z) > 0 || !reverseSlope(world, p, threat) || !world.navFor(u).passable(p)) continue;
      bd = d;
      best = p;
    }
  }
  return best;
}
