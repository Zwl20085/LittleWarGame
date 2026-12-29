import { AIR, AIRFIELD, type PlaneKind } from './airTable';
import type { Plane, Wing } from './air';
import { atStrip, offStrip, STRIP } from './airstrip';
import { enemyDistance } from './frontai';
import { placeSeen } from './fireMission';
import { DECK_M, deckOf } from './naval/shipAir';
import { specOf } from './naval/ships';
import { spares } from './pactRules';
import { linkedAt } from './supplyField';
import type { EconBuilding, Faction, Unit } from './types';
import { DEG, angleDiff, clamp, dist, headingTo, turnToward, type V2 } from './vec';
import type { World } from './world';

/**
 * AIRFIELDS: where aircraft stand, how they get up and down, and what becomes of them on the ground. The field itself is a building of the economy (econ.ts, kind `airfield`): that file
 * builds, damages and hands it over. The capital's is there from the start and is never lost. A carrier's deck is a field too: the same runway, only that it sails (naval/shipAir.ts).
 *
 *   one runway: one aircraft every `gapS`; cratered (under `craterShare` of its strength) nobody takes off from it, but it can be landed on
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

interface Runway { readonly x: number; readonly z: number; readonly y: number; readonly heading: number; /** Half its length; where along it one that takes off begins. */ readonly halfL: number; readonly from: number }
/** The runway aircraft `p` uses; `home`: the one it comes down on, not the one it stands at. */
function runway(world: World, p: Plane, home: boolean): Runway | null {
  const s = world.unitAlive(p.ship);
  if (s) { const h = specOf(s).lengthM * 0.47; return { x: s.pos.x, z: s.pos.z, y: s.y + DECK_M, heading: s.heading, halfL: h, from: -h * 0.1 }; }
  const b = home ? comesTo(world, p) : fieldById(world, p.base);
  if (!b) return null;
  const m = atStrip(stripOf(b), 0, STRIP.runwayIn - fieldHalfW(b));
  return { x: m.x, z: m.z, y: world.terrain.heightAt(m.x, m.z), heading: b.facing, halfL: STRIP.halfL, from: 6 - STRIP.halfL };
}

/** Where stand `i` of the field is. (More than it has: one more row.) */
export function standAt(b: EconBuilding, i: number): V2 {
  const row = Math.floor(i / STRIP.perRow);
  return atStrip(stripOf(b), (i % STRIP.perRow - (STRIP.perRow - 1) / 2) * STRIP.standM, STRIP.runwayIn - fieldHalfW(b) + STRIP.rowM + row * STRIP.rowGapM);
}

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
  return { x: q.x, z: q.z, heading: b.facing - Math.PI / 2 };
}

function freeStand(world: World, p: Plane): number {
  const taken = new Set<number>();
  for (const o of world.planes) if (o !== p && o.ship === null && o.base === p.base && onGround(o)) taken.add(o.stand);
  let i = 0;
  while (taken.has(i)) i++;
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

/** When the runway is free for one more: after all that are on it or booked. */
function runwayFree(world: World, p: Plane, base: number | null): number {
  let t = world.time;
  for (const o of world.planes) if (o !== p && o.owner === p.owner && o.ship === p.ship && o.base === base && (o.state === 'takeoff' || o.state === 'landing' || o.state === 'taxi')) t = Math.max(t, o.slot + AIRFIELD.gapS);
  return t;
}

/** Can an aircraft that stands ready leave now? */
export function canGo(world: World, p: Plane): boolean {
  if (p.state !== 'ready') return false;
  if (p.ship !== null) return true;
  const b = fieldById(world, p.base);
  return !!b && serves(b, p.owner) && runwayWhole(b);
}

/** It leaves its stand for the runway; `toward`: what it takes off for (it takes the end that points there). */
export function leave(world: World, p: Plane, toward: V2): void {
  if (isFloat(world, p)) { world.factions[p.owner].airTally.sorties++; p.state = 'out'; p.heading = headingTo(p, toward); return; }
  const r = runway(world, p, false);
  p.dir = p.ship === null && r && Math.cos(r.heading - headingTo(p, toward)) < 0 ? -1 : 1;
  p.slot = Math.max(world.time + AIRFIELD.taxiS, runwayFree(world, p, p.base));
  p.state = 'takeoff';
}

const at = (r: Runway, dir: number, a: number, b: number): V2 => { const c = Math.cos(r.heading) * dir; const s = Math.sin(r.heading) * dir; return { x: r.x + c * a - s * b, z: r.z + s * a + c * b }; };

/** To the runway, along it, and up. */
export function takeoff(world: World, p: Plane): void {
  if (p.hp <= 0) return; // (hit where it rolls: air.airSecond takes it away)
  const r = runway(world, p, false);
  const t = world.time - p.slot;
  const b = fieldById(world, p.base);
  if (!r || (p.ship === null && (!b || !serves(b, p.owner) || (t < 0 && !runwayWhole(b))))) {
    // (bombed before it got away: it waits again, and what he has ordered holds)
    const g = world.wings.find((w) => w.id === p.wing);
    if (g && !g.order && p.ordered && p.aim) g.order = p.targetId !== null ? { kind: 'unit', id: p.targetId, at: p.aim } : { kind: 'place', at: p.aim };
    stand(world, p);
    p.state = 'ready'; p.aim = null; p.raid = null; p.targetId = null; p.goal = null; p.with = null; p.ordered = false;
    return;
  }
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const turn = 2.4 * world.dt;
  if (t < 0) {
    const s = standOf(world, p);
    const to = at(r, p.dir, r.from, 0);
    const k = clamp(1 + t / AIRFIELD.taxiS, 0, 1);
    p.x = s.x + (to.x - s.x) * k;
    p.z = s.z + (to.z - s.z) * k;
    p.y = p.ship !== null ? r.y : world.terrain.heightAt(p.x, p.z);
    p.heading = turnToward(p.heading, k > 0 && k < 0.85 ? headingTo(s, to) : k > 0 ? head : p.heading, turn);
    return;
  }
  const v = AIR.rows[p.kind].speed;
  const L = r.halfL - r.from;
  const a = (v * v * t * t) / (4 * L);
  const q = at(r, p.dir, r.from + Math.min(a, L), 0);
  p.x = q.x; p.z = q.z;
  p.heading = turnToward(p.heading, head, turn * 2);
  const up = clamp((a / L - 0.6) / 0.4, 0, 1);
  p.y = (p.ship !== null ? r.y : world.terrain.heightAt(p.x, p.z)) + up * up * AIR.rows[p.kind].altM * 0.082;
  if (a < L) return;
  p.heading = head;
  p.left = AIR.rows[p.kind].fuelS;
  if (p.aim) world.factions[p.owner].airTally.sorties++;
  p.state = p.aim ? 'out' : 'home';
}

/** Where one that is on its way home flies to: round to the end of the runway and onto its line; near enough on it, and the runway free, it comes down. */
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
    p.dir = im !== io ? (im ? 1 : -1) : dist(p, m) <= dist(p, n) ? 1 : -1;
  }
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const c = Math.cos(head);
  const s = Math.sin(head);
  // (`a`: along the way in, 0 at the near end of the runway; `b`: beside it)
  const a = (p.x - r.x) * c + (p.z - r.z) * s + r.halfL;
  const b = -(p.x - r.x) * s + (p.z - r.z) * c;
  const off = Math.abs(angleDiff(p.heading, head));
  const gate = -(2.2 * R + 120);
  const on = (x: number, y: number): V2 => at(r, p.dir, x - r.halfL, y);
  if (a < -70 && a > gate * 1.7 && Math.abs(b) < 40 && off < 0.35) {
    const base = p.ship === null ? comesTo(world, p)!.id : null;
    // (behind others it comes in more slowly, as slowly as it can; else it goes round again)
    const when = Math.max(world.time - a / (row.speed * AIRFIELD.landSpeed), runwayFree(world, p, base));
    if (when <= world.time - a / (row.speed * AIRFIELD.slowSpeed)) { p.state = 'landing'; p.slot = when; p.base = base; }
    return on(a + 100, 0);
  }
  if (a < gate || (a < -150 && off < 1.2 && Math.abs(b) < 1.2 * R)) return on(a + 1.1 * R, 0);
  // the way out, beside the field, to turn in from (on the side it is on, unless only the other one lies on the map)
  const [near, far] = [on(gate - 0.6 * R, (b < 0 ? -2 : 2) * R), on(gate - 0.6 * R, (b < 0 ? 2 : -2) * R)];
  return !world.terrain.inBounds(near.x, near.z) && world.terrain.inBounds(far.x, far.z) ? far : near;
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
  const v = clamp(-a / Math.max(world.dt, p.slot - world.time), row.speed * AIRFIELD.slowSpeed * 0.9, row.speed * AIRFIELD.landSpeed);
  a += v * world.dt;
  b *= Math.max(0, 1 - 0.9 * world.dt);
  const q = at(r, p.dir, a - r.halfL, b);
  p.x = q.x; p.z = q.z;
  p.heading = turnToward(p.heading, head, 0.5 * world.dt);
  const want = r.y + Math.max(0, -a) * AIRFIELD.glide;
  p.y += clamp(want - p.y, -16 * world.dt, 16 * world.dt);
  p.y = Math.max(p.y, p.ship !== null ? r.y : world.terrain.heightAt(p.x, p.z) + Math.min(6, Math.max(0, -a) * 0.1));
  if (a < 0) return;
  p.state = 'taxi';
  p.slot = world.time;
  if (p.ship === null) p.stand = freeStand(world, p);
}

/** It runs out and rolls to its stand; true: it is there. */
export function taxi(world: World, p: Plane): boolean {
  const r = runway(world, p, false);
  if (!r) return true;
  const v = AIR.rows[p.kind].speed * AIRFIELD.landSpeed;
  const L = 2 * r.halfL - 14;
  const T = (2 * L) / v;
  const t = world.time - p.slot;
  const s = Math.min(t, T);
  const end = at(r, p.dir, -r.halfL + v * s - (v * v * s * s) / (4 * L), 0);
  const head = p.dir < 0 ? r.heading + Math.PI : r.heading;
  const k = clamp((t - T) / AIRFIELD.taxiS, 0, 1);
  const q = standOf(world, p);
  p.x = end.x + (q.x - end.x) * k;
  p.z = end.z + (q.z - end.z) * k;
  const g = p.ship !== null ? r.y : world.terrain.heightAt(p.x, p.z);
  p.y = Math.max(g, p.y - 8 * world.dt);
  p.heading = turnToward(p.heading, k <= 0 ? head : k < 0.8 ? headingTo(end, q) : q.heading, (k > 0 ? 2.4 : 0.8) * world.dt);
  return k >= 1;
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
        if (p.ship !== null || p.base !== b.id || (p.state !== 'ready' && p.state !== 'refit')) continue;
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
    if (!isField(b) || b.ruined || b.owner < 0 || !world.isHostile(f, b.owner) || spares(world, f, b.owner) || !sees(b.pos)) continue;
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
