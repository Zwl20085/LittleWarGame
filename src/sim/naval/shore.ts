import { fieldTargets, isField } from '../airfields';
import { AIRFIELD } from '../airTable';
import { pointSeen } from '../fogview';
import { isMissile } from '../indirectTable';
import { shellable } from '../observation';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { SEA_SIGHT } from './navy';

/**
 * WHAT ON LAND IS WORTH THE GUNS OF A SHIP: enemies that stand close together, and the enemy's works. One list for each side, looked
 * up every other second: fleetPlan.ts sends ships to it, navalFire.ts fires at the first of it that lies within reach of a ship on any other task.
 */
export const SHORE = {
  /** Nothing farther than this from the side of the land is asked about (m); the guns' own reach decides. */
  reachM: 1300,
  /** No ship lays its guns nearer than this to a hostile headquarters (m): a capital falls to the army. */
  hqClearM: 260,
  /** Troops within a square of this size are one mark (m); the fewest of them, and their least worth (two squads or a tank: most of what is in sight on a coast stands no closer; population; moving ones count `moving`, those not in sight now `hidden`). */
  clumpM: 90, least: 1, worth: 3, moving: 0.6, dugIn: 1.3, hidden: 0.6,
  /** A factory, recruiting office or depot, in the same measure. */
  works: 18,
  /** A missile truck in sight, alone or not. It is fired at before all else (it hits from beyond the reach of a battery and is soon gone), but calls a squadron from afar no more than a clump of troops does. */
  launcher: 12,
  lookS: 2, most: 40,
} as const;

/** `fixed`: it will still be there when a ship has come; `seen`: in sight now (only that is fired at), else known to have been there; `truck`: a missile truck (always in sight). */
export interface Mark { readonly at: V2; readonly worth: number; readonly fixed: boolean; readonly seen: boolean; readonly truck: boolean }

/** Is `p` too near a headquarters hostile to `f` for the guns of a ship? */
export const nearHq = (world: World, f: number, p: V2): boolean => world.factions.some((o) => o.alive && world.isHostile(f, o.id) && dist(world.hqPos(o.id), p) < SHORE.hqClearM);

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
  const out: Mark[] = [];
  const trucks: Mark[] = [];
  const free = (p: V2): boolean => !nearHq(world, f, p);
  const cells = new Map<number, { x: number; z: number; v: number; n: number; seen: boolean }>();
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.rail || !world.isHostile(f, u.owner) || inland(u.pos)) continue;
    const sees = shellable(world, f, u);
    if (sees && isMissile(u)) { if (free(u.pos)) trucks.push({ at: { x: u.pos.x, z: u.pos.z }, worth: SHORE.launcher, fixed: false, seen: true, truck: true }); continue; }
    const p = sees || world.knows(f, u) ? u.pos : world.lastSeen[f]?.get(u.id)?.pos;
    if (!p) continue;
    const v = Math.max(1, u.def.population) * (u.fixed || u.fortId !== null ? SHORE.dugIn : u.moving ? SHORE.moving : 1) * (sees ? 1 : SHORE.hidden);
    const k = (Math.floor(p.z / c) * 4096 + Math.floor(p.x / c)) * 2 + (sees ? 1 : 0);
    const e = cells.get(k);
    if (e) { e.x += p.x * v; e.z += p.z * v; e.v += v; e.n++; } else cells.set(k, { x: p.x * v, z: p.z * v, v, n: 1, seen: sees });
  }
  for (const e of cells.values()) if (e.n >= SHORE.least && e.v >= SHORE.worth && free({ x: e.x / e.v, z: e.z / e.v })) out.push({ at: { x: e.x / e.v, z: e.z / e.v }, worth: e.v, fixed: false, seen: e.seen, truck: false });
  for (const b of world.econ) if (!isField(b) && !b.ruined && b.hp > 0 && b.owner >= 0 && world.isHostile(f, b.owner) && !inland(b.pos) && free(b.pos) && inSight(b.pos)) out.push({ at: { x: b.pos.x, z: b.pos.z }, worth: SHORE.works, fixed: true, seen: true, truck: false });
  for (const w of fieldTargets(world, f, inSight)) if (!inland(w.pos) && free(w.pos)) out.push({ at: { x: w.pos.x, z: w.pos.z }, worth: (SHORE.works * w.v) / AIRFIELD.worth, fixed: true, seen: true, truck: false });
  out.sort((a, b) => b.worth - a.worth);
  // (what nobody sees now does not crowd out what can be fired at)
  return [...trucks, ...out.filter((k) => k.seen).slice(0, SHORE.most), ...out.filter((k) => !k.seen).slice(0, SHORE.most)];
}
