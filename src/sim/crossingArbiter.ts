import { CROSSING, deckShare, truckFlowPerMin } from './crossingTable';
import { acrossOf, alongOf, spanOf, type AnyDeck } from './deckGeom';
import { deckRoute } from './deckLane';
import { DECK_TRAFFIC, yieldsAtDeck } from './deckTraffic';
import { deckAt, FORD_DECKS, FORD_DECKS_AB, fordDecks, isFord, type Deck } from './fordDecks';
import { FORMATION } from './formationTable';
import { waitPlace } from './gateRoom';
import { goalBlocked } from './goalState';
import { moveScale } from './moveScale';
import { FORD_RULES } from './riverProfile';
import { hostileMask } from './spatial';
import { gated as storming } from './stormGate';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage E: THE crossing arbiter (docs/AI_DESIGN.md axiom 10, "one movement arbiter"; docs/V6_DESIGN.md 5.1).
 *
 * Before, five places decided "may this unit go onto this deck now", each with its own state and none knowing of the
 * others: the squad gate (crossingGate.ts gateTick: staging slots, a release clock; for storms on a capital only, the
 * gate of every front switched off), the storm gate (stormGate.ts gated / gateCap: who is gated and how many), the
 * truck passes (crossingTraffic.ts truckWait / free), the bridge choice (corridor.ts deckLoad / queueAhead: its own
 * count of the queue at each deck) and the column on the deck (column.ts columnMul with deckTraffic.yieldsAtDeck: who
 * waits at the mouth). Mission parties, towed pieces, units under a player's order and break-outs asked none of them.
 *
 * Now one door per crossing and side (a bridge's deck, an engineer pontoon, one deck of a fordable stretch every
 * RIVER.fordLaneM = 80 m: fordDecks.ts) with two banks. Whoever has a route over a deck asks it, whatever it is:
 *
 * - **Queue, one for all traffic of a bank**, in the order of `ARBITER.priority`: a unit under the player's order; a
 *   unit retreating; an operation's party (inside one mission: men on foot, towed pieces, vehicles; a party's vehicles
 *   wait while its men are still coming up, `partyPhase*`); supply trucks (which of them and when is crossingTraffic's:
 *   need, contested crossings, fighting units first; the pass itself is asked here); everything else. Inside a row the
 *   one nearest the deck (it came first). A wait of `starveS` moves a unit up one row, so no row waits for ever.
 * - **Lanes and direction** (`ARBITER.lanes`): two lanes on a bridge and a ford (each direction its right-hand lane:
 *   deckTraffic.ts), one on a pontoon, where vehicles go over in batches (`batchN` or `batchMaxS`, then the other bank's
 *   turn once the deck is clear; a higher row waiting on the other bank ends the batch at once). Foot passes foot on any deck.
 * - **Capacity by class** (crossingTable.ts): a storm on a capital `CROSSING.squad.stormApproachCap` on the way at once
 *   and one release per `CROSSING.squad.releaseS`; trucks `CROSSING.truck.passCap` / `passS` (crossingTraffic.ts). Every
 *   other unit has no count: the column rule on the approach is that traffic's queue and the deck's own flow its limit
 *   (a cap of 9 a deck, the 5.1 gate of every front, measured 42 % slower on the 74 m decks of 6.0, and a cap by the
 *   deck's length no better: tests/crossingGate51 of 5.1; both went with that gate).
 * - **Way for the first rows**: while a unit of the rows `clearFor` (the player's order, a retreat) holds a pass and is
 *   still coming up behind, a unit of a lower row that asks is sent to the hold area: the road to the deck is not filled
 *   in front of it.
 * - **The far mouth** (switch `farBlock`, ships off: see ARBITER_AB): while `far.standN` units stand (no route, or halted to fire) in the lane beyond the deck's far
 *   end, nobody is let on from this bank, and a unit short of the water stops there (`mouthStop`): the deck does not
 *   fill. Not for an assault (intent stance `assault`, a storm): it feeds its bridgehead. For `far.maxHoldS` at most.
 * - **Hold areas**: a refused unit waits off the road on the staging slots of its bank (`stage`: rows back from the
 *   deck's end either side of a lane kept clear), else on free ground (gateRoom.ts); a truck in the roadside file of
 *   crossingTraffic.ts. A unit already at the mouth is not pulled back: it stands where it is.
 * - **Status**: a waiting unit shows `status.waitCrossing`; `crossingStatus` gives the queue lengths per crossing and
 *   `capacityOf` the table's flow per class, for the UI and for planners.
 * Who may wade is riverProfile.wadesFords alone (the route decides the deck; the arbiter only orders the traffic on it).
 * Deterministic: no clocks or dice of its own.
 */
export const ARBITER = {
  /** The queue's rows: the lower goes first. */
  priority: { player: 0, retreat: 1, party: 2, supply: 3, other: 4 },
  /** Inside one party (the same mission): men on foot, towed pieces (FORD_RULES.towed), vehicles. */
  partyOrder: { foot: 0, towed: 1, vehicle: 2 },
  /** A party's vehicle waits while men of its mission are bound for the deck within this of its near end (m), for at most partyPhaseMaxS (s at scale 1). */
  partyPhaseM: 320,
  partyPhaseMaxS: 240,
  /** A wait of this long (s at scale 1) moves a unit up one row. */
  starveS: 180,
  /** Lanes of a deck by kind (vehicles; foot always has its two files). */
  lanes: { bridge: 2, pontoon: 1, ford: 2 } as Record<DeckKind, number>,
  /** One lane: vehicles of one bank go until this many passed or this long (s at scale 1), then the other bank if it waits. */
  batchN: 6,
  batchMaxS: 40,
  cap: {
    /** A storm on a capital: squads on the way at once, and seconds between releases at scale 1 (crossingTable.ts). */
    storm: CROSSING.squad.stormApproachCap,
    stormReleaseS: CROSSING.squad.releaseS,
  },
  /** Rows up to this one clear their way: a lower row asking while such a unit with a pass is still behind it on the approach waits off the road. */
  clearFor: 1,
  far: {
    /** The lane beyond the far end: this long and this far either side of the axis (m). */
    zoneM: 50,
    halfM: 7,
    /** Blocked from this many standing in it, free again at freeN or fewer. */
    standN: 6,
    freeN: 3,
    /** A block does not hold a unit at the mouth, or the queue, longer than this (s at scale 1): then it goes at its own risk, as before. */
    maxHoldS: 300,
  },
  /** A unit whose route crosses a deck asks within this of the deck's near end (m). */
  reachM: 320,
  /** Ticks between asks of a unit not held, and between looks at a far mouth. */
  checkTicks: 5,
  lookTicks: 10,
  /** A pass lapses after this (s at scale 1) for a unit that is no longer near its deck (it went elsewhere). */
  transitMaxS: 150,
  /** Staging: the hold area of a bank (the slots of the 5.1 squad gate). */
  stage: {
    /** Rows from this far back from the deck's near end (a short way to the deck once released). */
    nearM: 60,
    /** Slot spacing (m): at least every formation kind's minGapM. */
    slotM: Math.max(...Object.values(FORMATION).map((r) => r.minGapM)),
    rows: 8,
    colsPerSide: 4,
    /** At most this many units without a slot or free ground (gateRoom.ts) stand within overflowR (m) of one another; more go on to the deck. */
    overflowN: 12,
    overflowR: 40,
    /** A slot is used only when its foot route to the deck end is at most this x the straight way; A* budget (nav cells). */
    routeStretch: 1.3,
    /** No house within this of a slot (m, square), sampled every slotClearStepM. */
    slotClearM: 10,
    slotClearStepM: 2.5,
    slotSearchCells: 2000,
    /** Half-width of the lane kept clear on the deck axis for the released and for whoever goes first (m). */
    laneHalfM: 18,
    /** A staged unit whose order moves its goal this far is let go (m). */
    goalMoveM: 40,
    /** A staged unit farther than this from its spot (or routed elsewhere) walks back to it (m). */
    holdDriftM: 8,
    slotWalkCells: 4000,
    /** A route leg within this of a deck's centre point, across the deck axis, crosses that bridge (m; as corridor.BRIDGE_CHOICE.legHitM). */
    legHitM: 10,
    /** A released unit's direct leg ends this far past the deck's far end (m); its A* budget (nav cells). */
    legPastM: 30,
    legSearchCells: 6000,
    /** A unit held under the storm's count weighs the other decks again this often (s of march time; corridor's BRIDGE_CHOICE.requeueS is 15: 8-30 measured 189-200 s in tests/fordDecks51, 25 the best). */
    reweighS: 25,
    /** Water-free check of a slot's line to the deck end: sample step (m). */
    lineStepM: 8,
  },
} as const;

/**
 * A/B switches (scripts and tests). `on` off = nobody is held anywhere but by the truck passes and the column (6.0
 * before the arbiter, without the storm gate); `storm` off = a storm is ordinary traffic; `priority` off = one row;
 * `farBlock` ships OFF: in the movement step a unit standing in the far mouth does not stop the traffic behind it (it is
 * walked and driven round: lab deck-jam-two-way, eight tanks two abreast in the mouth, all in 175 s without the rule and
 * 186 s with it, nothing ever stopped on the deck), so holding the bank only costs the time the block lasts.
 * `farBlock`, `oneLane`, `party` off = that rule is not applied; `legLanes` off = a released unit's leg over the deck is the bare route (5.1); `reweigh` off = a held unit never weighs the other decks again.
 */
export const ARBITER_AB = { on: true, storm: true, priority: true, farBlock: false, oneLane: true, party: true, legLanes: true, reweigh: true };

/** The status key of a unit waiting at a crossing (src/ui/i18n.ts). */
export const WAIT_STATUS = 'status.waitCrossing';

export type DeckKind = 'bridge' | 'pontoon' | 'ford';
export type Row = keyof typeof ARBITER.priority;
/** Why a unit is not let on. */
export type Refusal = 'far' | 'direction' | 'cap' | 'flow' | 'order' | 'phase';


interface Req { readonly row: number; readonly sub: number; readonly since: number; readonly mission: number; readonly veh: boolean; readonly storm: boolean; /** An assault: the far mouth does not hold it. */ readonly press: boolean }
interface Pass { readonly at: number; readonly veh: boolean; readonly row: number }
interface FarLook { tick: number; blocked: boolean; since: number }
interface Bank {
  slots: V2[] | null;
  /** Units waiting here (staged, or standing at the mouth): id -> its request. */
  readonly queue: Map<number, Req>;
  /** Units with a pass, not yet over: id -> the pass. */
  readonly transit: Map<number, Pass>;
  /** Trucks in crossingTraffic's holding area of this bank. */
  readonly trucks: Set<number>;
  /** A party's units whose route crosses from this bank: id -> mission. */
  readonly bound: Map<number, number>;
  nextAt: number;
  checked: number;
  pruned: number;
  /** The far mouth as seen from this bank. */
  readonly far: FarLook;
}
interface Door {
  readonly owner: number;
  readonly deck: number;
  readonly banks: readonly [Bank, Bank];
  /** One lane: the bank (sign) whose vehicles have the deck (0 = nobody yet), how many of its batch went and since when. */
  vehDir: number;
  batch: number;
  batchSince: number;
}
/** A staged unit: its door and bank, slot (-1 = none: it stands at `at`), the spot it waits at, its order's goal and why it was held. */
interface Hold { readonly deck: number; readonly side: number; readonly slot: number; readonly at: V2; readonly goal: V2; readonly why: Refusal; /** When it last weighed the other decks (world time). */ weighedAt: number }
interface DeckRef { readonly deck: number; readonly side: number }

const doorsOf = new WeakMap<World, Map<number, Door>>();
const holds = new WeakMap<Unit, Hold>();
/** The deck the unit's current route crosses and the bank it set out from (noteRoute). */
const routeDecks = new WeakMap<Unit, DeckRef>();
/** The deck / bank the unit was let through at (not asked there again on this route). */
const passed = new WeakMap<Unit, DeckRef>();
/** Released units walking their direct leg over the deck (their order's goal). */
const legs = new WeakMap<Unit, V2>();
/** Units that already weighed another deck before being staged at this one. */
const tried = new WeakMap<Unit, number>();
const scratch: Unit[] = [];

const along = (b: Deck, p: V2): number => (p.x - b.x) * Math.cos(b.angle) + (p.z - b.z) * Math.sin(b.angle);
const sideOf = (b: Deck, p: V2): number => (along(b, p) >= 0 ? 1 : -1);
const bankOf = (d: Door, side: number): Bank => d.banks[side > 0 ? 1 : 0];
/** The deck's end on bank `side`. */
const endOf = (b: Deck, side: number): V2 => ({ x: b.x + Math.cos(b.angle) * side * (b.length / 2), z: b.z + Math.sin(b.angle) * side * (b.length / 2) });
const kindOf = (deck: number, b: Deck): DeckKind => (isFord(deck) ? 'ford' : (b as AnyDeck).kind === 'pontoon' ? 'pontoon' : 'bridge');
const isTruck = (u: Unit): boolean => isSupplyTruck(u.def);
/** A vehicle for the lanes (a squad riding its trucks too). */
const isVeh = (u: Unit): boolean => u.def.kind === 'vehicle' || u.mounted;
const clock = (world: World, s: number): number => s * moveScale(world);

const newBank = (): Bank => ({ slots: null, queue: new Map(), transit: new Map(), trucks: new Set(), bound: new Map(), nextAt: -1e9, checked: -1, pruned: -1, far: { tick: -1e9, blocked: false, since: 0 } });

function doorOf(world: World, owner: number, deck: number): Door {
  let m = doorsOf.get(world);
  if (!m) doorsOf.set(world, (m = new Map()));
  const key = deck * 64 + owner;
  let d = m.get(key);
  if (!d) m.set(key, (d = { owner, deck, banks: [newBank(), newBank()], vehDir: 0, batch: 0, batchSince: 0 }));
  return d;
}
const doorAt = (world: World, owner: number, deck: number): Door | undefined => doorsOf.get(world)?.get(deck * 64 + owner);

/** Who asks the door on its own route: not a fixed post, a unit on a train or a tank, nor a loaded truck (crossingTraffic.ts asks for it). */
const subject = (u: Unit): boolean => !u.fixed && !u.rail && u.ridingTankId == null && !(isTruck(u) && (u.truckState === 'out' || u.truckState === 'unload'));

/**
 * 6.0 command structure: a battle group on the march is a party (its men, then its towed pieces, then its vehicles).
 * groups/groupExec.ts names the group of a unit here; null = none (and always null while COMMAND6_AB is off).
 */
export const GROUP_PARTY: { of: ((u: Unit) => number | null) | null } = { of: null };
/** The mission a party unit crosses with: its battle group (from a million up, so it never meets a task id), else its intent's mission. */
const missionOf = (u: Unit): number => { const g = GROUP_PARTY.of?.(u); return g != null ? 1_000_000 + g : u.intent?.missionId ?? -1; };

/** The queue row of `u` (ARBITER.priority). */
export function rowOf(u: Unit): Row {
  if (!ARBITER_AB.priority) return 'other';
  if (u.manual) return 'player';
  if (u.routing || u.behavior === 'retreat' || u.behavior === 'routing' || u.behavior === 'evacuate' || u.intent?.stance === 'withdraw') return 'retreat';
  if (u.intent && (u.intent.owner === 'axis' || u.intent.owner === 'counter' || u.intent.owner === 'arrow')) return 'party';
  if (GROUP_PARTY.of && !isTruck(u) && GROUP_PARTY.of(u) != null) return 'party';
  return isTruck(u) ? 'supply' : 'other';
}

/** An assault goes on whatever stands in the far mouth. */
const presses = (u: Unit): boolean => u.intent?.stance === 'assault';

function reqOf(world: World, u: Unit): Req {
  const row = rowOf(u);
  const veh = isVeh(u);
  const sub = row !== 'party' ? 0 : veh ? ARBITER.partyOrder.vehicle : FORD_RULES.towed.includes(u.def.id) ? ARBITER.partyOrder.towed : ARBITER.partyOrder.foot;
  const storm = ARBITER_AB.storm && storming(world, u);
  return { row: ARBITER.priority[row], sub, since: world.time, mission: row === 'party' ? missionOf(u) : -1, veh, storm, press: storm || presses(u) };
}

/** The row a request stands in now: one up per starveS waited. */
const rowNow = (world: World, r: Req): number => Math.max(0, r.row - Math.floor(clock(world, world.time - r.since) / ARBITER.starveS));

/** First bridge or ford the route from `from` along `pts` crosses (a leg cutting the deck's axis within legHitM of its centre), or -1. */
function deckOnRoute(world: World, from: V2, pts: readonly V2[]): number {
  const bs = world.terrain.bridges;
  const fs = fordDecks(world);
  let a = from;
  for (const p of pts) {
    const leg = dist(a, p);
    for (let i = 0; i < bs.length; i++) if (near(bs[i], a, leg) && cuts(bs[i], a, p, ARBITER.stage.legHitM)) return i;
    for (let i = 0; i < fs.length; i++) if (near(fs[i], a, leg) && cuts(fs[i], a, p, FORD_DECKS.legHitM)) return FORD_DECKS.idBase + i;
    a = p;
  }
  return -1;
}
/** Cheap reject: the leg from `a` of length `leg` can come near the deck at all. */
const near = (b: Deck, a: V2, leg: number): boolean => Math.abs(a.x - b.x) <= leg + b.length && Math.abs(a.z - b.z) <= leg + b.length;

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

/** 5.1 rule kept for the 5.1 map model only (fords off): a goal on the unit's own side of the deck's line is a route that comes back. */
const comesBack = (b: Deck, side: number, goal: V2): boolean => !FORD_DECKS_AB.on && sideOf(b, goal) === side;

/** After a route is planned (movement.moveTo): remember the deck it crosses and the bank it comes from (or forget). */
export function noteRoute(world: World, u: Unit): void {
  if (!ARBITER_AB.on || !u.dest || !subject(u)) return;
  const i = deckOnRoute(world, u.pos, u.pathIdx === 0 ? u.path : u.path.slice(u.pathIdx));
  const b = deckAt(world, i);
  if (!b || comesBack(b, sideOf(b, u.pos), u.dest)) {
    routeDecks.delete(u);
    return;
  }
  const side = sideOf(b, u.pos);
  routeDecks.set(u, { deck: i, side });
  if (ARBITER_AB.party && rowOf(u) === 'party') bankOf(doorOf(world, u.owner, i), side).bound.set(u.id, missionOf(u));
}

/** Staging slots of a bank: dry open ground with a dry line to the deck end and a foot route to it at most routeStretch x the straight way; nearest (by route) first. */
function slotsOf(world: World, b: Deck, side: number): V2[] {
  const S = ARBITER.stage;
  const nav = world.nav(false, 35);
  const e = endOf(b, side);
  const bx = Math.cos(b.angle) * side;
  const bz = Math.sin(b.angle) * side;
  const out: { p: V2; len: number }[] = [];
  for (let r = 0; r < S.rows; r++) {
    for (let c = 0; c < S.colsPerSide; c++) {
      for (const s of [1, -1]) {
        const back = S.nearM + r * S.slotM;
        const lat = s * (S.laneHalfM + c * S.slotM);
        const p = { x: e.x + bx * back - bz * lat, z: e.z + bz * back + bx * lat };
        if (!dryLine(world, p, e) || !clearOfHouses(world, p) || !nav.walkableXZ(p.x, p.z)) continue;
        const res = nav.findPath(p, e, S.slotSearchCells);
        if (!res.ok || res.partial) continue;
        let len = 0;
        let a = p;
        for (const q of res.points) {
          len += dist(a, q);
          a = q;
        }
        if (len <= S.routeStretch * dist(p, e) + S.lineStepM) out.push({ p, len });
      }
    }
  }
  return out.sort((x, y) => x.len - y.len).map((x) => x.p);
}

/** No house on `p` or within slotClearM of it, sampled every slotClearStepM (the 8 m nav grid can call a yard behind a house open ground). */
function clearOfHouses(world: World, p: V2): boolean {
  const t = world.terrain;
  const S = ARBITER.stage;
  const n = Math.floor(S.slotClearM / S.slotClearStepM);
  for (let i = -n; i <= n; i++) {
    for (let j = -n; j <= n; j++) if (t.buildingH(p.x + i * S.slotClearStepM, p.z + j * S.slotClearStepM) > 0) return false;
  }
  return true;
}

/** `p` in bounds and no water or ford on the straight line from `p` to within lineStepM of `e`. */
function dryLine(world: World, p: V2, e: V2): boolean {
  const t = world.terrain;
  if (!t.inBounds(p.x, p.z)) return false;
  const n = Math.floor(dist(p, e) / ARBITER.stage.lineStepM);
  for (let k = 0; k < n; k++) {
    const x = p.x + ((e.x - p.x) * k) / n;
    const z = p.z + ((e.z - p.z) * k) / n;
    const g = t.groundAt(x, z);
    if (g === Ground.Water || g === Ground.Ford) return false;
  }
  return true;
}

/** Valid entries only (at most once a tick): the queue (alive, still held here), the passes (alive, not over, not lapsed), the party roll, the trucks. */
function prune(world: World, d: Door, b: Deck): void {
  if (d.banks[0].pruned === world.tick) return;
  pruneBank(world, d, -1, b);
  pruneBank(world, d, 1, b);
}

function pruneBank(world: World, d: Door, side: number, b: Deck): void {
  const k = bankOf(d, side);
  k.pruned = world.tick;
  for (const id of k.queue.keys()) {
    const u = world.units.get(id);
    const h = u ? holds.get(u) : undefined;
    if (!u || u.hp <= 0 || u.ridingTankId != null || u.rail || !h || h.deck !== d.deck || h.side !== side) k.queue.delete(id);
  }
  const reach = b.length / 2 + ARBITER.reachM;
  for (const [id, p] of k.transit) {
    const u = world.units.get(id);
    const lapsed = !!u && clock(world, world.time - p.at) > ARBITER.transitMaxS && dist(u.pos, b) > reach;
    if (!u || u.hp <= 0 || lapsed || along(b, u.pos) * side <= -b.length / 2) k.transit.delete(id);
  }
  for (const id of k.bound.keys()) {
    const u = world.units.get(id);
    const r = u ? routeDecks.get(u) : undefined;
    if (!u || u.hp <= 0 || !r || r.deck !== d.deck || r.side !== side || along(b, u.pos) * side <= -b.length / 2) k.bound.delete(id);
  }
  for (const id of k.trucks) if ((world.units.get(id)?.hp ?? 0) <= 0) k.trucks.delete(id);
}

/** A storm's load: its units on the way, or the owner's units within nearM of the deck's end on this bank / on the deck, whichever is more (the 5.1 gate's measure). */
function stormLoad(world: World, d: Door, b: Deck, side: number): number {
  const r = b.length / 2 + ARBITER.stage.nearM;
  const nearBy = world.spatial.queryOwners(b.x, b.z, r, 1 << d.owner, scratch);
  let n = 0;
  for (let i = 0; i < nearBy.length; i++) {
    const o = nearBy[i];
    if (o.owner !== d.owner || o.hp <= 0 || o.fixed || dist(o.pos, b) > r || along(b, o.pos) * side < -b.length / 2) continue;
    n++;
  }
  // A pass counts for transitMaxS of march time (the 5.1 gate's measure: a wave still on a long approach does not close the door for good).
  let passes = 0;
  for (const p of bankOf(d, side).transit.values()) if (clock(world, world.time - p.at) <= ARBITER.transitMaxS) passes++;
  return Math.max(n, passes);
}

const deckShareOf = (kind: DeckKind): number => (kind === 'pontoon' ? deckShare('pontoon') : 1);

/** Friendly factions of `owner` and itself (bit mask). */
const friendMask = (world: World, owner: number): number => ((1 << world.factions.length) - 1) & ~hostileMask(world, owner);

/** Is the far mouth, seen from bank `side`, blocked (looked at every lookTicks; enter at standN standing there, leave at freeN)? */
function farBlocked(world: World, d: Door, b: Deck, side: number): boolean {
  if (!ARBITER_AB.farBlock) return false;
  const f = bankOf(d, side).far;
  if (world.tick - f.tick >= ARBITER.lookTicks || world.tick < f.tick) {
    f.tick = world.tick;
    const F = ARBITER.far;
    const half = b.length / 2;
    const cx = b.x - Math.cos(b.angle) * side * (half + F.zoneM / 2);
    const cz = b.z - Math.sin(b.angle) * side * (half + F.zoneM / 2);
    let n = 0;
    for (const o of world.spatial.queryOwners(cx, cz, F.zoneM / 2 + F.halfM, friendMask(world, d.owner), scratch)) {
      if (o.hp <= 0 || o.fixed || o.rail || o.ridingTankId != null || o.moving) continue;
      // Standing for good: no route in hand, or halted to fire. One held up in a column is traffic, not a block.
      if (o.path.length > o.pathIdx && !o.fireHalt) continue;
      const a = -along(b, o.pos) * side - half;
      if (a < -2 || a > F.zoneM || Math.abs(acrossOf(b, o.pos.x, o.pos.z)) > F.halfM) continue;
      n++;
    }
    const was = f.blocked;
    f.blocked = n >= (was ? F.freeN + 1 : F.standN);
    if (f.blocked && !was) f.since = world.time;
  }
  return f.blocked && clock(world, world.time - f.since) < ARBITER.far.maxHoldS;
}

const oneLane = (kind: DeckKind): boolean => ARBITER_AB.oneLane && ARBITER.lanes[kind] < 2;

/** Vehicles with a pass from bank `side`, not yet over. */
function vehOnWay(d: Door, side: number): number {
  let n = 0;
  for (const p of bankOf(d, side).transit.values()) if (p.veh) n++;
  return n;
}

/** The lowest row among the vehicles waiting on bank `side` (trucks in their holding area count as supply), or Infinity. */
function vehWaiting(world: World, d: Door, side: number): number {
  const k = bankOf(d, side);
  let best = k.trucks.size > 0 ? ARBITER.priority.supply : Infinity;
  for (const r of k.queue.values()) if (r.veh) best = Math.min(best, rowNow(world, r));
  return best;
}

/** One lane: may a vehicle of row `row` from bank `side` go now? (Read only: `takeLane` books it.) */
function laneFree(world: World, d: Door, side: number, row: number): boolean {
  if (vehOnWay(d, -side) > 0) return false;
  const other = vehWaiting(world, d, -side);
  if (other === Infinity) return true;
  // The other bank waits: a higher row there goes first (once the deck is clear); a lower one waits (until its wait moves it up); an equal one goes when this bank's batch is used up.
  if (other < row) return false;
  if (other > row || d.vehDir !== side) return true;
  return d.batch < ARBITER.batchN && clock(world, world.time - d.batchSince) < ARBITER.batchMaxS;
}

function takeLane(world: World, d: Door, side: number): void {
  if (d.vehDir !== side) {
    d.vehDir = side;
    d.batch = 0;
    d.batchSince = world.time;
  }
  d.batch++;
}

/** Why a unit with request `r` may not go onto deck `b` from bank `side` now, the queue's order apart; null = nothing stands in its way. */
function refusal(world: World, d: Door, b: Deck, side: number, r: Req): Refusal | null {
  const kind = kindOf(d.deck, b);
  const k = bankOf(d, side);
  if (!r.press && farBlocked(world, d, b, side)) return 'far';
  if (r.veh && oneLane(kind) && !laneFree(world, d, side, rowNow(world, r))) return 'direction';
  if (r.storm) {
    if (world.time < k.nextAt) return 'flow';
    if (stormLoad(world, d, b, side) >= ARBITER.cap.storm) return 'cap';
  }
  if (ARBITER_AB.party && r.mission >= 0 && r.sub === ARBITER.partyOrder.vehicle && clock(world, world.time - r.since) < ARBITER.partyPhaseMaxS && menComing(world, d, b, side, r.mission)) return 'phase';
  return null;
}

/** Are men on foot of mission `mission` still short of the deck on this bank and bound for it (with a pass or waiting for one), within partyPhaseM of its near end? */
function menComing(world: World, d: Door, b: Deck, side: number, mission: number): boolean {
  const k = bankOf(d, side);
  const e = endOf(b, side);
  for (const [id, m] of k.bound) {
    if (m !== mission) continue;
    const o = world.units.get(id);
    if (!o || o.hp <= 0 || isVeh(o) || along(b, o.pos) * side <= b.length / 2 - 1) continue;
    if (k.queue.has(id) || (o.path.length > o.pathIdx && dist(o.pos, e) <= ARBITER.partyPhaseM)) return true;
  }
  return false;
}

/** Is a unit of the rows ARBITER.clearFor (and of a higher row than `r`) with a pass still coming up behind `u` on this bank? */
function firstRowBehind(world: World, k: Bank, b: Deck, side: number, u: Unit, r: Req): boolean {
  if (r.row <= ARBITER.clearFor) return false;
  const own = along(b, u.pos) * side;
  for (const [id, p] of k.transit) {
    if (p.row > ARBITER.clearFor) continue;
    const o = world.units.get(id);
    if (o && o.hp > 0 && along(b, o.pos) * side > own && o.path.length > o.pathIdx) return true;
  }
  return false;
}

/** Does request `a` go before `b` (row, then the party's order)? */
const before = (world: World, a: Req, b: Req): boolean => rowNow(world, a) < rowNow(world, b) || (rowNow(world, a) === rowNow(world, b) && a.sub < b.sub);

/** Book the pass of `u`: it is on its way; `clocked`: the next storm release no sooner than its clock allows (not for a unit found at the mouth already). */
function book(world: World, d: Door, b: Deck, side: number, u: Unit, r: Req, clocked = true): void {
  const k = bankOf(d, side);
  passed.set(u, { deck: d.deck, side });
  k.transit.set(u.id, { at: world.time, veh: r.veh, row: r.row });
  const kind = kindOf(d.deck, b);
  if (r.veh && oneLane(kind)) takeLane(world, d, side);
  // A deck passes squads faster at the movement scale; a pontoon a share of that (crossingTable.ts).
  if (r.storm && clocked) k.nextAt = world.time + ARBITER.cap.stormReleaseS / (moveScale(world) * deckShareOf(kind));
}

/**
 * Let unit `u` through. From a hold (`goal` set) it walks a direct leg over deck `b` to legPastM beyond its far end, then
 * re-plans to its goal (movement.ts continues a partial route at once): the long route from a slot off the road wandered
 * (march files, road keeping) and stretched the pipeline to the deck.
 */
function letThrough(world: World, d: Door, u: Unit, side: number, r: Req, goal: V2 | null, b: Deck): void {
  book(world, d, b, side, u, r);
  if (!goal) return;
  const far = endOf(b, -side);
  const past = { x: far.x - Math.cos(b.angle) * side * ARBITER.stage.legPastM, z: far.z - Math.sin(b.angle) * side * ARBITER.stage.legPastM };
  const res = world.navFor(u).findPath(u.pos, past, ARBITER.stage.legSearchCells);
  const ok = res.ok && !res.partial;
  u.dest = { ...goal };
  // On the deck in its lane (deckLane.ts), as a planned route is: the released of a hold area all came by the same line.
  u.path = ok ? (ARBITER_AB.legLanes ? deckRoute(world, u, res.points, goal) : res.points) : [];
  u.pathIdx = 0;
  u.pathPartial = true;
  u.pathFailed = false;
  if (ok) legs.set(u, { ...goal });
}

/** The queue of bank `side`, the one to go first at the head: row, the party's order, then the nearest the deck's end. */
function ordered(world: World, d: Door, b: Deck, side: number): { u: Unit; r: Req }[] {
  const e = endOf(b, side);
  const out: { u: Unit; r: Req; d: number }[] = [];
  for (const [id, r] of bankOf(d, side).queue) {
    const u = world.units.get(id)!;
    out.push({ u, r, d: dist(u.pos, e) });
  }
  return out.sort((p, q) => rowNow(world, p.r) - rowNow(world, q.r) || p.r.sub - q.r.sub || p.d - q.d || p.u.id - q.u.id);
}

/** Release the first waiting unit that nothing holds (at most one per bank per tick). */
function release(world: World, d: Door, b: Deck, side: number): void {
  const k = bankOf(d, side);
  if (k.checked === world.tick) return;
  k.checked = world.tick;
  prune(world, d, b);
  if (k.queue.size === 0) return;
  if (!world.nav(false, 35).walkableXZ(b.x, b.z)) {
    dissolve(world, k);
    return;
  }
  for (const o of ordered(world, d, b, side)) {
    const u = o.u;
    // What it is NOW, not when it was staged: a squad got onto its trucks, a gun was limbered or unhitched meanwhile (its lane, its place in a party).
    let r = o.r;
    if (r.veh !== isVeh(u)) {
      const now = reqOf(world, u);
      r = { ...r, veh: now.veh, sub: now.sub };
      k.queue.set(u.id, r);
    }
    const why = refusal(world, d, b, side, r);
    // The far mouth, the storm's clock and cap hold everyone behind too; the lane and the party's phase only their own class.
    if (why === 'far' || ((why === 'flow' || why === 'cap') && r.storm)) return;
    if (why || firstRowBehind(world, k, b, side, u, r)) continue;
    const h = holds.get(u)!;
    holds.delete(u);
    k.queue.delete(u.id);
    letThrough(world, d, u, side, r, h.goal, b);
    moveUp(world, k, h.slot);
    return;
  }
}

/** The deck is down (bridgeCut): every waiting unit re-plans to its goal at once (another crossing). */
function dissolve(world: World, k: Bank): void {
  for (const id of k.queue.keys()) {
    const u = world.units.get(id)!;
    const h = holds.get(u)!;
    holds.delete(u);
    u.dest = { ...h.goal };
    u.path = [];
    u.pathIdx = 0;
    u.pathPartial = true;
    u.pathFailed = false;
  }
  k.queue.clear();
}

/** The freed slot `slot` goes to a unit standing without one, else to the one on the farthest slot behind it: the queue closes up toward the deck. */
function moveUp(world: World, k: Bank, slot: number): void {
  if (slot < 0 || !k.slots) return;
  let pick: Unit | null = null;
  let pickSlot = slot;
  for (const id of k.queue.keys()) {
    const o = world.units.get(id)!;
    const h = holds.get(o)!;
    if (atMouth.has(o)) continue;
    if (h.slot < 0) {
      pick = o;
      break;
    }
    if (h.slot > pickSlot) {
      pick = o;
      pickSlot = h.slot;
    }
  }
  if (!pick || !world.navFor(pick).walkableXZ(k.slots[slot].x, k.slots[slot].z)) return;
  holds.set(pick, { ...holds.get(pick)!, slot, at: { ...k.slots[slot] } });
  walkToSlot(world, pick, k.slots[slot]);
}
/** Units held where they stood at the mouth (never walked back to a slot). */
const atMouth = new WeakSet<Unit>();

/** Units of the bank standing without a slot within overflowR of `p`. */
function overflowNear(world: World, k: Bank, p: V2): number {
  let n = 0;
  for (const id of k.queue.keys()) {
    const o = world.units.get(id)!;
    if (holds.get(o)!.slot < 0 && dist(o.pos, p) <= ARBITER.stage.overflowR) n++;
  }
  return n;
}

/** Free ground for a unit without a slot (gateRoom.ts): off the road, clear of houses, a dry way there. */
function roomFor(world: World, k: Bank, u: Unit, e: V2): V2 | null {
  const nav = world.navFor(u);
  const taken = [...k.slots!];
  for (const id of k.queue.keys()) taken.push(holds.get(world.units.get(id)!)!.at);
  const open = (p: V2): boolean =>
    world.terrain.inBounds(p.x, p.z) && nav.walkableXZ(p.x, p.z) && world.terrain.groundAt(p.x, p.z) !== Ground.Road && clearOfHouses(world, p) && dryLine(world, u.pos, p);
  return waitPlace(u.pos, e, taken, ARBITER.stage.slotM, open);
}

/**
 * Walk `u` to the free slot nearest to it, else to free ground (roomFor), or let it stand where it is when there is none
 * (`here`: it is at the mouth already and is not pulled back). False (not staged, it goes on) where `overflowN` stand so already.
 */
function stage(world: World, d: Door, u: Unit, b: Deck, side: number, goal: V2, r: Req, why: Refusal, here: boolean): boolean {
  const k = bankOf(d, side);
  k.slots ??= slotsOf(world, b, side);
  let best = -1;
  if (!here) {
    const nav = world.navFor(u);
    const used = new Set<number>();
    for (const id of k.queue.keys()) used.add(holds.get(world.units.get(id)!)?.slot ?? -1);
    for (let i = 0; i < k.slots.length; i++) {
      if (used.has(i) || !nav.walkableXZ(k.slots[i].x, k.slots[i].z)) continue;
      if (best < 0 || dist(u.pos, k.slots[i]) < dist(u.pos, k.slots[best])) best = i;
    }
  }
  const spot = here ? null : best >= 0 ? k.slots[best] : roomFor(world, k, u, endOf(b, side));
  if (!here && !spot && overflowNear(world, k, u.pos) >= ARBITER.stage.overflowN) return false;
  holds.set(u, { deck: d.deck, side, slot: best, at: { ...(spot ?? u.pos) }, goal: { ...goal }, why, weighedAt: world.time });
  if (here) atMouth.add(u);
  else atMouth.delete(u);
  k.queue.set(u.id, r);
  walkToSlot(world, u, spot);
  return true;
}

/** Route `u` to `slot`; when it cannot get there (or has none) it stands where it is, and that becomes its spot (no re-planning every step). */
function walkToSlot(world: World, u: Unit, slot: V2 | null): void {
  const res = slot ? world.navFor(u).findPath(u.pos, slot, ARBITER.stage.slotWalkCells) : null;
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

/** `u` leaves its hold without a pass (a new order, a truck taken over by its convoy job). */
function dropHold(world: World, u: Unit, h: Hold): void {
  holds.delete(u);
  atMouth.delete(u);
  const d = doorAt(world, u.owner, h.deck);
  if (d) bankOf(d, h.side).queue.delete(u.id);
}

/**
 * Every movement step of `u` (movement.ts, before the route is walked): THE question "may this unit go onto this deck
 * now". A unit held asks its bank to release whoever is first; a unit on a route over a deck asks within reach of it and
 * is let through or sent to the hold area. `goal`: the unit's order destination; `rechoose`: weighs the other decks once
 * before it is staged (true when the unit switched deck and re-planned).
 */
export function arbiterTick(world: World, u: Unit, goal: V2 | undefined, rechoose: () => boolean): void {
  if (!ARBITER_AB.on) return;
  const h = holds.get(u);
  if (h) {
    const d = doorOf(world, u.owner, h.deck);
    const k = bankOf(d, h.side);
    const b = deckAt(world, h.deck);
    // Dropped from the queue while it could not step (carried by a tank, a train), the deck gone, or now a loaded truck (crossingTraffic's): the hold lapses.
    if (!b || !k.queue.has(u.id) || !subject(u)) {
      dropHold(world, u, h);
      return;
    }
    u.status = WAIT_STATUS;
    const r0 = k.queue.get(u.id)!;
    const atMouthWas = atMouth.has(u);
    // Keep it at its spot whatever re-routed it meanwhile.
    if (!u.dest || dist(u.dest, h.at) > ARBITER.stage.holdDriftM) walkToSlot(world, u, h.at);
    // 5.2: held for GOAL.waitS.gate without being served, its goal is reported blocked and it goes on by itself. A unit that breaks never waits.
    if (u.routing || (goalBlocked(u) && u.goal?.reason === 'gate')) {
      const r = k.queue.get(u.id)!;
      dropHold(world, u, h);
      letThrough(world, d, u, h.side, r, h.goal, b);
      return;
    }
    release(world, d, b, h.side);
    // Still held, under the storm's count: every stage.reweighS it weighs the other decks again (the 5.1 queue re-choice,
    // corridor.rechooseBridge, for a unit in the hold area: one deck's queue does not stand while the next deck is free).
    if (ARBITER_AB.reweigh && holds.get(u) === h && (h.why === 'cap' || h.why === 'flow') && clock(world, world.time - h.weighedAt) >= ARBITER.stage.reweighS) {
      h.weighedAt = world.time;
      dropHold(world, u, h);
      // Standing at its slot it has no route: the choice is made for the way over its own deck to its goal.
      const path = u.path;
      const idx = u.pathIdx;
      u.path = [endOf(b, h.side), endOf(b, -h.side), h.goal];
      u.pathIdx = 0;
      if (!rechoose()) {
        u.path = path;
        u.pathIdx = idx;
        holds.set(u, h);
        k.queue.set(u.id, r0);
        if (h.why && atMouthWas) atMouth.add(u);
      }
    }
    return;
  }
  if ((world.tick + u.id) % ARBITER.checkTicks !== 0 || !goal) return;
  const ref = routeDecks.get(u);
  const b = ref ? deckAt(world, ref.deck) : undefined;
  if (!ref || !b || !subject(u) || u.path.length <= u.pathIdx) return;
  if (sideOf(b, u.pos) !== ref.side) {
    // Over it: the next crossing on the same route, if any.
    if (FORD_DECKS_AB.on) noteRoute(world, u);
    return;
  }
  if (comesBack(b, ref.side, goal)) return;
  if (dist(u.pos, endOf(b, ref.side)) > ARBITER.reachM) return;
  const d = doorOf(world, u.owner, ref.deck);
  const k = bankOf(d, ref.side);
  const here = dist(u.pos, b) <= b.length / 2 + ARBITER.stage.nearM;
  const p = passed.get(u);
  if (p && p.deck === ref.deck && p.side === ref.side) {
    // Its pass stands, but for a far mouth that closed since: still short of the deck's mouth, it gives the pass back and waits off the road.
    if (here || u.routing || presses(u) || !k.transit.has(u.id) || (ARBITER_AB.storm && storming(world, u)) || !farBlocked(world, d, b, ref.side)) return;
    k.transit.delete(u.id);
    passed.delete(u);
  }
  prune(world, d, b);
  const r = reqOf(world, u);
  let why = refusal(world, d, b, ref.side, r);
  // The queue's order: nobody of its class goes round one waiting in the same or a higher row, nor onto the road in front of a first row coming up.
  if (!why) for (const q of k.queue.values()) if (q.veh === r.veh && !before(world, r, q)) { why = 'order'; break; }
  if (!why && firstRowBehind(world, k, b, ref.side, u, r)) why = 'order';
  // Nothing in its way; a unit that breaks; one already at the deck's mouth with only the count against it (not pulled back).
  if (!why || u.routing || (here && why !== 'far' && why !== 'direction')) {
    book(world, d, b, ref.side, u, r, !here);
    return;
  }
  if (!here && tried.get(u) !== ref.deck) {
    tried.set(u, ref.deck);
    if (rechoose()) return;
  }
  if (stage(world, d, u, b, ref.side, goal, r, why, here)) u.status = WAIT_STATUS;
  else book(world, d, b, ref.side, u, r);
}

/**
 * moveTo while held: the same order (goal within goalMoveM) keeps the unit at its spot (true; its slot route is restored
 * if something stopped it), or on its release leg over the deck; a new order lets it go (false) and it asks again.
 */
export function arbiterHeld(world: World, u: Unit, dest: V2): boolean {
  const leg = legs.get(u);
  if (leg) {
    // Released: the direct leg over the deck is walked out unless the order changed.
    if (dist(dest, leg) <= ARBITER.stage.goalMoveM && u.path.length > u.pathIdx) return true;
    legs.delete(u);
  }
  const h = holds.get(u);
  if (!h) return false;
  // Its own walk to its spot planned again (movement's watchdog after a long stand): not a new order. The 5.1 gate took it
  // for one and let the unit go: moved up to a freed slot after 20 s at its first, it left the queue.
  if (dist(dest, h.at) <= ARBITER.stage.holdDriftM) {
    if (u.path.length <= u.pathIdx && dist(u.pos, h.at) > ARBITER.stage.holdDriftM) walkToSlot(world, u, h.at);
    return true;
  }
  if (dist(dest, h.goal) > ARBITER.stage.goalMoveM) {
    dropHold(world, u, h);
    return false;
  }
  if (u.path.length <= u.pathIdx && dist(u.pos, h.at) > ARBITER.stage.holdDriftM) walkToSlot(world, u, h.at);
  return true;
}

/**
 * Is `u` at a door: waiting at it, or let through and not yet over the deck? (tow.ts: a gun neither limbers nor
 * unhitches there: held in the hold area it has no route, and would unhitch only to hitch again when it is released.)
 * `near`: a pass counts only from the hold area on (a pass is given on a free deck from far off: a gun still by hand
 * back there hitches first).
 */
export function atDoor(world: World, u: Unit, near = false): boolean {
  if (holds.has(u)) return true;
  const p = passed.get(u);
  const d = p ? doorAt(world, u.owner, p.deck) : undefined;
  const pass = p && d ? bankOf(d, p.side).transit.get(u.id) : undefined;
  const b = p ? world.terrain.bridges[p.deck] : undefined;
  if (!p || !pass || !b) return false;
  // (The door forgets a pass only when somebody looks at it: over the deck, or long gone elsewhere, the pass is spent.)
  if (along(b, u.pos) * p.side <= -b.length / 2) return false;
  if (near && dist(u.pos, endOf(b, p.side)) > ARBITER.stage.nearM + 20) return false;
  return !(clock(world, world.time - pass.at) > ARBITER.transitMaxS && dist(u.pos, b) > b.length / 2 + ARBITER.reachM);
}

/** Tests only: does the door count `u` as a vehicle, in its queue (`queued`) and on its pass (`pass`)? null: not there. */
export function doorVehicle(world: World, u: Unit): { queued: boolean | null; pass: boolean | null } {
  const h = holds.get(u);
  const p = passed.get(u);
  const hd = h ? doorAt(world, u.owner, h.deck) : undefined;
  const pd = p ? doorAt(world, u.owner, p.deck) : undefined;
  return { queued: (h && hd ? bankOf(hd, h.side).queue.get(u.id)?.veh : undefined) ?? null, pass: (p && pd ? bankOf(pd, p.side).transit.get(u.id)?.veh : undefined) ?? null };
}

/** Is the unit waiting at a crossing (staged or standing at the mouth; goalState's wait cause `gate`, probes, tests)? */
export const atCrossing = (u: Unit): boolean => holds.has(u);

/** Door state of a unit (probes, tests): held (slot index, its goal, why), the deck its route crosses, the deck it was let through at. */
export function arbiterInfo(u: Unit): { held: boolean; slot: number; goal: V2 | null; why: Refusal | null; route: number; passed: number; leg: boolean } {
  const h = holds.get(u);
  return { held: !!h, slot: h?.slot ?? -2, goal: h?.goal ?? null, why: h?.why ?? null, route: routeDecks.get(u)?.deck ?? -1, passed: passed.get(u)?.deck ?? -1, leg: legs.has(u) };
}

/**
 * The column's question (column.columnMul): must `u`, short of the water, stop there? For an oncoming unit still in its
 * lane (deckTraffic.yieldsAtDeck), or because the far mouth of the deck its route crosses is blocked. `bridges`: the
 * bridges near it (column.bridgesNear).
 */
export function mouthStop(world: World, u: Unit, bridges: readonly AnyDeck[]): boolean {
  if (yieldsAtDeck(world, u, bridges)) return true;
  if (!ARBITER_AB.on || !ARBITER_AB.farBlock || u.routing || presses(u) || timedAt(world, u)) return false;
  const ref = routeDecks.get(u);
  if (!ref) return false;
  const b = deckAt(world, ref.deck);
  if (!b) return false;
  const a = alongOf(b, u.pos.x, u.pos.z) * ref.side;
  const short = a - spanOf(b);
  if (short <= 0 || short > DECK_TRAFFIC.yieldM || u.path.length <= u.pathIdx) return false;
  return farBlocked(world, doorOf(world, u.owner, ref.deck), b, ref.side);
}

/** Units of `owner` waiting at the door of deck `deck` on bank `side` (corridor.ts: the queue counts toward a deck's load). */
export function queuedAt(world: World, owner: number, deck: number, side: number): number {
  if (!ARBITER_AB.on) return 0;
  const d = doorAt(world, owner, deck);
  return d ? bankOf(d, side).queue.size : 0;
}

/** Is `u`'s crossing timed by a release clock (a storm: corridor.ts weighs its decks by time)? */
export const timedAt = (world: World, u: Unit): boolean => ARBITER_AB.on && ARBITER_AB.storm && storming(world, u);

// ---- supply trucks (crossingTraffic.ts keeps their holding area, need and dispatch; the pass is the door's) ----

/** May a truck's pass be issued at this door now (the far mouth, the lane's direction, nobody of a higher row waiting)? */
export function truckClear(world: World, u: Unit, deck: number, side: number): boolean {
  if (!ARBITER_AB.on) return true;
  const b = deckAt(world, deck);
  if (!b) return true;
  const d = doorOf(world, u.owner, deck);
  prune(world, d, b);
  if (farBlocked(world, d, b, side)) return false;
  const kind = kindOf(deck, b);
  const row = ARBITER.priority[rowOf(u)];
  if (oneLane(kind) && !laneFree(world, d, side, row)) return false;
  for (const q of bankOf(d, side).queue.values()) if (q.veh && rowNow(world, q) <= row) return false;
  return true;
}

/** A truck's pass was issued: it is on the way over. */
export function truckPass(world: World, u: Unit, deck: number, side: number): void {
  if (!ARBITER_AB.on) return;
  const b = deckAt(world, deck);
  if (!b) return;
  const d = doorOf(world, u.owner, deck);
  const k = bankOf(d, side);
  k.trucks.delete(u.id);
  k.transit.set(u.id, { at: world.time, veh: true, row: ARBITER.priority.supply });
  if (oneLane(kindOf(deck, b))) takeLane(world, d, side);
}

/** A truck took (`on`) or left a place in the holding area of this bank. */
export function truckWaits(world: World, u: Unit, deck: number, side: number, on: boolean): void {
  if (!ARBITER_AB.on) return;
  const k = bankOf(doorOf(world, u.owner, deck), side);
  if (on) {
    k.trucks.add(u.id);
    u.status = WAIT_STATUS;
  } else k.trucks.delete(u.id);
}

// ---- status up: the UI and planners ----

/** One crossing of one side, both banks ([bank -1, bank +1] along the deck's axis). Read only. */
export interface CrossingStatus {
  readonly owner: number;
  /** Deck id: a bridge's index in terrain.bridges, a ford's deck from FORD_DECKS.idBase on. */
  readonly deck: number;
  readonly kind: DeckKind;
  readonly x: number;
  readonly z: number;
  readonly lanes: number;
  /** Units waiting at each bank (the hold area and the mouth; trucks in their roadside file included). */
  readonly waiting: readonly [number, number];
  /** Of those, per row of ARBITER.priority (player, retreat, party, supply, other). */
  readonly waitingByRow: readonly [readonly number[], readonly number[]];
  /** Units with a pass from each bank, not yet over. */
  readonly passing: readonly [number, number];
  /** The far mouth seen from each bank is blocked. */
  readonly farBlocked: readonly [boolean, boolean];
  /** One lane: the bank whose vehicles have the deck (-1 / +1; 0 = free or two lanes). */
  readonly vehDir: number;
}

/** Every crossing with traffic at its door (of `owner`, or of all sides), by deck id then owner. Read only: nothing is pruned or looked at. */
export function crossingStatus(world: World, owner = -1): CrossingStatus[] {
  const out: CrossingStatus[] = [];
  const rows = Object.keys(ARBITER.priority).length;
  for (const d of doorsOf.get(world)?.values() ?? []) {
    if (owner >= 0 && d.owner !== owner) continue;
    const b = deckAt(world, d.deck);
    if (!b) continue;
    const live = (ids: Iterable<number>): number => {
      let n = 0;
      for (const id of ids) if ((world.units.get(id)?.hp ?? 0) > 0) n++;
      return n;
    };
    const byRow = (k: Bank): number[] => {
      const v = Array.from({ length: rows }, () => 0);
      for (const [id, r] of k.queue) if ((world.units.get(id)?.hp ?? 0) > 0) v[r.row]++;
      v[ARBITER.priority.supply] += live(k.trucks);
      return v;
    };
    // Passes of units that are over already are not counted (they are dropped at the door's next ask).
    const onWay = (side: number): number => {
      let n = 0;
      for (const id of bankOf(d, side).transit.keys()) {
        const u = world.units.get(id);
        if (u && u.hp > 0 && along(b, u.pos) * side > -b.length / 2) n++;
      }
      return n;
    };
    const kind = kindOf(d.deck, b);
    const w = d.banks.map(byRow) as [number[], number[]];
    const row: CrossingStatus = {
      owner: d.owner, deck: d.deck, kind, x: b.x, z: b.z, lanes: ARBITER.lanes[kind],
      waiting: [w[0].reduce((s, n) => s + n, 0), w[1].reduce((s, n) => s + n, 0)], waitingByRow: w,
      passing: [onWay(-1), onWay(1)],
      farBlocked: [d.banks[0].far.blocked, d.banks[1].far.blocked], vehDir: oneLane(kind) ? d.vehDir : 0,
    };
    if (row.waiting[0] + row.waiting[1] + row.passing[0] + row.passing[1] > 0 || row.farBlocked[0] || row.farBlocked[1]) out.push(row);
  }
  return out.sort((p, q) => p.deck - q.deck || p.owner - q.owner);
}

/** Units of `owner` waiting at deck `deck`, both banks (0 when none ever asked). */
export function queueLength(world: World, owner: number, deck: number): number {
  const d = doorAt(world, owner, deck);
  return d ? d.banks[0].queue.size + d.banks[0].trucks.size + d.banks[1].queue.size + d.banks[1].trucks.size : 0;
}

/**
 * What one deck of a kind passes per minute at scale 1, per class, from the one crossing table (crossingTable.ts): the
 * numbers supplyLines.capacityOf and the route contract price a crossing with. A ford passes men only (riverProfile.wadesFords).
 */
export function capacityOf(kind: DeckKind): { readonly squadsPerMin: number; readonly trucksPerMin: number; readonly lanes: number } {
  const share = deckShareOf(kind);
  return { squadsPerMin: (60 / CROSSING.squad.releaseS) * share, trucksPerMin: kind === 'ford' ? 0 : truckFlowPerMin() * share, lanes: ARBITER.lanes[kind] };
}
