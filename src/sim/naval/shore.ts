import { isField } from '../airfields';
import { pointSeen } from '../fogview';
import { isMissile } from '../indirectTable';
import { shellable } from '../observation';
import { fairGame } from '../pactRules';
import { bySquares, thingsSeen, worthTo, type Spot, type Takes } from '../targetWorth';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { SEA_SIGHT } from './navy';

/**
 * WHAT ON LAND IS WORTH THE GUNS OF A SHIP: enemies that stand close together, the enemy's works, his forward dumps and his airfields. One list for each side, looked
 * up every other second: fleetPlan.ts sends ships to it, navalFire.ts fires at the first of it that lies within reach of a ship on any other task.
 */
export const SHORE = {
  /** Nothing farther than this from the side of the land is asked about (m); the guns' own reach decides. */
  reachM: 1300,
  /** No ship lays its guns nearer than this to a hostile headquarters (m): a capital falls to the army. */
  hqClearM: 260,
  /** What her shells take (targetWorth.ts). Troops within a square of this size are one mark (m), from this worth on (two squads, a gun or a tank: most of what is in sight on a coast stands no closer); those dug in count for more, those not in sight now for less. */
  takes: { lossShare: 1, armourShare: 0.65, gunShare: 0.75 } as Takes, clumpM: 90, worth: 85, dugIn: 1.3, hidden: 0.6,
  /** A factory, recruiting office or depot; and so many times its worth a forward dump or an airfield: what stands there still does so when the ship has come, and she shells it until it is gone. */
  works: 720, things: 4,
  /** A missile truck in sight, alone or not. It is fired at before all else (it hits from beyond the reach of a battery and is soon gone), but calls a squadron from afar no more than a clump of troops does. */
  launcher: 480,
  lookS: 2, most: 40,
} as const;

/** `fixed`: it will still be there when a ship has come; `seen`: in sight now (only that is fired at), else known to have been there; `truck`: a missile truck (always in sight). */
export interface Mark { readonly at: V2; /** In unit prices. */ readonly worth: number; readonly fixed: boolean; readonly seen: boolean; readonly truck: boolean }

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
  const out: Mark[] = [];
  const trucks: Mark[] = [];
  const free = (p: V2): boolean => !nearHq(world, f, p);
  const now: Spot[] = [];
  const known: Spot[] = [];
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.rail || !fairGame(world, f, u.owner) || inland(u.pos)) continue;
    const sees = shellable(world, f, u);
    if (sees && isMissile(u)) { if (free(u.pos)) trucks.push({ at: { x: u.pos.x, z: u.pos.z }, worth: SHORE.launcher, fixed: false, seen: true, truck: true }); continue; }
    const p = sees || world.knows(f, u) ? u.pos : world.lastSeen[f]?.get(u.id)?.pos;
    if (!p) continue;
    const v = worthTo(u, SHORE.takes, sees) * (u.fixed || u.fortId !== null ? SHORE.dugIn : 1) * (sees ? 1 : SHORE.hidden);
    if (v > 0) (sees ? now : known).push({ pos: p, v });
  }
  for (const seen of [true, false]) for (const { pos: at, v } of bySquares(seen ? now : known, SHORE.clumpM)) if (v >= SHORE.worth && free(at)) out.push({ at, worth: v, fixed: false, seen, truck: false });
  for (const b of world.econ) if (!isField(b) && !b.ruined && b.hp > 0 && fairGame(world, f, b.owner) && !inland(b.pos) && free(b.pos) && inSight(b.pos)) out.push({ at: { x: b.pos.x, z: b.pos.z }, worth: SHORE.works, fixed: true, seen: true, truck: false });
  for (const t of thingsSeen(world, f, inSight)) if (!inland(t.pos) && free(t.pos)) out.push({ at: { x: t.pos.x, z: t.pos.z }, worth: SHORE.things * t.v, fixed: true, seen: true, truck: false });
  out.sort((a, b) => b.worth - a.worth);
  // (what nobody sees now does not crowd out what can be fired at)
  return [...trucks, ...out.filter((k) => k.seen).slice(0, SHORE.most), ...out.filter((k) => !k.seen).slice(0, SHORE.most)];
}
