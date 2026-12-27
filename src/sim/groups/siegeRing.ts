import { homeGrowM } from '../capitalSize';
import { ledger } from '../bridgeLedger';
import { exitPosts } from '../exitBlock';
import { AXES } from '../sectorAxis';
import { dist, type V2 } from '../vec';
import { segDist } from '../works';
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

/**
 * The ways out of each capital, derived from the ground and the bridges alone (nothing to save). They are read again by two
 * events: a bridge they go over is cut, or one that was cut when they were read is open again (it may be the shorter way).
 * Shells on a deck, charges, repairs under way and bridges elsewhere that fall change no way.
 */
interface Exits { readonly at: V2[]; readonly over: readonly number[]; readonly cut: readonly number[] }
/** The ring's radius: outside the capital's suburbs. */
const clearM = (world: World, enemy: number): number => AXES.capitalClearM + homeGrowM(world, enemy);
const exits = new WeakMap<World, Map<number, Exits>>();
function exitsOf(world: World, enemy: number): V2[] {
  let mine = exits.get(world);
  if (!mine) exits.set(world, (mine = new Map()));
  const { cut, sites } = ledger(world);
  let e = mine.get(enemy);
  if (!e || e.over.some((i) => cut[i]) || e.cut.some((i) => !cut[i])) {
    const over = new Set<number>();
    const seen = (way: readonly V2[]): void => { for (const s of sites) if (!cut[s.id] && !over.has(s.id) && goesOver(way, s)) over.add(s.id); };
    const at = exitPosts(world, enemy, clearM(world, enemy), seen).map((p) => ({ ...p.pos }));
    mine.set(enemy, (e = { at, over: [...over], cut: sites.filter((s) => cut[s.id]).map((s) => s.id) }));
  }
  return e.at;
}
/** Does the way pass within half a deck's length of the bridge's middle (a way over it goes through the middle)? */
const goesOver = (way: readonly V2[], s: { readonly x: number; readonly z: number; readonly length: number }): boolean =>
  way.some((p, i) => i > 0 && segDist(s, way[i - 1], p) <= s.length / 2);

/** `from`: the direction from the capital toward the side that lays the siege (rad). */
export function siegeRing(world: World, enemy: number, from: number, depthM: number): Area[] {
  const c = world.hqPos(enemy);
  const r = clearM(world, enemy);
  const off = (p: V2): number => { const a = Math.atan2(p.z - c.z, p.x - c.x) - from; return Math.abs(Math.atan2(Math.sin(a), Math.cos(a))); };
  const outs = exitsOf(world, enemy).filter((p) => off(p) > SIEGE_RING.ownWayRad);
  const far = [SIEGE_RING.farRad, -SIEGE_RING.farRad].map((a) => ({ x: c.x + Math.cos(from + a) * r, z: c.z + Math.sin(from + a) * r }))
    .filter((p) => !outs.some((q) => dist(p, q) < r));
  return [...outs, ...far].slice(0, SIEGE_RING.posts).map((p) => ({ a: { ...p }, b: { ...p }, depthM }));
}
