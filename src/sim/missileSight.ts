import { missileRound } from './indirectTable';
import type { FxEvent, Projectile } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Who sees a missile, tactical or ballistic, (docs/SALVO_DESIGN.md 7): an enemy is told nothing of a launch; it is seen only low over the ground, by troops or ships near by. */
export const MISSILE_SIGHT = {
  /** Below this height over the ground (m): the last second and a half of its fall, or just off its truck. */
  lowM: 240,
  /** So near must one of his units be (m). */
  nearM: 300,
} as const;
const near = (world: World, f: number, p: V2): boolean =>
  world.spatial.findOwner(p.x, p.z, MISSILE_SIGHT.nearM, sidesWithSight(world, f), (u) => u.hp > 0) !== null
  || world.ships.some((u) => u.hp > 0 && (u.owner === f || world.sharesSight(f, u.owner)) && dist(u.pos, p) <= MISSILE_SIGHT.nearM);
const sidesWithSight = (world: World, f: number): number => world.factions.reduce((m, e) => (e.id === f || world.sharesSight(f, e.id) ? m | (1 << e.id) : m), 0);

/** Is side `f` shown this projectile? Everything but an enemy's missile is. */
export const seesRound = (world: World, f: number, p: Projectile): boolean =>
  !missileRound(p.weapon?.id) || p.owner === f || world.sharesSight(f, p.owner)
  || (p.pos.y - world.terrain.heightAt(p.pos.x, p.pos.z) <= MISSILE_SIGHT.lowM && near(world, f, p.pos));

/** Is side `f` shown this effect? Everything but the launch of a missile far from its own troops is (its truck counts as one). */
export const seesFx = (world: World, f: number, e: FxEvent): boolean => e.t !== 'muzzle' || !missileRound(e.weapon) || near(world, f, e.pos);
