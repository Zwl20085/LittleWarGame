import { hostileMask } from './spatial';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * IS THE ROAD UNDER FIRE? The one rule for every squad on trucks (its own, or lent by the lift): it does not get on, and gets
 * down, where a known enemy can fire at it. That is an enemy
 *   - with a direct-fire weapon (an indirect gun needs somebody who sees for it; a hit gets a squad off its trucks anyway),
 *   - within that weapon's range, and what he covers toward it while it gets down,
 *   - who sees the spot (a wood, a crest or a block of houses between them stops his fire),
 *   - and who is neither fleeing nor walking away from it.
 * The spots asked are where it is and its way for the next `aheadM`: riding, what it covers while it gets down; about to get on,
 * a trip worth getting on for (so it does not get on and off at the edge of somebody's range). A squad on foot near a fight stays on
 * foot (`onM`), seen or not: who has him round the corner does not call for trucks.
 */
export const RIDE_SAFE = {
  /** Spots along the way are this far apart (m): less than half the shortest reach of a direct weapon. */
  stepM: 50,
  /** How wide the search is: upgrades and works add to a weapon's range at most this much (x), and he closes in at most this far (m). */
  gain: 1.3,
  closingM: 80,
  /** Eyes of the enemy, and the height of a truck that can be hit (m over the ground). */
  eyeM: 1.7,
  truckM: 1.5,
  /** Nobody gets ON with a known armed enemy this near, whether he sees the spot or not (as a gun does not limber: TOW unlimberEnemyM). */
  onM: 300,
} as const;

/** The farthest direct-fire weapon of any unit, as its table says (m). */
const farthest = new WeakMap<object, number>();
export function directReachM(world: World): number {
  let r = farthest.get(world.data.units);
  if (r === undefined) {
    r = 0;
    for (const d of world.data.units.values()) for (const id of [d.primaryWeapon, d.secondaryWeapon]) { const w = id ? world.data.weapons.get(id) : undefined; if (w && w.fireMode !== 'ballistic') r = Math.max(r, w.range); }
    farthest.set(world.data.units, r);
  }
  return r;
}

/** Can the known enemy `o` fire at `p`, now or by the time a squad there is off its trucks (`downS`)? */
function firesAt(world: World, o: Unit, p: V2, downS: number): boolean {
  const reach = Math.max(o.primary && o.primary.fireMode !== 'ballistic' ? o.primary.range : 0, o.secondary && o.secondary.fireMode !== 'ballistic' ? o.secondary.range : 0);
  if (reach <= 0 || o.routing || o.mounted) return false;
  const d = dist(o.pos, p);
  // (its pace along the line to the spot: toward it, or away)
  const nears = o.moving && d > 1 ? (o.speedNow * (Math.cos(o.heading) * (p.x - o.pos.x) + Math.sin(o.heading) * (p.z - o.pos.z))) / d : 0;
  if (nears < 0 && -nears * 2 > o.speedNow) return false; // (walks away: within 60 degrees of straight away)
  if (d > reach + Math.max(0, nears) * downS) return false;
  return world.terrain.los(o.pos.x, o.y + RIDE_SAFE.eyeM, o.pos.z, p.x, world.terrain.heightAt(p.x, p.z) + RIDE_SAFE.truckM, p.z);
}

/** Does a known enemy of `u` fire on its road: where it is, or on the next `aheadM` of its way? `downS`: how long getting down takes. */
export function roadUnderFire(world: World, u: Unit, aheadM: number, downS: number): boolean {
  const mask = hostileMask(world, u.owner);
  const r = directReachM(world) * RIDE_SAFE.gain + RIDE_SAFE.closingM;
  const at = (p: V2): boolean => world.spatial.findOwner(p.x, p.z, r, mask, (o) => o.hp > 0 && world.knows(u.owner, o) && firesAt(world, o, p, downS)) !== null;
  if (at(u.pos)) return true;
  let left = aheadM;
  let from: V2 = u.pos;
  for (let i = u.pathIdx; i < u.path.length && left > 0; i++) {
    const to = u.path[i];
    const len = dist(from, to);
    const n = Math.ceil(Math.min(len, left) / RIDE_SAFE.stepM);
    for (let k = 1; k <= n; k++) {
      const m = Math.min(len, left, k * RIDE_SAFE.stepM);
      if (at({ x: from.x + ((to.x - from.x) * m) / Math.max(1, len), z: from.z + ((to.z - from.z) * m) / Math.max(1, len) })) return true;
    }
    left -= len;
    from = to;
  }
  return false;
}

/** Is a known armed enemy too near for a squad on foot to get on its trucks (`onM`)? */
export const foeTooNear = (world: World, u: Unit): boolean =>
  world.spatial.findOwner(u.pos.x, u.pos.z, RIDE_SAFE.onM, hostileMask(world, u.owner), (o) => o.hp > 0 && !!o.primary && !o.routing && world.knows(u.owner, o)) !== null;
