import { sameGroup } from './groups/contracts';
import { mouthStop } from './crossingArbiter';
import { COLUMN, FORMATION, formationOf } from './formationTable';
import { moveScale } from './moveScale';
import { Ground, type Bridge } from './terrain';
import type { Unit } from './types';
import { angleDiff, clamp } from './vec';
import type { World } from './world';

const scratch: Unit[] = [];
/** Largest column interval of any formation kind (query reach). */
const MAX_COLUMN_GAP = Math.max(...Object.values(FORMATION).map((r) => r.columnGapM));

/** Bridges by coarse cell (perf): every bridge whose crossing reach overlaps the cell. */
interface BridgeGrid { readonly n: number; readonly rev: number; readonly cells: Map<number, readonly Bridge[]> }
const BRIDGE_CELL_M = 256;
const bridgeGrids = new WeakMap<readonly Bridge[], BridgeGrid>();
const NO_BRIDGES: readonly Bridge[] = [];
const cellKey = (i: number, j: number): number => i * 65536 + j;

/** The grid of the terrain's bridges (rebuilt when an engineer pontoon was added or taken away: Terrain.bridgesRev). */
function bridgeGrid(t: { readonly bridges: readonly Bridge[]; readonly bridgesRev: number }): BridgeGrid {
  const bs = t.bridges;
  const g = bridgeGrids.get(bs);
  if (g && g.n === bs.length && g.rev === t.bridgesRev) return g;
  const cells = new Map<number, Bridge[]>();
  for (const b of bs) {
    if (b.gone) continue;
    const r = Math.max(COLUMN.crossingM, COLUMN.exitM, COLUMN.mergeM) + b.length / 2;
    for (let i = Math.floor((b.x - r) / BRIDGE_CELL_M); i <= Math.floor((b.x + r) / BRIDGE_CELL_M); i++) {
      for (let j = Math.floor((b.z - r) / BRIDGE_CELL_M); j <= Math.floor((b.z + r) / BRIDGE_CELL_M); j++) {
        const k = cellKey(i, j);
        const arr = cells.get(k);
        if (arr) arr.push(b);
        else cells.set(k, [b]);
      }
    }
  }
  const out: BridgeGrid = { n: bs.length, rev: t.bridgesRev, cells };
  bridgeGrids.set(bs, out);
  return out;
}

/** Bridges whose crossing reach covers the coarse cell of (x, z). */
export const bridgesNear = (world: World, x: number, z: number): readonly Bridge[] =>
  bridgeGrid(world.terrain).cells.get(cellKey(Math.floor(x / BRIDGE_CELL_M), Math.floor(z / BRIDGE_CELL_M))) ?? NO_BRIDGES;

/**
 * Crossing state of a unit: 2 = merging onto or on the deck (within COLUMN.mergeM + half the deck of a
 * bridge centre, not yet past the deck's far end along its heading) or on a ford, 1 = on a bridge
 * approach (within COLUMN.crossingM + half the deck) or just off the deck (COLUMN.exitM), 0 = elsewhere.
 * Only the bridges of the unit's coarse cell are tested.
 */
export function crossingState(world: World, u: Unit): number {
  return crossingOf(world, u).state;
}

interface Crossing { readonly state: number; readonly deck: Bridge | null }
const NO_CROSSING: Crossing = { state: 0, deck: null };
const ON_FORD: Crossing = { state: 2, deck: null };

/** crossingState with the deck it refers to (null on a ford or elsewhere). */
function crossingOf(world: World, u: Unit): Crossing {
  const t = world.terrain;
  if (t.groundAt(u.pos.x, u.pos.z) === Ford) return ON_FORD;
  const near = bridgesNear(world, u.pos.x, u.pos.z);
  if (near.length === 0) return NO_CROSSING;
  const hx = Math.cos(u.heading);
  const hz = Math.sin(u.heading);
  let res = NO_CROSSING;
  for (const b of near) {
    const dx = u.pos.x - b.x;
    const dz = u.pos.z - b.z;
    const d2 = dx * dx + dz * dz;
    const half = b.length / 2;
    const past = dx * hx + dz * hz > half;
    if (!past && d2 <= (COLUMN.mergeM + half) ** 2) return { state: 2, deck: b };
    // 5.1 round 5 (item 4): leaving the deck the column opens up again after exitM (it stayed closed up
    // for crossingM past the bridge: tanks bumper to bumper on the road beyond it).
    if (d2 <= ((past ? COLUMN.exitM : COLUMN.crossingM) + half) ** 2) res = { state: 1, deck: b };
  }
  return res;
}
const Ford = Ground.Ford;

/**
 * The unit stands in the way of a crossing: in a ford, on a deck or at its mouth. By its place alone, never by its heading
 * (crossingState asks where it faces: a unit that turned on the approach was "crossing" and not in turn, and changed its mind
 * with every turn).
 */
export function onCrossing(world: World, u: Unit): boolean {
  if (world.terrain.groundAt(u.pos.x, u.pos.z) === Ford) return true;
  return bridgesNear(world, u.pos.x, u.pos.z).some((b) => {
    const dx = u.pos.x - b.x;
    const dz = u.pos.z - b.z;
    const c = Math.cos(b.angle);
    const s = Math.sin(b.angle);
    return Math.abs(dx * c + dz * s) <= b.length / 2 + COLUMN.mouthM && Math.abs(dz * c - dx * s) <= COLUMN.mouthM;
  });
}

/**
 * 5.1 closing round (.probe/5.1/close): a squad riding its trucks (motorized infantry, a lift ticket) is a vehicle in
 * the column rule (it crawled behind every walking squad on its road). Off = foot by its unit kind as before.
 */
export const MOUNTED_COLUMN_AB = { on: true };
const columnVeh = (u: Unit): boolean => u.def.kind === 'vehicle' || (MOUNTED_COLUMN_AB.on && u.mounted);

/**
 * 5.1 closing round (.probe/5.1/close, seed 3 duel): half the column holds of a capital-bound army on open ground
 * were behind squads of ANOTHER front whose stream crossed or merged into its own, so whole fronts queued on each
 * other 1.5-2.5 km out. On open ground (crossing state 0) a foot squad keeps the column interval only behind the
 * squads of its own battle group; separation (movement.separate, SEPARATION.marchFootM) still keeps the others apart.
 */
export const FRONT_COLUMN_AB = { on: true };
const otherGroupOpen = (c: ColumnCtx, u: Unit, o: Unit): boolean => FRONT_COLUMN_AB.on && c.open && !sameGroup(o, u);

/** True while `o` is walking a route (moving, or held up for a moment: still part of the column). */
export const onRoute = (o: Unit): boolean => o.path.length > 0 && o.pathIdx < o.path.length;

/**
 * 5.1 movement-speed scale: a follower may walk only so far on a stale answer. Four ticks were 0.6 m at scale 1; at
 * 3 they are 1.7 m, past the stop distance (squads 5.5 m apart on a deck, tests/bridgeLanes51). Off = every
 * COLUMN.checkTicks at any scale.
 */
export const COLUMN_TICKS_AB = { scaled: true };
const checkEvery = (world: World): number => (COLUMN_TICKS_AB.scaled ? Math.max(1, Math.round(COLUMN.checkTicks / moveScale(world))) : COLUMN.checkTicks);

/**
 * 5.1 column following: speed share (0…1) of a moving unit behind a friendly unit that is ahead of it
 * (inside a cone of COLUMN.coneRad round its heading), heading the same way (COLUMN.headingRad) and on
 * a route of its own; vehicles follow vehicles and foot follows foot (a tank does not crawl behind a
 * squad on the same road). Full speed at the column interval (the larger of the two units' columnGapM),
 * stopped at COLUMN.stopShare of it; closed up on a bridge approach / deck or a ford (COLUMN.crossing*)
 * so the crossing keeps its throughput (5.1 round 5: foot closes up only on the deck / ford, in two
 * staggered lanes, and waits on the approach at the march gap; vehicles single file as before). Before 5.1 the only interaction was separation, which never
 * pushes a mover backwards: units converging on a bridge or ford squeezed sideways into a blob at the
 * bank. Now they queue in column behind it, and a marching column on a road keeps its intervals.
 *
 * No deadlock between two or three units: "ahead within the cone, same heading" is never mutual
 * (that needs headings >= pi - 2 coneRad apart) and a 3-cycle needs two displacements >= 2pi/3 apart
 * (> 2 coneRad + headingRad). The merge rule (beside, within COLUMN.laneShare of the gap) only lets the
 * higher id yield, so it adds no 2-cycle, and a cycle of merge yields alone would need ids to fall all
 * the way round. Only a closed ring of many units all circling could hold itself; routes do not loop.
 * Round 5: rule asymmetries (crossing states, the deck lane stagger) could still make two units hold each
 * other; a mutual hold is now broken by id. A leader that stops for good drops its route (watchdog) and
 * frees the queue; one stopped for its own reasons stops holding the queue after COLUMN.leaderStaleS. Re-evaluated every
 * COLUMN.checkTicks per unit (one owner-filtered spatial query), cached in `u.columnMul` between checks.
 */
export function columnMul(world: World, u: Unit): number {
  if ((world.tick + u.id) % checkEvery(world) !== 0) return u.columnMul ?? 1;
  const veh = columnVeh(u);
  let ctx: ColumnCtx | null = null; // (made for the first who can hold it: mostly there is nobody)
  const reach = MAX_COLUMN_GAP * COLUMN.fullShare;
  const near = world.spatial.queryOwners(u.pos.x, u.pos.z, reach, 1 << u.owner, scratch);
  let mul = 1;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner || o.fixed || columnVeh(o) !== veh || !onRoute(o) || o.fireHalt) continue;
    ctx ??= contextOf(world, u);
    if (otherGroupOpen(ctx, u, o)) continue;
    // 5.1 round 5 (item 3): a leader that has a route but is not getting anywhere (digging, boxed in, blocked
    // by a wall) no longer holds the column behind it: separation lets followers pass it.
    if (!o.moving && world.time - o.movedAt > COLUMN.leaderStaleS) continue;
    const m = pairMul(u, ctx, o);
    if (m >= mul) continue;
    // Round 5: two units holding each other (different crossing states, or the deck's lane stagger, can
    // make it mutual; seed 7 at 480 s: two commanders held 32 squads behind them for minutes): the lower
    // id goes first.
    if (u.id < o.id && pairMul(o, contextOf(world, o), u) < 1) continue;
    mul = m;
  }
  // Short of a deck it asks the one arbiter (crossingArbiter.ts): an oncoming unit still in its lane (5.2 deckTraffic.ts), the far mouth blocked.
  if (mul > 0 && mouthStop(world, u, bridgesNear(world, u.pos.x, u.pos.z))) mul = 0;
  u.columnMul = mul;
  return mul;
}

/** Read-only (labs, probes): the unit that holds `u` hardest in column right now, or null (same rules as columnMul, no cache write). */
export function columnLeader(world: World, u: Unit): Unit | null {
  const ctx = contextOf(world, u);
  const near = world.spatial.queryOwners(u.pos.x, u.pos.z, MAX_COLUMN_GAP * COLUMN.fullShare, 1 << u.owner, []);
  let mul = 1;
  let lead: Unit | null = null;
  for (const o of near) {
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner || o.fixed || columnVeh(o) !== ctx.veh || !onRoute(o) || o.fireHalt || otherGroupOpen(ctx, u, o)) continue;
    if (!o.moving && world.time - o.movedAt > COLUMN.leaderStaleS) continue;
    const m = pairMul(u, ctx, o);
    if (m >= mul || (u.id < o.id && pairMul(o, contextOf(world, o), u) < 1)) continue;
    mul = m;
    lead = o;
  }
  return lead;
}

/**
 * 5.1 frozen-unit round (.probe/5.1/frozen): every frozen episode to 900 s (seeds 7 / 3 / 11) was a squad held in
 * the column queue at its army's home-exit bridge (75-150 foot units at one deck, ~11 squads a minute across). On
 * the approach and exit (crossing state 1) foot kept the 22 m march gap in one column (the deck's two files,
 * files.ts +-COLUMN.footLaneM, lie inside laneShare x that gap), and 17.6 m on the deck: a column's flow is its
 * speed / its interval, so the crossing passed one squad per ~5-8 s however long the queue. Now foot keeps the
 * deck's two staggered lanes on the approach / exit too and closes up there and on the deck to
 * QUEUE_CLOSEUP.footGapShare of its march gap, as a column does at a defile. Off = the round-5 rule.
 */
export const QUEUE_CLOSEUP_AB = { on: true };

export const QUEUE_CLOSEUP = {
  /**
   * Foot on a bridge approach, deck or exit: interval = this x its march gap (infantry 13.2 m, stopped at
   * COLUMN.crossingStopShare of it). Rig (.probe/5.1/frozen/rig51.ts: 24 squads, empty map, home-exit decks of
   * seeds 11 / 7): 271 / 237 s to cross before; lanes at 0.8: ~230 s; 0.7: 201 / 168 s; 0.65: 166 / 155 s;
   * 0.6: 148 / 138 s (no column rule at all: 98 s). Close-up without the approach lanes: 150 / 146 s, but in the
   * 900 s soaks it jammed more (seed 7: 9 frozen episodes vs 2 with the lanes; seed 11: 13 vs 7).
   */
  footGapShare: 0.6,
  /** Only a squad heading within this of the deck's axis (either way) closes up (rad): it is crossing, not walking along the bank. */
  alignRad: 0.8,
} as const;

/** `u` heads through deck `b` (along its axis within QUEUE_CLOSEUP.alignRad); a ford (no deck) counts as through. */
function throughDeck(u: Unit, b: Bridge | null): boolean {
  return !b || Math.abs(Math.cos(u.heading - b.angle)) >= Math.cos(QUEUE_CLOSEUP.alignRad);
}

/** The column parameters of mover `u` (its crossing state and class). */
interface ColumnCtx {
  readonly veh: boolean;
  readonly gapU: number;
  readonly gapShare: number;
  readonly stopShare: number;
  readonly fullShare: number;
  readonly laneShare: number;
  readonly lanes: boolean;
  /** Foot in its lanes on the approach or exit (crossing state 1): the wider stagger of COLUMN.approachStaggerM. */
  readonly approach: boolean;
  /** Foot merging onto or on the deck (crossing state 2): it keeps clear of the one ahead in its lane whatever way that heads. */
  readonly onDeck: boolean;
  readonly mergeOff: boolean;
  /** Foot on open ground (crossing state 0). */
  readonly open: boolean;
  readonly fx: number;
  readonly fz: number;
}

function contextOf(world: World, u: Unit): ColumnCtx {
  const veh = columnVeh(u);
  const cx = crossingOf(world, u);
  const crossing = cx.state;
  // 5.1 round 5: foot closes up only on the deck / ford (two lanes there); on the approach it keeps the march gap.
  // Frozen-unit round (QUEUE_CLOSEUP_AB): foot keeps the two lanes and closes up on the approach / exit too, when
  // it heads through the deck (traffic along the bank past a bridge keeps the round-5 rule).
  const queue = QUEUE_CLOSEUP_AB.on && !veh && throughDeck(u, cx.deck);
  const footLanes = !veh && (crossing === 2 || (queue && crossing === 1));
  const closeUp = veh ? crossing > 0 : footLanes;
  return {
    veh,
    gapU: formationOf(u).columnGapM,
    gapShare: closeUp ? (veh ? COLUMN.crossingGapShare : queue ? QUEUE_CLOSEUP.footGapShare : COLUMN.crossingFootGapShare) : 1,
    stopShare: closeUp ? COLUMN.crossingStopShare : crossing > 0 ? COLUMN.approachFootStopShare : COLUMN.stopShare,
    fullShare: crossing > 0 ? 1 : COLUMN.fullShare,
    laneShare: crossing === 2 ? COLUMN.crossingLaneShare : COLUMN.laneShare,
    lanes: footLanes,
    approach: footLanes && crossing === 1 && LANE_KEEP_AB.on,
    onDeck: footLanes && crossing === 2 && LANE_KEEP_AB.on,
    mergeOff: !veh && crossing === 0,
    open: !veh && crossing === 0,
    fx: Math.cos(u.heading),
    fz: Math.sin(u.heading),
  };
}

const TAN_CONE = Math.tan(COLUMN.coneRad);

/**
 * 6.0 stage E (the arbiter round), A/B: off = the lanes of 5.1 on a long deck (the one ahead in the lane is followed only
 * while it heads the same way within COLUMN.headingRad; the files on the approach stagger 6 m along as on the deck).
 */
export const LANE_KEEP_AB = { on: true };

/** `u` lies ahead of `o` along o's heading (o's own column test could hold o behind u). */
const seesAhead = (o: Unit, u: Unit): boolean => (u.pos.x - o.pos.x) * Math.cos(o.heading) + (u.pos.z - o.pos.z) * Math.sin(o.heading) > 0;

/** Speed share `o` leaves `u` (context `c`): 1 = not held. */
function pairMul(u: Unit, c: ColumnCtx, o: Unit): number {
  const dx = o.pos.x - u.pos.x;
  const dz = o.pos.z - u.pos.z;
  const along = dx * c.fx + dz * c.fz;
  if (along <= 0) return 1;
  const gap = Math.max(c.gapU, formationOf(o).columnGapM) * c.gapShare;
  // Full speed only past fullShare x the gap (off crossings): a follower settles between the gap and that.
  const full = gap * c.fullShare;
  if (along >= full) return 1;
  const lateral = Math.abs(dx * c.fz - dz * c.fx);
  if (c.lanes && lateral > COLUMN.footLaneSameM) {
    // The deck's other foot lane: a stagger along the way only.
    if (lateral > COLUMN.footLaneReachM || Math.abs(angleDiff(o.heading, u.heading)) > COLUMN.headingRad) return 1;
    // On the approach: never nearer than approachStaggerM in a straight line (the queue waits spread); on the deck: 6 m along.
    const stop = c.approach ? Math.sqrt(Math.max(COLUMN.footStaggerStopM ** 2, COLUMN.approachStaggerM ** 2 - lateral * lateral)) : COLUMN.footStaggerStopM;
    const full = stop + (c.approach ? COLUMN.approachStaggerEaseM : COLUMN.footStaggerFullM - COLUMN.footStaggerStopM);
    return along >= full ? 1 : clamp((along - stop) / (full - stop), 0, 1);
  }
  // Beside, outside the cone: only the higher id yields (merging), and foot only at a crossing (5.1
  // soak: in an open crowd converging on a town the merge yields stopped most of an assault line).
  // 5.1 fix: the lower id yields too when `o` does not have `u` ahead of it (u is behind o along o's own
  // heading): o would never yield, so nobody did and two tanks merged into each other (5.1 m on a deck).
  if (lateral > gap * c.laneShare || (lateral > along * TAN_CONE && ((o.id > u.id && seesAhead(o, u)) || c.mergeOff))) return 1;
  const turned = Math.abs(angleDiff(o.heading, u.heading));
  if (turned > COLUMN.headingRad) {
    // On a deck a squad held up ahead in the lane counts whatever way it has turned its head, short of an about-turn: keep
    // clear of it. One that walks on is leaving the lane (every such one counted: lab stretch-foot-120 247 -> 260 s).
    if (!c.onDeck || turned > COLUMN.deckHeadingRad || along >= COLUMN.deckTurnFullM || (o.moving && (o.columnMul ?? 1) >= COLUMN.deckTurnHeldMul)) return 1;
    return clamp((along - COLUMN.deckTurnStopM) / (COLUMN.deckTurnFullM - COLUMN.deckTurnStopM), 0, 1);
  }
  const stop = gap * c.stopShare;
  return clamp((along - stop) / (full - stop), 0, 1);
}
