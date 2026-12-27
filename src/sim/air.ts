import { AIR, type PlaneKind } from './airTable';
import { thinkAir } from './airPlan';
import { resolveBlast } from './damage';
import { trySpend } from './economy';
import { bombAtSea, ownHullNear, seaAaOver, seenHull, shipsUnder } from './naval/airSea';
import { spares } from './pactRules';
import { freeM } from './purse';
import { Ground } from './terrain';
import type { Faction, Unit } from './types';
import { DEG, angleDiff, clamp, dist, headingTo, turnToward, type V2 } from './vec';
import { besideWonder, clearanceM, flownRound, roundWonder } from './wonder';
import type { World } from './world';

/**
 * 6.1 AIRCRAFT IN FLIGHT. An aircraft is no unit: nothing that deals, feeds, moves or counts units knows of it (`World.planes`, as the
 * trains are the railway's). It belongs to the HQ, stands at its capital, and its one circle is ended by facts:
 *
 *   refit   paid for (refitM), then worked on: ready after refitS
 *   ready   waits for a place to go to (airPlan.ts, or the player's order)
 *   out     on its way; an attacker lets its bombs go over the aim, or finds nobody there and turns back with them
 *   over    a recon aircraft circles its place while the fuel lasts
 *   home    on its way back; it lands and is refitted
 *
 * It is lost by anti-aircraft fire only. What a recon aircraft sees, its side sees (sim.updateVisibility, fireMission.placeSeen).
 */
export type PlaneState = 'refit' | 'ready' | 'out' | 'over' | 'home';

/** A bomb in the air (`World.bombs`): where it will fall and when, from which height, and whose it is. */
export interface Bomb { readonly owner: number; readonly x: number; readonly z: number; readonly y: number; readonly at: number; readonly heading: number }

export interface Plane {
  readonly id: number;
  readonly owner: number;
  readonly kind: PlaneKind;
  state: PlaneState;
  x: number;
  z: number;
  y: number;
  px: number;
  pz: number;
  py: number;
  heading: number;
  hp: number;
  /** Work left (s) while refitting (`paid`), fuel left (s) in the air. */
  left: number;
  paid: boolean;
  aim: V2 | null;
  /** Whom it goes for: the aim follows him while he is seen. */
  targetId: number | null;
  bombs: number;
  /** Ordered by the player: the place itself is the target, seen or not. */
  ordered: boolean;
}

/** What a side has said about its aircraft. */
export interface AirOrders {
  /** The staff buys and sends them (default); off: only the player does. */
  auto: boolean;
  /** The player's place for the recon aircraft (null: the staff's choice). */
  recon: V2 | null;
  /** The place his next strike goes to, as soon as an attacker is ready (null: none). */
  strike: V2 | null;
}

export const newAirOrders = (): AirOrders => ({ auto: true, recon: null, strike: null });

const airborne = (p: Plane): boolean => p.state === 'out' || p.state === 'over' || p.state === 'home';
export const inTheAir = airborne;

/** Where the aircraft of a side stand. */
export const airfield = (world: World, f: number): V2 => world.cityOf(f).exit;

export const planesOf = (world: World, f: number, kind?: PlaneKind): Plane[] => world.planes.filter((p) => p.owner === f && (!kind || p.kind === kind));

export type AirFail = 'LOCKED' | 'MAX_LEVEL' | 'INSUFFICIENT_P' | 'INSUFFICIENT_M';

/** Buys one: it is refitted first, and that first refit is in the price. */
export function buyPlane(world: World, f: Faction, kind: PlaneKind): AirFail | null {
  const r = AIR.rows[kind];
  if (world.time < AIR.unlockS) return 'LOCKED';
  if (planesOf(world, f.id, kind).length >= r.most) return 'MAX_LEVEL';
  const paid = trySpend(f, r.buyP, r.buyM);
  if (!paid.ok) return paid.reason;
  const at = airfield(world, f.id);
  const y = world.terrain.heightAt(at.x, at.z);
  world.planes.push({
    id: world.planeSeq++, owner: f.id, kind, state: 'refit', x: at.x, z: at.z, y, px: at.x, pz: at.z, py: y, heading: 0, hp: r.hp, left: r.refitS, paid: true,
    aim: null, targetId: null, bombs: 0, ordered: false,
  });
  return null;
}

/** Sends a ready aircraft to `aim`. */
export function sendPlane(p: Plane, aim: V2, targetId: number | null, ordered: boolean): void {
  p.state = 'out';
  p.aim = { x: aim.x, z: aim.z };
  p.targetId = targetId;
  p.ordered = ordered;
  p.heading = headingTo(p, aim);
  p.left = AIR.rows[p.kind].fuelS;
}

/** Every tick: flight, bombs. */
export function airTick(world: World): void {
  for (const p of world.planes) {
    p.px = p.x;
    p.pz = p.z;
    p.py = p.y;
    if (airborne(p)) fly(world, p);
  }
  burst(world);
}

/** Once a second: anti-aircraft fire, the work on the ground, and the staff. */
export function airSecond(world: World): void {
  for (const p of world.planes) if (airborne(p)) shotAt(world, p);
  for (let i = world.planes.length - 1; i >= 0; i--) {
    const p = world.planes[i];
    if (p.hp > 0 && world.factions[p.owner].alive) continue;
    world.planes.splice(i, 1);
  }
  for (const f of world.factions) {
    if (!f.alive) continue;
    if (!f.airMet && world.planes.some((p) => airborne(p) && world.isHostile(f.id, p.owner) && knowsPlane(world, f.id, p))) f.airMet = true;
    for (const p of world.planes) if (p.owner === f.id && p.state === 'refit') refit(f, p);
    thinkAir(world, f);
  }
}

function refit(f: Faction, p: Plane): void {
  const r = AIR.rows[p.kind];
  if (!p.paid) {
    // (the staff's aircraft wait for what is not saved for something else)
    if (f.air.auto && freeM(f) < r.refitM) return;
    if (!trySpend(f, 0, r.refitM).ok) return;
    p.paid = true;
  }
  p.left -= 1;
  if (p.left > 0) return;
  p.state = 'ready';
  p.hp = r.hp;
  p.bombs = p.kind === 'attack' ? AIR.bombs : 0;
}

/** How fast an aircraft climbs and sinks (m/s). */
const CLIMB_MPS = 14;
/** It reads the ground ahead at this spacing (m). */
const AHEAD_M = 90;

function fly(world: World, p: Plane): void {
  const r = AIR.rows[p.kind];
  const base = airfield(world, p.owner);
  p.left -= world.dt;
  // (what it takes to get home, with a turn to it)
  if (p.state !== 'home' && p.left <= dist(p, base) / r.speed + 180 / r.turnDegps) p.state = 'home';
  let to: V2 = base;
  if (p.state === 'out' && p.aim) {
    if (p.kind === 'recon') {
      if (dist(p, p.aim) <= AIR.orbitM * 1.3) p.state = 'over';
      to = p.aim;
    } else to = attack(world, p);
  }
  if (p.state === 'over' && p.aim) {
    // the next point of the circle, a little way round from where it is
    const a = Math.atan2(p.z - p.aim.z, p.x - p.aim.x) + 0.6;
    to = { x: p.aim.x + Math.cos(a) * AIR.orbitM, z: p.aim.z + Math.sin(a) * AIR.orbitM };
  }
  if (p.state === 'home') to = base;
  const wonder = world.terrain.def.features?.find((f) => f.kind === 'wonder');
  if (wonder && flownRound(wonder)) to = roundWonder(wonder, p, to);
  p.heading = turnToward(p.heading, headingTo(p, to), r.turnDegps * DEG * world.dt);
  p.x = clamp(p.x + Math.cos(p.heading) * r.speed * world.dt, 2, world.terrain.width - 2);
  p.z = clamp(p.z + Math.sin(p.heading) * r.speed * world.dt, 2, world.terrain.depth - 2);
  if (wonder && flownRound(wonder)) Object.assign(p, besideWonder(wonder, p));
  // It climbs from the field and comes down to it; over the land it keeps its height above the ground.
  const near = clamp(dist(p, base) / 260, 0.04, 1);
  // A slope or a wonder ahead can rise faster than it climbs: it begins in time to pass over.
  const rise = CLIMB_MPS / r.speed;
  const ground = (d: number): number => world.terrain.heightAt(clamp(p.x + Math.cos(p.heading) * d, 0, world.terrain.width), clamp(p.z + Math.sin(p.heading) * d, 0, world.terrain.depth));
  let want = ground(0) + r.altM * near;
  const reach = p.state === 'home' ? dist(p, base) : Infinity;
  // (home from high ground it sinks in time to be down at its field)
  if (p.state === 'home') want = Math.min(want, world.terrain.heightAt(base.x, base.z) + r.altM * 0.04 + reach * rise * 0.8);
  for (let d = AHEAD_M; d <= Math.min(reach, AHEAD_M * 14); d += AHEAD_M) want = Math.max(want, ground(d) + r.altM * 0.5 - d * rise);
  if (wonder && !flownRound(wonder)) want = Math.max(want, world.terrain.heightAt(wonder.pos.x, wonder.pos.z) + clearanceM(wonder, p.x, p.z, rise));
  p.y += clamp(want - p.y, -CLIMB_MPS * world.dt, CLIMB_MPS * world.dt);
  // (never into the hillside, however steep)
  p.y = Math.max(p.y, ground(0) + r.altM * near * 0.25);
  if (p.state === 'home' && dist(p, base) <= (r.speed / (r.turnDegps * DEG)) * 0.6) land(world, p, base);
}

function land(world: World, p: Plane, base: V2): void {
  p.x = p.px = base.x;
  p.z = p.pz = base.z;
  p.y = p.py = world.terrain.heightAt(base.x, base.z);
  p.aim = null;
  p.targetId = null;
  p.ordered = false;
  p.state = 'refit';
  p.paid = false;
  p.left = AIR.rows[p.kind].refitS;
}

const SC: Unit[] = [];

/** The enemy an attacker still finds at its aim: his own target, else whoever is seen there. */
function stillThere(world: World, p: Plane): Unit | null {
  const own = p.targetId !== null ? world.unitAlive(p.targetId) : null;
  const sees = (u: Unit): boolean => u.hp > 0 && world.isHostile(p.owner, u.owner) && !spares(world, p.owner, u.owner) && world.visibleTo[p.owner].has(u.id);
  if (own && sees(own)) return own;
  let best: Unit | null = null;
  let bd = AIR.aimReachM as number;
  for (const u of world.spatial.query(p.aim!.x, p.aim!.z, AIR.aimReachM, SC)) {
    const d = dist(u.pos, p.aim!);
    if (d < bd && sees(u)) { best = u; bd = d; }
  }
  return best ?? seenHull(world, p.owner, p.aim!);
}

/** Is somebody of ours, or of a side that is no enemy, too near to the aim? (Also of one that this side leaves alone for now.) */
export function friendsNear(world: World, f: number, at: V2): boolean {
  for (const u of world.spatial.query(at.x, at.z, AIR.safeM, SC)) if (u.hp > 0 && (!world.isHostile(f, u.owner) || spares(world, f, u.owner))) return true;
  return ownHullNear(world, f, at);
}

/** An attacker on its way in: returns the point it flies to; lets the bombs go when they will fall on the aim. */
function attack(world: World, p: Plane): V2 {
  const aim = p.aim!;
  const r = AIR.rows.attack;
  if (!p.ordered && (world.tick + p.id) % 10 === 0) {
    const u = stillThere(world, p);
    if (!u) { p.state = 'home'; return aim; }
    p.targetId = u.id;
    aim.x = u.pos.x;
    aim.z = u.pos.z;
  }
  const d = dist(p, aim);
  const lead = r.speed * AIR.bombFallS;
  const off = Math.abs(angleDiff(p.heading, headingTo(p, aim)));
  if (d <= lead && off <= 0.35) {
    if (friendsNear(world, p.owner, aim)) {
      if (p.ordered) world.note(p.owner, 'log.bombsHeld', { x: Math.round(aim.x), z: Math.round(aim.z) }, 'warn');
      p.state = 'home';
      return aim;
    }
    for (let k = 0; k < p.bombs; k++) {
      const along = (k - (p.bombs - 1) / 2) * AIR.bombGapM;
      world.bombs.push({
        owner: p.owner, heading: p.heading,
        x: aim.x + Math.cos(p.heading) * along + world.rngCombat.normal() * AIR.bombSigmaM,
        z: aim.z + Math.sin(p.heading) * along + world.rngCombat.normal() * AIR.bombSigmaM,
        y: p.y, at: world.time + AIR.bombFallS + k * 0.2,
      });
    }
    p.bombs = 0;
    p.state = 'home';
    return aim;
  }
  // Too near to turn onto it any more: straight on, and round again from farther out.
  const circle = (2 * r.speed) / (r.turnDegps * DEG);
  if (d < circle && off > 0.35) return { x: p.x + Math.cos(p.heading) * 100, z: p.z + Math.sin(p.heading) * 100 };
  return aim;
}

function burst(world: World): void {
  for (let i = world.bombs.length - 1; i >= 0; i--) {
    const b = world.bombs[i];
    if (world.time < b.at) continue;
    world.bombs.splice(i, 1);
    const at = { x: b.x, y: world.terrain.heightAt(b.x, b.z), z: b.z };
    const splash = world.data.artySplash ?? 1;
    resolveBlast(world, at, AIR.bombRadiusM * splash, AIR.bombPower, AIR.bombSuppression, b.owner, 'air_bomb', 'shell', null, 'plane');
    bombAtSea(world, at, AIR.bombRadiusM, b.owner);
  }
}

/** Anti-aircraft guns that can fire at (x, z) now, of the sides hostile to `owner`. */
function gunsOn(world: World, owner: number, at: V2, visit: (u: Unit, row: { rangeM: number; dps: number; ammo: number }) => void): void {
  for (const u of world.spatial.query(at.x, at.z, AIR.aa.aa_gun!.rangeM, SC)) {
    const row = AIR.aa[u.def.id];
    if (!row || u.hp <= 0 || u.ammo <= 0 || u.routing || u.mounted || u.moraleState === 'pinned' || (u.def.setupSeconds > 0 && u.setup !== 'set')) continue;
    if (!world.isHostile(owner, u.owner) || dist(u.pos, at) > row.rangeM) continue;
    visit(u, row);
  }
}

function shotAt(world: World, p: Plane): void {
  let by = -1;
  gunsOn(world, p.owner, p, (u, row) => {
    p.hp -= row.dps * (1 - 0.5 * (dist(u.pos, p) / row.rangeM));
    u.ammo = Math.max(0, u.ammo - row.ammo);
    u.lastFiredAt = world.time;
    by = u.owner;
    const from = { x: u.pos.x, y: u.y + 2, z: u.pos.z };
    const j = ((u.id * 37 + world.tick) % 13) - 6;
    world.emit({ t: 'tracer', from, to: { x: p.x + j, y: p.y - 2, z: p.z - j }, hit: false, weapon: u.def.id === 'aa_gun' ? 'aa_flak' : 'mg' });
    if (u.def.id === 'aa_gun') {
      world.emit({ t: 'flak', pos: { x: p.x - j * 1.7, y: p.y + j * 0.8, z: p.z + j * 1.3 } });
      world.emit({ t: 'muzzle', pos: from, dir: headingTo(u.pos, p), big: false, weapon: 'aa_cannon' });
      if (u.targetId === null) u.turret = headingTo(u.pos, p);
    }
  });
  shipsUnder(world, p.owner, p, (u, dps) => {
    p.hp -= dps;
    by = u.owner;
    const j = ((u.id * 37 + world.tick) % 13) - 6;
    world.emit({ t: 'tracer', from: { x: u.pos.x, y: u.y + 6, z: u.pos.z }, to: { x: p.x + j, y: p.y - 2, z: p.z - j }, hit: false, weapon: u.primary ? 'aa_flak' : 'mg' });
    if (u.primary) world.emit({ t: 'flak', pos: { x: p.x - j * 1.7, y: p.y + j * 0.8, z: p.z + j * 1.3 } });
  });
  if (p.hp > 0 || by < 0) return;
  world.emit({ t: 'explosion', pos: { x: p.x, y: p.y, z: p.z }, radius: 6, kind: 'he' });
  world.note(p.owner, 'log.planeLost', { plane: p.kind }, 'warn');
  world.note(by, 'log.planeDowned', { plane: p.kind }, 'info');
}

/** Known anti-aircraft guns of the enemies of `f` that cover `at` (whom the side knows of). */
export function aaOver(world: World, f: number, at: V2): number {
  let n = 0;
  for (const u of world.spatial.query(at.x, at.z, AIR.aa.aa_gun!.rangeM, SC)) if (u.def.id === 'aa_gun' && u.hp > 0 && world.isHostile(f, u.owner) && world.knows(f, u)) n++;
  return n + seaAaOver(world, f, at);
}

/** Does a recon aircraft of `f` see the point? (Over the trees and hills: only what stands under a crown is hidden from farther off.) */
export function planeSees(world: World, f: number, at: V2): boolean {
  for (const p of world.planes) {
    if (p.owner !== f || p.kind !== 'recon' || p.state !== 'over') continue;
    const d = dist(p, at);
    if (d <= (world.terrain.groundAt(at.x, at.z) === Ground.Forest ? AIR.forestSightM : AIR.sightM) && world.terrain.los(p.x, p.y, p.z, at.x, world.terrain.heightAt(at.x, at.z) + 1.5, at.z)) return true;
  }
  return false;
}

/** sim.updateVisibility: what the recon aircraft of `f` see. */
export function observePlanes(world: World, f: number, vis: Set<number>): void {
  for (const p of world.planes) {
    if (p.owner !== f || p.kind !== 'recon' || p.state !== 'over') continue;
    for (const u of world.spatial.query(p.x, p.z, AIR.sightM, SC)) if (u.hp > 0 && !vis.has(u.id) && world.isHostile(f, u.owner) && planeSees(world, f, u.pos)) vis.add(u.id);
    for (const u of world.ships) if (u.hp > 0 && !vis.has(u.id) && world.isHostile(f, u.owner) && dist(p, u.pos) <= AIR.sightM) vis.add(u.id);
  }
}

/** Does side `f` know of this aircraft? (Open mode: always; fog: its own, and those over its troops. A spectator is shown all: snapshot.ts.) */
export function knowsPlane(world: World, f: number, p: Plane): boolean {
  if (p.owner === f || world.sharesSight(f, p.owner) || world.config.infoMode === 'open') return true;
  if (!airborne(p)) return false;
  for (const u of world.spatial.query(p.x, p.z, AIR.heardM, SC)) if (u.owner === f && u.hp > 0) return true;
  return world.ships.some((u) => u.owner === f && u.hp > 0 && dist(u.pos, p) <= AIR.heardM);
}
