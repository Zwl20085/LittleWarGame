import { bridgeVersion } from '../bridgeDamage';
import { exitPosts } from '../exitBlock';
import { AXES } from '../sectorAxis';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import type { Area } from './contracts';

/**
 * 6.0 WHERE A SIEGE CLOSES THE CAPITAL (the ring of forcePlanInput's capital option; docs/CUTOVER_6.md gap 8). In place of the
 * old exit blocks: the two `block` tasks stand on the busiest ways out of that capital that our own effort does not come in
 * by; where the ground offers fewer, on its far sides.
 */
export const SIEGE_RING = {
  posts: 2,
  /** A way out within this of the direction we come from is our own way in (rad). */
  ownWayRad: 1,
  /** The far sides: this far round from the direction we come from (rad). */
  farRad: 2.1,
} as const;

/** The ways out of each capital, derived from the ground and the bridges alone (nothing to save). */
const exits = new WeakMap<World, Map<number, { bridges: number; at: V2[] }>>();
function exitsOf(world: World, enemy: number): V2[] {
  let mine = exits.get(world);
  if (!mine) exits.set(world, (mine = new Map()));
  const bridges = bridgeVersion(world);
  let e = mine.get(enemy);
  if (!e || e.bridges !== bridges) mine.set(enemy, (e = { bridges, at: exitPosts(world, enemy, AXES.capitalClearM).map((p) => ({ ...p.pos })) }));
  return e.at;
}

/** `from`: the direction from the capital toward the side that lays the siege (rad). */
export function siegeRing(world: World, enemy: number, from: number, depthM: number): Area[] {
  const c = world.hqPos(enemy);
  const off = (p: V2): number => { const a = Math.atan2(p.z - c.z, p.x - c.x) - from; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); };
  const outs = exitsOf(world, enemy).filter((p) => off(p) > SIEGE_RING.ownWayRad);
  const far = [SIEGE_RING.farRad, -SIEGE_RING.farRad].map((a) => ({ x: c.x + Math.cos(from + a) * AXES.capitalClearM, z: c.z + Math.sin(from + a) * AXES.capitalClearM }))
    .filter((p) => !outs.some((q) => dist(p, q) < AXES.capitalClearM));
  return [...outs, ...far].slice(0, SIEGE_RING.posts).map((p) => ({ a: { ...p }, b: { ...p }, depthM }));
}
