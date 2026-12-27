import { pointSeen } from '../fogview';
import { shellable } from '../observation';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { SEA_SIGHT } from './navy';

/**
 * WHAT ON LAND IS WORTH THE GUNS OF A SHIP: enemies in sight that stand close together, and the enemy's works. One list for each side, looked
 * up every other second: fleetPlan.ts sends ships to it, navalFire.ts fires at what of it lies within reach of a ship on any other task.
 */
export const SHORE = {
  /** Nothing farther than this from the side of the land is asked about (m); the guns' own reach decides. */
  reachM: 900,
  /** Troops within a square of this size are one mark (m); the fewest of them, and their least worth (population; moving ones count `moving`). */
  clumpM: 45, least: 2, worth: 6, moving: 0.6, dugIn: 1.3,
  /** A factory, recruiting office or depot, in the same measure. */
  works: 18,
  lookS: 2, most: 40,
} as const;

/** `fixed`: it will still be there when a ship has come. */
export interface Mark { readonly at: V2; readonly worth: number; readonly fixed: boolean }

const seen = new WeakMap<World, { at: number; marks: readonly Mark[] }[]>();

export function shoreMarks(world: World, f: number): readonly Mark[] {
  let all = seen.get(world);
  if (!all) seen.set(world, (all = []));
  const now = Math.floor(world.time / SHORE.lookS);
  const had = all[f];
  if (had && had.at === now) return had.marks;
  const marks = look(world, f);
  all[f] = { at: now, marks };
  return marks;
}

function look(world: World, f: number): Mark[] {
  const l = world.map.sea?.land;
  if (!l) return [];
  const inland = (p: V2): boolean => Math.min(p.x - l.x0, l.x1 - p.x, p.z - l.z0, l.z1 - p.z) > SHORE.reachM;
  // (a work is seen by the troops and from the ships of the side, as a unit is)
  const inSight = (p: V2): boolean => pointSeen(world, f, p) || world.ships.some((u) => u.owner === f && u.hp > 0 && dist(u.pos, p) <= u.def.vision && world.terrain.los(u.pos.x, u.y + SEA_SIGHT.mastM, u.pos.z, p.x, world.terrain.heightAt(p.x, p.z) + 8, p.z));
  const c = SHORE.clumpM;
  const cells = new Map<number, { x: number; z: number; v: number; n: number }>();
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.rail || !world.isHostile(f, u.owner) || inland(u.pos) || !shellable(world, f, u)) continue;
    const v = Math.max(1, u.def.population) * (u.fixed || u.fortId !== null ? SHORE.dugIn : u.moving ? SHORE.moving : 1);
    const k = Math.floor(u.pos.z / c) * 4096 + Math.floor(u.pos.x / c);
    const e = cells.get(k);
    if (e) { e.x += u.pos.x * v; e.z += u.pos.z * v; e.v += v; e.n++; } else cells.set(k, { x: u.pos.x * v, z: u.pos.z * v, v, n: 1 });
  }
  const out: Mark[] = [];
  for (const e of cells.values()) if (e.n >= SHORE.least && e.v >= SHORE.worth) out.push({ at: { x: e.x / e.v, z: e.z / e.v }, worth: e.v, fixed: false });
  for (const b of world.econ) if (!b.ruined && b.hp > 0 && b.owner >= 0 && world.isHostile(f, b.owner) && !inland(b.pos) && inSight(b.pos)) out.push({ at: { x: b.pos.x, z: b.pos.z }, worth: SHORE.works, fixed: true });
  out.sort((a, b) => b.worth - a.worth);
  return out.slice(0, SHORE.most);
}
