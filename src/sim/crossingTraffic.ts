import { truckClear, truckPass, truckWaits } from './crossingArbiter';
import { CROSSING, deckShare } from './crossingTable';
import { crossingAhead } from './deckTraffic';
import { deckAt, FORD_DECKS, fordDecks, type Deck } from './fordDecks';
import { FORMATION } from './formationTable';
import { waitPlace } from './gateRoom';
import { longRouteNav } from './march';
import { moveScale } from './moveScale';
import { hostileMask } from './spatial';
import { standsAt } from './standPoint';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage A: supply traffic at crossings (docs/V6_DESIGN.md 3.3; the screenshot: ~150 trucks jammed solid on one
 * bridgehead). Before: every loaded truck drove to its front's supply point whatever lay on the way (convoy.ts), the
 * crossing gate left trucks out (crossingGate.eligible), and nothing counted trucks per crossing. So a whole truck park
 * met at the one deck on the way and stood on its approach and bank, in the way of the fighting units.
 *
 * Now, per (owner, crossing, bank):
 * - passes: at most `passCap` trucks are on their way over the deck at once, one more per `passS`; a truck without a
 *   pass waits in the holding area: single file beside its own route (`roadsideM` to the right of it), from `holdBackM`
 *   before the deck's near end back, `holdGapM` apart, nearest place first;
 * - combat first: no pass is issued while friendly fighting units bound the same way are within `combatClearM` of the
 *   deck's near end (they are never held by this); a waiting truck goes all the same once per `combatMaxWaitS`;
 * - contested: a known armed enemy within `contestedM` of the deck: no pass and no dispatch; a truck held with cargo
 *   hands it over where it stands, behind the crossing (convoy.ts);
 * - dispatch cap: the convoy planner sends no truck on a route over a crossing that is contested, has `dispatchCap`
 *   trucks bound for it already (waiting, passing or driving up), or has `servedCap` trucks working beyond it; the
 *   truck stays at its stock, or serves another front.
 * Trucks coming back empty are not held here (they ask the door themselves like any unit). Deterministic: no clocks or random numbers of its own.
 *
 * 6.0 stage E: the pass itself is the one arbiter's (crossingArbiter.ts): `free` asks `truckClear` (the far mouth, the
 * direction of a one-lane deck, a higher row waiting at the door), a pass and a place in the holding area are reported
 * to it (`truckPass`, `truckWaits`), so a truck counts in the door's queue and direction like every other unit. Which
 * truck goes where and when (need, contested crossings, fighting units first, dispatch caps) stays here.
 */
export const TRAFFIC = {
  /** Capacity and flow: from the one crossing table (crossingTable.ts). */
  passCap: CROSSING.truck.passCap,
  passS: CROSSING.truck.passS,
  /** A pass lapses after this (s at scale 1) even if the truck has not crossed (it went elsewhere). */
  transitMaxS: 150,
  /** The holding area starts this far before the deck's near end, along the truck's route (m; beyond COLUMN.crossingM, where the queue closes up). */
  holdBackM: 180,
  /** Waiting places along the route are this far apart (m). */
  holdGapM: FORMATION.truck.columnGapM,
  /** A waiting place is this far to the right of the route (m; outside the column lane, COLUMN.laneShare x the gap = 6.6 m). */
  roadsideM: 9,
  /** Rows tried for a place, in roadsideM to the right (+) / left (-) of the route: the right-hand roadside first. */
  roadsideRows: [1, -1, 2, -2, 3, -3] as readonly number[],
  /** Of a route that is planned a stretch at a time the next stretch is looked at this far (nav cells; the whole holding area with its queue). */
  beyondCells: 120,
  /** A truck is asked this far before its waiting place (m: about two thinks' drive). */
  lookM: 30,
  /** A truck already this near the deck's near end is let on, not pulled back (m). */
  nearM: 60,
  /** Friendly fighting units bound over the deck within this of its near end go first (m). */
  combatClearM: 150,
  /** Waiting for them, one truck goes all the same per this many seconds at scale 1 (no wait without an end). */
  combatMaxWaitS: 120,
  /** A known armed enemy within this of the deck (from its ends) makes the crossing contested (m). */
  contestedM: 260,
  /** Contested stays so this long after the last such enemy was seen (s). */
  contestedLatchS: 20,
  dispatchWindowS: CROSSING.truck.dispatchWindowS,
  /** A truck booked on a crossing and not seen on a route over it for this long is no longer bound for it (s at scale 1; routes are known ~640 m ahead). */
  boundStaleS: 200,
  servedCap: CROSSING.truck.servedCap,
  /** A truck refused a dispatch does not ask again for the same supply point for this long (s). */
  dispatchRetryS: 6,
  /** Two supply points within this are the same for that (m). */
  dispatchSameM: 120,
  /** The dispatch check reads the route this far (nav cells of 8 m). */
  dispatchRouteCells: 600,
  /** Ticks between looks at a crossing (enemy near, fighting units bound over it). */
  lookTicks: 10,
  /** A route leg within this of a bridge's centre, across its axis, crosses it (m; as GATE.legHitM). */
  legHitM: 10,
} as const;

/** Trucks bound for one crossing bank at once. */
export const dispatchCap = (): number => TRAFFIC.passCap + Math.floor(TRAFFIC.dispatchWindowS / TRAFFIC.passS);

/**
 * A/B switches (scripts and tests). `on` off = 5.2 (no truck is held or kept back); `dispatch` off = trucks are held at
 * crossings but dispatched as before; `combatFirst` / `contested` off = passes by cap and flow only.
 */
export const TRAFFIC_AB = { on: true, dispatch: true, combatFirst: true, contested: true };

interface Gate {
  readonly owner: number;
  readonly deck: number;
  readonly side: number;
  /** Waiting trucks: id -> place number (0 = nearest the deck). */
  readonly holds: Map<number, number>;
  /** Trucks with a pass: id -> when issued. */
  readonly passes: Map<number, number>;
  /** Trucks sent on a route over this crossing, not yet across (waiting and passing ones included): id -> when last seen bound for it. */
  readonly bound: Map<number, number>;
  /** Trucks that went over it and are still out or unloading beyond. */
  readonly served: Set<number>;
  nextAt: number;
  /** Since when trucks have waited for fighting units (-1 = not). */
  combatSince: number;
  contestedUntil: number;
  combat: number;
  lookTick: number;
  pruneTick: number;
}
interface Hold { readonly key: string; readonly deck: number; readonly side: number; readonly slot: number; readonly at: V2; readonly since: number }
interface DeckRef { readonly deck: number; readonly side: number }
/** A crossing on a route: the deck, the bank the route comes from, the way to the deck's near end (m) and the route's direction there. */
interface RouteDeck extends DeckRef { readonly arcM: number }

const gatesOf = new WeakMap<World, Map<string, Gate>>();
const holds = new WeakMap<Unit, Hold>();
const passed = new WeakMap<Unit, DeckRef>();
const refused = new WeakMap<Unit, { until: number; at: V2 }>();
const scratch: Unit[] = [];

const along = (b: Deck, p: V2): number => (p.x - b.x) * Math.cos(b.angle) + (p.z - b.z) * Math.sin(b.angle);
const keyOf = (owner: number, deck: number, side: number): string => `${owner}:${deck}:${side}`;
const isTruck = (u: Unit): boolean => isSupplyTruck(u.def);

function gateOf(world: World, owner: number, deck: number, side: number): Gate {
  let m = gatesOf.get(world);
  if (!m) gatesOf.set(world, (m = new Map()));
  const key = keyOf(owner, deck, side);
  let g = m.get(key);
  if (!g) {
    g = { owner, deck, side, holds: new Map(), passes: new Map(), bound: new Map(), served: new Set(), nextAt: -1e9, combatSince: -1, contestedUntil: -1e9, combat: 0, lookTick: -1e9, pruneTick: -1 };
    m.set(key, g);
  }
  return g;
}

/** Where the leg a -> p cuts the axis of deck `b` within `hitM` of its centre (share of the leg), or -1. */
function cutAt(b: Deck, a: V2, p: V2, hitM: number): number {
  const ua = along(b, a);
  const up = along(b, p);
  // A route point on the line itself belongs to the bank it is counted to (>= 0): one cut, not two.
  if (ua >= 0 === up >= 0) return -1;
  const t = ua / (ua - up);
  const cx = a.x + (p.x - a.x) * t - b.x;
  const cz = a.z + (p.z - a.z) * t - b.z;
  return Math.abs(-cx * Math.sin(b.angle) + cz * Math.cos(b.angle)) <= hitM ? t : -1;
}

/** The crossings of the route from `from` along `pts`, in order (`first`: the first one only). Pure but for the deck list. */
export function decksOnRoute(world: World, from: V2, pts: readonly V2[], first = false): RouteDeck[] {
  const bs = world.terrain.bridges;
  const fs = fordDecks(world);
  const out: RouteDeck[] = [];
  let a = from;
  let run = 0;
  for (const p of pts) {
    const leg = dist(a, p);
    for (let i = 0; i < bs.length + fs.length; i++) {
      const b = i < bs.length ? bs[i] : fs[i - bs.length];
      // Cheap reject: the leg is nowhere near the deck.
      if (dist(a, b) > leg + b.length) continue;
      const t = cutAt(b, a, p, i < bs.length ? TRAFFIC.legHitM : FORD_DECKS.legHitM);
      if (t < 0) continue;
      const side = along(b, a) >= 0 ? 1 : -1;
      out.push({ deck: i < bs.length ? i : FORD_DECKS.idBase + i - bs.length, side, arcM: Math.max(0, run + leg * t - b.length / 2) });
      if (first) return out;
    }
    run += leg;
    a = p;
  }
  return out;
}

/** The first crossing on the rest of `u`'s route. */
function deckAhead(world: World, u: Unit): RouteDeck | null {
  if (u.path.length <= u.pathIdx) return null;
  const rest = u.pathIdx === 0 ? u.path : u.path.slice(u.pathIdx);
  const r = decksOnRoute(world, u.pos, rest, true)[0];
  if (r || !u.pathPartial || !u.dest) return r ?? null;
  // A route is planned a stretch at a time (movement.ts, PATH_HORIZON_CELLS), and a stretch may end between the holding area and
  // the deck: the truck drove past the queue and was let on at the mouth, over the cap (seed 7: 9 of 60 trucks on one approach).
  const more = beyondOf(world, u);
  return more.length > 0 ? decksOnRoute(world, u.pos, [...rest, ...more], true)[0] ?? null : null;
}

/** The first part of the stretch after the one `u` is on (kept as long as it is on that one). */
const beyond = new WeakMap<Unit, { path: readonly V2[]; more: readonly V2[] }>();
function beyondOf(world: World, u: Unit): readonly V2[] {
  const had = beyond.get(u);
  if (had && had.path === u.path) return had.more;
  const end = u.path[u.path.length - 1];
  const res = longRouteNav(world, u, world.navFor(u), dist(u.pos, u.dest!)).pathByField(end, u.dest!, TRAFFIC.beyondCells, true);
  // (the field is being searched anew: asked again at the next think)
  if (!res.ok) return [];
  beyond.set(u, { path: u.path, more: res.points });
  return res.points;
}

/** Has `u` left bank `side` of deck `b` behind (past the far end)? */
const across = (b: Deck, side: number, u: Unit): boolean => along(b, u.pos) * side < -b.length / 2;

/** Drop what no longer holds (at most once a tick): the dead, trucks on other errands, trucks that got across. */
function prune(world: World, g: Gate, b: Deck): void {
  if (g.pruneTick === world.tick) return;
  g.pruneTick = world.tick;
  const key = keyOf(g.owner, g.deck, g.side);
  for (const id of g.holds.keys()) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0 || holds.get(u)?.key !== key || (u.truckState !== 'out' && u.truckState !== 'unload')) {
      g.holds.delete(id);
      if (u) truckWaits(world, u, g.deck, g.side, false);
      if (u && holds.get(u)?.key === key) holds.delete(u);
    }
  }
  for (const [id, at] of g.passes) {
    const u = world.units.get(id);
    const over = !!u && u.hp > 0 && across(b, g.side, u);
    if (over && u!.truckState === 'out') g.served.add(id);
    // 6.0: a pass lapses for a truck that went elsewhere, not for one still on the deck or in its approach (the decks
    // of the wide rivers are 60-140 m: a slow file took the pass of a truck on the deck, which then got a second one).
    const lapsed = (world.time - at) * moveScale(world) > TRAFFIC.transitMaxS && (!u || dist(u.pos, b) > b.length / 2 + TRAFFIC.holdBackM);
    if (!u || u.hp <= 0 || over || u.truckState !== 'out' || lapsed) {
      g.passes.delete(id);
      if (u) passed.delete(u);
    }
  }
  for (const [id, seen] of g.bound) {
    const u = world.units.get(id);
    const here = g.holds.has(id) || g.passes.has(id);
    if (here) g.bound.set(id, world.time);
    else if (!u || u.hp <= 0 || across(b, g.side, u) || u.truckState !== 'out' || (world.time - seen) * moveScale(world) > TRAFFIC.boundStaleS) g.bound.delete(id);
  }
  for (const id of g.served) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0 || (u.truckState !== 'out' && u.truckState !== 'unload') || !across(b, g.side, u)) g.served.delete(id);
  }
}

/** Factions not hostile to `owner` (bit mask). */
const friendMask = (world: World, owner: number): number => ((1 << world.factions.length) - 1) & ~hostileMask(world, owner);

/** Every lookTicks: is a known armed enemy near the deck, and how many friendly fighting units are bound over it from this bank? */
function look(world: World, g: Gate, b: Deck): void {
  if (world.tick - g.lookTick < TRAFFIC.lookTicks && world.tick >= g.lookTick) return;
  g.lookTick = world.tick;
  if (TRAFFIC_AB.contested) {
    const foe = world.spatial.findOwner(b.x, b.z, b.length / 2 + TRAFFIC.contestedM, hostileMask(world, g.owner), (o) => o.hp > 0 && o.primary !== null && world.knows(g.owner, o));
    if (foe !== null) g.contestedUntil = world.time + TRAFFIC.contestedLatchS;
  }
  g.combat = 0;
  if (!TRAFFIC_AB.combatFirst) return;
  const r = b.length / 2 + TRAFFIC.combatClearM;
  for (const o of world.spatial.queryOwners(b.x, b.z, r, friendMask(world, g.owner), scratch)) {
    if (o.hp <= 0 || o.fixed || o.rail || isTruck(o) || world.isHostile(g.owner, o.owner) || dist(o.pos, b) > r) continue;
    if (along(b, o.pos) * g.side < -b.length / 2) continue;
    // On the deck, whichever way its route reads there, or bound over it from this bank.
    const on = Math.abs(along(b, o.pos)) <= b.length / 2 && Math.abs(-(o.pos.x - b.x) * Math.sin(b.angle) + (o.pos.z - b.z) * Math.cos(b.angle)) <= TRAFFIC.legHitM;
    if (on || crossingAhead(world, o, b)?.dir === -g.side) g.combat++;
  }
}

/** Is the crossing contested for its owner now? */
const contested = (world: World, g: Gate): boolean => TRAFFIC_AB.contested && world.time < g.contestedUntil;

/** May a pass be issued to `u` now? The truck rules here, then the one arbiter's door (crossingArbiter.truckClear). */
function free(world: World, g: Gate, u: Unit): boolean {
  if (contested(world, g) || world.time < g.nextAt || g.passes.size >= TRAFFIC.passCap || !truckClear(world, u, g.deck, g.side)) return false;
  if (g.combat === 0) {
    g.combatSince = -1;
    return true;
  }
  if (g.combatSince < 0) g.combatSince = world.time;
  if ((world.time - g.combatSince) * moveScale(world) < TRAFFIC.combatMaxWaitS) return false;
  g.combatSince = world.time;
  return true;
}

function grant(world: World, g: Gate, u: Unit): void {
  const h = holds.get(u);
  if (h) {
    holds.delete(u);
    g.holds.delete(u.id);
  }
  passed.set(u, { deck: g.deck, side: g.side });
  truckPass(world, u, g.deck, g.side);
  g.passes.set(u.id, world.time);
  g.bound.set(u.id, world.time);
  // 6.0: a pontoon passes a share of a bridge's flow (crossingTable.ts CROSSING.pontoon).
  g.nextAt = world.time + TRAFFIC.passS / (moveScale(world) * deckShare(world.terrain.bridges[g.deck]?.kind));
}

/** The lowest waiting place number not taken. */
function freeSlot(g: Gate): number {
  const used = new Set(g.holds.values());
  let k = 0;
  while (used.has(k)) k++;
  return k;
}

/**
 * The waiting place of `u`: `aheadM` further along its route, roadsideM to its right where a truck can stand and no other
 * waits within roadsideM (a truck asked too late for its place stands where it is: then the left side, then rows further out); else on the route.
 */
function placeBeside(world: World, g: Gate, u: Unit, aheadM: number, deckEnd: V2): V2 {
  let a: V2 = u.pos;
  let left = aheadM;
  let q: V2 = { x: u.pos.x, z: u.pos.z };
  let dx = Math.cos(u.heading);
  let dz = Math.sin(u.heading);
  for (let i = u.pathIdx; i < u.path.length; i++) {
    const p = u.path[i];
    const leg = dist(a, p);
    if (leg > 1e-6) {
      dx = (p.x - a.x) / leg;
      dz = (p.z - a.z) / leg;
    }
    if (leg >= left) {
      q = { x: a.x + dx * left, z: a.z + dz * left };
      break;
    }
    left -= leg;
    a = p;
    q = { x: p.x, z: p.z };
  }
  const t = world.terrain;
  // `standsAt`: the very test the move order puts to its goal (standPoint.ts). A place that only looked free (beside a house, on a trench band) was
  // shifted by the order after the spacing had been checked, onto the next truck's.
  const taken: V2[] = [];
  for (const id of g.holds.keys()) {
    const o = world.units.get(id);
    const at = o && o.id !== u.id ? holds.get(o)?.at : undefined;
    if (at) taken.push(at);
  }
  for (const row of TRAFFIC.roadsideRows) {
    const off = row * TRAFFIC.roadsideM;
    const s = { x: q.x - dz * off, z: q.z + dx * off };
    if (taken.every((o) => dist(o, s) >= TRAFFIC.roadsideM) && standsAt(world, u, s)) return s;
  }
  // No room beside the route there: the nearest free ground round it, never nearer the deck (gateRoom.ts).
  const open = (s: V2): boolean => t.inBounds(s.x, s.z) && t.groundAt(s.x, s.z) !== Ground.Road && standsAt(world, u, s);
  return waitPlace(q, deckEnd, taken, TRAFFIC.roadsideM, open) ?? q;
}

/** `u` gives up its place and pass (it flees, or was sent elsewhere). */
export function trafficLeave(world: World, u: Unit): void {
  const h = holds.get(u);
  if (h) {
    holds.delete(u);
    gatesOf.get(world)?.get(h.key)?.holds.delete(u.id);
    truckWaits(world, u, h.deck, h.side, false);
  }
}

export interface TruckWait { readonly at: V2; readonly contested: boolean }

/**
 * Once per think of a loaded truck on its way out (or parked by this, unloading): where it must wait instead of driving
 * on, or null (drive on: no crossing ahead, or it holds a pass). `contested`: the crossing ahead is contested.
 */
export function truckWait(world: World, u: Unit): TruckWait | null {
  if (!TRAFFIC_AB.on) return null;
  const h = holds.get(u);
  if (h) {
    const b = deckAt(world, h.deck);
    const g = gateOf(world, u.owner, h.deck, h.side);
    // The deck is down (bridgeCut), or the truck is over it some other way: it plans again.
    if (!b || !g.holds.has(u.id) || !world.navFor(u).walkableXZ(b.x, b.z) || across(b, h.side, u)) {
      trafficLeave(world, u);
      return null;
    }
    prune(world, g, b);
    look(world, g, b);
    // The waiting truck nearest the deck goes first.
    let head = true;
    for (const s of g.holds.values()) if (s < h.slot) head = false;
    if (head && free(world, g, u)) {
      grant(world, g, u);
      return null;
    }
    truckWaits(world, u, h.deck, h.side, true);
    return { at: h.at, contested: contested(world, g) };
  }
  const r = deckAhead(world, u);
  if (!r) return null;
  const p = passed.get(u);
  if (p && p.deck === r.deck && p.side === r.side) return null;
  const b = deckAt(world, r.deck);
  if (!b) return null;
  const g = gateOf(world, u.owner, r.deck, r.side);
  prune(world, g, b);
  g.bound.set(u.id, world.time);
  // At the deck's mouth already: not pulled back.
  if (r.arcM <= TRAFFIC.nearM) {
    grant(world, g, u);
    return null;
  }
  const slot = freeSlot(g);
  const back = TRAFFIC.holdBackM + slot * TRAFFIC.holdGapM;
  if (r.arcM > back + TRAFFIC.lookM) return null;
  look(world, g, b);
  if (g.holds.size === 0 && free(world, g, u)) {
    grant(world, g, u);
    return null;
  }
  const at = placeBeside(world, g, u, Math.max(0, r.arcM - back), { x: b.x + Math.cos(b.angle) * r.side * (b.length / 2), z: b.z + Math.sin(b.angle) * r.side * (b.length / 2) });
  holds.set(u, { key: keyOf(u.owner, r.deck, r.side), deck: r.deck, side: r.side, slot, at, since: world.time });
  g.holds.set(u.id, slot);
  truckWaits(world, u, r.deck, r.side, true);
  return { at, contested: contested(world, g) };
}

/** Is `u` waiting at a crossing's holding area (probes, tests, convoy.ts)? */
export const trafficHeld = (u: Unit): boolean => holds.has(u);

/**
 * May the convoy planner send truck `u` to supply point `dest` now? No while a crossing on the route is contested, has
 * dispatchCap trucks bound for it, or servedCap working beyond it. Yes books the truck on the route's crossings.
 */
export function mayDispatch(world: World, u: Unit, dest: V2): boolean {
  if (!TRAFFIC_AB.on || !TRAFFIC_AB.dispatch) return true;
  const was = refused.get(u);
  if (was && world.time < was.until && dist(was.at, dest) <= TRAFFIC.dispatchSameM) return false;
  const res = longRouteNav(world, u, world.navFor(u), dist(u.pos, dest)).pathByField(u.pos, dest, TRAFFIC.dispatchRouteCells, true);
  // No route to read now (a stale field, routeQueue.ts; out of reach): the crossing's own gate decides on the way.
  if (!res.ok) return true;
  const decks = decksOnRoute(world, u.pos, res.points);
  for (const r of decks) {
    const b = deckAt(world, r.deck)!;
    const g = gateOf(world, u.owner, r.deck, r.side);
    prune(world, g, b);
    look(world, g, b);
    if (contested(world, g) || (!g.bound.has(u.id) && g.bound.size >= dispatchCap()) || g.served.size >= TRAFFIC.servedCap) {
      refused.set(u, { until: world.time + TRAFFIC.dispatchRetryS, at: { x: dest.x, z: dest.z } });
      return false;
    }
  }
  for (const r of decks) gateOf(world, u.owner, r.deck, r.side).bound.set(u.id, world.time);
  return true;
}

/** One crossing bank's supply traffic of one side (HUD / overlay data, probes). */
export interface CrossingQueue {
  readonly owner: number;
  /** Deck id: a bridge's index in terrain.bridges, a ford from FORD_DECKS.idBase on. */
  readonly deck: number;
  readonly x: number;
  readonly z: number;
  /** The bank the trucks come from (sign along the deck's axis). */
  readonly side: number;
  /** Trucks waiting in the holding area. */
  readonly waiting: number;
  /** Trucks with a pass, on their way over. */
  readonly passing: number;
  /** Trucks sent toward it and not yet across (waiting and passing included). */
  readonly bound: number;
  /** Trucks working beyond it. */
  readonly served: number;
  readonly contested: boolean;
  /** Friendly fighting units going first right now. */
  readonly combatFirst: number;
  /** Caps in force (TRAFFIC). */
  readonly passCap: number;
  readonly dispatchCap: number;
}

/** The supply traffic at every crossing with any (of `owner`, or of all sides), by deck id then owner then bank. Read only. */
export function crossingQueues(world: World, owner = -1): CrossingQueue[] {
  const out: CrossingQueue[] = [];
  for (const g of gatesOf.get(world)?.values() ?? []) {
    if (owner >= 0 && g.owner !== owner) continue;
    const b = deckAt(world, g.deck);
    if (!b) continue;
    // Counted without pruning (read only): entries of dead trucks are skipped here.
    const live = (ids: Iterable<number>): number => {
      let n = 0;
      for (const id of ids) if ((world.units.get(id)?.hp ?? 0) > 0) n++;
      return n;
    };
    const row: CrossingQueue = {
      owner: g.owner, deck: g.deck, x: b.x, z: b.z, side: g.side,
      waiting: live(g.holds.keys()), passing: live(g.passes.keys()), bound: live(g.bound.keys()), served: live(g.served),
      contested: contested(world, g), combatFirst: g.combat, passCap: TRAFFIC.passCap, dispatchCap: dispatchCap(),
    };
    if (row.waiting + row.passing + row.bound + row.served > 0 || row.contested) out.push(row);
  }
  return out.sort((p, q) => p.deck - q.deck || p.owner - q.owner || p.side - q.side);
}

/** The crossing mouth (a deck's end) nearest `p` within `r`, or null: the deck, the bank's sign along its axis and the mouth. */
export function mouthNear(world: World, p: V2, r: number): { deck: number; b: Deck; side: number; mouth: V2; d: number } | null {
  const bs = world.terrain.bridges;
  const fs = fordDecks(world);
  let best: { deck: number; b: Deck; side: number; mouth: V2; d: number } | null = null;
  for (let i = 0; i < bs.length + fs.length; i++) {
    const b = i < bs.length ? bs[i] : fs[i - bs.length];
    if (dist(p, b) > r + b.length / 2) continue;
    for (const side of [1, -1]) {
      const mouth = { x: b.x + Math.cos(b.angle) * side * (b.length / 2), z: b.z + Math.sin(b.angle) * side * (b.length / 2) };
      const d = dist(p, mouth);
      if (d <= r && (!best || d < best.d)) best = { deck: i < bs.length ? i : FORD_DECKS.idBase + i - bs.length, b, side, mouth, d };
    }
  }
  return best;
}
