import { frontById } from './frontref';
import { sharedTargetShare } from './ringSlots';
import { DOCTRINE } from './doctrine';
import { STORM } from './storm';
import { CROSSING } from './crossingTable';
import { queuedAt, timedAt } from './crossingArbiter';
import { deckAt, FORD_DECKS, fordDecks, isFord } from './fordDecks';
import { wadesFords } from './riverProfile';
import { TERRAIN_MOVE } from './config';
import { laneAcrossRiver, laneEndM } from './crowdLimits';
import type { Front, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { moveScale } from './moveScale';
import { isSupplyTruck } from './formulas';

/**
 * 5.1 crowding round 4 (C2): separate approach corridors for fronts sharing a target. Diagnosis
 * (.probe/5.1/crowd, seed 7, 605 s): the four fronts of faction 3 (322 units) on one capital left the
 * same exit and followed the same flow field, so they flooded one road as a 600 m crowd.
 *
 * Stateless: a unit of such a front whose goal lies near the target walks first toward a via point on
 * its front's lane: the radial from the target through the middle of the front's sub-arc
 * (ringSlots.ts), at `viaShare` of the unit's distance to the target. The via slides inward as the unit
 * closes, so the route bends onto the lane and follows it in. A lane whose detour is more than
 * `maxDetour` x the direct way is not used (the second-best route within that much).
 */
export const CORRIDOR = {
  /** Only goals within this of the shared target (m) and units farther than minRouteM from it get a lane. */
  goalNearTargetM: 700,
  minRouteM: 900,
  viaShare: 0.55,
  /** Within this of the via point the unit goes straight for its goal (m). */
  viaReachM: 150,
  maxDetour: 1.2,
  /**
   * 5.2 a lane once taken is left only past these wider limits (the unit's distance from the target, the goal's, the detour), and
   * once left at its via point taken again only farther from it than viaAgainM: the via slides with the unit, so at one
   * limit for both the goal jumped between via and slot.
   */
  viaAgainM: 220,
  leaveGoalM: 850,
  leaveDetour: 1.35,
  leaveEndShare: 0.9,
  /** Lanes fan out at this share of their sub-arc's bearing off the home axis (the full arc makes outer lanes too long a detour). */
  laneFan: 0.5,
} as const;

/** A/B switch for headless comparisons (scripts only): off = direct routes (pre-5.1). */
export const CORRIDOR_AB = { on: true, hold: true };

/** The front whose lane the unit is on (`on`), or left at its via point. */
const laneOn = new WeakMap<Unit, { readonly front: number; readonly on: boolean }>();

/** Arc half-width of the front's approach (its siege ring or storm arc). */
const halfArcOf = (s: Front): number => (s.targetCity !== null ? STORM.stormArc : DOCTRINE.siegeArc);

/** The lane via point for `u` heading for `dest`, or null (direct route). */
export function corridorVia(world: World, u: Unit, dest: V2): V2 | null {
  const was = laneOn.get(u);
  const same = CORRIDOR_AB.hold && was && was.front === u.frontId ? was : undefined;
  const via = laneVia(world, u, dest, same?.on ?? null);
  if (!CORRIDOR_AB.hold) return via;
  if (via) laneOn.set(u, { front: u.frontId, on: true });
  else if (same?.on) laneOn.set(u, { front: u.frontId, on: false });
  return via;
}

/** The via point, by the enter limits or (`held`: true on the lane, false having left it, null neither) by the ones that go with it. */
function laneVia(world: World, u: Unit, dest: V2, held: boolean | null): V2 | null {
  if (!CORRIDOR_AB.on || isSupplyTruck(u.def) || u.fixed) return null;
  const f = world.factions[u.owner];
  const s = f ? frontById(f, u.frontId) : undefined;
  if (!s || (s.targetCity === null && s.targetObjective === null)) return null;
  const share = sharedTargetShare(f, s);
  if (share.k < 2) return null;
  const target = s.targetPos;
  const d = dist(u.pos, target);
  if (d < laneEndM(s) * (held ? CORRIDOR.leaveEndShare : 1) || dist(dest, target) > (held ? CORRIDOR.leaveGoalM : CORRIDOR.goalNearTargetM)) return null;
  if (d < CORRIDOR.minRouteM && laneAcrossRiver(world, u.pos, dest)) return null;
  const home = headingTo(target, world.hqPos(f.id));
  const half = halfArcOf(s);
  const w = (2 * half) / share.k;
  const mid = home + (-half + w * (share.idx + 0.5)) * CORRIDOR.laneFan;
  const via = { x: target.x + Math.cos(mid) * d * CORRIDOR.viaShare, z: target.z + Math.sin(mid) * d * CORRIDOR.viaShare };
  if (dist(u.pos, via) < (held === false ? CORRIDOR.viaAgainM : CORRIDOR.viaReachM)) return null;
  if (dist(u.pos, via) + dist(via, dest) > (held ? CORRIDOR.leaveDetour : CORRIDOR.maxDetour) * dist(u.pos, dest)) return null;
  return via;
}

/**
 * 5.1 crowding round 5 (item 1): a front spreads over the usable bridges. A unit whose planned route
 * crosses bridge B may instead cross another bridge B' between it and its goal when B' costs at most
 * `maxDetour` x the way over B (straight-line proxy: unit -> deck -> goal), weighted by the queue at each
 * deck (friendly movers of the same class within `loadR`). The choice is held per goal until the unit is
 * on the goal's side of the chosen deck; the route goes to a via point `viaPastM` past its far end.
 */
export const BRIDGE_CHOICE = {
  loadR: 110,
  /** Score = proxy cost x (1 + loadWeight x queue). */
  loadWeight: 0.08,
  /** A route leg within this of a deck's centre line (+ half the deck along it) crosses that bridge (m). */
  legHitM: 10,
  viaPastM: 30,
  /**
   * 5.1 queue re-choice (movement.ts): a unit held by the column on a bridge approach this long (s) weighs
   * the bridges again with the queues as they are now, and switches only when another deck scores below
   * (1 - requeueMargin) x its own (no flapping between two decks). Seed 3, 330 s: a 40-squad assault front
   * queued at one deck (1737, 2689) for minutes while a second deck 100 m west stood empty: every unit
   * had chosen its bridge while the queue was still short, and nobody in the queue looked again.
   */
  requeueS: 15,
  requeueMargin: 0.15,
  /** Only a unit within this of a deck re-weighs (m): the tail of a long queue stands well beyond the approach. */
  requeueReachM: 260,
  /**
   * The one arbiter (crossingArbiter.ts): a deck's load includes the queue at its door, and under a storm's release
   * clock another deck may cost up to this x the way over the route's own (CORRIDOR.maxDetour otherwise) when the load
   * weighting says it is quicker (a whole front staged at one deck, a second crossing a few hundred metres off).
   */
  gateMaxDetour: 1.5,
  /** Under the storm's clock, decks are compared by time: the way at the unit's speed + this (s) per unit loading the deck (measured ~6 s per squad per deck). */
  deckFlowS: CROSSING.squad.flowS,
  /**
   * 6.0 a ford's deck (fordDecks.stretchDecks) is weighed with the bridges for foot troops: its way counts the water at
   * wading speed (config.TERRAIN_MOVE.ford) times this, the price of crossing exposed (PROTECTION.water).
   */
  fordExposure: 1.25,
  /** A ford's deck may cost up to this x the way over the route's own deck (CORRIDOR.maxDetour for a bridge): a wide ford down the river takes the foot off a loaded bridge. */
  fordMaxDetour: 1.5,
  /** The queue before a unit at its deck is counted this far back from the deck (m). */
  aheadMaxM: 400,
  /** The way to a ford's deck goes by the bank fordBankM short of its near end; within fordNearM of that point the unit is sent over. */
  fordBankM: 12,
  fordNearM: 30,
} as const;

interface HeldBridge { readonly b: number; readonly gx: number; readonly gz: number }
const heldBridge = new WeakMap<Unit, HeldBridge>();
/** The deck the unit's current route crosses, as last weighed by chooseBridge (index into bridges). */
const routeDeck = new WeakMap<Unit, number>();
const scratch: Unit[] = [];

type Deck = Pick<World['terrain']['bridges'][number], 'x' | 'z' | 'angle' | 'length'>;
const alongDeck = (b: Deck, p: V2): number => (p.x - b.x) * Math.cos(b.angle) + (p.z - b.z) * Math.sin(b.angle);
const acrossDeck = (b: Deck, p: V2): number => -(p.x - b.x) * Math.sin(b.angle) + (p.z - b.z) * Math.cos(b.angle);
/** `a` and `c` lie on opposite banks of deck `b`. */
const opposite = (b: Deck, a: V2, c: V2): boolean => alongDeck(b, a) * alongDeck(b, c) < 0;

/** Does the leg a -> p cut deck `b`'s cross line (the river's line there) within `hitM` of its centre? */
function legCuts(b: Deck, a: V2, p: V2, hitM: number): boolean {
  const ua = alongDeck(b, a);
  const up = alongDeck(b, p);
  if (ua * up > 0 || ua === up) return false;
  const t = ua / (ua - up);
  return Math.abs(acrossDeck(b, { x: a.x + (p.x - a.x) * t, z: a.z + (p.z - a.z) * t })) <= hitM;
}

/** Id of the first deck the route a -> pts crosses (a bridge's index; with `fords`, a ford deck's id from FORD_DECKS.idBase), or -1. */
function bridgeOnRoute(world: World, from: V2, pts: readonly V2[], fords = false): number {
  const bs = world.terrain.bridges;
  const fs = fords ? fordDecks(world) : NO_DECKS;
  let a = from;
  for (const p of pts) {
    for (let i = 0; i < bs.length; i++) if (legCuts(bs[i], a, p, BRIDGE_CHOICE.legHitM)) return i;
    for (let i = 0; i < fs.length; i++) if (legCuts(fs[i], a, p, FORD_DECKS.legHitM)) return FORD_DECKS.idBase + i;
    a = p;
  }
  return -1;
}
const NO_DECKS: readonly Deck[] = [];
/** Foot troops weigh the fords with the bridges (6.0); vehicles cannot wade. */
const wades = (u: Unit): boolean => wadesFords(u);
/** Extra way (m) a ford deck costs a wader over dry ground of the same length. */
const fordExtraM = (b: Deck): number => b.length * (BRIDGE_CHOICE.fordExposure * (TERRAIN_MOVE.open[0] / TERRAIN_MOVE.ford[0]) - 1);

/**
 * Friendly movers of `u`'s class (foot / vehicle) within loadR of deck `bi` that are bound for it: a mover
 * whose route deck is known counts only for that deck while it is still short of it; one never weighed
 * counts by distance. 5.1 fix: by distance alone the queue at one deck also loaded a deck 100 m away, so
 * the two scored alike and nobody split off.
 */
function deckLoad(world: World, u: Unit, bi: number): number {
  const b = deckAt(world, bi)!;
  const veh = u.def.kind === 'vehicle';
  const near = world.spatial.queryOwners(b.x, b.z, BRIDGE_CHOICE.loadR, 1 << u.owner, scratch);
  let n = 0;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner || (o.def.kind === 'vehicle') !== veh || o.path.length <= o.pathIdx) continue;
    const rd = BRIDGE_REQUEUE_AB.on ? routeDeck.get(o) : undefined;
    if (rd === undefined || (rd === bi && !!o.dest && opposite(b, o.pos, o.dest))) n++;
  }
  return n + queuedAt(world, u.owner, bi, alongDeck(b, u.pos) >= 0 ? 1 : -1); // the one arbiter's queue of this bank (crossingArbiter.ts)
}

/** Friendly movers of `u`'s class nearer deck `bi` than `u` is (within BRIDGE_CHOICE.aheadMaxM) and bound for it: the queue `u` stands in. */
function queueAhead(world: World, u: Unit, bi: number, b: Deck): number {
  const own = dist(u.pos, b);
  const veh = u.def.kind === 'vehicle';
  const near = world.spatial.queryOwners(b.x, b.z, Math.min(own, BRIDGE_CHOICE.aheadMaxM), 1 << u.owner, scratch);
  let n = 0;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.id === u.id || o.hp <= 0 || (o.def.kind === 'vehicle') !== veh || o.path.length <= o.pathIdx || dist(o.pos, b) >= own) continue;
    const rd = routeDeck.get(o);
    if (rd === undefined || (rd === bi && !!o.dest && opposite(b, o.pos, o.dest))) n++;
  }
  return n;
}

/** Via point past the far end of deck `b` on the goal's side. */
function pastDeck(b: Deck, dest: V2): V2 {
  const s = Math.sign(alongDeck(b, dest)) || 1;
  const r = b.length / 2 + BRIDGE_CHOICE.viaPastM;
  return { x: b.x + Math.cos(b.angle) * r * s, z: b.z + Math.sin(b.angle) * r * s };
}

/** The held bridge via for `u` going to `dest`, or null (none held, goal moved, or already across). */
export function heldBridgeVia(world: World, u: Unit, dest: V2): V2 | null {
  const h = heldBridge.get(u);
  if (!h) return null;
  const b = deckAt(world, h.b);
  if (!b || Math.abs(h.gx - dest.x) > CORRIDOR.viaReachM || Math.abs(h.gz - dest.z) > CORRIDOR.viaReachM || !opposite(b, u.pos, dest)) {
    heldBridge.delete(u);
    return null;
  }
  return deckVia(world, u, h.b, b, dest);
}

/**
 * Where a unit bound over deck `b` is sent next. A bridge: past its far end (the deck is the cheapest way there). A
 * ford's deck (6.0): first the bank at its near end, then past the far end. The water costs a wader more than the dry
 * way round by a bridge near by, so a route straight to the far end went over the bridge the unit had just turned
 * from (lab stretch-foot-60: squads chose the ford and none waded).
 */
function deckVia(world: World, u: Unit, id: number, b: Deck, dest: V2): V2 {
  // Not under a storm's door: the arbiter stages the unit on the bank itself and sends it over (fordDecks51: the bank
  // point drew the whole storm to one spot before its slots, last across 188 -> 227 s).
  if (!isFord(id) || timedAt(world, u)) return pastDeck(b, dest);
  const s = Math.sign(alongDeck(b, dest)) || 1;
  const r = b.length / 2 + BRIDGE_CHOICE.fordBankM;
  const near = { x: b.x - Math.cos(b.angle) * r * s, z: b.z - Math.sin(b.angle) * r * s };
  const bank = world.navFor(u).nearestPassable(near, BRIDGE_CHOICE.fordBankM) ?? near;
  return alongDeck(b, u.pos) * s > -b.length / 2 || dist(u.pos, bank) <= BRIDGE_CHOICE.fordNearM ? pastDeck(b, dest) : bank;
}

/**
 * After planning `pts` toward `dest`: a better-loaded usable bridge than the one the route crosses, as a
 * via point past its far end (held), or null (keep the route). `margin`: another deck must score below
 * (1 - margin) x the route's own (0 on a fresh plan; BRIDGE_CHOICE.requeueMargin for a re-choice).
 */
export function chooseBridge(world: World, u: Unit, pts: readonly V2[], dest: V2, margin = 0): V2 | null {
  if (!CORRIDOR_AB.on || isSupplyTruck(u.def) || u.fixed) return null;
  const bs = world.terrain.bridges;
  const fs = wades(u) ? fordDecks(world) : NO_DECKS;
  if (bs.length + fs.length < 2) return null;
  const used = bridgeOnRoute(world, u.pos, pts, fs.length > 0);
  const usedDeck = used < 0 ? undefined : deckAt(world, used);
  if (!usedDeck || !opposite(usedDeck, u.pos, dest)) return null;
  routeDeck.set(u, used);
  const nav = world.navFor(u);
  const proxy = (b: Deck, id: number): number => dist(u.pos, b) + dist(b, dest) + (isFord(id) ? fordExtraM(b) : 0);
  const timed = timedAt(world, u);
  const speed = Math.max(0.5, u.def.speed);
  const scoreOf = (c: number, load: number): number => (timed ? c / speed + (load * BRIDGE_CHOICE.deckFlowS) / moveScale(world) : c * (1 + BRIDGE_CHOICE.loadWeight * load));
  const base = proxy(usedDeck, used);
  let best = used;
  let bestScore = scoreOf(base, deckLoad(world, u, used)) * (1 - margin);
  // The queue before `u` at its own deck, whatever its length (deckLoad looks loadR round the deck: a column's tail is not in it).
  let aheadN = -1;
  const ahead = (): number => (aheadN >= 0 ? aheadN : (aheadN = queueAhead(world, u, used, usedDeck)));
  for (let k = 0; k < bs.length + fs.length; k++) {
    const i = k < bs.length ? k : FORD_DECKS.idBase + k - bs.length;
    const b = k < bs.length ? bs[k] : fs[k - bs.length];
    if (i === used || !opposite(b, u.pos, dest) || !nav.walkableXZ(b.x, b.z)) continue;
    const c = proxy(b, i);
    if (c > (timed ? BRIDGE_CHOICE.gateMaxDetour : isFord(i) ? BRIDGE_CHOICE.fordMaxDetour : CORRIDOR.maxDetour) * base) continue;
    // 6.0: a ford is taken off a bridge only when the wait there is longer than the wading costs (way and water at the
    // unit's speed against the queue ahead at deckFlowS a squad; lab stretch-foot-120 measured 2.1 s a unit at scale 3); the weighting below then picks among what is left.
    if (isFord(i) && !isFord(used) && c / speed >= (base / speed + (ahead() * BRIDGE_CHOICE.deckFlowS) / moveScale(world)) * (1 - margin)) continue;
    const score = scoreOf(c, deckLoad(world, u, i));
    if (score < bestScore) { best = i; bestScore = score; }
  }
  if (best === used) return null;
  heldBridge.set(u, { b: best, gx: dest.x, gz: dest.z });
  routeDeck.set(u, best);
  return deckVia(world, u, best, deckAt(world, best)!, dest);
}

/**
 * 5.1 queue re-choice: `u`, held in a bridge queue for BRIDGE_CHOICE.requeueS, weighs the decks again for
 * its goal `goal` (the order's own destination, not the via). True when it switched deck: the caller
 * re-plans toward `goal` (heldBridgeVia then routes it over the new deck).
 */
export function rechooseBridge(world: World, u: Unit, goal: V2): boolean {
  if (!BRIDGE_REQUEUE_AB.on || u.path.length <= u.pathIdx) return false;
  const reach2 = BRIDGE_CHOICE.requeueReachM ** 2;
  const near = (b: Deck): boolean => (b.x - u.pos.x) ** 2 + (b.z - u.pos.z) ** 2 <= reach2;
  if (!world.terrain.bridges.some(near) && !(wades(u) && fordDecks(world).some(near))) return false;
  return chooseBridge(world, u, u.path.slice(u.pathIdx), goal, BRIDGE_CHOICE.requeueMargin) !== null;
}

/**
 * A/B switch for headless comparisons (scripts and tests only): off = the stuck-cluster fixes of this round
 * are not applied (deck loads by distance only, no re-choice in a queue, the lane via before a held deck,
 * no walk-back from an unstandable goal in movement.reachableDest).
 */
export const BRIDGE_REQUEUE_AB = { on: true };
