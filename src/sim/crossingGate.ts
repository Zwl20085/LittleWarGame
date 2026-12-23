import { CROSSING, deckShare } from './crossingTable';
import { goalBlocked } from './goalState';
import { FORMATION } from './formationTable';
import { deckAt, FORD_DECKS, FORD_DECKS_AB, fordDecks, type Deck } from './fordDecks';
import { waitPlace } from './gateRoom';
import { moveScale } from './moveScale';
import { gateCap, gated, gatesOn } from './stormGate';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 crossing gate (march layer). Diagnosis (.probe/5.1/eng2, seeds 3 / 7 to 600 s): a whole front
 * (40-50 squads) reached a river crossing at once and queued 2-4 minutes at one or two decks (seed 3
 * decks (1737, 2689) / (1640, 2736), seed 7 bridge (752, 2056)); the queues were most of the remaining
 * stuck episodes and the densest crowds. The column rule keeps the march gap, but every route converges
 * on the deck mouth, so the queue became a packed crowd on the bank.
 *
 * Fix: a unit of a front whose route crosses a deck, coming within `reachM` of the deck's near end while
 * the gate is busy, takes a staging slot short of the river (rows `stageNearM` + k x `slotM` back from
 * the deck end, `slotM` >= every formation minGapM apart, the deck axis kept clear for the released) and
 * waits there. The gate releases one unit per `releaseS` at most, the waiting unit nearest the deck first,
 * and only while fewer than `approachCap` of the owner's units are on their way over the deck (let through
 * and not yet across) or standing at its mouth: a released unit replaces one that crossed, i.e. about
 * the deck's flow rate (measured ~6 s per squad per deck). A gate with no queue and spare flow lets a unit
 * straight through, so a lone squad never waits. One gate per (owner, deck, bank).
 */
export const GATE = {
  /** A unit whose route crosses a deck is gated within this of the deck's near end (m). */
  reachM: 320,
  /** Staging rows from this far back from the deck's near end (a short way to the deck once released). */
  stageNearM: 60,
  /** Slot spacing (m): at least every formation kind's minGapM. */
  slotM: Math.max(...Object.values(FORMATION).map((r) => r.minGapM)),
  rows: 8,
  colsPerSide: 4,
  /** At most this many units without a slot or free ground (gateRoom.ts) stand within overflowR (m) of one another; more go on to the deck. */
  overflowN: 12,
  overflowR: 40,
  /** A slot is used only when its foot route to the deck end is at most this x the straight way (no slot behind a ravine or a wood); A* budget (nav cells). */
  routeStretch: 1.3,
  /** No house within this of a slot (m, square), sampled every slotClearStepM. */
  slotClearM: 10,
  slotClearStepM: 2.5,
  slotSearchCells: 2000,
  /** Half-width of the lane kept clear on the deck axis for released units (m). */
  laneHalfM: 18,
  /** One release per gate per this many seconds at most at scale 1 (a deck passes a squad per ~5 s with its two foot lanes, deckLane.ts). */
  releaseS: CROSSING.squad.releaseS,
  /**
   * Release only while fewer than this many of the owner's units are on their way: let through and not yet
   * past the deck's far end (a released unit walks ~60-210 m from its slot, so this is the pipeline that
   * keeps the deck fed), and fewer than this many stand within nearM of the deck's near end or on it.
   */
  approachCap: CROSSING.squad.approachCap,
  nearM: 60,
  /** A unit let through stops counting as on its way after this (s) even if it has not crossed (it went elsewhere). */
  transitMaxS: 150,
  /** Ticks between gate checks of an ungated unit. */
  checkTicks: 5,
  /** A staged unit whose order moves its goal this far is let go (m). */
  goalMoveM: 40,
  /** A staged unit farther than this from its spot (or routed elsewhere) walks back to it (m). */
  holdDriftM: 8,
  /** A* budget (nav cells) of the walk to a slot. */
  slotWalkCells: 4000,
  /** A route leg within this of a deck's centre point, across the deck axis, crosses that bridge (m; as corridor.BRIDGE_CHOICE.legHitM). */
  legHitM: 10,
  /** A released unit's direct leg ends this far past the deck's far end (m); its A* budget (nav cells). */
  legPastM: 30,
  legSearchCells: 6000,
  /** Water-free check of a slot's line to the deck end: sample step (m). */
  lineStepM: 8,
} as const;

/**
 * A/B switch (scripts and tests): off = no gate, and corridor.chooseBridge keeps its pre-gate scoring.
 * On for storms on a capital only (stormGate.ts). For every front OFF BY DEFAULT pending a Lead decision:
 * on seeds 3 / 7 to 600 s the gate cut stuck episodes and the
 * crowds at decks but slowed full-game crossings and broke four crossing tests (report of 2026-12-21).
 */
export const CROSSING_GATE_AB = { on: false };

interface Gate { slots: V2[] | null; queue: number[]; transit: { id: number; at: number }[]; nextAt: number; checked: number }
/** A staged unit: its gate, slot (-1 = none free: it stands at `at`), the spot it waits at, and its order's goal. */
interface Hold { key: string; deck: number; side: number; slot: number; at: V2; goal: V2 }
interface DeckRef { deck: number; side: number }

const gatesOf = new WeakMap<World, Map<string, Gate>>();
const holds = new WeakMap<Unit, Hold>();
/** The deck the unit's current route crosses and the bank it set out from (noteRoute). */
const routeDecks = new WeakMap<Unit, DeckRef>();
/** The deck / bank the unit was let through at (not gated there again on this route). */
const passed = new WeakMap<Unit, DeckRef>();
/** Released units walking their direct leg over the deck (their order's goal). */
const legs = new WeakMap<Unit, V2>();
/** Units that already weighed another deck before being staged at this one. */
const tried = new WeakMap<Unit, number>();
const scratch: Unit[] = [];

const along = (b: Deck, p: V2): number => (p.x - b.x) * Math.cos(b.angle) + (p.z - b.z) * Math.sin(b.angle);
const sideOf = (b: Deck, p: V2): number => (along(b, p) >= 0 ? 1 : -1);
const keyOf = (owner: number, deck: number, side: number): string => `${owner}:${deck}:${side}`;
/** The deck's end on bank `side`. */
const endOf = (b: Deck, side: number): V2 => ({ x: b.x + Math.cos(b.angle) * side * (b.length / 2), z: b.z + Math.sin(b.angle) * side * (b.length / 2) });

/** Fronts' marching units only: not trucks, fixed, player-moved, routing or retreating units. */
function eligible(u: Unit): boolean {
  return !u.fixed && !u.manual && !u.routing && !u.rail && u.ridingTankId == null && u.def.id !== 'supply_truck' && (u.behavior === 'advance' || u.behavior === 'rally');
}

function gateOf(world: World, key: string): Gate {
  let m = gatesOf.get(world);
  if (!m) {
    m = new Map();
    gatesOf.set(world, m);
  }
  let g = m.get(key);
  if (!g) {
    g = { slots: null, queue: [], transit: [], nextAt: -1e9, checked: -1 };
    m.set(key, g);
  }
  return g;
}

/** First bridge (or ford, with `fords`) the route from `from` along `pts` crosses (a leg cutting the deck's axis within legHitM of its centre), or -1. */
function deckOnRoute(world: World, from: V2, pts: readonly V2[], fords: boolean): number {
  const bs = world.terrain.bridges;
  const fs = fords ? fordDecks(world) : [];
  let a = from;
  for (const p of pts) {
    for (let i = 0; i < bs.length; i++) if (cuts(bs[i], a, p, GATE.legHitM)) return i;
    for (let i = 0; i < fs.length; i++) if (cuts(fs[i], a, p, FORD_DECKS.legHitM)) return FORD_DECKS.idBase + i;
    a = p;
  }
  return -1;
}

/** Does the leg a -> p cut the axis of deck `b` within `hitM` of its centre? */
function cuts(b: Deck, a: V2, p: V2, hitM: number): boolean {
  const ua = along(b, a);
  const up = along(b, p);
  if (ua * up > 0 || ua === up) return false;
  const t = ua / (ua - up);
  const cx = a.x + (p.x - a.x) * t - b.x;
  const cz = a.z + (p.z - a.z) * t - b.z;
  return Math.abs(-cx * Math.sin(b.angle) + cz * Math.cos(b.angle)) <= hitM;
}

/**
 * A goal on the unit's own side of the deck's line: taken for a route that comes back. Not in a storm: the route cuts the
 * deck, so it does cross, and the river may bend round the goal (seed 11: the capital (2540, 3001) lies back west of the
 * bridge (2575, 2460) on the way to it, and the gate let those squads by).
 */
const comesBack = (b: Deck, side: number, goal: V2): boolean => (CROSSING_GATE_AB.on || !FORD_DECKS_AB.on) && sideOf(b, goal) === side;

/** After a route is planned: remember the deck it crosses toward a goal on the other bank (or forget). */
export function noteRoute(world: World, u: Unit): void {
  if (!gatesOn() || !u.dest || !eligible(u) || !gated(world, u)) return;
  const i = deckOnRoute(world, u.pos, u.path.slice(u.pathIdx), !CROSSING_GATE_AB.on);
  const b = deckAt(world, i);
  if (!b || comesBack(b, sideOf(b, u.pos), u.dest)) {
    routeDecks.delete(u);
    return;
  }
  routeDecks.set(u, { deck: i, side: sideOf(b, u.pos) });
}

/** Staging slots of a gate: dry open ground with a dry line to the deck end and a foot route to it at most routeStretch x the straight way; nearest (by route) first. */
function slotsOf(world: World, b: Deck, side: number): V2[] {
  const nav = world.nav(false, 35);
  const e = endOf(b, side);
  const bx = Math.cos(b.angle) * side;
  const bz = Math.sin(b.angle) * side;
  const out: { p: V2; len: number }[] = [];
  for (let r = 0; r < GATE.rows; r++) {
    for (let c = 0; c < GATE.colsPerSide; c++) {
      for (const s of [1, -1]) {
        const back = GATE.stageNearM + r * GATE.slotM;
        const lat = s * (GATE.laneHalfM + c * GATE.slotM);
        const p = { x: e.x + bx * back - bz * lat, z: e.z + bz * back + bx * lat };
        if (!dryLine(world, p, e) || !clearOfHouses(world, p) || !nav.walkableXZ(p.x, p.z)) continue;
        const res = nav.findPath(p, e, GATE.slotSearchCells);
        if (!res.ok || res.partial) continue;
        let len = 0;
        let a = p;
        for (const q of res.points) {
          len += dist(a, q);
          a = q;
        }
        if (len <= GATE.routeStretch * dist(p, e) + GATE.lineStepM) out.push({ p, len });
      }
    }
  }
  return out.sort((x, y) => x.len - y.len).map((x) => x.p);
}

/** No house on `p` or within slotClearM of it, sampled every slotClearStepM (the 8 m nav grid can call a yard behind a house open ground). */
function clearOfHouses(world: World, p: V2): boolean {
  const t = world.terrain;
  const n = Math.floor(GATE.slotClearM / GATE.slotClearStepM);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) if (t.buildingH(p.x + i * GATE.slotClearStepM, p.z + j * GATE.slotClearStepM) > 0) return false;
  }
  return true;
}

/** `p` in bounds and no water or ford on the straight line from `p` to within lineStepM of `e`. */
function dryLine(world: World, p: V2, e: V2): boolean {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z)) return false;
  const n = Math.floor(dist(p, e) / GATE.lineStepM);
  for (let k = 0; k < n; k++) {
    const x = p.x + ((e.x - p.x) * k) / n;
    const z = p.z + ((e.z - p.z) * k) / n;
    const g = t.groundAt(x, z);
    if (g === Ground.Water || g === Ground.Ford) return false;
  }
  return true;
}

/** Valid queue / transit entries only (alive and still held at this gate / let through, not yet across). */
function prune(world: World, g: Gate, key: string, b: Deck, side: number): void {
  g.queue = g.queue.filter((id) => {
    const u = world.units.get(id);
    return !!u && u.hp > 0 && u.ridingTankId == null && !u.rail && holds.get(u)?.key === key;
  });
  g.transit = g.transit.filter((x) => {
    const u = world.units.get(x.id);
    return !!u && u.hp > 0 && (world.time - x.at) * moveScale(world) < GATE.transitMaxS && along(b, u.pos) * side > -b.length / 2;
  });
}

/** Units on their way (transit) or the owner's units within nearM of the deck's end on this bank / on the deck, whichever is more. */
function load(world: World, owner: number, b: Deck, side: number, g: Gate): number {
  const r = b.length / 2 + GATE.nearM;
  const near = world.spatial.queryOwners(b.x, b.z, r, 1 << owner, scratch);
  let n = 0;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.owner !== owner || o.hp <= 0 || o.fixed || dist(o.pos, b) > r || along(b, o.pos) * side < -b.length / 2) continue;
    n++;
  }
  return Math.max(n, g.transit.length);
}

/** Queued units at owner's gate on deck `deck`, bank `side` (corridor.deckLoad: the queue counts toward the deck's load). */
export function gateQueued(world: World, owner: number, deck: number, side: number): number {
  if (!gatesOn()) return 0;
  const g = gatesOf.get(world)?.get(keyOf(owner, deck, side));
  return g ? g.queue.length : 0;
}

/**
 * Let unit `u` through (the next release no sooner than releaseS). From a slot (`goal` set) it walks a
 * direct leg over deck `b` to legPastM beyond its far end, then re-plans to its goal (movement.ts continues
 * a partial route at once): the long route from a slot off the road wandered (march files, road keeping)
 * and stretched the pipeline to the deck.
 */
function letThrough(world: World, g: Gate, u: Unit, ref: DeckRef, goal: V2 | null, b: Deck): void {
  passed.set(u, ref);
  g.transit = [...g.transit, { id: u.id, at: world.time }];
  g.nextAt = world.time + GATE.releaseS / (moveScale(world) * deckShare((b as { kind?: string }).kind)); // a deck passes squads faster at the movement scale; 6.0: a pontoon a share of that
  if (!goal) return;
  const far = endOf(b, -ref.side);
  const past = { x: far.x - Math.cos(b.angle) * ref.side * GATE.legPastM, z: far.z - Math.sin(b.angle) * ref.side * GATE.legPastM };
  const res = world.navFor(u).findPath(u.pos, past, GATE.legSearchCells);
  const ok = res.ok && !res.partial;
  u.dest = { ...goal };
  u.path = ok ? res.points : [];
  u.pathIdx = 0;
  u.pathPartial = true;
  u.pathFailed = false;
  if (ok) legs.set(u, { ...goal });
}

/** Release the waiting unit nearest the deck (shortest way to it) when the gate has flow to spare (at most once per gate per tick). */
function releaseHead(world: World, g: Gate, key: string, b: Deck, owner: number, side: number): void {
  if (g.checked === world.tick) return;
  g.checked = world.tick;
  prune(world, g, key, b, side);
  if (g.queue.length > 0 && !world.nav(false, 35).walkableXZ(b.x, b.z)) {
    dissolve(world, g);
    return;
  }
  if (g.queue.length === 0 || world.time < g.nextAt || load(world, owner, b, side, g) >= gateCap()) return;
  const e = endOf(b, side);
  let u = world.units.get(g.queue[0])!;
  for (const id of g.queue) {
    const o = world.units.get(id)!;
    if (dist(o.pos, e) < dist(u.pos, e)) u = o;
  }
  const h = holds.get(u)!;
  holds.delete(u);
  g.queue = g.queue.filter((id) => id !== u.id);
  letThrough(world, g, u, { deck: h.deck, side: h.side }, h.goal, b);
  moveUp(world, g, h.slot);
}

/** The deck is down (bridgeCut): every waiting unit re-plans to its goal at once (another crossing). */
function dissolve(world: World, g: Gate): void {
  for (const id of g.queue) {
    const u = world.units.get(id)!;
    const h = holds.get(u)!;
    holds.delete(u);
    u.dest = { ...h.goal };
    u.path = [];
    u.pathIdx = 0;
    u.pathPartial = true;
    u.pathFailed = false;
  }
  g.queue = [];
}

/** The freed slot `slot` goes to the waiting unit on the farthest slot (slots are nearest-first): the queue closes up toward the deck. */
function moveUp(world: World, g: Gate, slot: number): void {
  if (slot < 0 || !g.slots) return;
  // A unit standing without a slot first, else the one on the farthest slot behind the freed one.
  let pick: Unit | null = null;
  let pickSlot = slot;
  for (const id of g.queue) {
    const o = world.units.get(id)!;
    const s = holds.get(o)!.slot;
    if (s < 0) {
      pick = o;
      break;
    }
    if (s > pickSlot) {
      pick = o;
      pickSlot = s;
    }
  }
  if (!pick || !world.navFor(pick).walkableXZ(g.slots[slot].x, g.slots[slot].z)) return;
  holds.set(pick, { ...holds.get(pick)!, slot, at: { ...g.slots[slot] } });
  walkToSlot(world, pick, g.slots[slot]);
}

/** Units of the gate standing without a slot within overflowR of `p`. */
const overflowNear = (world: World, g: Gate, p: V2): number =>
  g.queue.filter((id) => {
    const o = world.units.get(id)!;
    return holds.get(o)!.slot < 0 && dist(o.pos, p) <= GATE.overflowR;
  }).length;

/** Free ground for a unit without a slot (gateRoom.ts): off the road, clear of houses, a dry way there. */
function roomFor(world: World, g: Gate, u: Unit, e: V2): V2 | null {
  const nav = world.navFor(u);
  const taken = [...g.slots!, ...g.queue.map((id) => holds.get(world.units.get(id)!)!.at)];
  const open = (p: V2): boolean =>
    world.terrain.inBounds(p.x, p.z) && nav.walkableXZ(p.x, p.z) && world.terrain.groundAt(p.x, p.z) !== Ground.Road && clearOfHouses(world, p) && dryLine(world, u.pos, p);
  return waitPlace(u.pos, e, taken, GATE.slotM, open);
}

/**
 * Walk `u` to the free slot nearest to it, else to free ground (roomFor), or let it stand where it is when there is none.
 * False (not staged, it goes on) where `overflowN` stand so already.
 */
function stage(world: World, g: Gate, u: Unit, b: Deck, side: number, goal: V2, deck: number, key: string): boolean {
  g.slots ??= slotsOf(world, b, side);
  const nav = world.navFor(u);
  const used = new Set(g.queue.map((id) => holds.get(world.units.get(id)!)?.slot ?? -1));
  let best = -1;
  for (let i = 0; i < g.slots.length; i++) {
    if (used.has(i) || !nav.walkableXZ(g.slots[i].x, g.slots[i].z)) continue;
    if (best < 0 || dist(u.pos, g.slots[i]) < dist(u.pos, g.slots[best])) best = i;
  }
  const spot = best >= 0 ? g.slots[best] : roomFor(world, g, u, endOf(b, side));
  if (!spot && overflowNear(world, g, u.pos) >= GATE.overflowN) return false;
  holds.set(u, { key, deck, side, slot: best, at: { ...(spot ?? u.pos) }, goal: { ...goal } });
  g.queue = [...g.queue, u.id];
  walkToSlot(world, u, spot);
  return true;
}

/** Route `u` to `slot`; when it cannot get there (or has none) it stands where it is, and that becomes its spot (no re-planning every step). */
function walkToSlot(world: World, u: Unit, slot: V2 | null): void {
  const res = slot ? world.navFor(u).findPath(u.pos, slot, GATE.slotWalkCells) : null;
  const ok = !!res && res.ok && !res.partial;
  const at = ok && slot ? { ...slot } : { x: u.pos.x, z: u.pos.z };
  u.dest = at;
  u.path = ok && res ? res.points : [];
  u.pathIdx = 0;
  u.pathPartial = false;
  u.pathFailed = false;
  const h = holds.get(u);
  if (h && !ok) holds.set(u, { ...h, at: { ...at } });
}

/**
 * Every movement step of `u` (before the route is walked). A staged unit asks its gate to release the
 * head of the queue; an ungated unit on a route over a deck is let through or staged when it comes
 * within reach. `goal`: the unit's order destination; `rechoose`: weighs the other decks once before
 * staging (true when the unit switched deck and re-planned).
 */
export function gateTick(world: World, u: Unit, goal: V2 | undefined, rechoose: () => boolean): void {
  if (!gatesOn()) return;
  const h = holds.get(u);
  if (h) {
    const g = gateOf(world, h.key);
    // Dropped from the queue while it could not step (carried by a tank, a train): the hold lapses.
    if (!g.queue.includes(u.id)) {
      holds.delete(u);
      return;
    }
    // Keep it at its spot whatever re-routed it meanwhile.
    if (!u.dest || dist(u.dest, h.at) > GATE.holdDriftM) walkToSlot(world, u, h.at);
    // 5.2: staged for GOAL.waitS.gate without being served, its goal is reported blocked and it goes on by itself.
    if (goalBlocked(u) && u.goal?.reason === 'gate') {
      holds.delete(u);
      g.queue = g.queue.filter((id) => id !== u.id);
      letThrough(world, g, u, { deck: h.deck, side: h.side }, h.goal, deckAt(world, h.deck)!);
      return;
    }
    releaseHead(world, g, h.key, deckAt(world, h.deck)!, u.owner, h.side);
    return;
  }
  if ((world.tick + u.id) % GATE.checkTicks !== 0 || !goal) return;
  const ref = routeDecks.get(u);
  const b = ref ? deckAt(world, ref.deck) : undefined;
  if (!ref || !b || !eligible(u) || !gated(world, u) || u.path.length <= u.pathIdx) return;
  if (sideOf(b, u.pos) !== ref.side) {
    // Over it: the next crossing on the same route, if any.
    if (FORD_DECKS_AB.on) noteRoute(world, u);
    return;
  }
  if (comesBack(b, ref.side, goal)) return;
  const p = passed.get(u);
  if (p && p.deck === ref.deck && p.side === ref.side) return;
  const d = dist(u.pos, endOf(b, ref.side));
  if (d > GATE.reachM) return;
  const key = keyOf(u.owner, ref.deck, ref.side);
  const g = gateOf(world, key);
  prune(world, g, key, b, ref.side);
  // Already at the deck's mouth: not pulled back. The gate has flow to spare and nobody waiting: straight through.
  if (dist(u.pos, b) <= b.length / 2 + GATE.nearM) {
    passed.set(u, ref);
    g.transit = [...g.transit, { id: u.id, at: world.time }];
    return;
  }
  if (g.queue.length === 0 && world.time >= g.nextAt && load(world, u.owner, b, ref.side, g) < gateCap()) {
    letThrough(world, g, u, ref, null, b);
    return;
  }
  if (tried.get(u) !== ref.deck) {
    tried.set(u, ref.deck);
    if (rechoose()) return;
  }
  if (!stage(world, g, u, b, ref.side, goal, ref.deck, key)) passed.set(u, ref);
}

/**
 * moveTo while staged: the same order (goal within goalMoveM) keeps the unit at its slot (true; its slot
 * route is restored if something stopped it), or on its release leg over the deck; a new order lets it go (false).
 */
export function gateHeld(world: World, u: Unit, dest: V2): boolean {
  const leg = legs.get(u);
  if (leg) {
    // Released: the direct leg over the deck is walked out unless the order changed.
    if (dist(dest, leg) <= GATE.goalMoveM && u.path.length > u.pathIdx) return true;
    legs.delete(u);
  }
  const h = holds.get(u);
  if (!h) return false;
  if (dist(dest, h.goal) > GATE.goalMoveM) {
    holds.delete(u);
    return false;
  }
  if (u.path.length <= u.pathIdx && dist(u.pos, h.at) > GATE.holdDriftM) walkToSlot(world, u, h.at);
  return true;
}

/** Is the unit waiting at a crossing gate (probes, tests)? */
export const atGate = (u: Unit): boolean => holds.has(u);

/** Gate state of a unit (probes, tests): staged (slot index, its goal), the deck its route crosses, the deck it was let through at. */
export function gateInfo(u: Unit): { held: boolean; slot: number; goal: V2 | null; route: number; passed: number; leg: boolean } {
  const h = holds.get(u);
  return { held: !!h, slot: h?.slot ?? -2, goal: h?.goal ?? null, route: routeDecks.get(u)?.deck ?? -1, passed: passed.get(u)?.deck ?? -1, leg: legs.has(u) };
}
