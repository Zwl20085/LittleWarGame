import { AIR, AIRFIELD, type PlaneKind } from './airTable';
import type { Plane, Wing } from './air';
import { atStrip, offStrip, STRIP } from './airstrip';
import { enemyDistance } from './frontai';
import { placeSeen } from './fireMission';
import { DECK_M, deckOf } from './naval/shipAir';
import { specOf } from './naval/ships';
import { fairGame } from './pactRules';
import { linkedAt } from './supplyField';
import type { EconBuilding, Faction, Unit } from './types';
import { DEG, angleDiff, clamp, dist, headingTo, turnToward, type V2 } from './vec';
import type { World } from './world';

/**
 * AIRFIELDS: where aircraft stand, how they get up and down, and what becomes of them on the ground. The field itself is a building of the economy (econ.ts, kind `airfield`): that file
 * builds, damages and hands it over. The capital's is there from the start and is never lost. A carrier's deck is a field too: the same runway, only that it sails (naval/shipAir.ts).
 *
 *   one runway: one aircraft every `gapS`; cratered (under `craterShare` of its strength) nobody sets out from it, but it can be landed on
 *   on the ground they go round one way: out of the stand, down the taxiway to the near end of the runway, along it; who has landed leaves it at the far end and comes back on the
 *   same taxiway. All roll at one speed there; `freeSlot` keeps them apart
 *   stands: a squadron is raised, or moves, only where there are stands for all of it
 *   an aircraft whose field is gone comes down on the nearest one its side still has
 */

/** The slot of an airfield at its place: of a capital, of a town (the other slots count from 0). */
export const CAPITAL_FIELD = 98;
export const TOWN_FIELD = 99;

export const isField = (b: EconBuilding): boolean => b.kind === 'airfield';
export const isHome = (b: EconBuilding): boolean => b.slot === CAPITAL_FIELD;
export const fieldHalfW = (b: EconBuilding): number => (isHome(b) ? STRIP.capitalW : STRIP.townW);
const stripOf = (b: EconBuilding): { x: number; z: number; heading: number } => ({ x: b.pos.x, z: b.pos.z, heading: b.facing });
/** How far `p` lies outside its ground (0: on it). */
export const offField = (b: EconBuilding, p: V2): number => offStrip(stripOf(b), fieldHalfW(b), p);

export const fieldById = (world: World, id: number | null): EconBuilding | null => (id === null ? null : world.econ.find((b) => b.id === id && isField(b)) ?? null);
/** Built, standing, and of side `f`. */
const serves = (b: EconBuilding, f: number): boolean => isField(b) && b.owner === f && !b.ruined && b.progress >= 1;
export const fieldsOf = (world: World, f: number): EconBuilding[] => world.econ.filter((b) => serves(b, f));
export const standsOf = (b: EconBuilding): number => (isHome(b) ? AIRFIELD.capitalStands : AIRFIELD.townStands);
/** Can they take off from it now? */
export const runwayWhole = (b: EconBuilding): boolean => b.hp >= b.maxHp * AIRFIELD.craterShare;

/** Stands that no squadron has a claim to. (One that is given up keeps those of its aircraft till they are gone.) */
export function freeStands(world: World, b: EconBuilding): number {
  let n = standsOf(b);
  for (const g of world.wings) if (g.base === b.id) n -= g.gone ? world.planes.filter((p) => p.wing === g.id).length : g.size;
  return n;
}

/** The field a new squadron of side `f` is raised at (null: nowhere are stands enough; `fed`: does anything reach it): the ones with a short way to go near the front, the others at the capital. */
export function fieldFor(world: World, f: number, kind: PlaneKind, fed: (b: EconBuilding) => boolean = () => true): EconBuilding | null {
  let best: EconBuilding | null = null;
  let bs = Infinity;
  for (const b of fieldsOf(world, f)) {
    if (freeStands(world, b) < AIR.rows[kind].wing || stormed(world, b) || !fed(b)) continue;
    const s = AIR.rows[kind].radiusM < Infinity ? enemyDistance(world, f, b.pos) : isHome(b) ? 0 : dist(b.pos, world.hqPos(f));
    if (s < bs) { bs = s; best = b; }
  }
  return best;
}

/** The nearest field of side `f` with stands for `n` more and no enemy at it; is there none, the nearest of all. `not`: any but this one. */
export function nearestField(world: World, f: number, at: V2, n = 1, not?: number): EconBuilding | null {
  let best: EconBuilding | null = null;
  let bs = Infinity;
  for (const b of fieldsOf(world, f)) {
    const s = dist(b.pos, at) + (freeStands(world, b) >= n ? 0 : 1e6) + (stormed(world, b) ? 2e6 : 0);
    if (b.id !== not && s < bs) { bs = s; best = b; }
  }
  return best;
}
/** The airfield a raid goes over there (its stops are the middles of fields). */
export const fieldOn = (world: World, at: V2): EconBuilding | null => world.econ.find((b) => isField(b) && !b.ruined && dist(b.pos, at) < 5) ?? null;

/** Where aircraft `p` comes down: its squadron's field, else the nearest there is. */
function comesTo(world: World, p: Plane): EconBuilding | null {
  const g = world.wings.find((x) => x.id === p.wing);
  const own = fieldById(world, g ? g.base : p.base);
  return own && serves(own, p.owner) ? own : nearestField(world, p.owner, p);
}

/** Does it fly from the catapult of a ship that is no carrier? It has no runway: it is in the air at once, and comes down on the water beside her. */
export const isFloat = (world: World, p: Pick<Plane, 'ship'>): boolean => { const s = world.unitAlive(p.ship); return !!s && s.def.arm !== 'carrier'; };

interface Runway { readonly x: number; readonly z: number; readonly y: number; readonly heading: number; /** Half its length. */ readonly halfL: number }
/** How far the middle of its runway lies beside the middle of the field. */
export const runwayB = (home: boolean): number => (home ? 0 : STRIP.runwayIn - STRIP.townW);
/** The runway aircraft `p` uses; `home`: the one it comes down on, not the one it stands at. */
function runway(world: World, p: Plane, home: boolean): Runway | null {
  const s = world.unitAlive(p.ship);
  if (s) { const h = specOf(s).lengthM * 0.47; return { x: s.pos.x, z: s.pos.z, y: s.y + DECK_M, heading: s.heading, halfL: h }; }
  const b = home ? comesTo(world, p) : fieldById(world, p.base);
  if (!b) return null;
  const m = atStrip(stripOf(b), 0, runwayB(isHome(b)));
  return { x: m.x, z: m.z, y: world.terrain.heightAt(m.x, m.z), heading: b.facing, halfL: STRIP.halfL };
}

/** On which side of the runway stand `i` is (1, -1), and where along it. */
export const standSide = (i: number): number => (Math.floor(i / STRIP.perRow) % 2 ? -1 : 1);
const standAlong = (i: number): number => (i % STRIP.perRow - (STRIP.perRow - 1) / 2) * STRIP.standM;
/** So far behind the first row of its side (only where more come than there are stands). */
const standBehind = (i: number): number => Math.floor(i / (2 * STRIP.perRow)) * STRIP.behindM;
/** Where stand `i` of the field is. */
export const standAt = (b: EconBuilding, i: number): V2 => atStrip(stripOf(b), standAlong(i), runwayB(isHome(b)) + standSide(i) * (STRIP.rowM + standBehind(i)));

/** Where an aircraft stands, or will come down: the middle of its field. */
export function airfield(world: World, p: Pick<Plane, 'id' | 'owner' | 'ship' | 'base'>): V2 {
  const s = world.unitAlive(p.ship);
  if (s) return deckOf(s, p.id);
  return fieldById(world, p.base)?.pos ?? world.cityOf(p.owner).exit;
}
/** Its own place there, and the way it is turned. */
function standOf(world: World, p: Plane): { x: number; z: number; heading: number } {
  const s = world.unitAlive(p.ship);
  if (s) { const d = deckOf(s, p.id); return { x: d.x, z: d.z, heading: s.heading }; }
  const b = fieldById(world, p.base);
  if (!b) { const e = world.cityOf(p.owner).exit; return { x: e.x, z: e.z, heading: p.heading }; }
  const q = standAt(b, p.stand);
  // (nose to the runway)
  return { x: q.x, z: q.z, heading: b.facing - (standSide(p.stand) * Math.PI) / 2 };
}

function freeStand(world: World, p: Plane): number {
  const taken = new Set<number>();
  for (const o of world.planes) if (o !== p && o.ship === null && o.base === p.base && onGround(o)) taken.add(o.stand);
  // (a town's field has the one side only)
  const b = fieldById(world, p.base);
  const one = b !== null && !isHome(b);
  let i = 0;
  while (taken.has(i) || (one && standSide(i) < 0)) i++;
  return i;
}

/** On the ground: standing, or rolling to or from the runway. */
export const onGround = (p: Plane): boolean => p.state === 'refit' || p.state === 'ready' || p.state === 'takeoff' || p.state === 'taxi';

/** Puts it on its stand, at rest. */
export function park(world: World, p: Plane): void {
  if (p.ship === null) p.stand = freeStand(world, p);
  stand(world, p);
  p.px = p.x; p.pz = p.z; p.py = p.y;
}
/** At its stand (a deck carries it along). */
export function stand(world: World, p: Plane): void {
  const s = standOf(world, p);
  p.x = s.x; p.z = s.z; p.heading = s.heading;
  const u = world.unitAlive(p.ship);
  p.y = u ? u.y + DECK_M : world.terrain.heightAt(p.x, p.z);
}

// The way between a stand and the runway, seen in the direction of take-off (`x` along the runway from its middle, `y` from it towards the stand): straight out, round onto the
// taxiway, along it to the near end and round onto the runway. From the stand at that end straight onto the runway. The way back in is the same one in the mirror, backwards.
/** It turns onto the taxiway with this radius, from the end stand onto the runway with this one; it goes round the end from `END_X`. */
const TURN_M = 8;
const ENTRY_M = 7.5;
export const END_X = STRIP.halfL - 14;
const ROUND_M = STRIP.taxiM / 2;
const atEnd = (x: number): boolean => x < TURN_M + 2 - END_X;
/** Where on the runway the way from the stand at `x` ends, and how long it is. */
const wayEnd = (x: number): number => (atEnd(x) ? x + ENTRY_M : -END_X);
const wayLen = (x: number): number => (atEnd(x) ? STRIP.rowM - ENTRY_M + (ENTRY_M * Math.PI) / 2 : STRIP.rowM - STRIP.taxiM - TURN_M + (TURN_M * Math.PI) / 2 + (x - TURN_M + END_X) + ROUND_M * Math.PI);
interface Pose { readonly x: number; readonly y: number; readonly h: number }
/** Where it is after `s` metres of it, and the way it goes there. */
function onWay(x: number, s: number): Pose {
  const r = atEnd(x) ? ENTRY_M : TURN_M;
  const y = atEnd(x) ? ENTRY_M : STRIP.taxiM + TURN_M;
  let d = s - (STRIP.rowM - y);
  if (d <= 0) return { x, y: STRIP.rowM - s, h: -Math.PI / 2 };
  if (d <= (r * Math.PI) / 2) {
    const k = d / r;
    return atEnd(x) ? { x: x + r * (1 - Math.cos(k)), y: y - r * Math.sin(k), h: k - Math.PI / 2 } : { x: x - r * (1 - Math.cos(k)), y: y - r * Math.sin(k), h: -Math.PI / 2 - k };
  }
  d -= (r * Math.PI) / 2;
  const along = x - r + END_X;
  if (d <= along) return { x: x - r - d, y: STRIP.taxiM, h: -Math.PI };
  const k = Math.min(Math.PI, (d - along) / ROUND_M);
  return { x: -END_X - ROUND_M * Math.sin(k), y: ROUND_M * (1 + Math.cos(k)), h: k - Math.PI };
}
/** Puts it at that place of the runway `r`; `back`: the way in. */
function putOnWay(p: Plane, r: Runway, q: Pose, back: boolean): void {
  const side = standSide(p.stand);
  const c = at(r, 1, p.dir * (back ? -q.x : q.x), side * q.y);
  p.x = c.x; p.z = c.z;
  // (in the mirror and backwards: along the runway the same way, across it the other)
  p.heading = r.heading + Math.atan2(side * (back ? -1 : 1) * Math.sin(q.h), p.dir * Math.cos(q.h));
}
/** Gathering its speed, or losing it, takes so long, and so many metres. */
const RAMP_S = AIRFIELD.rollMps / AIRFIELD.rollAcc;
const RAMP_M = (AIRFIELD.rollMps * RAMP_S) / 2;
/** So far it has still to go `t` seconds before it stops. */
const toGo = (t: number): number => (t <= 0 ? 0 : t < RAMP_S ? (AIRFIELD.rollAcc * t * t) / 2 : RAMP_M + (t - RAMP_S) * AIRFIELD.rollMps);
/** How far it has gone on it when it is `s` metres on its way from its stand (less than nothing: still behind the first row). */
const past = (p: Plane, s: number): number => s - standBehind(p.stand);
/** Its stand along the runway, seen the way it takes off; and the way it has landed, in the mirror. */
const outX = (p: Plane): number => p.dir * standAlong(p.stand);
const inX = (p: Plane): number => -p.dir * standAlong(p.stand);
/** How long it rolls from its stand to where it takes off. */
const rollOutS = (p: Plane): number => (p.ship !== null ? AIRFIELD.deckS : (wayLen(outX(p)) + standBehind(p.stand)) / AIRFIELD.rollMps + RAMP_S);
/** How long it runs out on the runway, `L` metres from where it touched down, until it rolls at `to` (m/s). */
const runOutS = (p: Plane, L: number, to: number): number => (2 * L) / (AIR.rows[p.kind].speed * AIRFIELD.touchSpeed + to);
/** How long it runs before it is off the ground. */
const runS = (p: Plane, L: number): number => (2.3 * L) / AIR.rows[p.kind].speed;
/** One that has landed would be so long in coming to where it could take off again. */
const roundS = (p: Plane): number => runOutS(p, STRIP.halfL + END_X, AIRFIELD.rollMps) + (2 * END_X + 2 * ROUND_M * Math.PI) / AIRFIELD.rollMps + RAMP_S / 2;
/** Does it still stand on its stand though it has been sent off? */
export const waits = (world: World, p: Plane): boolean => p.state === 'takeoff' && p.slot - world.time >= rollOutS(p);

/** Those that use the runway of `p`'s field or deck, or are on their way to it or from it. */
const moving = (world: World, p: Plane, base: number | null): Plane[] => world.planes.filter((o) => o !== p && o.ship === p.ship && o.base === base && (o.state === 'takeoff' || o.state === 'landing' || o.state === 'taxi'));

/** From `t` on, when it can take off, or (`lands`) touch down: apart from the others on the runway and on the taxiway, and never against them. */
function freeSlot(world: World, p: Plane, base: number | null, t: number, lands: boolean): number {
  const all = moving(world, p, base);
  if (p.ship !== null) return all.reduce((s, o) => Math.max(s, o.slot + AIRFIELD.deckGapS), t);
  const gap = AIRFIELD.gapS;
  const mine = lands ? 0 : rollOutS(p);
  for (const o of all) if (o.dir !== p.dir) t = Math.max(t, o.slot + (o.state === 'takeoff' ? 2 * gap : roundS(o)) + mine);
  // when one that has landed is off the runway, seen from when another begins its run and passes there
  const L = STRIP.halfL + END_X;
  const clear = (down: Plane, up: Plane): number => runOutS(down, L, AIRFIELD.rollMps) + 2 - runS(up, L);
  // the moments that are taken, on the runway and where they come together on the taxiway; each step goes past one of them
  const taken: number[] = [];
  for (const o of all) {
    if (o.dir !== p.dir) continue;
    taken.push(o.slot);
    if (o.state === 'takeoff') { if (lands) taken.push(o.slot - roundS(p), o.slot - clear(p, o) + gap); }
    else if (lands) taken.push(o.slot + roundS(o) - roundS(p));
    else taken.push(o.slot + roundS(o), o.slot + clear(o, p) - gap);
  }
  taken.sort((a, b) => a - b);
  for (const c of taken) if (Math.abs(t - c) < gap - 1e-6) t = c + gap;
  return t;
}

/** Can an aircraft that stands ready leave now? */
export function canGo(world: World, p: Plane): boolean {
  if (p.state !== 'ready') return false;
  if (p.ship !== null) return true;
  const b = fieldById(world, p.base);
  return !!b && serves(b, p.owner) && runwayWhole(b);
}

/** It leaves its stand for the runway; `toward`: what it takes off for. */
export function leave(world: World, p: Plane, toward: V2): void {
  if (isFloat(world, p)) { world.factions[p.owner].airTally.sorties++; p.state = 'out'; p.heading = headingTo(p, toward); return; }
  const r = runway(world, p, false);
  // (into the traffic that is there; else the way that is quicker)
  const o = p.ship === null ? moving(world, p, p.base)[0] : undefined;
  p.dir = 1;
  if (o) p.dir = o.dir;
  else if (p.ship === null && r) {
    // (how long it rolls, and then turns)
    // (off the ground it goes straight on first: the wrong way it has to come back as far)
    const takes = (d: number): number => {
      p.dir = d;
      const off = Math.abs(angleDiff(d < 0 ? r.heading + Math.PI : r.heading, headingTo(p, toward)));
      return rollOutS(p) + off / (AIR.rows[p.kind].turnDegps * DEG) + (AIR.straightS + AIR.easeS / 2) * (1 - Math.cos(off));
    };
    p.dir = takes(-1) < takes(1) ? -1 : 1;
  }
  p.slot = freeSlot(world, p, p.base, world.time + rollOutS(p), false);
  p.state = 'takeoff';
}

const at = (r: Runway, dir: number, a: number, b: number): V2 => { const c = Math.cos(r.heading) * dir; const s = Math.sin(r.heading) * dir; return { x: r.x + c * a - s * b, z: r.z + s * a + c * b }; };

/** To the runway, along it, and up. */
export function takeoff(world: World, p: Plane): void {
  if (p.hp <= 0) return; // (hit where it rolls: air.airSecond takes it away)
  const r = runway(world, p, false);
  const t = world.time - p.slot;
  const b = fieldById(world, p.base);
  const lost = !r || (p.ship === null && (!b || !serves(b, p.owner)));
  if (lost || (b && !runwayWhole(b) && waits(world, p))) {
    // (cratered before it has set out: what he has ordered waits till the runway is mended, the staff thinks again; one that rolls already gets away)
    stand(world, p);
    if (!lost && p.ordered) p.slot = freeSlot(world, p, p.base, world.time + rollOutS(p) + 1, false);
    else { p.state = 'ready'; p.aim = null; p.raid = null; p.targetId = null; p.goal = null; p.with = null; p.ordered = false; }
    return;
  }
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const deck = p.ship !== null;
  const from = deck ? -r.halfL * 0.1 : wayEnd(outX(p));
  if (t < 0) {
    if (waits(world, p)) { stand(world, p); return; }
    if (deck) {
      const s = standOf(world, p);
      const to = at(r, p.dir, from, 0);
      const k = 1 + t / AIRFIELD.deckS;
      p.x = s.x + (to.x - s.x) * k;
      p.z = s.z + (to.z - s.z) * k;
      p.heading = turnToward(p.heading, k < 0.85 ? headingTo(s, to) : head, 2.4 * world.dt);
    } else {
      // (it gathers speed on the way out of its stand, and loses it on the way round the end)
      const left = toGo(-t);
      const S = wayLen(outX(p)) + standBehind(p.stand);
      putOnWay(p, r, onWay(outX(p), past(p, left > S - RAMP_M ? toGo(rollOutS(p) + t) : S - left)), false);
    }
    p.y = deck ? r.y : world.terrain.heightAt(p.x, p.z);
    return;
  }
  // (slowly at first, and at its flying speed when it is off the ground)
  const L = r.halfL - from;
  const k = t / runS(p, L);
  const a = L * k * k * (0.7 + 0.3 * k);
  const q = at(r, p.dir, from + Math.min(a, L), 0);
  p.x = q.x; p.z = q.z;
  p.heading = turnToward(p.heading, head, 4.8 * world.dt);
  const up = clamp((a / L - 0.6) / 0.4, 0, 1);
  p.y = (deck ? r.y : world.terrain.heightAt(p.x, p.z)) + up * up * AIR.rows[p.kind].altM * 0.082;
  if (a < L) return;
  p.heading = head;
  p.left = AIR.rows[p.kind].fuelS;
  if (p.aim) world.factions[p.owner].airTally.sorties++;
  p.state = p.aim ? 'out' : 'home';
}

/**
 * The shortest way from (`x`, `y`), turned by `h`, onto the origin and along +x, with turns of radius `r`: a turn, straight on, a turn (the four such ways are tried).
 * Returns how far it has to turn first (rad; the sign as of headings). The way gets shorter with every step along it, so nobody circles for ever.
 */
function wayIn(x: number, y: number, h: number, r: number): number {
  // (a turn that is all but a full one is none: it is a little past its line)
  const round = (a: number): number => { const q = ((a % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI); return q > 2 * Math.PI - 0.12 ? q - 2 * Math.PI : q; };
  let best = Infinity;
  let turn = 0;
  for (const s of [1, -1]) for (const e of [1, -1]) {
    // the middles of the two turns
    const dx = -(x - s * r * Math.sin(h));
    const dy = e * r - (y + s * r * Math.cos(h));
    const d = Math.hypot(dx, dy);
    if (s !== e && d < 2 * r) continue;
    const way = Math.atan2(dy, dx) + (s === e ? 0 : s * Math.asin((2 * r) / d));
    const t = round(s * (way - h));
    const long = r * (Math.abs(t) + Math.abs(round(-e * way))) + (s === e ? d : Math.sqrt(d * d - 4 * r * r));
    if (long < best) { best = long; turn = s * t; }
  }
  return clamp(turn, -1.5, 1.5);
}

/** Where one that is on its way home flies to: the shortest way onto the line of the runway; near enough on it, and the runway free, it comes down. */
export function approach(world: World, p: Plane): V2 {
  const r = runway(world, p, true);
  if (!r) return { x: p.x, z: p.z };
  const row = AIR.rows[p.kind];
  const R = row.speed / (row.turnDegps * DEG);
  if (p.ship !== null) p.dir = 1;
  else if (dist(p, r) > 3 * R + r.halfL) {
    // (the end that is nearer to it, if the way in lies on the map)
    const gate = (d: number): V2 => at(r, d, -r.halfL - 3 * R, 0);
    const [m, n] = [gate(1), gate(-1)];
    const [im, io] = [world.terrain.inBounds(m.x, m.z), world.terrain.inBounds(n.x, n.z)];
    const there = im && io ? moving(world, p, comesTo(world, p)!.id)[0] : undefined; // (the way the others go)
    p.dir = there ? there.dir : im !== io ? (im ? 1 : -1) : dist(p, m) <= dist(p, n) ? 1 : -1;
  }
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const c = Math.cos(head);
  const s = Math.sin(head);
  // (`a`: along the way in, 0 at the near end of the runway; `b`: beside it)
  const a = (p.x - r.x) * c + (p.z - r.z) * s + r.halfL;
  const b = -(p.x - r.x) * s + (p.z - r.z) * c;
  const turned = angleDiff(head, p.heading);
  const off = Math.abs(turned);
  const gate = -(2.2 * R + 120);
  const on = (x: number, y: number): V2 => at(r, p.dir, x - r.halfL, y);
  if (a < -70 && a > gate * 1.7 && Math.abs(b) < 70 && off < 0.8) {
    // (all but on the line: first straight along it)
    if (Math.abs(b) > 30 || off > 0.3) return on(a + 100, 0);
    const base = p.ship === null ? comesTo(world, p)!.id : null;
    // (behind others it comes in more slowly, as slowly as it can; else it goes round again)
    const when = freeSlot(world, p, base, world.time - a / (row.speed * AIRFIELD.landSpeed), true);
    if (when <= world.time - a / (row.speed * AIRFIELD.slowSpeed)) { p.state = 'landing'; p.slot = when; p.base = base; }
    return on(a + 100, 0);
  }
  const to = p.heading + wayIn(a - gate, b, turned, 1.1 * R);
  return { x: p.x + Math.cos(to) * 200, z: p.z + Math.sin(to) * 200 };
}

/** Down the line and onto the runway. */
export function landing(world: World, p: Plane): void {
  const r = runway(world, p, true);
  if (!r || (p.ship === null && comesTo(world, p)?.id !== p.base)) { p.state = 'home'; return; }
  const row = AIR.rows[p.kind];
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const c = Math.cos(head);
  const s = Math.sin(head);
  let a = (p.x - r.x) * c + (p.z - r.z) * s + r.halfL;
  let b = -(p.x - r.x) * s + (p.z - r.z) * c;
  // (slower all the way, so that it touches down at its time and as fast as all do)
  const touch = row.speed * AIRFIELD.touchSpeed;
  const v = clamp((-2 * a) / Math.max(world.dt, p.slot - world.time) - touch, touch, row.speed);
  a += v * world.dt;
  b *= Math.max(0, 1 - Math.max(0.9, 2.5 / Math.max(world.dt, p.slot - world.time)) * world.dt); // (on the line when it touches down)
  const q = at(r, p.dir, a - r.halfL, b);
  p.x = q.x; p.z = q.z;
  p.heading = turnToward(p.heading, head, 0.5 * world.dt);
  const want = r.y + Math.max(0, -a) * AIRFIELD.glide;
  p.y += clamp(want - p.y, -16 * world.dt, 16 * world.dt);
  p.y = Math.max(p.y, p.ship !== null ? r.y : world.terrain.heightAt(p.x, p.z) + Math.min(6, Math.max(0, -a) * 0.1));
  if (a < 0) return;
  p.state = 'taxi';
  p.slot = world.time - a / touch; // (it is so far along already)
  if (p.ship === null) p.stand = freeStand(world, p);
}

/** It runs out and rolls to its stand; true: it is there. */
export function taxi(world: World, p: Plane): boolean {
  const r = runway(world, p, false);
  if (!r) return true;
  const deck = p.ship !== null;
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const L = deck ? 2 * r.halfL - 14 : r.halfL - wayEnd(inX(p));
  const v = AIR.rows[p.kind].speed * AIRFIELD.touchSpeed;
  const to = deck ? 0 : AIRFIELD.rollMps;
  const T = runOutS(p, L, to);
  const t = world.time - p.slot;
  let done = false;
  if (t < T || deck) {
    const s = Math.min(t, T);
    const e = at(r, p.dir, -r.halfL + v * s - ((v - to) * s * s) / (2 * T), 0);
    const k = clamp((t - T) / AIRFIELD.deckS, 0, 1);
    const q = standOf(world, p);
    p.x = e.x + (q.x - e.x) * k;
    p.z = e.z + (q.z - e.z) * k;
    p.heading = turnToward(p.heading, k <= 0 ? head : k < 0.8 ? headingTo(e, q) : q.heading, (k > 0 ? 2.4 : 0.8) * world.dt);
    done = k >= 1;
  } else {
    const S = wayLen(inX(p)) + standBehind(p.stand);
    const rolls = S / AIRFIELD.rollMps + RAMP_S / 2;
    putOnWay(p, r, onWay(inX(p), past(p, Math.min(S, toGo(rolls - (t - T))))), true);
    // (there it stands with its tail to the runway, and swings round)
    const k = clamp((t - T - rolls) / AIRFIELD.swingS, 0, 1);
    p.heading += Math.PI * k * k * (3 - 2 * k);
    done = k >= 1;
  }
  const g = deck ? r.y : world.terrain.heightAt(p.x, p.z);
  p.y = Math.max(g, p.y - 8 * world.dt);
  return done;
}

/** Is there a way for fuel and bombs to the field? (The capital's has its own.) */
export const isFed = (world: World, b: EconBuilding): boolean => isHome(b) || linkedAt(world, b.owner, b.pos);

/** A burst at `at` among the aircraft on the ground: those near it take it as men in the open do. */
export function hitParked(world: World, p: V2, radius: number, damage: number): void {
  for (const o of world.planes) {
    if (o.ship !== null || !onGround(o)) continue;
    const d = Math.hypot(o.x - p.x, o.z - p.z) - 4;
    if (d < radius) o.hp -= damage * (d <= 0 ? 1 : 1 - d / radius);
  }
}

const SC: Unit[] = [];
/** The enemy who is at the field with men or armour. */
const intruder = (world: World, b: EconBuilding): Unit | null => {
  for (const u of world.spatial.query(b.pos.x, b.pos.z, STRIP.halfL + fieldHalfW(b) + AIRFIELD.stormM, SC)) if (u.hp > 0 && !u.fixed && !u.routing && !u.ship && u.primary !== null && world.isHostile(b.owner, u.owner) && offField(b, u.pos) <= AIRFIELD.stormM) return u;
  return null;
};

/** Is the enemy at the runway? Nothing new is put there while he is. */
export const stormed = (world: World, b: EconBuilding): boolean => intruder(world, b) !== null;

/**
 * Once a second: the fields mend themselves, a town's for munitions; the enemy at the runway shoots up what stands there, and what is ready leaves for another field;
 * a squadron whose field is gone belongs to the nearest one that is left, and one that stands elsewhere than its squadron flies over.
 */
export function fieldSecond(world: World): void {
  for (const b of world.econ) {
    if (!isField(b) || b.owner < 0 || b.ruined || b.progress < 1) continue;
    const f = world.factions[b.owner];
    const foe = intruder(world, b);
    if (foe) {
      const here = world.planes.filter((p) => p.base === b.id).length;
      const away = nearestField(world, b.owner, b.pos, here, b.id);
      for (const p of world.planes) {
        if (p.ship !== null || p.base !== b.id || (p.state !== 'ready' && p.state !== 'refit' && !(waits(world, p) && !runwayWhole(b)))) continue;
        if (away && p.owner === b.owner && canGo(world, p)) {
          const g = world.wings.find((x) => x.id === p.wing);
          if (g && g.base === b.id) g.base = away.id;
          p.aim = null;
          leave(world, p, away.pos);
        } else p.hp -= AIRFIELD.stormDps;
      }
      continue;
    }
    if (b.hp < b.maxHp) {
      const step = Math.min(b.maxHp - b.hp, b.maxHp * AIRFIELD.repairPerS);
      const m = isHome(b) ? 0 : (step / b.maxHp) * AIRFIELD.repairM;
      if (f.m >= m) { f.m -= m; f.spentTotalM += m; b.hp += step; }
    }
  }
  for (const g of world.wings) {
    if (g.base === null) continue;
    const b = fieldById(world, g.base);
    if (!b || !serves(b, g.owner)) g.base = nearestField(world, g.owner, b ? b.pos : world.hqPos(g.owner), g.size)?.id ?? g.base;
    for (const p of world.planes) if (p.wing === g.id && p.base !== g.base && canGo(world, p)) { p.aim = null; leave(world, p, fieldById(world, g.base)?.pos ?? p); }
  }
  // what stands on a field that is another's now, or a ruin
  for (const p of world.planes) {
    if (p.ship !== null || !onGround(p)) continue;
    const b = fieldById(world, p.base);
    if (!b || !serves(b, p.owner)) p.hp = 0;
  }
}

/** THE ONE ANSWER to what an airfield of the enemy's is worth to those who fire at it: the runway while it is whole, and the aircraft that are seen to stand there (in unit prices). `pos`: where they stand, else the runway. */
export function fieldWorth(world: World, f: Faction | number, b: EconBuilding, sees: (p: V2) => boolean = (p) => placeSeen(world, typeof f === 'number' ? f : f.id, p)): { v: number; pos: V2; planes: number } {
  const seen = sees(b.pos);
  let n = 0;
  let v = b.progress < 1 ? AIRFIELD.worth / 2 : runwayWhole(b) ? AIRFIELD.worth : isHome(b) ? 0 : AIRFIELD.worth / 3;
  let x = 0;
  let z = 0;
  if (seen) for (const p of world.planes) {
    if (p.ship !== null || p.base !== b.id || !onGround(p)) continue;
    n++; x += p.x; z += p.z;
    v += (AIR.rows[p.kind].buyP + AIR.rows[p.kind].buyM) * AIRFIELD.takes;
  }
  return { v, pos: n > 0 ? { x: x / n, z: z / n } : { x: b.pos.x, z: b.pos.z }, planes: n };
}

/** The enemy's airfields that side `f` sees now, and what each is worth to a salvo or a sortie. `sees`: whose eyes count (ships have their own). */
export function fieldTargets(world: World, f: number, sees: (p: V2) => boolean = (p) => placeSeen(world, f, p)): { readonly b: EconBuilding; readonly v: number; readonly pos: V2; readonly planes: number }[] {
  const out: { b: EconBuilding; v: number; pos: V2; planes: number }[] = [];
  for (const b of world.econ) {
    if (!isField(b) || b.ruined || !fairGame(world, f, b.owner) || !sees(b.pos)) continue;
    const w = fieldWorth(world, f, b, sees);
    if (w.v > 0) out.push({ b, v: w.v, pos: w.pos, planes: w.planes });
  }
  return out;
}

/** The squadron's field, if it has one on land. */
export const baseOf = (world: World, g: Wing): EconBuilding | null => fieldById(world, g.base);
/** May the aircraft of `g` be sent to `p`? (As far as they reach from their field; from a ship and for those that reach everywhere: always.) */
export const inReach = (world: World, g: Pick<Wing, 'kind' | 'base'>, p: V2): boolean => {
  const b = fieldById(world, g.base);
  return !b || dist(b.pos, p) <= AIR.rows[g.kind].radiusM;
};
