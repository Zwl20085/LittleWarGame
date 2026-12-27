import { deckShare } from './crossingTable';
import { countSector } from './sectorTable';
import { unitValue } from './strength';
import { capacityOf, feedWay } from './supplyLines';
import { boldnessOf } from './hqOps';
import { firstCrossing, type Crossing } from './terrainai';
import { fordStretchAt, RIVER, wadesFords } from './riverProfile';
import { MOTOR } from './movement';
import { rideSpeedShare, TOW, tows } from './tow';
import { axisRiverEntry, bestPontoonSite } from './pontoon';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 THE JUDGEMENT OF AN ATTACK'S GROUND (docs/V6_DESIGN.md section 3.1): what a way costs an attack, the crossing on it and
 * what that passes, the enemy known along an axis, the side's boldness. Pure figures for the force plan
 * (groups/forcePlanInput.ts), which alone decides who attacks where. Tables: AXES, PINCER.
 */
export const AXES = {
  /** The force is taken within this of the tail (m); the tail lies this far behind the sector's stand line. */
  tailBackM: 60,
  /** Objectives: enemy-held places within this of a sector (m); known enemy there costs this many metres per unit of value; the finish target's places count this x nearer. */
  targetMaxM: 1300,
  enemyCostM: 0.6,
  /** The plan-time contract: a class has a way when its route ends within this of the head (m). */
  wayEndM: 80,
  /** The plan-time contract: the best `contractTop` candidates are ranked by their real route; a force whose march and crossing take longer than arriveMaxS is refused (s). */
  arriveMaxS: 480,
  /** A deck for the vehicles of an arm: the table's time to float one (s, for the plan), how often the waiting vehicles ask for their way, when they are given up. */
  deckS: 150,
  /** What lies within this (and what its suburbs add: capitalSize.ts) of an enemy capital belongs to the capital (m): the finish, not a place of its own. */
  capitalClearM: 450,
} as const;

export const PINCER = {
  /** An arm whose way crosses water takes no more units than its crossing passes in this many seconds (crossingTable.ts). */
  crossMaxS: 150,
} as const;

/** Armour and motorised infantry go to the arms first. */
const mobile = (u: Unit): number => (u.def.kind === 'vehicle' ? 0 : u.def.id === 'motor_inf' ? 1 : 2);


/** The side's boldness now (hqOps.BOLD): its population present against the strongest enemy it is at war with. */
export function boldTotal(world: World, f: Faction): number {
  let e = 0;
  for (const g of world.factions) if (g.alive && g.id !== f.id && world.isHostile(f.id, g.id)) e = Math.max(e, g.popPresent);
  return e > 0 ? f.popPresent / e : 0; // (no enemy counted: no figure, the old values)
}
export function boldness(world: World, f: Faction): number {
  return boldnessOf(boldTotal(world, f));
}

/** The crossing as the capacity table wants it: a ford is as many decks as its fordable stretch has (one every RIVER.fordLaneM: fordDecks.ts), a pontoon a share of a deck. */
function priced(world: World, c: Crossing): { kind: Crossing['kind']; decks: number } {
  if (c.kind !== 'ford') return { kind: c.kind, decks: deckShare(c.feature?.kind) };
  const st = fordStretchAt(world.map, c.pos, 60);
  return { kind: c.kind, decks: st ? Math.max(1, Math.ceil(st.lengthM / RIVER.fordLaneM)) : 1 };
}

/** How many units an arm from `tail` to `head` may take: all, or what the crossing on its way passes in crossMaxS (supplyLines.capacityOf: the one crossing table). */
export function crossingLimit(world: World, tail: V2, head: V2, n: number): number {
  const c = firstCrossing(world, tail, head);
  if (!c) return n;
  const per = capacityOf([priced(world, c.crossing)]).secondsFor(1);
  return per > 0 ? Math.min(n, Math.floor(PINCER.crossMaxS / per)) : n;
}

const pathLen = (from: V2, pts: readonly V2[]): number => pts.reduce((n, p, i) => n + dist(i === 0 ? from : pts[i - 1], p), 0);
/** A path thinned to points about `stepM` apart (its ends kept). */
function thinned(from: V2, pts: readonly V2[], stepM: number): V2[] {
  const out: V2[] = [{ x: from.x, z: from.z }];
  for (const p of pts) if (dist(out[out.length - 1], p) >= stepM) out.push({ x: p.x, z: p.z });
  const last = pts[pts.length - 1];
  if (last && dist(out[out.length - 1], last) > 1) out.push({ x: last.x, z: last.z });
  return out;
}

export interface RouteContract {
  readonly ok: boolean;
  /** Why not: no way for any of its units, or too long a way. */
  readonly reason: '' | 'unreachable' | 'tooFar' | 'noCrossing';
  /** The units that can make the way in time (a class with no way is left out; a crossing passes only so many). */
  readonly units: Unit[];
  /** The foot route's length (m; the straight line when the force has no foot), the march and the crossing time (s). */
  readonly routeM: number;
  readonly marchS: number;
  readonly crossS: number;
  /** The way the plan was made for (thinned; the straight line when no class has one): what the operation's own side must not blow up (demolition.attackOver). */
  readonly route: V2[];
  /**
   * PHASED BEHIND A DECK: the classes with no way now (vehicles at deep water) for which a pontoon can be floated at
   * `deckAt` (pontoon.bestPontoonSite). They are not left out: the operation orders the deck, the foot goes first,
   * and they follow when their grid has a way (sectorAxis.followUp). `deckS`: the table's time for a deck (AXES.deckS).
   */
  readonly later: Unit[];
  readonly deckAt: V2 | null;
  readonly deckS: number;
}

/**
 * THE PLAN-TIME CONTRACT (docs/COMBAT_MOVEMENT.md axiom 7: a plan that cannot be carried out is refused when it is made,
 * not found out on the way). For a force from `tail` to `head`: every unit CLASS (each vehicle type, men who wade,
 * men and crews who do not, a towed gun behind its truck) must have
 * a way on its own grid; a class with none is phased behind a pontoon when one can be floated on the way (`f`
 * given), else left out; the crossing on the way passes only what the crossing table lets over in
 * `PINCER.crossMaxS` (supplyLines.capacityOf; a fordable stretch by its decks), the rest is left out; and a class
 * whose march plus the crossing does not fit in `AXES.arriveMaxS` is left out (the plan fails when none fits). Called once per plan (a few path queries),
 * never per think.
 */
export function routeContract(world: World, tail: V2, head: V2, force: readonly Unit[], f?: Faction): RouteContract {
  const straight = dist(tail, head);
  const ways = new Map<string, number>();
  let route: V2[] = [{ ...tail }, { ...head }];
  // The CLASSES, each on its own grid: every vehicle type; men who wade a ford (`foot`); men and crews who do not
  // (`dry`: riverProfile.wadesFords); a towed gun behind its truck (`tow`: the truck's grid, tow.ts), which is moved
  // by hand on the dry grid where no truck has a way or the trip is too short to limber.
  const classOf = (u: Unit): string => (u.def.kind === 'vehicle' ? u.def.id : wadesFords(u) ? 'foot' : 'dry');
  const way = (key: string, u: Unit, towed: boolean): number => {
    let m = ways.get(key);
    if (m === undefined) {
      // (a gun that is limbered now is still planned by hand on the dry foot grid when no truck has a way)
      const r = (towed ? world.nav(true, TOW.slopeDeg, true) : tows(u) ? world.nav(false, u.def.maxSlopeDeg, false, false, true) : world.navFor(u)).pathByField(tail, head);
      // (a route that stops short of the head — the nearest point this grid reaches, at the water — is no way)
      const there = r.ok && r.points.length > 0 && dist(r.points[r.points.length - 1], head) <= AXES.wayEndM;
      ways.set(key, (m = there ? Math.max(straight, pathLen(tail, r.points)) : -1));
      if (there && (key === 'foot' || route.length === 2)) route = thinned(tail, r.points, 60);
    }
    return m;
  };
  const tow = (u: Unit): boolean => tows(u) && straight > (TOW.rows[u.def.id]?.limberTripM ?? Infinity) && way('tow', u, true) >= 0;
  const wayOf = (u: Unit): number => (tow(u) ? way('tow', u, true) : way(classOf(u), u, false));
  const speedOf = (u: Unit): number => (tow(u) ? MOTOR.speed * rideSpeedShare(u) : u.def.speed);
  let units = force.filter((u) => wayOf(u) >= 0);
  // The classes with no way: behind a deck, when one can be had on the way.
  let later: Unit[] = [];
  let deckAt: V2 | null = null;
  if (units.length < force.length) {
    const entry = f ? axisRiverEntry(world, [tail, head]) : null;
    deckAt = entry && f ? bestPontoonSite(world, f, entry, null) : null;
    if (deckAt) { later = force.filter((u) => wayOf(u) < 0); countSector('contract:behindDeck'); }
    else countSector('contract:classLeftOut');
  }
  const none = { routeM: straight, marchS: 0, crossS: 0, route, later, deckAt, deckS: deckAt ? AXES.deckS : 0 };
  if (units.length === 0) return { ok: false, reason: 'unreachable', units, ...none };
  const n = crossingLimit(world, tail, head, units.length);
  if (n < units.length) { units = units.slice(0, n); countSector('contract:crossingShrunk'); }
  if (units.length === 0) return { ok: false, reason: 'noCrossing', units, ...none };
  const c = firstCrossing(world, tail, head);
  const crossS = c ? capacityOf([priced(world, c.crossing)]).secondsFor(units.length) : 0;
  // A class too slow to be there in time is left out; the plan fails only when nobody is in time.
  const marchOf = (u: Unit): number => wayOf(u) / Math.max(0.3, speedOf(u));
  const inTime = units.filter((u) => marchOf(u) + crossS <= AXES.arriveMaxS);
  const routeM = ways.get('foot') ?? ways.get('dry') ?? Math.max(...units.map(wayOf));
  if (inTime.length === 0) return { ok: false, reason: 'tooFar', units, ...none, routeM, marchS: Math.max(...units.map(marchOf)), crossS };
  if (inTime.length < units.length) { units = inTime; countSector('contract:slowLeftOut'); }
  const marchS = Math.max(...units.map(marchOf));
  return { ok: true, reason: '', units, ...none, routeM, marchS, crossS };
}

/** Is there a road that feeds `tail` from the capital (a map without roads: yes)? */
const fed = (world: World, f: Faction, tail: V2): boolean => world.map.roads.length === 0 || feedWay(world, f.id, tail) !== null;

// ---------------------------------------------------------------- the pincer

const valueOfForce = (us: readonly Unit[]): number => us.reduce((v, u) => v + unitValue(u), 0);

// (for envelop.ts, which is one module with this one in all but the file)
export { fed as axisFed, mobile as axisMobile, valueOfForce };
