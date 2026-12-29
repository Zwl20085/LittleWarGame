import type { WeaponDef } from '../data/types';
import { arcClear, solveArc, type ArcSolution } from './ballistics';
import { spares } from './pactRules';
import { hostileMask } from './spatial';
import type { Projectile, Unit, V3 } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * A SHELL IN A HIGH OR FLAT CURVE, whoever fires it: howitzers, rockets, missiles and railway guns (combat.ts), ships and the batteries of the ports
 * (naval/navalFire.ts); and who of ours stands where it is to come down.
 */

/** The curve from the muzzle `m` to `to` that nothing stands in the way of: the one asked for (`high`), else the other; null: neither. `bed`: water counts as deep as it is, for a gun on land. */
export function openArc(world: World, w: WeaponDef, m: V3, to: V3, high: boolean, bed: boolean): ArcSolution | null {
  const g = world.data.rules.simulation.gravity_mps2;
  const res = solveArc(m, to, w.muzzleSpeed, g, w.minElevationDeg, w.maxElevationDeg, high);
  if (!res.ok) return null;
  const t = world.terrain;
  const h = (x: number, z: number): number => (bed ? t.heightAt(x, z) : t.surfaceAt(x, z)) + t.buildingH(x, z);
  if (arcClear(m, res.sol, g, h)) return res.sol;
  return res.alt && arcClear(m, res.alt, g, h) ? res.alt : null;
}

/** Who fires; `power`: share of full damage; `ship`: the ship a missile is meant for. */
export interface Shooter { readonly owner: number; readonly id: number; readonly type: string; readonly power: number; readonly ship: number | null }

/**
 * One shell at `at` with scatter `sigma`. False: no way for it to this fall of shot, and none is fired: into the crest or the wall in front of the gun (balance lab 1.1:
 * ~30 % of howitzer shells used to burst short, many on our own troops). The next try draws a new one.
 */
export function lobShell(world: World, w: WeaponDef, m: V3, at: V2, sigma: number, high: boolean, bed: boolean, who: Shooter): boolean {
  const x = at.x + world.rngScatter.normal() * sigma;
  const z = at.z + world.rngScatter.normal() * sigma;
  const arc = openArc(world, w, m, { x, y: world.terrain.surfaceAt(x, z), z }, high, bed);
  if (!arc) return false;
  spawnProjectile(world, {
    owner: who.owner, weapon: w, kind: 'shell', pos: m, vel: arc.vel, targetId: who.ship, intendedHit: false, sourceId: who.id, srcType: who.type,
    damage: w.damage * who.power, blastRadius: w.blastRadius, suppression: w.suppression, penetration: w.penetration,
  });
  return true;
}

export function spawnProjectile(world: World, p: Omit<Projectile, 'id' | 'prev' | 'age' | 'done'>): void {
  world.projectiles.push({ ...p, id: world.newId(), prev: { ...p.pos }, pos: { ...p.pos }, age: 0, done: false });
}

/**
 * Somebody of side `f`, or of a side that is no enemy, within `r` of `p`. `aboard`: also who rides on a train or a ship; `spared`: also those of a side that a pact
 * leaves alone for now (pactRules.spares).
 */
export function friendWithin(world: World, f: number, p: V2, r: number, aboard = false, spared = false): Unit | null {
  let mask = ((1 << world.factions.length) - 1) & ~hostileMask(world, f);
  if (spared) for (const o of world.factions) if (spares(world, f, o.id)) mask |= 1 << o.id;
  return world.spatial.findOwner(p.x, p.z, r, mask, (o) => o.hp > 0 && (aboard || o.rail?.stage !== 'aboard'));
}
