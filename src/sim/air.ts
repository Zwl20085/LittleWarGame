import { AIR, AIRFIELD, type PlaneKind } from './airTable';
import { airfield, approach, canGo, fieldFor, fieldOn, fieldSecond, fieldTargets, freeStands, isField, isFed, fieldById, isFloat, landing, leave, onGround, park, stand, stormed, takeoff, taxi } from './airfields';
import { sendAt, strikeTarget, thinkAir } from './airPlan';
import { chased, falling, hunt, pilot, rearGuns, strike } from './airCombat';
import { addSuppression, applyDamage, resolveBlast } from './damage';
import { trySpend } from './economy';
import { bombAtSea, ownHullNear, seaAaOver, seenHull, shipsUnder } from './naval/airSea';
import { DECK_M, deckFeeds } from './naval/shipAir';
import { dived } from './naval/ships';
import { spares } from './pactRules';
import { allyGround } from './pactGround';
import { placeOwner } from './settlements';
import { dumpTargets } from './dumpTargets';
import { dumpsOf } from './supplyDumps';
import { Ground } from './terrain';
import { placeSeen } from './fireMission';
import type { EconBuilding, Faction, Unit } from './types';
import { DEG, angleDiff, clamp, dist, headingTo, turnToward, type V2 } from './vec';
import { besideWonder, clearanceM, flownRound, roundWonder } from './wonder';
import type { World } from './world';

/**
 * 6.1 AIRCRAFT IN FLIGHT. An aircraft is no unit: nothing that deals, feeds, moves or counts units knows of it (`World.planes`, as the
 * trains are the railway's). It stands at an airfield (airfields.ts) or on a ship, and its one circle is ended by facts:
 *
 *   refit   paid for (refitM), then worked on: ready after refitS
 *   ready   waits for a place to go to (airPlan.ts, or the player's order)
 *   takeoff to the runway and along it, one aircraft after the other
 *   out     on its way; an attacker lets its bombs go over the aim, or finds nobody there and takes another target; none: home with them
 *   over    a recon aircraft or a fighter on patrol circles its place while the fuel lasts (how fighters fight: airCombat.ts)
 *   home    on its way back
 *   falling shot down: it can do nothing any more, and is gone when it hits the ground
 *   landing down onto the runway, then `taxi`: it runs out and rolls to its stand, and is refitted
 *
 * It is lost by anti-aircraft fire or to a fighter, or on the ground by what falls on its field. What a recon aircraft or an attacker sees, its side sees (sim.updateVisibility, fireMission.placeSeen).
 */
export type PlaneState = 'refit' | 'ready' | 'takeoff' | 'out' | 'over' | 'home' | 'landing' | 'taxi' | 'falling';

/** A bomb in the air (`World.bombs`): where it will fall and when, from which height, and whose it is. */
export interface Bomb { readonly owner: number; readonly x: number; readonly z: number; readonly y: number; readonly at: number; readonly heading: number; readonly run: BombRun }
/** The bombs of one sortie: how many are still falling, and whom they and the guns have killed. */
export interface BombRun { falling: number; killed: number }

/** The way of a raid, the same for all of it: the towns, and the heading over each. `leg`: the next one; `let`: of the bombs for it so many are gone; `side`, `back`: its own place in the formation (m). */
export interface Raid { readonly stops: readonly V2[]; readonly heads: readonly number[]; leg: number; let: number; readonly side: number; readonly back: number; /** All of them are up and together: they go. */ formed: boolean }

export interface Plane {
  readonly id: number;
  readonly owner: number;
  readonly kind: PlaneKind;
  readonly wing: number;
  /** The ship it flies from (naval/shipAir.ts); null: it is the headquarters'. */
  readonly ship: number | null;
  /** The airfield it stands at or left (airfields.ts), its stand there, when it begins its run (takeoff) or comes down (landing, taxi), and which way along the runway. */
  base: number | null;
  stand: number;
  slot: number;
  dir: number;
  /** A bomber on its raid. */
  raid: Raid | null;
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
  /** ... or the enemy's forward dump or airfield it goes for. */
  goal: { readonly what: 'dump' | 'field'; readonly id: number } | null;
  /** A fighter's: the squadron it guards (one of its side) or is sent at, and the aircraft it is after now. */
  with: number | null;
  foe: number | null;
  bombs: number;
  /** Enemies killed by its guns on this sortie. */
  killed: number;
  /** Ordered by the player: the place itself is the target, seen or not. */
  ordered: boolean;
}

/** What the player has told a squadron: a place, a unit it goes for (`at`: where it was last seen), a squadron that fighters guard or meet, to stay on the ground, or to come home and be the staff's again. */
export type WingOrder = { readonly kind: 'home' } | { readonly kind: 'place'; readonly at: V2 } | { readonly kind: 'unit'; readonly id: number; at: V2 } | { readonly kind: 'wing'; readonly id: number; at: V2 } | { readonly kind: 'ground' };

/**
 * A SQUADRON: the aircraft that are ordered about together. It keeps its place in the side's list while it is made good after losses. Who decides, the first that has something
 * to say: the player (`order`, until it is carried out or he hands it back; an aircraft he has sent stays his till it lands: `Plane.ordered`), the staff (airPlan.ts), and the pilots
 * themselves for what is this file's: the way there, the attack, and going home.
 */
export interface Wing {
  /** (from the numbers of the units: no unit has the same) */
  readonly id: number;
  readonly owner: number;
  readonly kind: PlaneKind;
  readonly ship: number | null;
  /** Its airfield: where it is raised, comes back to and is made good (null: a ship's). */
  base: number | null;
  /** So many aircraft when it is complete. */
  readonly size: number;
  order: WingOrder | null;
  /** The sides that have been warned of the raid it is on. */
  warned: number[];
  /** Given up: what is in the air goes home, and is gone when it lands. */
  gone: boolean;
}

/** What a side has said about its aircraft. `auto`: the staff raises squadrons and sends them (default); off: only the player does. `without`: the kinds he has given up, which the staff does not raise again. */
export interface AirOrders { auto: boolean; without: PlaneKind[] }

export const newAirOrders = (): AirOrders => ({ auto: true, without: [] });

const airborne = (p: Plane): boolean => p.state === 'out' || p.state === 'over' || p.state === 'home' || p.state === 'landing';
export const inTheAir = airborne;

/** The squadrons of the headquarters. */
export const wingsOf = (world: World, f: number, kind?: PlaneKind): Wing[] => world.wings.filter((g) => g.owner === f && g.ship === null && !g.gone && (!kind || g.kind === kind));
/** ... and with them those of its carriers: what the player can order about (a battleship's float plane looks for her own guns). */
export const wingsFor = (world: World, f: number): Wing[] => world.wings.filter((g) => g.owner === f && !g.gone && (g.ship === null || world.unitAlive(g.ship)?.def.arm === 'carrier'));
export const wingById = (world: World, id: number): Wing | null => world.wings.find((g) => g.id === id) ?? null;
export const planesIn = (world: World, g: Wing): Plane[] => world.planes.filter((p) => p.wing === g.id);
/** Has the player nothing to say to it now? */
export const isFree = (world: World, p: Plane): boolean => !wingById(world, p.wing)?.order;

/** The aircraft of the headquarters. */
export const planesOf = (world: World, f: number, kind?: PlaneKind): Plane[] => world.planes.filter((p) => p.owner === f && p.ship === null && (!kind || p.kind === kind));

/** The ready aircraft among `ps` whose field is nearest `at`. */
export function nearestReady(world: World, ps: readonly Plane[], at: V2): Plane | null {
  let best: Plane | null = null;
  for (const p of ps) if (canGo(world, p) && (!best || dist(airfield(world, p), at) < dist(airfield(world, best), at))) best = p;
  return best;
}

export type AirFail = 'LOCKED' | 'NO_STANDS' | 'FIELD_STORMED' | 'INSUFFICIENT_P' | 'INSUFFICIENT_M';

export function newWing(world: World, owner: number, kind: PlaneKind, ship: number | null, size: number, base: number | null): Wing {
  const g: Wing = { id: world.newId(), owner, kind, ship, base, size, order: null, warned: [], gone: false };
  world.wings.push(g);
  return g;
}

/** An aircraft of squadron `g` on its field. It is refitted first; that first refit is in its price. */
export function newPlane(world: World, g: Wing): Plane {
  const r = AIR.rows[g.kind];
  const id = world.planeSeq++;
  const p: Plane = {
    id, owner: g.owner, kind: g.kind, wing: g.id, ship: g.ship, base: g.base, stand: 0, slot: 0, dir: 1, raid: null, state: 'refit', x: 0, z: 0, y: 0, px: 0, pz: 0, py: 0, heading: 0, hp: r.hp, left: r.refitS, paid: true,
    aim: null, targetId: null, goal: null, with: null, foe: null, bombs: 0, killed: 0, ordered: false,
  };
  park(world, p);
  world.planes.push(p);
  return p;
}

/** Pays for one aircraft out of `purse` (the side itself, or what its staff has set aside). */
function payPlane(f: Faction, kind: PlaneKind, purse?: { p: number; m: number }): AirFail | null {
  const r = AIR.rows[kind];
  if (!purse) {
    const paid = trySpend(f, r.buyP, r.buyM);
    return paid.ok ? null : paid.reason;
  }
  if (purse.p + 1e-6 < r.buyP) return 'INSUFFICIENT_P';
  if (purse.m + 1e-6 < r.buyM) return 'INSUFFICIENT_M';
  purse.p -= r.buyP; purse.m -= r.buyM;
  f.spentTotalP += r.buyP; f.spentTotalM += r.buyM;
  return null;
}

/** Raises a squadron with its first aircraft, at field `at` or where it is best (airfields.fieldFor); the others follow as they can be paid (fillWing). */
export function raiseWing(world: World, f: Faction, kind: PlaneKind, purse?: { p: number; m: number }, at?: EconBuilding): AirFail | null {
  if (world.time < AIR.rows[kind].unlockS) return 'LOCKED';
  const b = at ?? fieldFor(world, f.id, kind, (x) => isFed(world, x));
  if (!b || freeStands(world, b) < AIR.rows[kind].wing) return 'NO_STANDS';
  if (stormed(world, b)) return 'FIELD_STORMED';
  const no = payPlane(f, kind, purse);
  if (!no) newPlane(world, newWing(world, f.id, kind, null, AIR.rows[kind].wing, b.id));
  return no;
}

/** The squadron of the headquarters that lacks an aircraft (null: all are complete). */
export const shortWing = (world: World, f: number): Wing | null => wingsOf(world, f).find((g) => { const b = fieldById(world, g.base); return planesIn(world, g).length < g.size && !!b && isFed(world, b) && !stormed(world, b) && freeStands(world, b) >= 0; }) ?? null;
/** One more aircraft for it, if it can be paid. */
export function fillWing(world: World, f: Faction, g: Wing, purse?: { p: number; m: number }): void {
  if (!payPlane(f, g.kind, purse)) newPlane(world, g);
}

/** A squadron is given up: what stands on the ground at once, the others when they are back. */
export function disband(world: World, g: Wing): void {
  g.gone = true;
  g.order = null;
  for (const p of planesIn(world, g)) callHome(world, p);
}

/** Sends an aircraft to `aim`: one that stands ready, or one on its way elsewhere. */
export function sendPlane(world: World, p: Plane, aim: V2, targetId: number | null, ordered: boolean): void {
  if (p.state === 'ready') {
    p.killed = 0;
    p.left = AIR.rows[p.kind].fuelS;
    leave(world, p, aim);
  } else if (p.state !== 'takeoff') p.state = 'out';
  p.aim = { x: aim.x, z: aim.z };
  p.targetId = targetId;
  p.goal = null;
  p.with = null;
  p.foe = null;
  p.ordered = ordered;
}

/** Sends fighters: over a place, or (`g`) with a squadron of ours, or at one of his that is about there. */
export function sendFighters(world: World, ps: readonly Plane[], aim: V2, g: Wing | null, ordered: boolean): void {
  for (const p of ps) {
    const foe = p.foe;
    sendPlane(world, p, aim, null, ordered);
    p.with = g?.id ?? null;
    p.foe = foe;
  }
}

const headings = (from: V2, stops: readonly V2[]): number[] => stops.map((s, i) => headingTo(i ? stops[i - 1] : from, s));

/** Sends the bombers `ps` over the towns `stops`: they take off one after the other, meet, and go on in formation: a wedge, its leader in front. */
export function sendRaid(world: World, ps: readonly Plane[], stops: readonly V2[], ordered: boolean): void {
  const base = airfield(world, ps[0]);
  const heads = headings(base, stops);
  ps.forEach((p, i) => {
    const row = Math.ceil(i / 2);
    const side = row * (i % 2 ? 1 : -1) * AIR.raid.sideM;
    const back = row * AIR.raid.backM;
    sendPlane(world, p, stops[0], null, ordered);
    p.raid = { stops, heads, leg: 0, let: 0, side, back, formed: false };
  });
  setOut(world, ps, stops);
}

/** Bombers on their way that have not come to their first town fly another way, each in its place in the formation. */
export function turnRaid(world: World, ps: readonly Plane[], stops: readonly V2[]): void {
  const heads = headings(ps[0], stops);
  for (const p of ps) {
    p.raid = { stops, heads, leg: 0, let: 0, side: p.raid!.side, back: p.raid!.back, formed: p.raid!.formed };
    p.aim = { x: stops[0].x, z: stops[0].z };
    p.ordered = true;
  }
  setOut(world, ps, stops);
}

/** A new way: nobody has been warned of it yet. */
function setOut(world: World, ps: readonly Plane[], stops: readonly V2[]): void {
  const g = wingById(world, ps[0].wing);
  if (g) g.warned = [];
  world.note(ps[0].owner, 'log.raidAway', { n: ps.length, x: Math.round(stops[0].x), z: Math.round(stops[0].z) }, 'info');
}

/** Once a second: whose towns a raid goes for is warned as soon as he knows of one of its aircraft. */
function warnOf(world: World, g: Wing): void {
  const up = planesIn(world, g).filter((p) => p.raid && p.state === 'out');
  if (up.length === 0) return;
  const stops = up[0].raid!.stops.slice(up[0].raid!.leg);
  for (const e of world.factions) {
    if (!e.alive || !world.isHostile(g.owner, e.id) || g.warned.includes(e.id)) continue;
    const his = stops.find((s) => ownTown(world, e.id, s));
    const seen = up.filter((p) => knowsPlane(world, e.id, p)).length;
    if (!his || seen === 0) continue;
    g.warned = [...g.warned, e.id];
    world.note(e.id, 'log.raidInbound', { n: seen, x: Math.round(his.x), z: Math.round(his.z) }, 'warn');
  }
}

/** It is called home. One that still waits for the runway stays on its stand; one that rolls takes off and comes round. */
export function callHome(world: World, p: Plane): void {
  if (p.state === 'takeoff') {
    if (!p.aim) return; // (it only flies over to another field)
    if (p.slot - world.time >= AIRFIELD.taxiS) { stand(world, p); p.state = 'ready'; p.ordered = false; }
    p.aim = null; p.raid = null; p.targetId = null; p.goal = null; p.with = null;
  } else if (p.state === 'out' || p.state === 'over') p.state = 'home';
}

/** Every tick: flight, bombs. */
export function airTick(world: World): void {
  for (const p of world.planes) {
    p.px = p.x;
    p.pz = p.z;
    p.py = p.y;
    if (airborne(p)) fly(world, p);
    else if (p.state === 'takeoff') takeoff(world, p);
    else if (p.state === 'taxi') { if (taxi(world, p)) down(world, p); }
    else if (p.state !== 'falling' && p.ship !== null) stand(world, p);
  }
  for (let i = world.planes.length - 1; i >= 0; i--) if (world.planes[i].state === 'falling' && falling(world, world.planes[i])) world.planes.splice(i, 1);
  rearGuns(world);
  burst(world);
}

/** Once a second: anti-aircraft fire, the work on the ground, and the staff. */
export function airSecond(world: World): void {
  const busy = new Set<number>();
  fieldSecond(world);
  for (const p of world.planes) if (airborne(p)) shotAt(world, p, busy);
  for (let i = world.planes.length - 1; i >= 0; i--) {
    const p = world.planes[i];
    if (p.state === 'falling') continue;
    if (p.hp <= 0 && p.ship === null && onGround(p)) {
      world.emit({ t: 'explosion', pos: { x: p.x, y: p.y + 1, z: p.z }, radius: 6, kind: 'he', weapon: 'plane_crash' });
      world.note(p.owner, 'log.planeBurnt', { plane: p.kind }, 'warn');
    }
    const sunk = p.ship !== null && world.unitAlive(p.ship) === null;
    if (p.hp <= 0 || sunk) world.factions[p.owner].airTally.lost++; // (those shot down: airCombat.strike)
    if (p.hp > 0 && world.factions[p.owner].alive && !sunk && ((p.state !== 'ready' && p.state !== 'refit') || !wingById(world, p.wing)?.gone)) continue; // (a ship that sinks takes hers with her)
    world.planes.splice(i, 1);
  }
  for (let i = world.wings.length - 1; i >= 0; i--) {
    const g = world.wings[i];
    if (!world.factions[g.owner].alive || (g.ship !== null && !world.unitAlive(g.ship)) || (g.gone && planesIn(world, g).length === 0)) world.wings.splice(i, 1);
  }
  for (const g of world.wings) if (g.kind === 'bomber') warnOf(world, g);
  for (const f of world.factions) {
    if (!f.alive) continue;
    if (!f.airMet && world.planes.some((p) => airborne(p) && world.isHostile(f.id, p.owner) && knowsPlane(world, f.id, p))) f.airMet = true;
    for (const p of world.planes) if (p.owner === f.id && p.state === 'refit') refit(world, f, p);
    thinkAir(world, f);
  }
}

function refit(world: World, f: Faction, p: Plane): void {
  const r = AIR.rows[p.kind];
  if (!p.paid) {
    // (the staff's aircraft are paid out of what it sets aside for them, the player's out of the stock)
    if (p.ship !== null) p.paid = deckFeeds(world, p);
    else if (!isFed(world, fieldById(world, p.base)!)) return;
    else if (!f.air.auto) p.paid = trySpend(f, 0, r.refitM).ok;
    else if (f.airFund.m + 1e-6 >= r.refitM) { f.airFund.m -= r.refitM; f.spentTotalM += r.refitM; p.paid = true; }
    if (!p.paid) return;
  }
  p.left -= 1;
  if (p.left > 0) return;
  p.state = 'ready';
  p.hp = r.hp;
  p.bombs = p.kind === 'attack' ? AIR.bombs : p.kind === 'bomber' ? AIR.raid.legs * AIR.raid.perTown : 0;
}

/** It reads the ground ahead at this spacing (m). */
const AHEAD_M = 90;
/** So far beyond the edge of the map it may turn (a field near the edge has its way in from there). */
const OFF_MAP_M = 1000;

function fly(world: World, p: Plane): void {
  const r = AIR.rows[p.kind];
  if (p.state === 'landing') return landing(world, p);
  const floats = isFloat(world, p);
  const base = airfield(world, p);
  p.left -= world.dt;
  // (what it takes to get home, with a turn to it)
  if ((p.state === 'out' || p.state === 'over') && p.left <= dist(p, base) / r.speed + 180 / r.turnDegps + 25) p.state = 'home';
  let to: V2 = base;
  let v = r.speed;
  let level: number | null = null; // (a fighter goes as high as whom it is after)
  if (p.kind === 'fighter' && (p.state === 'out' || p.state === 'over')) {
    const s = hunt(world, p);
    to = s.to; v = s.v; level = s.y;
  } else if ((p.kind === 'recon' || (p.kind === 'attack' && !p.ordered && !!p.aim && dist(p, p.aim) > AIR.fight.throughM)) && (p.state === 'out' || p.state === 'over') && (world.tick + p.id) % AIR.fight.thinkTicks === 0 && chased(world, p, p.kind === 'recon' && !p.ordered ? AIR.fight.scoutFleeM : AIR.fight.fleeM)) p.state = 'home';
  if (p.kind === 'recon' && (p.state === 'out' || p.state === 'over') && p.hp < r.hp * AIR.fight.hurtHp) p.state = 'home';
  if (p.state === 'out' && p.aim && p.kind !== 'fighter') {
    if (p.kind === 'recon') {
      if (dist(p, p.aim) <= AIR.orbitM * 1.3) { p.state = 'over'; tellFound(world, p); }
      to = p.aim;
    } else to = p.raid ? overTowns(world, p, p.raid) : attack(world, p);
  }
  if (p.state === 'over' && p.aim && p.kind !== 'fighter') {
    // the next point of the circle, a little way round from where it is
    const a = Math.atan2(p.z - p.aim.z, p.x - p.aim.x) + 0.6;
    to = { x: p.aim.x + Math.cos(a) * AIR.orbitM, z: p.aim.z + Math.sin(a) * AIR.orbitM };
  }
  if (p.state === 'home') {
    p.foe = null;
    to = floats ? base : approach(world, p);
    if (p.state !== 'home') return landing(world, p); // (the runway is free: down)
  }
  const wonder = world.terrain.def.features?.find((f) => f.kind === 'wonder');
  if (wonder && flownRound(wonder)) to = roundWonder(wonder, p, to);
  p.heading = turnToward(p.heading, headingTo(p, to), r.turnDegps * DEG * world.dt * (p.kind === 'fighter' ? pilot(p) : 1));
  if (p.raid?.formed && p.state === 'out') v = r.speed * keepUp(world, p, p.raid);
  p.x = clamp(p.x + Math.cos(p.heading) * v * world.dt, -OFF_MAP_M, world.terrain.width + OFF_MAP_M);
  p.z = clamp(p.z + Math.sin(p.heading) * v * world.dt, -OFF_MAP_M, world.terrain.depth + OFF_MAP_M);
  if (wonder && flownRound(wonder)) Object.assign(p, besideWonder(wonder, p));
  // It climbs from the field and comes down to it; over the land it keeps its height above the ground.
  const near = clamp(dist(p, base) / 260, 0.04, 1);
  // A slope or a wonder ahead can rise faster than it climbs: it begins in time to pass over.
  const rise = r.climb / r.speed;
  const ground = (d: number): number => world.terrain.heightAt(clamp(p.x + Math.cos(p.heading) * d, 0, world.terrain.width), clamp(p.z + Math.sin(p.heading) * d, 0, world.terrain.depth));
  let want = level === null ? ground(0) + r.altM * near : Math.max(level, ground(0) + 30);
  const reach = p.state === 'home' && floats ? dist(p, base) : Infinity;
  // (home from high ground it sinks in time to be down at its field)
  if (p.state === 'home') want = floats ? Math.min(want, world.unitAlive(p.ship)!.y + DECK_M + r.altM * 0.04 + reach * rise * 0.8) : ground(0) + r.altM * 0.6;
  for (let d = AHEAD_M; d <= Math.min(reach, AHEAD_M * 14); d += AHEAD_M) want = Math.max(want, ground(d) + r.altM * 0.5 - d * rise);
  if (wonder && !flownRound(wonder)) want = Math.max(want, world.terrain.heightAt(wonder.pos.x, wonder.pos.z) + clearanceM(wonder, p.x, p.z, rise));
  p.y += clamp(want - p.y, -r.climb * world.dt, r.climb * world.dt);
  // (never into the hillside, however steep)
  p.y = Math.max(p.y, ground(0) + r.altM * near * 0.25);
  if (floats && p.state === 'home' && dist(p, base) <= (r.speed / (r.turnDegps * DEG)) * 0.6) down(world, p);
}

/** It is on its stand again. */
function down(world: World, p: Plane): void {
  stand(world, p);
  p.aim = null;
  p.raid = null;
  p.targetId = null;
  p.goal = null;
  p.with = null;
  p.foe = null;
  p.ordered = false;
  p.state = 'refit';
  p.paid = false;
  p.left = AIR.rows[p.kind].refitS;
}

const SC: Unit[] = [];

/** Is the forward dump or the airfield it goes for still one to be bombed: in sight, with something in it, of a side that is not spared? */
const goalThere = (world: World, p: Plane): boolean => {
  const g = p.goal;
  return !!g && (g.what === 'dump' ? dumpTargets(world, p.owner).some(({ d }) => d.id === g.id) : fieldTargets(world, p.owner).some(({ b }) => b.id === g.id));
};

/** The enemy an attacker still finds at its aim: his own target, else whoever is seen there. */
function stillThere(world: World, p: Plane): Unit | null {
  const own = p.targetId !== null ? world.unitAlive(p.targetId) : null;
  const sees = (u: Unit): boolean => u.hp > 0 && world.isHostile(p.owner, u.owner) && !spares(world, p.owner, u.owner) && world.visibleTo[p.owner].has(u.id);
  if (own && sees(own)) return own;
  let best: Unit | null = null;
  let bd = AIR.aimReachM as number;
  for (const u of world.spatial.query(p.aim!.x, p.aim!.z, AIR.aimReachM, SC)) {
    const d = dist(u.pos, p.aim!);
    if (d < bd && !u.fixed && sees(u)) { best = u; bd = d; }
  }
  return best ?? seenHull(world, p.owner, p.aim!);
}

/** Is somebody of ours, or of a side that is no enemy, too near to the aim? (Also of one that this side leaves alone for now.) */
export function friendsNear(world: World, f: number, at: V2): boolean {
  for (const u of world.spatial.query(at.x, at.z, AIR.safeM, SC)) if (u.hp > 0 && (!world.isHostile(f, u.owner) || spares(world, f, u.owner))) return true;
  return ownHullNear(world, f, at);
}

/** Is it known that whom it was sent for is no longer to be had, wherever he is: down, gone, ours, or of a side that is let be? (Else he is only out of sight.) */
function noMore(world: World, p: Plane): boolean {
  const his = (o: number): boolean => o >= 0 && world.isHostile(p.owner, o) && !spares(world, p.owner, o);
  const g = p.goal;
  if (g) return g.what === 'dump' ? !dumpsOf(world).some((d) => d.id === g.id && his(d.owner)) : !world.econ.some((b) => b.id === g.id && !b.ruined && his(b.owner));
  const u = world.unitAlive(p.targetId);
  return !u || !his(u.owner);
}

/** Nothing is to be bombed at its aim: another target near there, else anywhere, if it is the staff's to send and not badly hit; none: home. */
function elsewhere(world: World, p: Plane): V2 {
  const f = world.factions[p.owner];
  const free = isFree(world, p) && f.air.auto && !p.ordered && p.hp >= AIR.rows.attack.hp * AIR.fight.hurtHp;
  const t = !free ? null : strikeTarget(world, f, p, p.aim!) ?? strikeTarget(world, f, p);
  if (t) sendAt(world, p, t);
  else p.state = 'home';
  return p.aim!;
}

/** How near to its aim the bombs are let go. */
const letGoM = (): number => AIR.rows.attack.speed * AIR.bombFallS;

/** An attacker on its way in: returns the point it flies to; lets the bombs go when they will fall on the aim. Whom nobody sees any more is looked for where he was seen last. */
function attack(world: World, p: Plane): V2 {
  const aim = p.aim!;
  if ((!p.ordered || p.targetId !== null) && ((world.tick + p.id) % 10 === 0 || dist(p, aim) <= AIR.guns.fromM) && !goalThere(world, p)) {
    // (whom the player has named is bombed where he was last seen; the staff's aircraft bomb only whom they find)
    const his = p.ordered ? world.unitAlive(p.targetId) : null;
    if (his && world.isHostile(p.owner, his.owner) && !spares(world, p.owner, his.owner) && !world.visibleTo[p.owner].has(his.id)) return onto(world, p, aim);
    const u = stillThere(world, p);
    if (!u) return dist(p, aim) > letGoM() && !noMore(world, p) ? round(p, aim) : elsewhere(world, p);
    p.goal = null;
    p.targetId = u.id;
    aim.x = u.pos.x;
    aim.z = u.pos.z;
  }
  return onto(world, p, aim);
}

/** Straight at it; too near to turn onto it any more: straight on, and round again from farther out. */
function round(p: Plane, aim: V2): V2 {
  const r = AIR.rows.attack;
  const d = dist(p, aim);
  const off = Math.abs(angleDiff(p.heading, headingTo(p, aim)));
  const circle = (2 * r.speed) / (r.turnDegps * DEG);
  // (and, once past it, far enough out that the turn back ends in front of it)
  if ((d < circle && off > 0.35) || (d < circle * 1.8 && off > 1.2)) return { x: p.x + Math.cos(p.heading) * 100, z: p.z + Math.sin(p.heading) * 100 };
  return aim;
}

function onto(world: World, p: Plane, aim: V2): V2 {
  const d = dist(p, aim);
  const off = Math.abs(angleDiff(p.heading, headingTo(p, aim)));
  if (d <= AIR.guns.fromM && off <= 0.12 && (world.tick + p.id) % AIR.guns.everyTicks === 0) rake(world, p);
  if (d <= letGoM() && off <= 0.35) {
    if (friendsNear(world, p.owner, aim)) {
      if (p.ordered) world.note(p.owner, 'log.bombsHeld', { x: Math.round(aim.x), z: Math.round(aim.z) }, 'warn');
      return elsewhere(world, p);
    }
    const run: BombRun = { falling: p.bombs, killed: p.killed };
    for (let k = 0; k < p.bombs; k++) {
      const along = (k - (p.bombs - 1) / 2) * AIR.bombGapM;
      world.bombs.push({
        owner: p.owner, heading: p.heading,
        x: aim.x + Math.cos(p.heading) * along + world.rngCombat.normal() * AIR.bombSigmaM,
        z: aim.z + Math.sin(p.heading) * along + world.rngCombat.normal() * AIR.bombSigmaM,
        y: p.y, at: world.time + AIR.bombFallS + k * 0.2, run,
      });
    }
    p.bombs = 0;
    p.state = 'home';
    return aim;
  }
  return round(p, aim);
}

/** A town that is ours by now, an ally's or one the pact lets be: no bomb falls there. */
const letBe = (world: World, f: number, s: V2): boolean => {
  const b = fieldOn(world, s);
  const o = world.places.find((x) => dist(x.pos, s) <= AIR.raid.ringM && placeOwner(world, x) >= 0);
  const by = b ? b.owner : o ? placeOwner(world, o) : -1;
  return (by >= 0 && (!world.isHostile(f, by) || spares(world, f, by))) || allyGround(world, f, s);
};

/**
 * The raids in the air that side `f` (null: the spectator) is shown, one entry for all aircraft of a raid: the foremost one left and the towns it is still to bomb.
 * Of an enemy's only those it has been warned of, and of them the towns that are its own.
 */
export function raidsShown(world: World, f: number | null): { p: Plane; stops: V2[] }[] {
  const out: { p: Plane; stops: V2[] }[] = [];
  for (const p of world.planes) {
    if (!p.raid || (p.state !== 'out' && p.state !== 'takeoff') || out.some((x) => x.p.wing === p.wing) || !told(world, f, p)) continue;
    const stops = p.raid.stops.slice(p.raid.leg).filter((s) => f === null || p.owner === f || ownTown(world, f, s));
    if (stops.length > 0) out.push({ p, stops });
  }
  return out;
}
/** (on the screen of a side the squadrons of others are not there: planeFor has kept back what it has not been told) */
const told = (world: World, f: number | null, p: Plane): boolean => { const g = f === null || p.owner === f ? null : wingById(world, p.wing); return !g || g.warned.includes(f!); };
const ownTown = (world: World, f: number, s: V2): boolean => world.places.some((x) => dist(x.pos, s) < 5 && placeOwner(world, x) === f) || fieldOn(world, s)?.owner === f || world.unitsOf(f).some((u) => u.hp > 0 && dist(u.pos, s) <= AIR.raid.townM);
/** The same for the snapshot of side `f`: an enemy's aircraft without what it is after, and without the towns that do not concern it. */
export const planeFor = (world: World, f: number, p: Plane): Plane => (p.owner === f ? p : { ...p, aim: null, targetId: null, goal: null, with: null, foe: null, raid: !p.raid ? null : { ...p.raid, stops: p.raid.stops.slice(p.raid.leg).filter((s) => told(world, f, p) && ownTown(world, f, s)), heads: [], leg: 0 } });

/** All bombers of its raid that are still on it. */
const mates = (world: World, p: Plane): Plane[] => world.planes.filter((o) => o.wing === p.wing && o.raid && (o.state === 'out' || o.state === 'takeoff'));

/** They circle a point near the field till the last one is there (toward the first town, or away from it if it is near). */
function meet(world: World, p: Plane, r: Raid): V2 {
  const base = airfield(world, p);
  const to = dist(base, r.stops[0]) > 2.4 * AIR.raid.joinM ? AIR.raid.joinM : -AIR.raid.joinM;
  const c = { x: base.x + Math.cos(r.heads[0]) * to, z: base.z + Math.sin(r.heads[0]) * to };
  const R = AIR.rows.bomber.speed / (AIR.rows.bomber.turnDegps * DEG);
  const all = mates(world, p);
  if (all.every((o) => o.state === 'out' && dist(o, c) < 1.7 * R)) for (const o of all) o.raid!.formed = true;
  const a = Math.atan2(p.z - c.z, p.x - c.x) + 0.7;
  return { x: c.x + Math.cos(a) * R * 1.15, z: c.z + Math.sin(a) * R * 1.15 };
}

/** How fast a bomber flies to come into its place: those behind catch up, the leader waits a little for them. */
function keepUp(world: World, p: Plane, r: Raid): number {
  const s = r.stops[r.leg];
  const h = r.heads[r.leg];
  if (!s) return 1;
  const [c, q] = [Math.cos(h), Math.sin(h)];
  const along = (o: Plane): number => (o.x - s.x) * c + (o.z - s.z) * q + o.raid!.back;
  const all = mates(world, p).filter((o) => o.raid!.leg === r.leg);
  const mean = all.reduce((n, o) => n + along(o), 0) / Math.max(1, all.length);
  return clamp(1 + (mean - along(p)) / 220, 0.8, 1.2);
}

/** A bomber on its raid: returns the point it flies to; over each town it lets its bombs go one after the other. Where ours are, none falls. */
function overTowns(world: World, p: Plane, r: Raid): V2 {
  const R = AIR.raid;
  if (!r.formed) return meet(world, p, r);
  while (r.leg < r.stops.length && letBe(world, p.owner, r.stops[r.leg])) { r.leg++; r.let = 0; }
  if (r.leg >= r.stops.length) { p.state = 'home'; return { x: p.x, z: p.z }; }
  const s = r.stops[r.leg];
  const h = r.heads[r.leg];
  const [c, q] = [Math.cos(h), Math.sin(h)];
  // (how far along the line over the town its bombs would fall now, and how far beside its own line it is)
  const along = (p.x - s.x) * c + (p.z - s.z) * q + AIR.rows.bomber.speed * AIR.bombFallS;
  const beside = -(p.x - s.x) * q + (p.z - s.z) * c - r.side;
  const due = Math.min(R.perTown, Math.floor((along + R.runM / 2) / (R.runM / R.perTown)) + 1);
  while (r.let < due) {
    r.let++;
    if (Math.abs(beside) > R.strayM || p.bombs <= 0) continue;
    const at = { x: p.x + Math.cos(p.heading) * AIR.rows.bomber.speed * AIR.bombFallS + world.rngCombat.normal() * R.scatterM, z: p.z + Math.sin(p.heading) * AIR.rows.bomber.speed * AIR.bombFallS + world.rngCombat.normal() * R.scatterM };
    if (!world.terrain.inBounds(at.x, at.z) || friendsNear(world, p.owner, at)) continue;
    p.bombs--;
    world.bombs.push({ owner: p.owner, heading: p.heading, x: at.x, z: at.z, y: p.y, at: world.time + AIR.bombFallS, run: RAIDED });
  }
  if (along > R.runM / 2) {
    r.leg++;
    r.let = 0;
    if (r.leg >= r.stops.length) { p.state = 'home'; return s; }
  }
  const n = r.stops[r.leg];
  const g = r.heads[r.leg];
  p.aim = { x: n.x, z: n.z };
  // (it comes onto its line well before the town: it flies at a point of it a little way ahead)
  const [cg, sg] = [Math.cos(g), Math.sin(g)];
  const to = (p.x - n.x) * cg + (p.z - n.z) * sg + 150;
  return { x: n.x + cg * to - sg * r.side, z: n.z + sg * to + cg * r.side };
}
/** (what a raid kills is in the report; there is no note for each stick of bombs) */
const RAIDED: BombRun = { falling: Infinity, killed: 0 };

function burst(world: World): void {
  for (let i = world.bombs.length - 1; i >= 0; i--) {
    const b = world.bombs[i];
    if (world.time < b.at) continue;
    world.bombs.splice(i, 1);
    const at = { x: b.x, y: world.terrain.heightAt(b.x, b.z), z: b.z };
    const splash = world.data.artySplash ?? 1;
    const under = world.spatial.query(b.x, b.z, AIR.bombRadiusM * splash + 20, []).filter((u) => u.hp > 0 && world.isHostile(b.owner, u.owner));
    resolveBlast(world, at, AIR.bombRadiusM * splash, AIR.bombPower, AIR.bombSuppression, b.owner, 'air_bomb', 'shell', null, 'plane');
    bombAtSea(world, at, AIR.bombRadiusM, b.owner);
    if (b.run.falling === Infinity) continue;
    b.run.killed += under.filter((u) => u.hp <= 0).length;
    if (--b.run.falling === 0 && b.run.killed > 0) world.note(b.owner, 'log.strikeDone', { n: b.run.killed, x: Math.round(b.x), z: Math.round(b.z) }, 'info');
  }
}

/** A burst of the guns of an attacker into the ground ahead of it; nothing is fired where men of ours are. */
function rake(world: World, p: Plane): void {
  const g = AIR.guns;
  const side = world.rngCombat.normal() * 3;
  const at = { x: p.x + Math.cos(p.heading) * g.aheadM - Math.sin(p.heading) * side, z: p.z + Math.sin(p.heading) * g.aheadM + Math.cos(p.heading) * side };
  const near = world.spatial.query(at.x, at.z, g.radiusM + 12, SC).filter((u) => u.hp > 0);
  if (near.some((u) => !world.isHostile(p.owner, u.owner) || spares(world, p.owner, u.owner))) return;
  const y = world.terrain.heightAt(at.x, at.z);
  for (const s of [-1, 1]) {
    const from = { x: p.x + Math.cos(p.heading) * 4 - Math.sin(p.heading) * 3 * s, y: p.y - 0.5, z: p.z + Math.sin(p.heading) * 4 + Math.cos(p.heading) * 3 * s };
    world.emit({ t: 'tracer', from, to: { x: at.x - Math.sin(p.heading) * 1.5 * s, y, z: at.z + Math.cos(p.heading) * 1.5 * s }, hit: near.length > 0, weapon: 'aa_flak' });
  }
  for (const u of near) {
    if (dist(u.pos, at) > g.radiusM || !world.visibleTo[p.owner].has(u.id)) continue;
    addSuppression(world, u, g.suppression);
    applyDamage(world, u, g.power * (u.def.kind === 'vehicle' ? g.vehicleMul : 1), p.owner, 'plane');
    if (u.hp <= 0) p.killed++;
  }
}

/** A recon aircraft comes over its place: how many stand there whom nobody of ours had in sight. */
function tellFound(world: World, p: Plane): void {
  const seen = world.visibleTo[p.owner];
  let n = 0;
  for (const u of world.spatial.query(p.aim!.x, p.aim!.z, AIR.sightM, SC)) if (u.hp > 0 && !u.fixed && world.isHostile(p.owner, u.owner) && (seen.has(u.id) || planeSees(world, p.owner, u.pos)) && ![...world.unitsOf(p.owner)].some((o) => o.hp > 0 && dist(o.pos, u.pos) < 150)) n++;
  if (n >= AIR.plan.tellFrom) world.note(p.owner, 'log.reconFound', { n, x: Math.round(p.aim!.x), z: Math.round(p.aim!.z) }, 'info');
}

/** Anti-aircraft guns that can fire at (x, z) now, of the sides hostile to `owner`. */
function gunsOn(world: World, owner: number, at: V2, visit: (u: Unit, row: { rangeM: number; dps: number; ammo: number }) => void): void {
  for (const u of world.spatial.query(at.x, at.z, AIR.aa.aa_gun!.rangeM, SC)) {
    const row = AIR.aa[u.def.arm];
    if (!row || u.hp <= 0 || u.ammo <= 0 || u.routing || u.mounted || u.moraleState === 'pinned' || (u.def.setupSeconds > 0 && u.setup !== 'set')) continue;
    if (!world.isHostile(owner, u.owner) || dist(u.pos, at) > row.rangeM) continue;
    visit(u, row);
  }
}

/** `busy`: the guns that have fired at another this second. */
function shotAt(world: World, p: Plane, busy: Set<number>): void {
  gunsOn(world, p.owner, p, (u, row) => {
    if (busy.has(u.id)) return;
    busy.add(u.id);
    u.ammo = Math.max(0, u.ammo - row.ammo);
    u.lastFiredAt = world.time;
    const from = { x: u.pos.x, y: u.y + 2, z: u.pos.z };
    const j = ((u.id * 37 + world.tick) % 13) - 6;
    world.emit({ t: 'tracer', from, to: { x: p.x + j, y: p.y - 2, z: p.z - j }, hit: false, weapon: u.def.arm === 'aa_gun' ? 'aa_flak' : 'mg' });
    if (u.def.arm === 'aa_gun') {
      world.emit({ t: 'flak', pos: { x: p.x - j * 1.7, y: p.y + j * 0.8, z: p.z + j * 1.3 } });
      world.emit({ t: 'muzzle', pos: from, dir: headingTo(u.pos, p), big: false, weapon: 'aa_cannon' });
      if (u.targetId === null) u.turret = headingTo(u.pos, p);
    }
    strike(world, p, row.dps * (1 - 0.5 * (dist(u.pos, p) / row.rangeM)), u.owner);
  });
  shipsUnder(world, p.owner, p, (u, dps) => {
    if (busy.has(u.id)) return;
    busy.add(u.id);
    const j = ((u.id * 37 + world.tick) % 13) - 6;
    world.emit({ t: 'tracer', from: { x: u.pos.x, y: u.y + 6, z: u.pos.z }, to: { x: p.x + j, y: p.y - 2, z: p.z - j }, hit: false, weapon: u.primary ? 'aa_flak' : 'mg' });
    if (u.primary) world.emit({ t: 'flak', pos: { x: p.x - j * 1.7, y: p.y + j * 0.8, z: p.z + j * 1.3 } });
    strike(world, p, dps, u.owner);
  });
}

/** Known anti-aircraft guns of the enemies of `f` that cover `at` (whom the side knows of). */
export function aaOver(world: World, f: number, at: V2): number {
  let n = 0;
  for (const u of world.spatial.query(at.x, at.z, AIR.aa.aa_gun!.rangeM, SC)) if (u.def.arm === 'aa_gun' && u.hp > 0 && world.isHostile(f, u.owner) && world.knows(f, u)) n++;
  return n + seaAaOver(world, f, at);
}

const looks = (p: Plane): boolean => (p.kind === 'recon' || p.kind === 'attack') && inTheAir(p);
const sightOf = (p: Plane): number => (p.kind === 'recon' ? AIR.sightM : AIR.pilotSightM);

/** Does an aircraft of `f` that looks at the ground (recon, or an attacker: less) see the point? (Over the trees and hills: only what stands under a crown is hidden from farther off.) */
export function planeSees(world: World, f: number, at: V2): boolean {
  for (const p of world.planes) {
    if (p.owner !== f || !looks(p)) continue;
    const d = dist(p, at);
    if (d <= (world.terrain.groundAt(at.x, at.z) === Ground.Forest ? (p.kind === 'recon' ? AIR.forestSightM : AIR.pilotForestM) : sightOf(p)) && world.terrain.los(p.x, p.y, p.z, at.x, world.terrain.heightAt(at.x, at.z) + 1.5, at.z)) return true;
  }
  return false;
}

/** sim.updateVisibility: what the aircraft of `f` see. */
export function observePlanes(world: World, f: number, vis: Set<number>): void {
  for (const p of world.planes) {
    if (p.owner !== f || !looks(p)) continue;
    const r = sightOf(p);
    for (const u of world.spatial.query(p.x, p.z, r, SC)) if (u.hp > 0 && !vis.has(u.id) && world.isHostile(f, u.owner) && planeSees(world, f, u.pos)) vis.add(u.id);
    for (const u of world.ships) if (u.hp > 0 && !vis.has(u.id) && world.isHostile(f, u.owner) && !dived(world, u) && dist(p, u.pos) <= r) vis.add(u.id);
  }
}

/** Does side `f` know of this aircraft? (Open mode: always; fog: its own, and those over its troops, near its aircraft or round its airfields. A spectator is shown all: snapshot.ts.) */
export function knowsPlane(world: World, f: number, p: Plane): boolean {
  if (p.owner === f || world.sharesSight(f, p.owner) || world.config.infoMode === 'open') return true;
  if (!airborne(p) && p.state !== 'falling') { const b = fieldById(world, p.base); return !!b && placeSeen(world, f, b.pos); }
  if (world.planes.some((o) => o.owner === f && airborne(o) && dist(o, p) <= AIR.fight.seeM) || world.econ.some((b) => b.owner === f && isField(b) && !b.ruined && b.progress >= 1 && dist(b.pos, p) <= AIR.fieldHearsM)) return true;
  for (const u of world.spatial.query(p.x, p.z, AIR.heardM, SC)) if (u.owner === f && u.hp > 0) return true;
  return world.ships.some((u) => u.owner === f && u.hp > 0 && dist(u.pos, p) <= AIR.heardM);
}
