import { hqLevel } from './orderPriority';
import { deckShare } from './crossingTable';
import { neckOf, shouldersWanted, depthAffordable } from './neck';
import { NECK } from './commandTable';
import { hostileMask } from './spatial';
import { DEFENCE, DEFENCE_AB, frontsHoldLevel, isCounterAxis, pressLevel, threatsOf } from './defenceTable';
import { cancelAxisTask, extendAxis, openAxisTask, partyHeldFor, reinforceAxis, rerouteAxis } from './drawnAxis';
import { BYPASS } from './bypassTable';
import { envelopHolds, envelopRecalled, openEnvelop, planEnvelop, stepEnvelop } from './envelop';
import { thinkPockets } from './pocketCommand';
import { DRAWN_AB } from './drawnOrders';
import { shifted } from './sectorContact';
import { countSector, reserveLent, SECTOR_AB, SECTORS } from './sectorTable';
import { atPost, gunFree, gunHadHolder, gunTaken, SUPPORT } from './supportPosts';
import { adoptGun, attackForce, sectorsOf, type AxisOp, type Sector } from './sectors';
import { strengthAt, unitValue } from './strength';
import { capacityOf, distToRoute, enemyFeedRoute, feedLossAt, feedRoute, type FeedRoute } from './supplyLines';
import { bold, BOLD, boldnessOf, holdingUnits, massFor, HQ_OPS, opsAllowed } from './hqOps';
import { pocketsOf } from './supplyField';
import { feedThreats, supplyGivesUp } from './supplyState';
import { heldFor, openTask, setHold, setTask, taskOver, type Task } from './tasks';
import { firstCrossing, type Crossing } from './terrainai';
import { fordStretchAt, RIVER, wadesFords } from './riverProfile';
import { MOTOR } from './movement';
import { rideSpeedShare, TOW, tows } from './tow';
import { axisRiverEntry, bestPontoonSite, openPontoon } from './pontoon';
import type { Faction, Front, Unit } from './types';
import { counterStrikes } from './frontref';
import { transfer } from './unitIntent';
import { soleEnemy } from './warFocus';
import { defendingHome, isRecalled } from './homeguard';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B, second round: THE HQ's ATTACKS ARE AXIS TASKS (docs/V6_DESIGN.md section 3.1).
 *
 * An AI HQ (and the player's auto-HQ) commits its attack force (sectors.attackForce: what the budget leaves after the
 * screens and the reserves) at one or two points, as attack axes on its task board (drawnAxis.openAxisTask,
 * `manual: false`): from behind a sector of its line to an enemy-held place near it, the place with the least known
 * enemy for its distance. The rest of the line holds. At most `AXES.max` at a time; an axis that is blocked for
 * `blockedCancelS` is recalled, and all are when the HQ goes over to the defence. The player's own axes are not
 * counted and not touched. Switch: SECTOR_AB.axes.
 *
 * Third round: OPERATIONS. An operation is ONE parent task (kind `operation`) with child axis tasks (`AxisOp` on the
 * sector board). `single` is the axis above; `pincer` is two arms that enter at the two weakest known sectors on the
 * flanks of a stretch of the enemy line and meet at a junction behind it (an enemy-held place, valued by whether it
 * lies on the road that feeds that stretch: supplyLines.ts). The arms assemble, wait for each other (Task.hold /
 * ready) and start together; states forming -> breaking -> closing -> closed -> reducing -> done. One arm stalled or
 * lost: the other goes on as a single axis; both: recalled. Every arm is checked against the crossing on its way
 * (its force is cut to what the crossing passes in `crossMaxS`) and needs a road that feeds its tail. The defender's
 * ladder holds, reduces or recalls the HQ's own axes by the level of the threat against it (defenceTable.ts).
 * Switches: SECTOR_AB.axes, SECTOR_AB.pincer. Table: AXES, PINCER.
 */
export const AXES = {
  /** Axes of one HQ at a time: one, and a second with at least `secondAtUnits` in the attack force. */
  max: 2,
  secondAtUnits: 24,
  /** No axis with fewer units than this; an axis takes this share of the attack force near its tail, at most maxUnits. */
  minUnits: 6,
  forceShare: 0.6,
  maxUnits: 30,
  /** The force is taken within this of the tail (m); the tail lies this far behind the sector's stand line. */
  pickWithinM: 900,
  tailBackM: 60,
  /** Objectives: enemy-held places within this of a sector (m); known enemy there costs this many metres per unit of value; the finish target's places count this x nearer. */
  targetMaxM: 1300,
  enemyCostM: 0.6,
  finishMul: 0.8,
  /** Two axes start at least this far apart (m). */
  apartM: 500,
  /** A new axis at the earliest this long after the last was opened or refused (s); a blocked one is recalled after this long blocked. */
  everyS: 30,
  blockedCancelS: 60,
  /** The plan-time contract: a class has a way when its route ends within this of the head (m). */
  wayEndM: 80,
  /** A live axis below this share of the force it set out with is made up from the attack force near its tail. */
  reinforceBelow: 0.6,
  /** The fronts hold (sectorAxis.frontMayAttack) this long after the HQ's last operation ended (s): no front lunges forward between two operations. */
  holdAfterS: 40,
  /** The HQ's own axis is an assault when its force is worth this many times the enemy known within 250 m of its head. */
  pressRatio: 1.3,
  /** The plan-time contract: the best `contractTop` candidates are ranked by their real route; a force whose march and crossing take longer than arriveMaxS is refused (s). */
  contractTop: 3,
  arriveMaxS: 480,
  /** A deck for the vehicles of an arm: the table's time to float one (s, for the plan), how often the waiting vehicles ask for their way, when they are given up. */
  deckS: 150,
  followEveryS: 10,
  deckMaxS: 420,
  /** Exploitation of a taken objective: mobile units free within exploitPickM of it (at least exploitMin) go on to an enemy place within bold('exploitM') beyond (hqOps.BOLD). */
  exploitMin: 3,
  exploitPickM: 500,
  /** No HQ axis at an enemy capital or a place within this of one (m): the siege of a capital is the fronts' (encircle, press, the storm gate count fronts, not parties). */
  capitalClearM: 450,
} as const;

export const PINCER = {
  /** A pincer needs this many units in the attack force; each arm takes armShare of it (the rest stays as the operation's reserve). */
  atUnits: 20,
  armShare: 0.45,
  /** The junction: an enemy-held place between junctionMinM and junctionMaxM beyond our line; one on the feed route of the stretch counts cutBonusM nearer. */
  junctionMinM: 150,
  junctionMaxM: 1300,
  cutBonusM: 400,
  onFeedM: 150,
  /** The two entries: the sector with the least known enemy among entrySpan sectors on each side; their middles minApartM … maxApartM apart. */
  entrySpan: 3,
  minApartM: 450,
  maxApartM: 1700,
  /** Each arm must be worth this x the known enemy opposite its entry. */
  superiority: 1.2,
  /** Both arms start when both are assembled, at the latest after formMaxS; the second this long after the first (0: together; > 0: the first is a feint that draws the reserve). */
  formMaxS: 110,
  feintDelayS: 0,
  /** closing: both arms within closingM of the junction; closed: the arms within linkM of each other, or both at the junction. */
  closingM: 450,
  linkM: 260,
  /** An arm blocked this long (after the axis's own stall time) is given up. No new operation for restS after one failed. */
  armStallS: 30,
  restS: 90,
  /** An arm whose way crosses water takes no more units than its crossing passes in this many seconds (crossingTable.ts). */
  crossMaxS: 150,
  /** A finished operation stays on the board this long (s). */
  keepS: 20,
  /** The pinning attack on the face: this many foot units (at least pinMinUnits), standing pinFwdM beyond the line of the tails toward the junction. */
  pinUnits: 4,
  pinMinUnits: 2,
  pinFwdM: 150,
  /** The rings of a closed pincer stand this long at most. */
  reduceMaxS: 240,
} as const;

/**
 * 6.0 P1 ONE CHOOSER OF OBJECTIVES. The old choosers (theatre.attackNext, fronts.nextTarget and the front's push, the
 * doctrine's operations per front) ask here before they act. While the HQ has an operation of its own under way
 * (an axis task that is not the player's, or one that ended within `AXES.holdAfterS`), a front may NOT attack: its
 * free force waits in depth and the operation is the side's one attack. Exceptions, which stay with the front
 * machinery until the siege operation exists (docs/AI_DESIGN.md P3): a front bound for the finish capital (the
 * decisive offensive), a counter-strike on a capital, a front recalled to defend the capital, and a front under the
 * player's binding order. Switch: SECTOR_AB.oneChooser.
 */
export function frontMayAttack(world: World, f: Faction, s: Front): boolean {
  if (!hqManoeuvres(f)) return true;
  const b = f.command.sectors!;
  if (s.order.manual || isRecalled(f, s) || defendingHome(s) || counterStrikes.has(s)) return true;
  const fin = f.command.finishTarget;
  // The defender's ladder: at the threat level at which the HQ recalls its own axes its fronts do not attack either,
  // and that goes for the finish offensive too unless this side's army is finishHoldRatio x the known enemy's.
  // (Lab axis-river, equal armies: a two-sided match is a duel, the side a little ahead is the "finisher", and its
  // fronts went over the bridge at the enemy capital while a serious threat stood on their own line: the defender
  // lost 23 of 80 with the ladder on, 14 of them beyond the river, against 14 with it off.)
  const held = DEFENCE_AB.on && DEFENCE.frontsHoldLevel > 0 && frontsHoldLevel(f) >= DEFENCE.frontsHoldLevel;
  // (envelopTable.frontsWait: while an envelopment is on its way to the junction the fronts wait, the finish offensive too)
  if (fin >= 0 && (s.targetCity === fin || f.command.finisher) && !(held && f.command.finishArmyRatio < DEFENCE.finishHoldRatio) && !envelopHolds(f)) return true;
  if (held) return false;
  // (hqOps.BOLD.frontsGoAt: at great superiority the whole army moves; not while an envelopment is still closing)
  if (BOLD.on && (b.bold ?? 0) >= BOLD.frontsGoAt && !envelopHolds(f)) return true;
  // (HQ_OPS.frontsWaitForMains: only a main effort or the arms of a pincer make the fronts wait. Before, every axis
  // task of the HQ did — a probe, a holding attack, a shoulder, a screen, a relief, a reopen party, a pocket's party,
  // a counter-stroke —, so that one 3-unit probe stopped every ordinary front for its life and holdAfterS more.)
  const main = (t: Task): boolean => !HQ_OPS.frontsWaitForMains || (!t.holding && !t.reopen && !t.screen && !t.ring && t.shoulderOf === undefined && t.reliefOf === undefined && t.pocketId === undefined && t.mission !== 'counter');
  if (f.command.tasks.list.some((t) => t.kind === 'axis' && t.manual === false && !taskOver(t) && main(t))) b.opsUntil = world.time + AXES.holdAfterS;
  return world.time >= (b.opsUntil ?? 0);
}

/**
 * Does this side's HQ plan its attacks as operations (axes, pincers)? Then the manoeuvre is the operation's: its fronts
 * choose no flank, pincer or infiltration of their own (doctrine.chooseOperation: frontal, or the siege of a capital),
 * which also ends the churn of `maneuver` roles taken from and given back to the line (lab: 0.13 of the 0.45
 * reassignments per unit-minute of the equal line scenario).
 */
export function hqManoeuvres(f: Faction): boolean {
  return SECTOR_AB.on && SECTOR_AB.axes && SECTOR_AB.oneChooser && !!f.command.sectors && (!f.isPlayer || !!f.autoCommand);
}

const NOT_ASSAULT = new Set(['howitzer', 'mortar', 'recon']);
const fit = (u: Unit): boolean => (u.behavior === 'advance' || u.behavior === 'rally') && u.fortId === null && !NOT_ASSAULT.has(u.def.id) && u.hp >= u.def.maxHp * SECTORS.dealMinHp;
/** Armour and motorised infantry go to the arms first. */
const mobile = (u: Unit): number => (u.def.kind === 'vehicle' ? 0 : u.def.id === 'motor_inf' ? 1 : 2);

const opsOf = (f: Faction): AxisOp[] => f.command.sectors?.ops ?? [];
const orderedArm = (f: Faction, id: number): boolean => opsOf(f).some((o) => o.ordered && o.arms.includes(id));
const aiAxes = (f: Faction): Task[] => f.command.tasks.list.filter((t) => t.kind === 'axis' && t.manual === false && !taskOver(t) && !isCounterAxis(f, t.id) && !orderedArm(f, t.id) && t.shoulderOf === undefined && t.pocketId === undefined && t.reliefOf === undefined && t.reopen === undefined);

/** May this HQ attack now? Not while it defends, contracts or has the enemy at its capital. */
/** The home alarm that stops the HQ's own operations (hqOps.homeAlarmShare). */
function homeStops(f: Faction): boolean {
  const ht = f.command.homeThreat;
  if (!ht.active) return false;
  return !SECTOR_AB.ops || HQ_OPS.homeAlarmShare <= 0 || ht.breach || ht.enemy >= (f.command.defence?.army ?? 0) * HQ_OPS.homeAlarmShare;
}

function attacking(f: Faction): boolean {
  const k = f.directive.kind;
  return (k === 'advance' || k === 'offensive') && !homeStops(f);
}

/** The duel's trailer may still strike locally (HQ_OPS.contractCounter): contracting, not clearly the weaker, no alarm at home. */
/** The side's boldness now (hqOps.BOLD): its population present against the strongest enemy it is at war with. Kept on the sector board for the readers. */
export function boldTotal(world: World, f: Faction): number {
  let e = 0;
  for (const g of world.factions) if (g.alive && g.id !== f.id && world.isHostile(f.id, g.id)) e = Math.max(e, g.popPresent);
  return e > 0 ? f.popPresent / e : 0; // (no enemy counted: no figure, the old values)
}
export function boldness(world: World, f: Faction): number {
  const b = boldnessOf(boldTotal(world, f));
  if (f.command.sectors) f.command.sectors.bold = b;
  return b;
}

function localCounter(world: World, f: Faction): boolean {
  if (!SECTOR_AB.ops || !HQ_OPS.contractCounter || f.directive.kind !== 'contract' || f.command.homeThreat.active) return false;
  const e = soleEnemy(world, f);
  return !!e && f.popPresent >= e.popPresent * HQ_OPS.contractRatio;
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
 * THE PLAN-TIME CONTRACT (docs/AI_DESIGN.md axiom 7: a plan that cannot be carried out is refused when it is made,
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

/** A plan was opened as task `t`: its contracted route is kept, and the deck its vehicles wait for is ordered. */
function keepContract(world: World, f: Faction, t: Task, con: RouteContract): void {
  t.route = con.route;
  if (con.later.length === 0 || !con.deckAt) return;
  const have = world.forts.some((w) => w.owner === f.id && w.kind === 'pontoon' && w.hp > 0 && dist(w.pos, con.deckAt!) <= 80);
  const r = have ? null : openPontoon(world, f, con.deckAt, { manual: false, ownerAt: null });
  if (!have && !(r && r.ok)) { countSector(`deckRefused:${r && !r.ok ? r.reason : ''}`); return; }
  t.later = con.later.map((u) => u.id);
  t.deckAt = { ...con.deckAt };
  countSector('deckOrdered');
}

/**
 * Every HQ think: the vehicles of an arm that wait for its deck (Task.later) join it when their grid has a way from
 * the tail to the objective (asked every AXES.followEveryS); they are given up when the arm is over or after AXES.deckMaxS.
 */
function followUp(world: World, f: Faction): void {
  for (const t of f.command.tasks.list) {
    if (t.kind !== 'axis' || !t.later || t.later.length === 0 || !t.axis) continue;
    if (taskOver(t) || world.time - t.issuedAt > AXES.deckMaxS) { t.later = []; countSector('deckGivenUp'); continue; }
    if (world.time < (t.laterAt ?? 0)) continue;
    t.laterAt = world.time + AXES.followEveryS;
    const free = new Set(attackForce(world, f).map((u) => u.id));
    const us = t.later.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && free.has(u.id));
    const go = us.filter((u) => world.navFor(u).pathByField(t.axis![0], t.axis![t.axis!.length - 1]).ok);
    if (go.length === 0) { t.later = us.map((u) => u.id); continue; }
    const n = reinforceAxis(world, f, t.id, go.map((u) => u.id));
    t.later = us.filter((u) => !go.includes(u)).map((u) => u.id);
    if (n > 0) countSector('deckFollowed');
  }
}

/** Is there a road that feeds `tail` from the capital (a map without roads: yes)? */
const fed = (world: World, f: Faction, tail: V2): boolean => world.map.roads.length === 0 || feedRoute(world, f.id, tail).ok;

interface AxisPick { tail: V2; head: V2; score: number; sector: Sector; enemy: number; owner: number }

/** What the defender can bring against an entry at sector `s` in time (HQ_OPS.concentrate): the known enemy within concRadiusM of the ground before it, and a share of what is known beyond that out to concReachM. */
export function concEnemy(world: World, f: Faction, s: Sector): number {
  const at = shifted(s, s.standMid, 250);
  const near = strengthAt(world, f.id, at, HQ_OPS.concRadiusM);
  return near + Math.max(0, strengthAt(world, f.id, at, HQ_OPS.concReachM) - near) * HQ_OPS.concReserveShare;
}

function pickAxis(world: World, f: Faction, live: readonly Task[], reachM: number = AXES.targetMaxM, not?: ReadonlySet<number>, wide = false, wideMax = Infinity): AxisPick | null {
  const heads: { pos: V2; owner: number }[] = [];
  // (not an enemy capital, nor a place in its siege ring: a capital is taken by the fronts' siege, which counts fronts)
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  for (const o of world.objectives) {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) continue;
    heads.push({ pos: o.pos, owner: o.owner });
  }
  const usedTails = live.map((t) => t.axis?.[0]).filter((p): p is V2 => !!p);
  const usedHeads = live.map((t) => t.pos).filter((p): p is V2 => !!p);
  const cost = new Map<V2, number>();
  let best: AxisPick | null = null;
  const cands: (AxisPick & { d: number })[] = [];
  const ops = SECTOR_AB.ops;
  const b = f.command.sectors;
  const all = sectorsOf(f) as readonly Sector[];
  const meanEnemy = all.reduce((n, s) => n + s.enemy, 0) / Math.max(1, all.length);
  const feeds = new Map<string, FeedRoute>();
  const wideOf = new Map<number, number>();
  for (const s of all) {
    if (s.threat === 2 || s.lineId !== null || s.state === 'unmanned' || not?.has(s.id)) continue;
    const tail = shifted(s, s.standMid, -AXES.tailBackM);
    if (usedTails.some((p) => dist(p, tail) < AXES.apartM)) continue;
    for (const h of heads) {
      const d = dist(s.standMid, h.pos);
      if (d > reachM || d < 120 || usedHeads.some((p) => dist(p, h.pos) < 150)) continue;
      let c = cost.get(h.pos);
      if (c === undefined) cost.set(h.pos, (c = strengthAt(world, f.id, h.pos, 250) * AXES.enemyCostM));
      let score = (d + c) * (h.owner === f.command.finishTarget ? AXES.finishMul : 1);
      if (ops) {
        // The weak sector: the known enemy opposite the entry costs as the enemy at the head does; a sector a probe
        // found weak, a head on the road that feeds the enemy opposite, and an entry with a crossing (a flank over
        // the river where he does not expect the weight) count nearer.
        // (concentration: the stretch, not the one sector — everything he can bring to it)
        if (wide) {
          let w = wideOf.get(s.id);
          if (w === undefined) wideOf.set(s.id, (w = concEnemy(world, f, s)));
          // (an entry where the force at hand cannot be concRatio's least is no entry for a concentration)
          if (w > wideMax) continue;
          score += w * AXES.enemyCostM * HQ_OPS.concCostShare;
        }
        else score += s.enemy * AXES.enemyCostM;
        const pr = b?.probes?.[s.id];
        if (pr && world.time - pr.at <= HQ_OPS.probeFreshS && pr.enemy <= meanEnemy * HQ_OPS.probeWeakRatio) score -= HQ_OPS.probeBonusM;
        if (s.river === 'crossing') score -= HQ_OPS.flankBonusM;
        if (world.map.roads.length > 0) {
          const key = `${s.id}:${h.owner}`;
          let fr = feeds.get(key);
          if (!fr) feeds.set(key, (fr = enemyFeedRoute(world, f.id, h.owner, shifted(s, s.standMid, 200))));
          if (fr.ok && distToRoute(fr, h.pos) <= PINCER.onFeedM) score -= HQ_OPS.feedBonusM;
        }
      }
      cands.push({ tail, head: h.pos, score, d, sector: s, enemy: Math.max(s.enemy, c / AXES.enemyCostM), owner: h.owner });
    }
  }
  // The few best by the straight line are ranked by the way a rifle squad really has to go (the foot grid); one with no way is out.
  cands.sort((p, q) => p.score - q.score);
  const foot = world.nav(false, 35);
  for (const k of cands.slice(0, AXES.contractTop)) {
    const r = foot.pathByField(k.tail, k.head);
    if (!r.ok) { countSector('axisRefused:unreachable'); continue; }
    const score = k.score + Math.max(0, pathLen(k.tail, r.points) - k.d);
    if (!best || score < best.score) best = { ...k, score };
  }
  return best;
}

// ---------------------------------------------------------------- the pincer

export interface PincerPlan { junction: V2; tails: [V2, V2]; arms: [Unit[], Unit[]]; score: number; cons?: [RouteContract, RouteContract] }

/** Split `force` between two tails: armour first, each unit to the nearer tail, `n` a side. */
export function splitArms(force: readonly Unit[], tails: [V2, V2], n: number): [Unit[], Unit[]] {
  const order = [...force].sort((p, q) => mobile(p) - mobile(q) || p.id - q.id).slice(0, Math.min(force.length, Math.ceil(n * 2.2)));
  order.sort((p, q) => (dist(p.pos, tails[0]) - dist(p.pos, tails[1])) - (dist(q.pos, tails[0]) - dist(q.pos, tails[1])) || p.id - q.id);
  return [order.slice(0, n), order.slice(order.length - n)];
}

/**
 * Plan a pincer for `force`: the junction behind the enemy line that costs least for what it cuts, and an entry on
 * each side of it at the weakest known sector. Null with the reason counted when there is none.
 */
export function planPincer(world: World, f: Faction, force: readonly Unit[]): PincerPlan | null {
  const list = sectorsOf(f) as readonly Sector[];
  const n0 = Math.floor(force.length * PINCER.armShare);
  if (force.length < PINCER.atUnits || n0 < AXES.minUnits || list.length < 3) return null;
  let best: PincerPlan | null = null;
  let why = 'noJunction';
  for (const o of world.objectives) {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner)) continue;
    let k = -1;
    let kd = Infinity;
    list.forEach((s, i) => { const d = dist(s.standMid, o.pos); if (d < kd) { kd = d; k = i; } });
    if (k < 0 || kd < PINCER.junctionMinM || kd > PINCER.junctionMaxM) continue;
    const run = Math.floor(list[k].ord / 1e6);
    const entry = (dir: -1 | 1): Sector | null => {
      let pick: Sector | null = null;
      for (let j = 1; j <= PINCER.entrySpan; j++) {
        const s = list[k + dir * j];
        if (!s || Math.floor(s.ord / 1e6) !== run) break;
        if (s.threat === 2 || s.lineId !== null || s.state === 'unmanned') continue;
        if (!pick || s.enemy < pick.enemy) pick = s;
      }
      return pick;
    };
    const L = entry(-1);
    const R = entry(1);
    if (!L || !R) { why = 'noEntries'; continue; }
    const apart = dist(L.standMid, R.standMid);
    if (apart < PINCER.minApartM || apart > PINCER.maxApartM) { why = 'entriesApart'; continue; }
    const tails: [V2, V2] = [shifted(L, L.standMid, -AXES.tailBackM), shifted(R, R.standMid, -AXES.tailBackM)];
    // Every arm over the crossing on its way in time, and fed by a road.
    const n = Math.min(crossingLimit(world, tails[0], o.pos, n0), crossingLimit(world, tails[1], o.pos, n0), AXES.maxUnits);
    if (n < AXES.minUnits) { why = 'crossing'; continue; }
    if (!fed(world, f, tails[0]) || !fed(world, f, tails[1])) { why = 'noFeed'; continue; }
    const split = splitArms(force, tails, n);
    // The plan-time contract for each arm: every class has a way and the arm is there in time.
    const cons: [RouteContract, RouteContract] = [routeContract(world, tails[0], o.pos, split[0], f), routeContract(world, tails[1], o.pos, split[1], f)];
    if (!cons[0].ok || !cons[1].ok) { why = cons[0].ok ? cons[1].reason : cons[0].reason; continue; }
    const arms: [Unit[], Unit[]] = [cons[0].units, cons[1].units];
    if (arms[0].length < AXES.minUnits || arms[1].length < AXES.minUnits) { why = 'crossing'; continue; }
    const value = (us: readonly Unit[]): number => us.reduce((v, u) => v + unitValue(u), 0);
    if (value(arms[0]) < L.enemy * PINCER.superiority || value(arms[1]) < R.enemy * PINCER.superiority) { why = 'noSuperiority'; continue; }
    // What it cuts: the road that feeds the enemy's stretch in front of us, as the map shows it.
    // (a junction is worth what loses its feed route if the road is closed there: the known enemy opposite each of our
    // sectors between the entries, fed from his capital: supplyLines.feedLossAt; at least the old yes / no for the stretch in front)
    const front = shifted(list[k], list[k].standMid, 200);
    const cut = distToRoute(enemyFeedRoute(world, f.id, o.owner, front), o.pos) <= PINCER.onFeedM;
    const between = list.filter((s) => s.ord >= Math.min(L.ord, R.ord) && s.ord <= Math.max(L.ord, R.ord));
    const lost = feedLossAt(world, world.hqPos(o.owner), o.pos, between.map((s) => ({ pos: shifted(s, s.standMid, 200), weight: Math.max(1, s.enemy) })), f.id); // (stage D hook: f.id = judged from what WE know of him, not from the bare map)
    const all = between.reduce((v, s) => v + Math.max(1, s.enemy), 0);
    const cutShare = Math.max(cut ? 0.5 : 0, all > 0 ? lost / all : 0);
    const score = kd + strengthAt(world, f.id, o.pos, 250) * AXES.enemyCostM + (L.enemy + R.enemy) * AXES.enemyCostM - cutShare * PINCER.cutBonusM * 2;
    if (!best || score < best.score) best = { junction: o.pos, tails, arms, score, cons };
  }
  if (!best) countSector(`pincerRefused:${why}`);
  return best;
}

/**
 * THE PINNING ATTACK on the face of the salient (docs/V6_DESIGN.md 3.5): while the arms go round, a small standing
 * party goes forward between the two entries to `PINCER.pinFwdM` beyond the line of the tails and holds there in
 * contact: it fixes the enemy in the face by fire (the planner's holding line in contact), it does not assault. It
 * is a standing party of the first arm (`shoulderOf`, `pin`): it ends with the operation.
 */
function pin(world: World, f: Faction, plan: Pick<PincerPlan, 'junction' | 'tails' | 'arms'>, arm: Task): void {
  if (!SECTOR_AB.pin || PINCER.pinUnits <= 0) return;
  const mid = { x: (plan.tails[0].x + plan.tails[1].x) / 2, z: (plan.tails[0].z + plan.tails[1].z) / 2 };
  const d = dist(mid, plan.junction);
  if (d < PINCER.pinFwdM + 60) return;
  const face = { x: mid.x + ((plan.junction.x - mid.x) / d) * PINCER.pinFwdM, z: mid.z + ((plan.junction.z - mid.z) / d) * PINCER.pinFwdM };
  const inArms = new Set([...plan.arms[0], ...plan.arms[1]].map((u) => u.id));
  const pool = attackForce(world, f, mid, AXES.pickWithinM).filter((u) => fit(u) && !inArms.has(u.id) && u.def.kind !== 'vehicle').slice(0, PINCER.pinUnits);
  if (pool.length < PINCER.pinMinUnits) { countSector('pinRefused:noForce'); return; }
  const con = routeContract(world, mid, face, pool);
  if (!con.ok || con.units.length < PINCER.pinMinUnits) { countSector(`pinRefused:${con.ok ? 'noWay' : con.reason}`); return; }
  const r = openAxisTask(world, f, { points: [mid, face], unitIds: con.units.map((u) => u.id), manual: false, shoulderOf: arm.id });
  if (!r.ok) { countSector(`pinRefused:${r.reason}`); return; }
  r.task.pin = true;
  r.task.route = con.route;
  countSector('pinOpened');
}

/**
 * THE RINGS of a closed pincer. When the arms have met, the first live arm is the INNER ring: it turns on the pocket
 * (its axis is lengthened to the middle of the triangle tails - junction, as an assault). The second is the OUTER
 * ring: it stands at the junction facing outward against relief (a standing party of the inner arm: it ends with it).
 */
function rings(world: World, f: Faction, op: AxisOp, live: readonly Task[]): void {
  if (!SECTOR_AB.rings || live.length < 2 || !live[0].axis || !live[1].axis) return;
  const [inner, outer] = live;
  const a = inner.axis![0];
  const c = outer.axis![0];
  const centre = { x: (a.x + c.x + op.junction.x) / 3, z: (a.z + c.z + op.junction.z) / 3 };
  inner.stay = false;
  outer.stay = false;
  if (extendAxis(world, f, inner.id, centre, { press: true })) countSector('ringInner');
  inner.reached = false;
  outer.shoulderOf = inner.id;
  setHold(outer, 'shoulder', true);
  countSector('ringOuter');
}

/**
 * BREAKTHROUGH AND EXPLOITATION. An arm of the HQ that has taken its objective (state done) with mobile troops to
 * spare is followed at once by an exploitation: the mobile units of its force and those free near by (vehicles,
 * motorised infantry; at least `AXES.exploitMin`) go on, fast, to the nearest enemy-held place beyond within
 * `BOLD.exploitM` that they outweigh (not a capital's ring), under the same plan-time contract. Once per arm.
 */
function exploit(world: World, f: Faction): void {
  if (!SECTOR_AB.exploit) return;
  const home = world.hqPos(f.id);
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  for (const t of f.command.tasks.list) {
    if (t.kind !== 'axis' || t.manual !== false || t.state !== 'done' || t.exploited || t.mission === 'counter' || t.shoulderOf !== undefined || !t.pos) continue;
    t.exploited = true;
    // (only a main effort is exploited: not a probe or a holding attack, a reopen or relief party, a pocket's party, a screen, or an exploitation itself)
    if (t.holding || t.reopen || t.reliefOf !== undefined || t.pocketId !== undefined || t.exploit || t.screen) continue;
    // (an arm of a pincer has its own sequel: the rings)
    if (f.command.sectors?.ops.some((o) => o.kind !== 'single' && o.arms.includes(t.id))) continue;
    const from = t.pos;
    const units = attackForce(world, f, from, AXES.exploitPickM).filter((u) => fit(u) && mobile(u) <= 1).slice(0, AXES.maxUnits);
    if (units.length < AXES.exploitMin) { countSector('exploitRefused:noMobile'); continue; }
    const value = units.reduce((v, u) => v + unitValue(u), 0);
    // (beyond: ahead along the arm's own direction, within 60 deg of it)
    const prev = t.axis && t.axis.length >= 2 ? t.axis[t.axis.length - 2] : home;
    const al = Math.max(1, dist(prev, from));
    const ax = (from.x - prev.x) / al;
    const az = (from.z - prev.z) / al;
    let head: V2 | null = null;
    let hd = Infinity;
    for (const o of world.objectives) {
      if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) continue;
      const d = dist(from, o.pos);
      if (d < 120 || d > bold('exploitM', boldness(world, f)) || (o.pos.x - from.x) * ax + (o.pos.z - from.z) * az < d * 0.5 || d >= hd) continue;
      if (strengthAt(world, f.id, o.pos, 250) > value) continue;
      head = o.pos;
      hd = d;
    }
    if (!head) { countSector('exploitRefused:noObjective'); continue; }
    const con = routeContract(world, from, head, units, f);
    if (!con.ok || con.units.length < AXES.exploitMin) { countSector(`exploitRefused:${con.ok ? 'noWay' : con.reason}`); continue; }
    const r = openAxisTask(world, f, { points: [from, head], unitIds: con.units.map((u) => u.id), manual: false, press: true });
    if (!r.ok) { countSector(`exploitRefused:${r.reason}`); continue; }
    r.task.tempo = 'fast';
    r.task.exploit = true;
    keepContract(world, f, r.task, con);
    countSector('exploitOpened');
    world.note(f.id, 'log.axisOrdered', { n: r.task.id }, 'info');
  }
}

/** Open a pincer: the parent `operation` task and its two arms, held at their tails until both are assembled. `ordered`: not the HQ's own choice (a scripted or player's operation: its posture does not recall it). */
export function openPincer(world: World, f: Faction, plan: Pick<PincerPlan, 'junction' | 'tails' | 'arms' | 'cons'>, ordered = false): AxisOp | null {
  const b = f.command.sectors;
  if (!b) return null;
  const arms: Task[] = [];
  for (const k of [0, 1] as const) {
    // (a pincer is launched on superiority at both entries, or ordered: its arms go in as assaults)
    const r = openAxisTask(world, f, { points: [plan.tails[k], plan.junction], unitIds: plan.arms[k].map((u) => u.id), manual: false, press: true });
    if (!r.ok) { countSector(`pincerRefused:${r.reason}`); for (const t of arms) cancelAxisTask(world, f, t.id); return null; }
    r.task.hold = true;
    if (plan.cons) keepContract(world, f, r.task, plan.cons[k]);
    arms.push(r.task);
  }
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'operation', target: `op:${board.seq}`, pos: plan.junction, value: 0, need: arms[0].need + arms[1].need, owner: 'hq' }, world.time);
  t.assigned = t.need;
  setTask(t, 'forming');
  const op: AxisOp = { id: t.id, taskId: t.id, kind: 'pincer', arms: arms.map((x) => x.id), junction: { ...plan.junction }, state: 'forming', since: world.time, stateAt: world.time, startedAt: 0, closedAt: 0, ordered };
  b.ops.push(op);
  if (SECTOR_AB.rings) for (const x of arms) x.stay = true;
  pin(world, f, plan, arms[0]);
  countSector('pincerOpened');
  world.note(f.id, 'log.pincerOrdered', { n: t.need }, 'info');
  return op;
}

/** Open a single axis as an operation of its own (a scripted or ordered thrust: the HQ's posture does not recall it). */
export function openSingle(world: World, f: Faction, tail: V2, head: V2, units: readonly Unit[], ordered = true): AxisOp | null {
  const b = f.command.sectors;
  if (!b) return null;
  const r = openAxisTask(world, f, { points: [tail, head], unitIds: units.map((u) => u.id), manual: false, press: ordered });
  if (!r.ok) { countSector(`axisRefused:${r.reason}`); return null; }
  const board = f.command.tasks;
  const t = openTask(board, { kind: 'operation', target: `op:${board.seq}`, pos: head, value: 0, need: r.task.need, owner: 'hq' }, world.time);
  t.assigned = t.need;
  setTask(t, 'forming');
  const op: AxisOp = { id: t.id, taskId: t.id, kind: 'single', arms: [r.task.id], junction: { ...head }, state: 'forming', since: world.time, stateAt: world.time, startedAt: 0, closedAt: 0, ordered };
  b.ops.push(op);
  return op;
}

function centroid(world: World, t: Task): V2 | null {
  let x = 0;
  let z = 0;
  let n = 0;
  for (const id of t.force ?? []) { const u = world.unitAlive(id); if (u) { x += u.pos.x; z += u.pos.z; n++; } }
  return n > 0 ? { x: x / n, z: z / n } : null;
}

/** Every HQ think: the states of the operations under way. */
function stepOps(world: World, f: Faction): void {
  const b = f.command.sectors;
  if (!b || b.ops.length === 0) return;
  const now = world.time;
  const board = f.command.tasks;
  const set = (op: AxisOp, s: AxisOp['state']): void => { if (op.state !== s) { op.state = s; op.stateAt = now; countSector(`op:${s}`); } };
  for (const op of b.ops) {
    const parent = board.list.find((t) => t.id === op.taskId);
    if (op.state === 'done' || op.state === 'failed') continue;
    const arms = op.arms.map((id) => board.list.find((t) => t.id === id));
    const live = arms.filter((t): t is Task => !!t && !taskOver(t));
    const done = arms.filter((t) => !!t && t.state === 'done').length;
    // (there: done, or standing on its objective waiting for the sequel)
    const there = arms.filter((t) => !!t && (t.state === 'done' || (t.reached && !taskOver(t)))).length;
    const bad = (t: Task | undefined): boolean => !t || t.state === 'failed' || (t.state === 'blocked' && now - t.progressAt >= PINCER.armStallS + 120) || supplyGivesUp(world, t); // (stage D hook: an arm blocked by supply for SUPPLY_STATE.giveUpS is given up: supplyState.ts)
    if (op.kind === 'single' && op.state === 'forming' && live.some((t) => t.state !== 'forming')) set(op, 'breaking');
    if (op.kind === 'envelop') stepEnvelop(world, f, op, arms, (st0) => set(op, st0));
    if (op.kind === 'pincer') {
      if (op.state === 'forming') {
        const ready = live.length === 2 && live.every((t) => t.ready);
        if (op.startedAt === 0 && (ready || now - op.since >= PINCER.formMaxS)) { op.startedAt = now; if (live[0]) live[0].hold = false; }
        if (op.startedAt > 0 && now - op.startedAt >= PINCER.feintDelayS) for (const t of live) t.hold = false;
        if (live.length === 2 && live.every((t) => t.state !== 'forming')) set(op, 'breaking');
      }
      // An arm that supply has halted (culminated / no supply / cut off): the other does not go on alone to the junction.
      // It holds where it is at once (`partner`) until its fellow is fed again, or the operation gives the arm up (giveUpS).
      if (op.state === 'breaking' || op.state === 'closing') for (const t of live) {
        const other = live.find((x) => x !== t);
        if (setHold(t, 'partner', !!other && heldFor(other, 'supply') && !heldFor(t, 'supply'))) countSector(heldFor(t, 'partner') ? 'pincerArmWaits:supply' : 'pincerArmResumes');
      } else for (const t of live) setHold(t, 'partner', false);
      const cs = live.map((t) => centroid(world, t));
      const near = (p: V2 | null, m: number): boolean => !!p && dist(p, op.junction) <= m;
      if (op.state === 'breaking' && live.length + done === 2 && cs.every((p) => near(p, PINCER.closingM))) set(op, 'closing');
      if ((op.state === 'breaking' || op.state === 'closing') && (there === 2 || (cs.length === 2 && !!cs[0] && !!cs[1] && dist(cs[0], cs[1]) <= PINCER.linkM) || (there === 1 && cs.some((p) => near(p, PINCER.linkM))))) {
        set(op, 'closed');
        op.closedAt = now;
        rings(world, f, op, live);
        world.note(f.id, 'log.pincerClosed', {}, 'info');
      }
      // The pocket is reduced by the arms themselves and the fronts behind them; the line is cut afresh round the junction when it changes hands (sectors.ts).
      if (op.state === 'closed') set(op, 'reducing');
      // (a pocket that is not reduced in reduceMaxS is left to the fronts and the supply rules: the rings stand down)
      if (op.state === 'reducing' && SECTOR_AB.rings && now - op.closedAt >= PINCER.reduceMaxS && live.length > 0) {
        for (const t of live) cancelAxisTask(world, f, t.id);
        set(op, 'done');
        countSector('ringsStoodDown');
        continue;
      }
      if (op.state !== 'reducing' && op.state !== 'forming' || (op.state === 'forming' && now - op.since > PINCER.formMaxS + 60)) {
        const nb = arms.filter(bad).length;
        if (nb === 2) {
          for (const t of live) cancelAxisTask(world, f, t.id);
          set(op, 'failed');
          b.axisNextAt = now + PINCER.restS;
          countSector('pincerRecalled');
        } else if (nb === 1 && op.state !== 'closed') {
          // One arm is spent or stuck: the other goes on as a single axis.
          for (const t of live) if (bad(t)) cancelAxisTask(world, f, t.id);
          op.kind = 'single';
          for (const t of live) { t.hold = false; t.stay = false; setHold(t, 'partner', false); }
          countSector('pincerToSingle');
        }
      }
    }
    const st = (): AxisOp['state'] => op.state;
    if (st() !== 'failed' && live.length === 0) set(op, done > 0 ? 'done' : 'failed');
    if (parent) {
      parent.assigned = live.reduce((n, t) => n + t.assigned, 0);
      const over = st() === 'done' || st() === 'failed';
      if (over) { parent.reviewAt = now + PINCER.keepS; setTask(parent, st() === 'done' ? 'done' : 'failed', st() === 'done' ? '' : 'recalled'); }
      else setTask(parent, op.state === 'forming' ? 'forming' : 'active');
    }
  }
  const gone = b.ops.filter((o) => (o.state === 'done' || o.state === 'failed') && now - o.stateAt >= PINCER.keepS);
  if (gone.length > 0) {
    board.list = board.list.filter((t) => !gone.some((o) => o.taskId === t.id));
    b.ops = b.ops.filter((o) => !gone.includes(o));
  }
}

/**
 * The HEAD of an arm's corridor: where its body has got to, not where its party plans to stand. A party that pushes
 * plans its line up to 110 m beyond the enemy it is in contact with (fronts.planFront); measured to that point the
 * enemy it is ATTACKING lay inside the corridor and was read as a wall that presses on it, so the arm was halted "at
 * the neck", fell back to the holding line 35 m short of the enemy, was then found open and pushed again: a main
 * effort of 30 squads changed between attack and halt every 4 to 6 s and its slots jumped 150 m each time (lab arm
 * trace, axis-vs-line and line-equal-war: 70 - 86 % of squad-time moving, 3 % of the pushing time on the slot).
 * The head is the point on the line tail -> party line that the foremost fifth of the body has reached, the party
 * line at most.
 */
function bodyHead(world: World, t: Task): V2 {
  const tail = t.axis![0];
  const front = t.party!.front;
  const len = dist(tail, front);
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !u.routing);
  if (!HQ_OPS.neckToBody || len < 1 || us.length === 0) return front;
  const dx = (front.x - tail.x) / len;
  const dz = (front.z - tail.z) / len;
  const along = us.map((u) => (u.pos.x - tail.x) * dx + (u.pos.z - tail.z) * dz).sort((p, q) => q - p);
  const k = Math.max(0, Math.min(len, along[Math.floor(along.length * 0.2)]));
  return { x: tail.x + dx * k, z: tail.z + dz * k };
}

/** The enemy troops `f` knows of that can press on the corridor tail -> head. */
function wallsOf(world: World, f: Faction, tail: V2, head: V2): V2[] {
  const mid = { x: (tail.x + head.x) / 2, z: (tail.z + head.z) / 2 };
  const out: V2[] = [];
  for (const u of world.spatial.queryOwners(mid.x, mid.z, dist(tail, head) / 2 + NECK.openM, hostileMask(world, f.id))) {
    if (u.hp > 0 && !u.routing && u.primary !== null && world.knows(f.id, u)) out.push(u.pos);
  }
  return out;
}

/**
 * Every HQ think, whatever is switched on: a standing party that belongs to an arm (a shoulder, a pin, the screen of
 * a bypass, a ring post: `shoulderOf`) ends with its arm. (It ran inside `shoulders`, so with SECTOR_AB.shoulders
 * off the screens and pins of dead arms stood for ever.)
 */
function standDown(world: World, f: Faction): void {
  const board = f.command.tasks.list;
  for (const sh of board.filter((t) => t.kind === 'axis' && t.manual === false && !taskOver(t) && t.shoulderOf !== undefined)) {
    const arm = board.find((t) => t.id === sh.shoulderOf);
    if (!arm || taskOver(arm)) { cancelAxisTask(world, f, sh.id); countSector('shoulderEnded'); }
  }
}

/**
 * THE SHOULDERS (neck.ts). Every HQ think, for each arm under way (the HQ's own and the ordered ones, not the
 * counter-strokes): the corridor from its tail to its party's line is measured against the enemy the side knows.
 * A wall that has come nearer than half the table width gets a shoulder: a standing party of NECK.shoulderUnits from
 * the free force near the tail (the force that waits in depth while the operation runs), facing outward. An arm
 * whose pressed walls cannot be covered halts and consolidates where it is (`defensive`, `neckHeld`): its depth is
 * limited by what its shoulders cost. It goes on when its corridor is open or covered again. A shoulder ends with its arm.
 */
function shoulders(world: World, f: Faction): void {
  const board = f.command.tasks;
  const live = (t: Task): boolean => !taskOver(t);
  const all = board.list.filter((t) => t.kind === 'axis' && t.manual === false && live(t));
  for (const t of all) {
    if (t.shoulderOf !== undefined || t.mission === 'counter' || t.pocketId !== undefined || t.state === 'forming' || !t.party || !t.axis) continue;
    const head = bodyHead(world, t);
    const c = neckOf(t.axis[0], head, wallsOf(world, f, t.axis[0], head));
    const mine = board.list.filter((x) => x.shoulderOf === t.id && live(x));
    let uncovered = 0;
    for (const w of shouldersWanted(c)) {
      // SIZED BY PRESSURE (hqOps.ts): the post is worth HQ_OPS.shoulderRatio x the enemy known on its wall, NECK.shoulderUnits at least.
      const wantN = (unitV: number): number => (SECTOR_AB.ops ? Math.max(NECK.shoulderUnits, Math.min(HQ_OPS.shoulderMax, Math.ceil((strengthAt(world, f.id, w.at, HQ_OPS.shoulderPressM) * HQ_OPS.shoulderRatio) / Math.max(1, unitV)))) : NECK.shoulderUnits);
      const post = mine.find((x) => x.pos && dist(x.pos, w.at) <= NECK.shoulderOutM * 2);
      if (post) {
        // (a post the pressure has outgrown is made up from the free force near it)
        const us = (post.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
        const short = us.length > 0 ? wantN(valueOfForce(us) / us.length) - us.length : 0;
        if (short > 0 && world.time >= (t.shoulderAt ?? 0)) {
          t.shoulderAt = world.time + AXES.followEveryS;
          const more = attackForce(world, f, w.at, AXES.pickWithinM).filter(fit).slice(0, short);
          if (more.length > 0 && reinforceAxis(world, f, post.id, more.map((u) => u.id)) > 0) countSector('shoulderGrown');
        }
        continue;
      }
      // (a refused shoulder is asked for again after AXES.followEveryS: its contract costs path queries)
      if (world.time < (t.shoulderAt ?? 0)) { uncovered++; continue; }
      t.shoulderAt = world.time + AXES.followEveryS;
      const near = attackForce(world, f, w.at, AXES.pickWithinM).filter(fit);
      const n = wantN(valueOfForce(near.slice(0, NECK.shoulderUnits)) / Math.max(1, Math.min(NECK.shoulderUnits, near.length)));
      const pool = near.slice(0, n + NECK.shoulderUnits);
      // (the plan-time contract for the shoulder too: units that have a way to the wall, there in time)
      const con = pool.length >= NECK.shoulderUnits ? routeContract(world, t.axis[0], w.at, pool) : null;
      const us = con && con.ok ? con.units.slice(0, n) : [];
      const r = us.length >= NECK.shoulderUnits ? openAxisTask(world, f, { points: [t.axis[0], w.at], unitIds: us.map((u) => u.id), manual: false, shoulderOf: t.id }) : null;
      if (r && r.ok) { r.task.route = con!.route; countSector('shoulderOpened'); }
      else { uncovered++; countSector(`shoulderRefused:${pool.length < NECK.shoulderUnits ? 'noForce' : con && !con.ok ? con.reason : 'noWay'}`); }
    }
    // Depth by what the shoulders cost: with a pressed wall (nearer than half the table width) uncovered, the arm holds.
    const hold = uncovered > 0 && depthAffordable(c, 0) < c.depthM;
    // (one reason of several: tasks.setHold; the arm goes on only when no reason stands — supply's verdict is not undone here)
    if (setHold(t, 'neck', hold)) countSector(hold ? 'armHalted:neck' : 'armResumed:neck');
  }
}

/**
 * BYPASS (bypassTable.ts, 2): a party whose planner has held at the contact line with a body of the enemy in its way
 * goes round it when there is a contracted way, and leaves a screen on it. Every HQ think, for every planner's party
 * (an arm of a pincer, a main effort, a relief, a counter-stroke); never the player's arrow.
 */
function bypasses(world: World, f: Faction): void {
  if (!BYPASS.on) return;
  const now = world.time;
  for (const t of f.command.tasks.list) {
    if (t.kind !== 'axis' || t.manual !== false || taskOver(t) || !t.party || !t.axis || t.state === 'forming' || t.ring || t.shoulderOf !== undefined || t.holding || t.defensive || t.pocketId !== undefined) continue;
    if ((t.bypassed ?? 0) >= BYPASS.max || now < (t.bypassAt ?? 0) || partyHeldFor(t, now) < BYPASS.afterS) continue;
    t.bypassAt = now + BYPASS.everyS;
    const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
    if (us.length < BYPASS.minLeft + BYPASS.screenMin) { countSector('bypassRefused:noForce'); continue; }
    const head = t.axis[t.axis.length - 1];
    const at = t.party.front;
    const c0 = { x: us.reduce((a, u) => a + u.pos.x, 0) / us.length, z: us.reduce((a, u) => a + u.pos.z, 0) / us.length };
    // The body in the way: the known enemy round the contact line the party holds at.
    const body: Unit[] = [];
    for (const e of world.spatial.queryOwners(at.x, at.z, BYPASS.bodyR, hostileMask(world, f.id))) if (e.hp > 0 && e.primary !== null && world.knows(f.id, e)) body.push(e);
    if (body.length === 0) { countSector('bypassRefused:noBody'); continue; }
    const c = { x: body.reduce((a, e) => a + e.pos.x, 0) / body.length, z: body.reduce((a, e) => a + e.pos.z, 0) / body.length };
    // (its edge: where four in five of it stand within)
    const ds = body.map((e) => dist(e.pos, c)).sort((p, q) => p - q);
    const r = Math.min(BYPASS.bodyMaxR, ds[Math.floor((ds.length - 1) * 0.8)]);
    if (dist(head, c) <= r + BYPASS.clearM) { countSector('bypassRefused:objective'); continue; }
    if (valueOfForce(body) < valueOfForce(us) * BYPASS.bodyRatio) { countSector('bypassRefused:noBody'); continue; }
    const len = Math.max(1, dist(c0, head));
    const dx = (head.x - c0.x) / len;
    const dz = (head.z - c0.z) / len;
    const mine = valueOfForce(us);
    const foot = world.nav(false, 35);
    let best: { via: V2; cost: number } | null = null;
    let far = false;
    for (const side of [1, -1]) {
      const raw = { x: c.x - dz * side * (r + BYPASS.aroundM), z: c.z + dx * side * (r + BYPASS.aroundM) };
      const via = foot.nearestPassable(raw, 80);
      if (!via || strengthAt(world, f.id, via, BYPASS.aroundM) > mine * BYPASS.wayRatio) continue;
      const cost = dist(c0, via) + dist(via, head);
      // (a way round is a way FORWARD: at most maxDetour x the straight way. Lab pocket-held: the northern arm of the
      // pincer was sent to the waypoint on the far side of the body, 560 m across its own front and onto the other
      // arm's road, 1.85 x its way; it marched there without a contact line and made 130 m in 100 s.)
      if (cost > len * BYPASS.maxDetour) { far = true; continue; }
      if (best && cost >= best.cost) continue;
      const con = routeContract(world, c0, via, us, f);
      if (!con.ok || con.units.length < us.length || !foot.pathByField(via, head).ok) continue;
      best = { via, cost };
    }
    if (!best) { countSector(far ? 'bypassRefused:tooFar' : 'bypassRefused:noWay'); continue; }
    // The screen: the foot nearest the body stay and face it (a standing party, ended with its arm as a shoulder is).
    const n = Math.max(BYPASS.screenMin, Math.min(BYPASS.screenMax, Math.ceil(us.length * BYPASS.screenShare), us.length - BYPASS.minLeft));
    const stay = [...us].sort((p, q) => mobile(q) - mobile(p) || dist(p.pos, c) - dist(q.pos, c) || p.id - q.id).slice(0, n);
    const bl = Math.max(1, dist(c, c0));
    const post = { x: at.x, z: at.z };
    const back = { x: post.x + ((c0.x - c.x) / bl) * 130, z: post.z + ((c0.z - c.z) / bl) * 130 };
    // (they leave the arm first: one mission does not take from another of its own rank, unitIntent.transfer)
    for (const u of stay) transfer(u, null, 'screen');
    const sc = openAxisTask(world, f, { points: [back, post], unitIds: stay.map((u) => u.id), manual: false, shoulderOf: t.id, mission: t.mission === 'counter' ? 'counter' : undefined });
    if (sc.ok) { sc.task.screen = true; t.need = Math.max(1, t.need - sc.task.assigned); }
    // (no screen, or no way round after all: its units go back to their arm, they are not left without a mission)
    const giveBack = (): void => { t.force = (t.force ?? []).filter((id) => !stay.some((u) => u.id === id)); reinforceAxis(world, f, t.id, stay.filter((u) => u.hp > 0 && !u.intent).map((u) => u.id)); };
    if (!sc.ok) giveBack();
    if (!rerouteAxis(world, f, t.id, best.via)) {
      if (sc.ok) { const n0 = sc.task.assigned; cancelAxisTask(world, f, sc.task.id); t.need += n0; giveBack(); }
      countSector('bypassRefused:noWay');
      continue;
    }
    t.bypassed = (t.bypassed ?? 0) + 1;
    countSector(sc.ok ? 'bypassOpened' : `bypassOpened:noScreen:${sc.reason}`);
    world.note(f.id, 'log.axisBypass', { n: t.id }, 'info');
  }
}

/** Recall an operation (its arms go back to their owners). */
function recallOp(world: World, f: Faction, op: AxisOp): void {
  for (const id of op.arms) cancelAxisTask(world, f, id);
  op.state = 'failed';
  op.stateAt = world.time;
}

const valueOfForce = (us: readonly Unit[]): number => us.reduce((v, u) => v + unitValue(u), 0);

/**
 * THE RELIEF OF A POCKET (hqOps.ts). A sealed pocket of ours with at least `reliefPocketMin` armed units gets one
 * relief operation: an axis from the ground still linked to home nearest it (`Pocket.reliefFrom`) to its way out
 * (`gapAt`), an assault at speed, with about as many units as stand inside (reliefMin..reliefMax) from the free force
 * near by, under the plan-time contract. It is outside the operations budget and the threat ladder does not recall it
 * (it IS the answer to the threat). The pocket breaks out when the relief reaches the wall (pocketCommand.breakoutDue,
 * `joined`). It ends when the pocket is no more, or after it has been blocked for AXES.blockedCancelS.
 */
function reliefs(world: World, f: Faction): void {
  const board = f.command.tasks;
  const live = board.list.filter((t) => t.kind === 'axis' && t.reliefOf !== undefined && !taskOver(t));
  if (!SECTOR_AB.ops || !SECTOR_AB.pockets) { for (const t of live) cancelAxisTask(world, f, t.id); return; }
  const now = world.time;
  const pockets = pocketsOf(world, f.id).filter((p) => p.subject === f.id);
  for (const t of live) {
    const p = pockets.find((x) => x.id === t.reliefOf);
    if (!p) { cancelAxisTask(world, f, t.id); countSector('reliefDone'); }
    else if (t.state === 'blocked' && now - t.progressAt >= AXES.blockedCancelS) { cancelAxisTask(world, f, t.id); countSector('reliefFailed'); (reliefRest.get(f) ?? reliefRest.set(f, new Map()).get(f)!).set(p.id, now + PINCER.restS); }
  }
  for (const p of pockets) {
    if (!p.sealed || p.armed < HQ_OPS.reliefPocketMin || !p.reliefFrom || !p.gapAt || now - p.since < HQ_OPS.reliefAfterS) continue;
    if (board.list.some((t) => t.reliefOf === p.id && !taskOver(t)) || now < (reliefRest.get(f)?.get(p.id) ?? 0)) continue;
    const n = Math.max(HQ_OPS.reliefMin, Math.min(HQ_OPS.reliefMax, Math.ceil(p.armed * HQ_OPS.reliefShare)));
    const inside = new Set(p.units);
    const pool = attackForce(world, f, p.reliefFrom, HQ_OPS.massWithinM).filter((u) => fit(u) && !inside.has(u.id)).slice(0, n);
    if (pool.length < HQ_OPS.reliefMin) { countSector('reliefRefused:noForce'); continue; }
    const con = routeContract(world, p.reliefFrom, p.gapAt, pool, f);
    if (!con.ok || con.units.length < HQ_OPS.reliefMin) { countSector(`reliefRefused:${con.ok ? 'noWay' : con.reason}`); (reliefRest.get(f) ?? reliefRest.set(f, new Map()).get(f)!).set(p.id, now + AXES.everyS); continue; }
    const r = openAxisTask(world, f, { points: [p.reliefFrom, p.gapAt], unitIds: con.units.map((u) => u.id), manual: false, press: true });
    if (!r.ok) { countSector(`reliefRefused:${r.reason}`); continue; }
    r.task.reliefOf = p.id;
    r.task.tempo = 'fast';
    r.task.route = con.route;
    countSector('reliefOpened');
    world.note(f.id, 'log.pocketRelief', { n: con.units.length }, 'info');
  }
}
const reliefRest = new WeakMap<Faction, Map<number, number>>();

/**
 * REOPEN THE ROUTE (hqOps.ts): the consumer of supplyState.feedThreats. One party at a time, for the worst hit that
 * no party is on; outside the budget and not recalled by the threat ladder (it IS an answer to a threat).
 */
function reopens(world: World, f: Faction): void {
  const board = f.command.tasks;
  const live = board.list.filter((t) => t.kind === 'axis' && t.reopen !== undefined && !taskOver(t));
  if (!SECTOR_AB.ops || !HQ_OPS.reopen) { for (const t of live) cancelAxisTask(world, f, t.id); return; }
  const now = world.time;
  const hits = feedThreats(world, f.id);
  const rest = reopenRest.get(f) ?? reopenRest.set(f, []).get(f)!;
  for (const t of live) {
    const still = hits.some((h) => dist(h.at, t.reopen!) <= HQ_OPS.reopenNearM);
    if (!still) { cancelAxisTask(world, f, t.id); countSector('reopenDone'); }
    else if (t.state === 'blocked' && now - t.progressAt >= AXES.blockedCancelS) { cancelAxisTask(world, f, t.id); countSector('reopenFailed'); rest.push({ at: t.reopen!, until: now + PINCER.restS }); }
  }
  if (live.some((t) => !taskOver(t) && board.list.includes(t)) || now < (f.command.sectors?.reopenAt ?? 0)) return;
  const home = world.hqPos(f.id);
  for (const h of hits) {
    if (h.strength <= 0 || (h.state === 1 && h.units < HQ_OPS.reopenUnits) || rest.some((r) => now < r.until && dist(r.at, h.at) <= HQ_OPS.reopenNearM)) continue;
    if (f.command.sectors) f.command.sectors.reopenAt = now + AXES.everyS;
    // (from the home side of the hit, along the line to the capital)
    const d = Math.max(1, dist(h.at, home));
    const k = Math.min(1, HQ_OPS.reopenTailM / d);
    const tail = world.nav(false, 35).nearestPassable({ x: h.at.x + (home.x - h.at.x) * k, z: h.at.z + (home.z - h.at.z) * k }, 80);
    if (!tail) { countSector('reopenRefused:noWay'); continue; }
    const near = attackForce(world, f, tail, HQ_OPS.massWithinM).filter(fit).sort((p, q) => dist(p.pos, tail) - dist(q.pos, tail) || p.id - q.id);
    const unitV = valueOfForce(near.slice(0, HQ_OPS.reopenMin)) / Math.max(1, Math.min(HQ_OPS.reopenMin, near.length));
    const n = Math.max(HQ_OPS.reopenMin, Math.min(HQ_OPS.reopenMax, Math.ceil((h.strength * HQ_OPS.reopenRatio) / Math.max(1, unitV))));
    if (near.length < HQ_OPS.reopenMin || valueOfForce(near.slice(0, n)) < h.strength) { countSector('reopenRefused:noForce'); continue; }
    const con = routeContract(world, tail, h.at, near.slice(0, n), f);
    if (!con.ok || con.units.length < HQ_OPS.reopenMin) { countSector(`reopenRefused:${con.ok ? 'noWay' : con.reason}`); continue; }
    const r = openAxisTask(world, f, { points: [tail, h.at], unitIds: con.units.map((u) => u.id), manual: false, press: true });
    if (!r.ok) { countSector(`reopenRefused:${r.reason}`); continue; }
    r.task.reopen = { ...h.at };
    r.task.tempo = 'fast';
    r.task.route = con.route;
    countSector('reopenOpened');
    world.note(f.id, 'log.routeReopen', { n: con.units.length }, 'warn');
    return;
  }
}
const reopenRest = new WeakMap<Faction, { at: V2; until: number }[]>();

/**
 * A HOLDING ATTACK or a PROBE in front of sector `s` (hqOps.ts): `n` foot units of the free force near it go `fwdM`
 * forward of its stand line and hold there in contact (a standing party: `defensive`, `pin`); it ends at `holdUntil`.
 */
function openFixing(world: World, f: Faction, s: Sector, kind: 'hold' | 'probe', n: number, fwdM: number, lifeS: number, force: readonly Unit[]): boolean {
  const tail = shifted(s, s.standMid, -AXES.tailBackM);
  const face = shifted(s, s.standMid, fwdM);
  const pool = force.filter((u) => u.def.kind !== 'vehicle' && dist(u.pos, tail) <= AXES.pickWithinM).sort((x, y) => dist(x.pos, tail) - dist(y.pos, tail) || x.id - y.id).slice(0, n);
  const min = kind === 'probe' ? Math.min(2, n) : HQ_OPS.holdingMin;
  if (pool.length < min) { countSector(`${kind}Refused:noForce`); return false; }
  const con = routeContract(world, tail, face, pool);
  if (!con.ok || con.units.length < min) { countSector(`${kind}Refused:${con.ok ? 'noWay' : con.reason}`); return false; }
  const r = openAxisTask(world, f, { points: [tail, face], unitIds: con.units.map((u) => u.id), manual: false });
  if (!r.ok) { countSector(`${kind}Refused:${r.reason}`); return false; }
  setHold(r.task, 'fixing', true);
  r.task.pin = true;
  r.task.holding = kind;
  r.task.holdUntil = world.time + lifeS;
  r.task.sectorId = s.id;
  r.task.route = con.route;
  countSector(kind === 'probe' ? 'probeOpened' : 'holdingOpened');
  return true;
}

/**
 * A MAIN EFFORT THAT IS IN GOES ON (HQ_OPS.carryOn): made up from the free force and the lent reserve, on to the
 * nearest enemy place beyond that its strength allows. False: it ends on its objective (the sectors follow).
 */
function carryOn(world: World, f: Faction, t: Task): boolean {
  const B = Math.max(t.bold ?? 0, boldness(world, f));
  if (!HQ_OPS.carryOn || (t.carried ?? 0) >= Math.round(bold('carryMax', B)) || !t.pos || !t.axis || heldFor(t, 'supply')) return false;
  const from = t.pos;
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  const more = t.assigned < t.need ? attackForce(world, f, from, HQ_OPS.massWithinM).filter(fit).slice(0, t.need - t.assigned) : [];
  if (more.length > 0 && reinforceAxis(world, f, t.id, more.map((u) => u.id)) > 0) countSector('mainMadeUp');
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
  if (us.length < AXES.minUnits) return false;
  const value = valueOfForce(us);
  const prev = t.axis.length >= 2 ? t.axis[t.axis.length - 2] : world.hqPos(f.id);
  const al = Math.max(1, dist(prev, from));
  const ax = (from.x - prev.x) / al;
  const az = (from.z - prev.z) / al;
  let head: V2 | null = null;
  let hd = Infinity;
  for (const o of world.objectives) {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) continue;
    const d = dist(from, o.pos);
    if (d < 120 || d > bold('exploitM', B) || (o.pos.x - from.x) * ax + (o.pos.z - from.z) * az < d * 0.5 || d >= hd) continue;
    if (strengthAt(world, f.id, o.pos, 250) * HQ_OPS.carryRatio > value) continue;
    head = o.pos;
    hd = d;
  }
  if (!head) { countSector('carryRefused:noObjective'); return false; }
  const con = routeContract(world, from, head, us, f);
  if (!con.ok || con.units.length < us.length) { countSector(`carryRefused:${con.ok ? 'noWay' : con.reason}`); return false; }
  if (!extendAxis(world, f, t.id, head, { press: true })) { countSector('carryRefused:noWay'); return false; }
  t.carried = (t.carried ?? 0) + 1;
  t.reached = false;
  countSector('mainCarriedOn');
  return true;
}

/**
 * A MAIN EFFORT HELD AT THE CONTACT LINE (HQ_OPS.stuckS): made up from the reserve to superiority over what stands
 * there; when that is not to be had, re-aimed at an entry where its strength is superiority. True when it was re-aimed
 * (the task is another now).
 */
function stuck(world: World, f: Faction, b: NonNullable<Faction['command']['sectors']>, t: Task, live: Task[], level: number): boolean {
  const now = world.time;
  if (!HQ_OPS.redirect || !t.party || !t.axis || t.state === 'forming' || t.defensive || t.exploit || now < (t.redirectAt ?? 0) || partyHeldFor(t, now) < HQ_OPS.stuckS) return false;
  t.redirectAt = now + HQ_OPS.stuckEveryS;
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
  if (us.length === 0) return false;
  const unitV = valueOfForce(us) / us.length;
  const enemy = strengthAt(world, f.id, t.party.front, HQ_OPS.stuckR);
  // 1. The reserve is lent to the main effort first.
  const want = Math.min(HQ_OPS.mainMaxUnits, Math.ceil((enemy * HQ_OPS.massRatio) / Math.max(1, unitV)));
  if (want > us.length && level < DEFENCE.axisHoldLevel) {
    const more = attackForce(world, f, t.axis[0], HQ_OPS.massWithinM).filter(fit).slice(0, want - us.length);
    if (more.length >= Math.min(3, want - us.length) && reinforceAxis(world, f, t.id, more.map((u) => u.id)) > 0) { countSector('mainMadeUp:stuck'); return false; }
  }
  if (valueOfForce(us) >= enemy * HQ_OPS.massRatio || (t.redirected ?? 0) >= HQ_OPS.redirectMax) return false;
  // 2. Re-aimed where it IS superiority.
  return reaim(world, f, b, t, live, us, new Set(t.sectorId === undefined ? [] : [t.sectorId]), enemy, 'mainRedirected');
}

/** The concentrated effort: units for concRatio x what the defender can bring, `cap` at most; null below concMinRatio. */
function concFor(enemyV: number, unitV: number, cap: number): { units: number; ratio: number } | null {
  const units = Math.max(AXES.minUnits, Math.min(cap, Math.ceil((enemyV * HQ_OPS.concRatio) / Math.max(1, unitV))));
  const ratio = enemyV > 0 ? (units * unitV) / enemyV : Infinity;
  return ratio >= HQ_OPS.concMinRatio ? { units, ratio } : null;
}

/**
 * A MASS is a concentration: a threat record that covers more than HQ_OPS.massMaxLineShare of the side's sectors is
 * the enemy's line, not a mass on it (whole war 2026-12-24: one record of 400 - 650 units over 12 - 20 of 22 sectors
 * called off every main effort that assembled anywhere else, 11 in 160 s: `mainRecalled:massed`).
 */
function isMass(f: Faction, th: { sectors: readonly number[] }): boolean {
  const n = f.command.sectors?.list.length ?? 0;
  return HQ_OPS.massMaxLineShare <= 0 || th.sectors.length <= Math.max(3, n * HQ_OPS.massMaxLineShare);
}

/** Sectors on which a confirmed mass of the enemy stands (a threat of the ladder with at least HQ_OPS.headOnUnits known units). */
function massedOn(f: Faction): Set<number> {
  const out = new Set<number>();
  for (const th of threatsOf(f)) if (th.level >= 1 && th.units >= HQ_OPS.headOnUnits && isMass(f, th)) for (const id of th.sectors) out.add(id);
  return out;
}

/**
 * NOT HEAD ON (HQ_OPS.headOn). A main effort still assembling whose entry sector the enemy is seen to mass on is
 * re-aimed at an entry he is not massing on, where its strength is superiority: his mass came from his quiet sectors,
 * and what he sends against the sector we leave meets its screen, its block reserve and the operational reserve.
 * True when it was re-aimed.
 */
function headOn(world: World, f: Faction, b: NonNullable<Faction['command']['sectors']>, t: Task, live: Task[]): boolean {
  const now = world.time;
  if (!HQ_OPS.headOn || t.state !== 'forming' || t.sectorId === undefined || t.exploit || (t.redirected ?? 0) >= HQ_OPS.redirectMax || now - t.issuedAt < HQ_OPS.headOnAfterS || now < (t.redirectAt ?? 0)) return false;
  const massed = massedOn(f);
  if (!massed.has(t.sectorId)) return false;
  t.redirectAt = now + HQ_OPS.stuckEveryS;
  const us = (t.force ?? []).map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
  if (us.length === 0) return false;
  return reaim(world, f, b, t, live, us, new Set([...massed, t.sectorId]), Infinity, 'mainRedirected:headOn');
}

/** Re-aim main effort `t` with its own units at the best entry outside `not` where they are superiority and the known enemy is less than `enemy`. */
function reaim(world: World, f: Faction, b: NonNullable<Faction['command']['sectors']>, t: Task, live: Task[], us: Unit[], not: ReadonlySet<number>, enemy: number, what: string): boolean {
  const others = live.filter((x) => x !== t && !x.holding);
  const p = pickAxis(world, f, others, AXES.targetMaxM, not);
  if (!p || valueOfForce(us) < p.enemy * HQ_OPS.massRatio || p.enemy >= enemy) { countSector('redirectRefused:noBetter'); return false; }
  const con = routeContract(world, p.tail, p.head, us, f);
  if (!con.ok || con.units.length < AXES.minUnits || !fed(world, f, p.tail)) { countSector(`redirectRefused:${con.ok ? 'noCrossing' : con.reason}`); return false; }
  const n = (t.redirected ?? 0) + 1;
  cancelAxisTask(world, f, t.id);
  live.splice(live.indexOf(t), 1);
  const r = openAxisTask(world, f, { points: [p.tail, p.head], unitIds: con.units.map((u) => u.id), manual: false, press: true });
  if (!r.ok) { countSector(`redirectRefused:${r.reason}`); return true; }
  keepContract(world, f, r.task, con);
  r.task.sectorId = p.sector.id;
  r.task.redirected = n;
  r.task.stay = HQ_OPS.carryOn;
  b.mainSector = p.sector.id;
  live.push(r.task);
  countSector(what);
  return true;
}

/**
 * THE OPERATIONS BUDGET (hqOps.ts), the HQ's planning step with SECTOR_AB.ops: main efforts massed to superiority,
 * holding attacks beside them, a probe when no sector offers superiority. `live`: its own axes (holding ones included).
 */
function planOps(world: World, f: Faction, b: NonNullable<Faction['command']['sectors']>, live: Task[], level: number, local = false, massed = false): void {
  const now = world.time;
  const list = b.list;
  const holds = live.filter((t) => t.holding);
  const mains = live.filter((t) => !t.holding);
  // What the fixing parties saw is the sector's known strength; they end on time, a holding attack also with its main effort.
  for (const h of holds) {
    const s = list.find((x) => x.id === h.sectorId);
    if (s && h.state !== 'forming') (b.probes ??= {})[s.id] = { at: now, enemy: s.enemy };
    const over = now >= (h.holdUntil ?? 0) || !s || s.threat === 2 || (h.holding === 'hold' && mains.length === 0 && now - h.issuedAt >= HQ_OPS.probeS);
    if (!over) continue;
    cancelAxisTask(world, f, h.id);
    countSector(h.holding === 'probe' ? 'probeEnded' : 'holdingEnded');
    live.splice(live.indexOf(h), 1);
  }
  const main0 = mains.find((t) => t.sectorId !== undefined && list.some((s) => s.id === t.sectorId)) ?? mains[0];
  const near = (t: Task): Sector | undefined => list.find((s) => s.id === t.sectorId) ?? (t.axis ? [...list].sort((p, q) => dist(p.standMid, t.axis![0]) - dist(q.standMid, t.axis![0]))[0] : undefined);
  b.mainSector = main0 ? near(main0)?.id : undefined;
  if (level >= DEFENCE.axisHoldLevel) { countSector('axisIdle:threat'); return; }
  if (massed) { countSector('axisIdle:massed'); return; }
  if (now < b.axisNextAt) { countSector('axisIdle:wait'); return; }
  const force = attackForce(world, f).filter(fit);
  const engaged = live.reduce((n, t) => n + t.assigned, 0);
  // (the duel's trailer: one local counter-attack, no pincer, no holding attacks)
  const B = local ? 0 : boldness(world, f);
  const maxOps = local ? 1 : opsAllowed(force.length + engaged) + Math.round(bold('extraOps', B));
  const mainMax = !local && force.length + engaged >= AXES.secondAtUnits ? AXES.max + Math.round(bold('extraMains', B)) : 1;
  const fixing = live.filter((t) => t.holding).length;
  if (mains.length + fixing >= maxOps) { countSector('axisIdle:max'); return; }
  b.axisNextAt = now + AXES.everyS;
  const opened = (): void => { b.axisNextAt = now + HQ_OPS.everyS; };
  let weak = false;
  // 1. A MAIN EFFORT: a pincer when there is force for two arms and a junction; else one axis massed to superiority.
  if (mains.length < mainMax && force.length >= AXES.minUnits) {
    // (with great superiority: the grand envelopment before anything smaller — envelop.ts)
    if (!local && mains.length === 0 && !b.ops.some((o) => o.state !== 'done' && o.state !== 'failed')) {
      const big = planEnvelop(world, f, force);
      if (big && openEnvelop(world, f, big)) { opened(); return; }
    }
    // (HQ_OPS.concentrate: not clearly superior in total, ONE effort at 2 : 1 on its stretch, no pincer of two arms at 1 : 1)
    // (when the free force does not reach concMinRatio anywhere it plans as before: counted `concRefused`)
    let conc = HQ_OPS.concentrate && !local && mains.length === 0 && B < HQ_OPS.concBelowBold;
    // (no pincer at all while that holds: two arms at 1 : 1 are what concentration replaces; refused, ONE effort the old way)
    const onePlace = HQ_OPS.concentrate && !local && B < HQ_OPS.concBelowBold;
    const reach = local ? HQ_OPS.contractReachM : bold('targetMaxM', B);
    const notOn = HQ_OPS.headOn ? massedOn(f) : undefined;
    const poolOf = (q: AxisPick, c: boolean): Unit[] => force.filter((u) => dist(u.pos, q.tail) <= (c ? Math.max(HQ_OPS.concWithinM, bold('massWithinM', B)) : bold('massWithinM', B)))
      .sort((x, y) => dist(x.pos, q.tail) - dist(y.pos, q.tail) || x.id - y.id);
    let pc: AxisPick | null = null;
    if (conc) {
      // (the most it could bring anywhere: its best concShare, at most concMaxUnits)
      const top = Math.min(HQ_OPS.concMaxUnits, Math.ceil(force.length * HQ_OPS.concShare));
      const most = [...force].map((u) => unitValue(u)).sort((x, y) => y - x).slice(0, top).reduce((x, y) => x + y, 0);
      pc = pickAxis(world, f, mains, reach, notOn, true, most / HQ_OPS.concMinRatio);
      const pl = pc ? poolOf(pc, true) : [];
      const capC = Math.min(HQ_OPS.concMaxUnits, Math.ceil(force.length * HQ_OPS.concShare), pl.length);
      const uv = valueOfForce(pl.slice(0, Math.max(1, capC))) / Math.max(1, capC);
      const en = pc ? Math.max(pc.enemy, concEnemy(world, f, pc.sector)) : 0;
      if (!pc || capC < AXES.minUnits || !concFor(en, uv, capC)) {
        countSector(!pc ? 'concRefused:noPick' : capC < AXES.minUnits ? 'concRefused:noForce' : `concRefused:ratio${Math.round(((capC * uv) / Math.max(1, en)) * 2) / 2}`);
        conc = false;
        pc = null;
      }
    }
    if (!onePlace && !local && SECTOR_AB.pincer && mains.length === 0 && !b.ops.some((o) => o.state !== 'done' && o.state !== 'failed')) {
      const plan = planPincer(world, f, force);
      if (plan && openPincer(world, f, plan)) { opened(); return; }
    }
    // (not where he is seen to mass: HQ_OPS.headOn)
    const p = pc ?? pickAxis(world, f, mains, reach, notOn);
    if (!p) countSector('axisIdle:noPick');
    else {
      const pool = poolOf(p, conc);
      // (a decided flank: the force at hand is flankRatio x what is known on the stretch)
      // (nothing known on the stretch is not a flank: unknown is not empty)
      const stretch = p.enemy > 0 ? valueOfForce(pool) / p.enemy : 0;
      const Bf = BOLD.on && stretch >= BOLD.flankRatio && boldTotal(world, f) >= 1 ? Math.max(B, BOLD.flankBold) : B;
      const Bm = conc ? Math.max(Bf, HQ_OPS.concBold) : Bf;
      const cap = conc ? Math.min(HQ_OPS.concMaxUnits, Math.ceil(force.length * HQ_OPS.concShare), pool.length)
        : Math.min(Math.round(bold('mainMaxUnits', Bm)), Math.ceil(force.length * bold('mainShare', Bm)), pool.length);
      const unitV = valueOfForce(pool.slice(0, Math.max(1, cap))) / Math.max(1, Math.min(cap, pool.length));
      const stretchEnemy = conc ? Math.max(p.enemy, concEnemy(world, f, p.sector)) : p.enemy;
      const m = cap < AXES.minUnits ? null : conc ? concFor(stretchEnemy, unitV, cap) : massFor(p.enemy, unitV, cap, cap);
      if (conc && m) countSector(`concentrated:${Math.round(m.ratio * 5) / 5}`);
      if (!m) { countSector('axisRefused:noSuperiority'); weak = true; }
      else {
        const con = routeContract(world, p.tail, p.head, pool.slice(0, m.units), f);
        if (!con.ok) countSector(`axisRefused:${con.reason}`);
        else if (con.units.length < AXES.minUnits) countSector('axisRefused:noCrossing');
        else if (!fed(world, f, p.tail)) countSector('axisRefused:noFeed');
        else {
          const press = valueOfForce(con.units) >= p.enemy * AXES.pressRatio;
          const r = openAxisTask(world, f, { points: [p.tail, p.head], unitIds: con.units.map((u) => u.id), manual: false, press });
          countSector(r.ok ? (press ? 'axisOpened' : 'axisOpened:cautious') : `axisRefused:${r.reason}`);
          if (r.ok) {
            keepContract(world, f, r.task, con);
            r.task.sectorId = p.sector.id;
            r.task.need = Math.max(r.task.need, m.units);
            r.task.stay = HQ_OPS.carryOn && !local;
            r.task.bold = Bm;
            if (Bm > 0) countSector(`axisOpened:bold${Math.round(Bm * 4) / 4}`);
            if (local) countSector('localCounterOpened');
            b.mainSector = p.sector.id;
            opened();
            return;
          }
        }
      }
    }
  }
  // 2. HOLDING ATTACKS beside a main effort (the enemy sees them first: the feint), on the sectors with the most known
  //    enemy opposite; with no main effort possible, a PROBE at the sector with the least known enemy.
  const tails = live.map((t) => t.axis?.[0]).filter((q): q is V2 => !!q);
  const free = (s: Sector): boolean => s.threat < 2 && s.lineId === null && s.state !== 'unmanned' && s.frontId !== null && tails.every((q) => dist(q, s.standMid) >= HQ_OPS.holdingApartM);
  if (mains.length > 0) {
    const s = list.filter(free).sort((p, q) => q.enemy - p.enemy || p.id - q.id)[0];
    if (s && s.enemy > 0 && openFixing(world, f, s, 'hold', holdingUnits(force.length), HQ_OPS.holdingFwdM, HQ_OPS.holdingS, force)) opened();
    return;
  }
  // (a probe only where there is something to aim at that we are too weak for as we stand)
  if (fixing > 0 || !weak) return;
  const rested = (s: Sector): boolean => now - (b.probes?.[s.id]?.at ?? -Infinity) >= HQ_OPS.probeRestS;
  const s = list.filter((x) => free(x) && rested(x)).sort((p, q) => p.enemy - q.enemy || p.id - q.id)[0];
  if (s && openFixing(world, f, s, 'probe', HQ_OPS.probeUnits, HQ_OPS.probeFwdM, HQ_OPS.probeS, force)) opened();
}

/** Every HQ think, after the sectors' budget (command.thinkHighCommand). */
/**
 * GUNS FOLLOW THE AXIS (docs/STAGE_E_SPEC.md 4.3, point 5). Up to `SUPPORT.axisGuns` free AT guns (no sector's, or
 * standing with a held reserve) near the tail of a main effort of the HQ follow it: their place is on the line from
 * the body's head back to the tail, `axisBehindM` behind the head, and is laid again only when the head has moved
 * `axisStepM` (a trip long enough to be towed: tow.ts limbers the gun by its own rule, with no enemy near). When the
 * party's planner holds, or its line is at the objective, the guns are given the best AT place at the head
 * (supportPosts.atPost) and set up there. They are not of the party's force (no slot, no share in its counts); the
 * intent is the axis's, so a sector cannot take them back while the arm lives. They are released when it ends.
 */
const axisGunsOf = new WeakMap<Faction, Map<number, { task: number; goal: V2; set: boolean }>>();
function axisGuns(world: World, f: Faction): void {
  const reg = axisGunsOf.get(f) ?? axisGunsOf.set(f, new Map()).get(f)!;
  const mains = SUPPORT.on && SUPPORT.axisGuns > 0
    ? f.command.tasks.list.filter((t) => t.kind === 'axis' && t.manual === false && !taskOver(t) && t.mission !== 'counter' && t.shoulderOf === undefined && t.pocketId === undefined && !t.holding && !t.ring && !t.reopen && !!t.party && !!t.axis && t.state !== 'forming')
    : [];
  const n = new Map<number, number>();
  for (const [id, g] of [...reg]) {
    const u = world.unitAlive(id);
    const t = mains.find((x) => x.id === g.task);
    const mine = !!u && u.intent?.owner === 'axis' && u.intent.missionId === g.task;
    if (!u || !t || !mine || u.routing || u.manual) {
      // (SUPPORT.oneHolder: straight to a sector that wants it, never through no holder at all)
      if (u && mine && !(!u.routing && !u.manual && adoptGun(world, f, u))) transfer(u, null, 'axisGun');
      reg.delete(id);
      continue;
    }
    n.set(t.id, (n.get(t.id) ?? 0) + 1);
  }
  for (const t of mains) {
    const tail = t.axis![0];
    const have = n.get(t.id) ?? 0;
    if (have < SUPPORT.axisGuns) {
      const free = world.unitsOf(f.id).filter((u) => u.def.id === 'at_gun' && u.hp > 0 && !u.fixed && !u.routing && !u.manual && u.fortId === null && u.taskId === undefined && !reg.has(u.id)
        && (!u.intent || (u.intent.owner === 'reserve' && reserveLent.has(u))) && gunFree(world, u, 'axis')
        && dist(u.pos, tail) <= (SUPPORT.oneHolder && gunHadHolder(u) ? SUPPORT.axisNearM : SUPPORT.axisReachM))
        .sort((p, q) => dist(p.pos, tail) - dist(q.pos, tail) || p.id - q.id);
      for (const u of free.slice(0, SUPPORT.axisGuns - have)) {
        if (u.intent) transfer(u, null, 'axisGun');
        if (!transfer(u, { owner: 'axis', missionId: t.id, goal: { ...u.pos }, stance: 'march', mayHalt: 'free', successM: 20, level: hqLevel(t), orderAt: t.issuedAt }, 'axis')) continue;
        reg.set(u.id, { task: t.id, goal: { ...u.pos }, set: false });
        gunTaken(world, u, 'axis');
        countSector('axisGunJoined');
      }
    }
    const s = t.party!;
    const head = bodyHead(world, t);
    const end = t.axis![t.axis!.length - 1];
    const set = s.mode === 'hold' || dist(s.front, end) <= 90;
    const back = dist(head, tail);
    const k = Math.max(0, back - SUPPORT.axisBehindM) / Math.max(1, back);
    const follow = { x: tail.x + (head.x - tail.x) * k, z: tail.z + (head.z - tail.z) * k };
    let i = 0;
    for (const [id, g] of reg) {
      if (g.task !== t.id) continue;
      const u = world.unitAlive(id)!;
      const seat = i++;
      if (set !== g.set || (!set && dist(g.goal, follow) > SUPPORT.axisStepM)) {
        const place = { standMid: head, facing: s.facing };
        const side = (seat % 2 === 0 ? 1 : -1) * 30;
        const at = set ? atPost(world, place, seat, undefined) ?? { x: head.x - Math.cos(s.facing) * 40, z: head.z - Math.sin(s.facing) * 40 } : { x: follow.x - Math.sin(s.facing) * side, z: follow.z + Math.cos(s.facing) * side };
        g.goal = world.navFor(u).nearestPassable(at, 40) ?? at;
        g.set = set;
        countSector(set ? 'axisGunSet' : 'axisGunFollows');
      }
      if (u.intent) Object.assign(u.intent, { goal: { ...g.goal }, stance: set ? 'hold' : 'march', facing: s.facing });
    }
  }
}

export function thinkAxes(world: World, f: Faction): void {
  const b = f.command.sectors;
  const dealt = !f.isPlayer || f.autoCommand;
  stepOps(world, f);
  if (dealt) { thinkPockets(world, f); reliefs(world, f); reopens(world, f); }
  standDown(world, f);
  if (SECTOR_AB.on && SECTOR_AB.shoulders) shoulders(world, f);
  bypasses(world, f); // (as the shoulders: also for the arms of an operation the player ordered)
  if (dealt) axisGuns(world, f);
  followUp(world, f);
  const live = aiAxes(f);
  const local = !attacking(f) && localCounter(world, f);
  if (!SECTOR_AB.on || !SECTOR_AB.axes || !DRAWN_AB.axes || !b || !dealt || (!attacking(f) && !local)) {
    if (b && dealt) countSector(homeStops(f) ? 'axisIdle:homeAlarm' : `axisIdle:directive:${f.directive.kind}`);
    for (const t of live) cancelAxisTask(world, f, t.id);
    return;
  }
  // The defender's ladder, rung f: the threat against our own line holds, reduces or recalls our axes (never an ordered operation).
  const level = DEFENCE_AB.on ? pressLevel(f) : 0;
  if (level >= DEFENCE.axisReduceLevel) {
    const old = live.filter((t) => level >= DEFENCE.axisRecallLevel || world.time - t.issuedAt >= DEFENCE.axisMinLifeS);
    const forming = old.filter((t) => t.state === 'forming');
    const active = old.filter((t) => t.state !== 'forming').sort((p, q) => q.issuedAt - p.issuedAt || q.id - p.id);
    const drop = level >= DEFENCE.axisRecallLevel ? old : [...forming, ...(live.length - forming.length >= 2 ? active.slice(0, 1) : [])];
    for (const t of drop) {
      const op = b.ops.find((o) => o.arms.includes(t.id));
      // (a grand envelopment under way is recalled only for a threat of weight outside its ring: envelop.envelopRecalled)
      if (op && op.kind === 'envelop' && !envelopRecalled(f, op)) continue;
      if (op && op.kind !== 'single') recallOp(world, f, op);
      else cancelAxisTask(world, f, t.id);
      countSector('axisRecalledForThreat');
      if (live.includes(t)) live.splice(live.indexOf(t), 1);
    }
  }
  // (hqOps: what faces a mass stays: no new operation, and a main effort assembling elsewhere is called off)
  const facing = SECTOR_AB.ops && HQ_OPS.keepFacing ? threatsOf(f).filter((th) => th.level >= 1 && th.units >= HQ_OPS.headOnUnits && th.strength > th.own * HQ_OPS.keepRatio && isMass(f, th)) : [];
  if (facing.length > 0) {
    for (const t of [...live]) {
      if (t.state !== 'forming' || t.holding || b.ops.some((o) => o.arms.includes(t.id)) || (t.sectorId !== undefined && facing.some((th) => th.sectors.includes(t.sectorId!)))) continue;
      cancelAxisTask(world, f, t.id);
      countSector('mainRecalled:massed');
      live.splice(live.indexOf(t), 1);
    }
  }
  if (level < DEFENCE.axisReduceLevel) exploit(world, f);
  for (const t of [...live]) {
    if (b.ops.some((o) => o.arms.includes(t.id) && o.kind !== 'single') || t.holding) continue;
    if (t.stay && t.reached) {
      // (hqOps: the main effort is in; it goes on to the place beyond, or ends and the sectors follow)
      if (level >= DEFENCE.axisReduceLevel || local || !carryOn(world, f, t)) t.stay = false;
      continue;
    }
    if (SECTOR_AB.ops && (headOn(world, f, b, t, live) || stuck(world, f, b, t, live, level))) continue;
    if ((t.state === 'blocked' && world.time - t.progressAt >= bold('blockedCancelS', t.bold ?? 0) + 120) || supplyGivesUp(world, t)) { // (stage D hook: culminated / noSupply / cutOff for giveUpS: recalled, its units go back to their sectors)
      cancelAxisTask(world, f, t.id);
      countSector('axisBlockedRecalled');
      live.splice(live.indexOf(t), 1);
    } else if (t.axis && level < DEFENCE.axisHoldLevel && (SECTOR_AB.ops ? t.assigned < t.need && (t.state === 'forming' ? world.time - t.issuedAt <= HQ_OPS.formTopUpS : t.assigned < t.need * AXES.reinforceBelow) : t.state === 'active' && t.assigned < t.need * AXES.reinforceBelow)) {
      // (hqOps: a main effort still massing is made up to its wanted strength from the squads the quiet blocks gave back)
      const more = attackForce(world, f, t.axis[0], SECTOR_AB.ops ? HQ_OPS.massWithinM : AXES.pickWithinM).filter(fit).slice(0, t.need - t.assigned);
      if (more.length > 0) reinforceAxis(world, f, t.id, more.map((u) => u.id));
    }
  }
  if (SECTOR_AB.ops) { planOps(world, f, b, live, level, local, facing.length > 0); return; }
  if (level >= DEFENCE.axisHoldLevel) { countSector('axisIdle:threat'); return; }
  if (world.time < b.axisNextAt) return;
  const force = attackForce(world, f).filter(fit);
  const max = force.length >= AXES.secondAtUnits ? AXES.max : 1;
  if (live.length >= max) { countSector('axisIdle:max'); return; }
  if (force.length < AXES.minUnits) { countSector('axisIdle:noForce'); return; }
  b.axisNextAt = world.time + AXES.everyS;
  // A pincer when there is force for two arms and a junction to close on; else one axis.
  if (SECTOR_AB.pincer && live.length === 0 && !b.ops.some((o) => o.state !== 'done' && o.state !== 'failed')) {
    const plan = planPincer(world, f, force);
    if (plan && openPincer(world, f, plan)) return;
  }
  const p = pickAxis(world, f, live);
  if (!p) { countSector('axisIdle:noPick'); return; }
  const near = force.filter((u) => dist(u.pos, p.tail) <= AXES.pickWithinM).sort((x, y) => dist(x.pos, p.tail) - dist(y.pos, p.tail) || x.id - y.id);
  // (not more than the crossing on its way passes in time, and only where a road feeds the tail)
  const con = routeContract(world, p.tail, p.head, near.slice(0, Math.min(AXES.maxUnits, Math.ceil(force.length * AXES.forceShare))), f);
  if (!con.ok) { countSector(`axisRefused:${con.reason}`); return; }
  const units = con.units;
  if (units.length < AXES.minUnits) { countSector('axisRefused:noCrossing'); return; }
  if (!fed(world, f, p.tail)) { countSector('axisRefused:noFeed'); return; }
  // The HQ's own axis goes in as an assault where it has the numbers at its head; else its party feels its way (the front planner's cautious push).
  const press = units.reduce((v, u) => v + unitValue(u), 0) >= strengthAt(world, f.id, p.head, 250) * AXES.pressRatio;
  const r = openAxisTask(world, f, { points: [p.tail, p.head], unitIds: units.map((u) => u.id), manual: false, press });
  countSector(r.ok ? 'axisOpened' : `axisRefused:${r.reason}`);
  if (r.ok) keepContract(world, f, r.task, con);
}

// (for envelop.ts, which is one module with this one in all but the file)
export { fed as axisFed, mobile as axisMobile, keepContract, valueOfForce };
