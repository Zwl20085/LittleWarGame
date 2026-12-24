import { isSupplyTruck } from './formulas';
import { hostileMask } from './spatial';
import { crossings } from './terrainai';
import { TOW } from './tow';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E, PLACEMENT BY SECTORS (docs/STAGE_E_SPEC.md section 4.3). What `sectors.support` asks:
 *
 *  - SEPARATE QUOTAS: a manned sector takes `mg` machine guns, `at` anti-tank guns and `SECTORS.supportDeep`
 *    indirect weapons. Before, MGs and AT guns shared `SECTORS.supportLine` by distance alone. `at` is `atArmour`
 *    where the side knows of enemy armour in front of the sector, and 0 where no ground in front of it is passable
 *    for a tank (`tankGround`).
 *  - THE AT GUN'S PLACE (`atPost`): of the candidates along and behind the stand line, the one from which most of
 *    the ground a tank can come over is seen, with cover, a shot along the line and a reverse slope as bonuses; a
 *    truck must be able to stand within `TOW.pushMaxM` of it (the gun is towed there) and it is not at a crossing mouth.
 *  - TENURE (`keeps`): a support weapon keeps its sector and its post for `tenureS` after it was seated, and does
 *    not move within `quietS` of its last shot; an AT gun moves only for a place better by `betterBy`. Whole-war
 *    data: MGs spent 80 % of their time moving, 14 % setting up and about 1 % firing.
 *
 * Pure readers: nothing here writes a unit. `SUPPORT.on` false: the 6.0 behaviour before this file.
 */
export const SUPPORT = {
  on: true,
  mg: 2,
  at: 1,
  atArmour: 2,
  /** The AT gun's place is chosen by what it sees (`atPost`). False: the quotas stand, the gun takes the support place of the line as before stage E 4.3. */
  atPlace: true,
  /** Enemy armour the side knows of within this of the sector's middle, in front of it (m). */
  armourM: 700,
  /** Tank ground: these bearings off the facing (deg) at these distances (m); a sample counts when a medium tank can stand there and it is seen from the place. */
  bearingsDeg: [-50, -25, 0, 25, 50],
  rangesM: [50, 100, 150, 200],
  /** Candidates: along the sector's middle (m) x set back from the stand line (m). */
  alongM: [-80, -40, 0, 40, 80],
  backM: [15, 40, 70],
  /** Bonuses: cover (forest, house wall, trench bay) at the place; the gun looks ALONG the line (its bearing to the ground `frontM` before the sector's middle is `flankDeg` off the facing); behind a crest (`crestM` higher `crestAheadM` ahead) with the 100 m samples still seen. */
  wCover: 0.3,
  wFlank: 0.3,
  flankDeg: 45,
  frontM: 60,
  wCrest: 0.2,
  crestAheadM: 25,
  crestM: 1.5,
  /** No candidate within this of a crossing mouth (m). */
  crossingM: 40,
  /** A set gun moves only for a place better by this, and no support weapon within `quietS` of its last shot. */
  betterBy: 0.4,
  quietS: 60,
  /** A support weapon keeps its sector and post this long after it was seated (s), unless its stand line moved more than `moveM`. */
  tenureS: 90,
  moveM: 150,
  /** Free AT guns stand with the operational reserve (defence.ts fitReserve); a sector short of its quota draws on them. */
  atReserve: true,
  /** An axis of the HQ is followed by up to this many free AT guns, `axisBehindM` behind its head; a new place only when the head moved `axisStepM`. */
  axisGuns: 2,
  axisBehindM: 250,
  axisStepM: 150,
  axisReachM: 900,
  /**
   * ONE HOLDER AT A TIME, across the sectors and the axes (`gunTaken`): an AT gun that either of them took is not
   * taken by the other for `tenureS`, an axis takes a gun that has had a holder only within `axisNearM` of its tail
   * (a first take: `axisReachM`), and an axis that ends hands its guns straight to the nearest sector short of its
   * quota (sectors.adoptGun) instead of leaving them without a holder. Before (crew trace, 2026-12-24): a gun's
   * intent went sector -> axis -> none -> sector within 16 s, with goals 400 - 900 m apart. `false`: as before.
   */
  oneHolder: true,
  /** The tenure half of it (not taken by the other holder for `tenureS`). OFF: tenure and handover between commands are the command priority mechanism's (unitIntent.transfer); this stays only as the switch to compare with. */
  holderTenure: false,
  axisNearM: 300,
};

export type SupportClass = 'mg' | 'deep' | 'at';
const INDIRECT = new Set(['mortar', 'howitzer']);
export const supportClass = (u: Unit): SupportClass => (INDIRECT.has(u.def.id) ? 'deep' : SUPPORT.on && u.def.id === 'at_gun' ? 'at' : 'mg');

interface Place { readonly standMid: V2; readonly facing: number }

const tankNav = (world: World): ReturnType<World['nav']> => world.nav(true, world.data.units.get('medium_tank')?.maxSlopeDeg ?? 31);

/** Share of the samples in front of `at` (facing `facing`) that a tank can stand on and that are seen from `at`; `seenAt100`: of the 100 m samples. */
export function tankGround(world: World, at: V2, facing: number): { share: number; passable: number; seenAt100: number } {
  const t = world.terrain;
  const nav = tankNav(world);
  const eye = t.heightAt(at.x, at.z) + 1.2;
  let seen = 0;
  let pass = 0;
  let at100 = 0;
  let n = 0;
  for (const b of SUPPORT.bearingsDeg) for (const r of SUPPORT.rangesM) {
    const a = facing + (b * Math.PI) / 180;
    const p = { x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r };
    n++;
    if (!t.inBounds(p.x, p.z) || !nav.passable(p)) continue;
    pass++;
    if (!t.los(at.x, eye, at.z, p.x, t.heightAt(p.x, p.z) + 1.5, p.z)) continue;
    seen++;
    if (r === 100) at100++;
  }
  return { share: seen / n, passable: pass / n, seenAt100: at100 };
}

const grounds = new WeakMap<object, { key: string; passable: number }>();
const keyOf = (s: Place): string => `${Math.round(s.standMid.x / 20)},${Math.round(s.standMid.z / 20)},${Math.round(s.facing * 8)}`;

/** How many AT guns the sector takes: 0 without tank ground in front, `atArmour` with known enemy armour opposite, else `at`. */
export function atQuota(world: World, f: Faction, s: Place): number {
  let g = grounds.get(s);
  const key = keyOf(s);
  if (!g || g.key !== key) grounds.set(s, (g = { key, passable: tankGround(world, s.standMid, s.facing).passable }));
  if (g.passable <= 0) return 0;
  const fx = Math.cos(s.facing);
  const fz = Math.sin(s.facing);
  for (const e of world.spatial.queryOwners(s.standMid.x, s.standMid.z, SUPPORT.armourM, hostileMask(world, f.id))) {
    if (e.hp > 0 && e.def.kind === 'vehicle' && !isSupplyTruck(e.def) && e.primary !== null && world.knows(f.id, e) && (e.pos.x - s.standMid.x) * fx + (e.pos.z - s.standMid.z) * fz > 0) return SUPPORT.atArmour;
  }
  return SUPPORT.at;
}

/** The score of one place for an AT gun of the sector, or -1 when a gun cannot be brought there. */
export function atScore(world: World, s: Place, p: V2): number {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z)) return -1;
  // (towed: a truck stands within the push distance; not in the mouth of a crossing, where the traffic goes)
  if (!world.nav(true, TOW.slopeDeg, true).nearestPassable(p, TOW.pushMaxM)) return -1;
  if (!world.nav(false, 35).nearestPassable(p, 6)) return -1;
  for (const c of crossings(world)) if (dist(c.pos, p) <= SUPPORT.crossingM) return -1;
  const g = tankGround(world, p, s.facing);
  let score = g.share;
  if (t.coverAt(p.x, p.z) > 0) score += SUPPORT.wCover;
  const fx = Math.cos(s.facing);
  const fz = Math.sin(s.facing);
  const kill = { x: s.standMid.x + fx * SUPPORT.frontM, z: s.standMid.z + fz * SUPPORT.frontM };
  const len = Math.max(1, dist(p, kill));
  const cos = ((kill.x - p.x) * fx + (kill.z - p.z) * fz) / len;
  if (cos <= Math.cos((SUPPORT.flankDeg * Math.PI) / 180)) score += SUPPORT.wFlank;
  const ahead = t.heightAt(p.x + fx * SUPPORT.crestAheadM, p.z + fz * SUPPORT.crestAheadM);
  if (ahead - t.heightAt(p.x, p.z) >= SUPPORT.crestM && g.seenAt100 >= 2) score += SUPPORT.wCrest;
  return score;
}

const bests = new WeakMap<object, { key: string; list: { at: V2; score: number }[] }>();

/** The candidates of the sector, the best first (cached until the sector's line moves). */
export function atCandidates(world: World, s: Place): readonly { at: V2; score: number }[] {
  const key = keyOf(s);
  let b = bests.get(s);
  if (b && b.key === key) return b.list;
  const fx = Math.cos(s.facing);
  const fz = Math.sin(s.facing);
  const list: { at: V2; score: number }[] = [];
  for (const al of SUPPORT.alongM) for (const bk of SUPPORT.backM) {
    const at = { x: s.standMid.x - fz * al - fx * bk, z: s.standMid.z + fx * al - fz * bk };
    const score = atScore(world, s, at);
    if (score >= 0) list.push({ at, score });
  }
  // (of equals: the one nearest the middle, then the one nearest the line)
  list.sort((p, q) => q.score - p.score || dist(p.at, s.standMid) - dist(q.at, s.standMid));
  bests.set(s, (b = { key, list }));
  return list;
}

/**
 * The place of AT gun number `i` of the sector (0: the best candidate, 1: the best at least 60 m from it, ...), or
 * `cur` when the gun is set there and the best is not better by `betterBy`. Null: no candidate (the caller's own rule).
 */
export function atPost(world: World, s: Place, i: number, cur: V2 | undefined): V2 | null {
  if (!SUPPORT.atPlace) return null;
  const list = atCandidates(world, s);
  if (list.length === 0) return null;
  const picked: { at: V2; score: number }[] = [];
  for (const c of list) {
    if (picked.every((p) => dist(p.at, c.at) >= 60)) picked.push(c);
    if (picked.length > i) break;
  }
  const best = picked[Math.min(i, picked.length - 1)];
  if (cur) {
    const mine = atScore(world, s, cur);
    if (mine >= 0 && best.score < mine + SUPPORT.betterBy) return cur;
  }
  return best.at;
}

/** When an AT gun was last taken by a holder (a sector or an axis), and by which kind. Not data: forgotten, the gun is taken as a new one. */
const taken = new WeakMap<Unit, { at: number; by: 'sector' | 'axis' }>();
export function gunTaken(world: World, u: Unit, by: 'sector' | 'axis'): void { if (u.def.id === 'at_gun') taken.set(u, { at: world.time, by }); }
/** May `by` take this free gun now? Not within `tenureS` of the other's take. */
export function gunFree(world: World, u: Unit, by: 'sector' | 'axis'): boolean {
  const t = taken.get(u);
  return !SUPPORT.on || !SUPPORT.oneHolder || !SUPPORT.holderTenure || !t || t.by === by || world.time - t.at >= SUPPORT.tenureS;
}
export const gunHadHolder = (u: Unit): boolean => taken.has(u);

/** A support weapon seated at `since` on a post laid for the stand middle `mid0`: does it keep its sector and post now? */
export function keeps(world: World, u: Unit, since: number | undefined, mid0: V2 | undefined, mid: V2): boolean {
  if (!SUPPORT.on || since === undefined) return false;
  if (mid0 && dist(mid0, mid) > SUPPORT.moveM) return false;
  return world.time - since < SUPPORT.tenureS || world.time - u.lastFiredAt < SUPPORT.quietS;
}
