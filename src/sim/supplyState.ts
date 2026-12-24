import { nearestStock } from './settlements';
import { removeUnit } from './damage';
import { cellOf, readCell, supplyField, type Pocket, type SupplyField } from './supplyField';
import { unitValue } from './strength';
import { missionsOf } from './supplyMission';
import { capitalRoute, feedRouteIn, routeDist } from './supplyNet';
import { SUPPLY_AB, SUPPLY_NET } from './supplyTable';
import { setHold, setTask, taskOver, unblock, type Task, type TaskReason } from './tasks';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/**
 * 6.0 stage D, step 3: THE STATES DRIVE BEHAVIOUR (docs/SUPPLY_DESIGN.md 2.5, 5.2, 5.6). One reader of the trace for
 * units and operations; everything here is switched by `SUPPLY_AB.states` (and `.surrender`, `.culmination`).
 *
 *   unit state   FULL (ground open), STRETCHED (interdicted), CUT (no way home over ground that is not denied). A
 *                change holds `holdS` before it counts; CUT's penalties start `graceS` later. The owner's rule: being
 *                cut off kills nobody. Fire and movement slow (table), no morale is regained in the field, and a
 *                vehicle cut off for `vehicleFuelS` in a pocket without stock does not move (it still fires).
 *   surrender    a BROKEN squad (routing) in a SEALED pocket that somebody holds shut does not rally: after
 *                `surrenderAfterS` of rout with morale under `surrenderMorale` it lays down its arms. It is removed,
 *                booked as lost by cause `surrendered` and as prisoners taken by the pocket's captor.
 *   retreat      `rearOf`: on linked ground nothing changes (the old rules: toward the capital); a unit cut off
 *                falls back, routs, walks home and relocates to its pocket's centre of mass, with no pocket on
 *                record to the nearest source on its own ground. (No walk along the feed route is built.)
 *   operations   a party (an axis task) whose mission has run down (`culminateAmmo` for `culminateS`) while less
 *                comes than it uses is `blocked: culminated`, one with no truck route `noSupply`, one in a sealed
 *                pocket `cutOff`: it halts and holds (Task.defensive), and goes on when it is fed again
 *                (`resumeAmmo`). After `giveUpS` the operations layer may recall it (supplyGivesUp, read by
 *                sectorAxis.ts). pocketCommand.ts owns what a cut-off body then does.
 */
export const SUPPLY_STATE = {
  holdS: 10,
  graceS: 30,
  /** Fire interval x by state (STRETCHED, CUT after grace): foot / MG / AT / tanks, mortar, howitzer. Not stacked with the low-ammunition multiplier: the larger counts. */
  interval: { other: [1, 1.25], mortar: [1.25, 1.5], howitzer: [1.5, 2] } as Record<string, readonly [number, number]>,
  /** Move speed x in CUT (after grace): foot and towed, vehicles. */
  cutMoveFoot: 0.85,
  cutMoveVehicle: 0.7,
  /** A vehicle CUT this long (s) in a pocket with less than vehicleFuelStock cargo inside does not move. */
  vehicleFuelS: 240,
  vehicleFuelStock: 5,
  /** Surrender: routing this long (s) in a sealed pocket with a captor, morale under surrenderMorale, seal at least surrenderSeal. */
  surrenderAfterS: 8,
  surrenderMorale: 45,
  surrenderSeal: 1,
  /** A party culminates when its mean ammunition is under culminateAmmo for culminateS while it is given less than it uses; it goes on above resumeAmmo; noSupply after noRouteS without a truck route. */
  culminateAmmo: 0.25,
  culminateS: 40,
  resumeAmmo: 0.45,
  noRouteS: 45,
  /** The operations layer may recall a party blocked by supply for this long (s). */
  giveUpS: 180,
  /** A rout goes this far back along the feed route (m). */
  retreatM: 320,
  /** The DRY mark (Unit.supplyMark bit 2): ammunition below this and nothing has reached the unit. */
  dryAmmo: 0.3,
  /** Works (fixed units; SUPPLY_AB.works): share of a load regained per second on FULL / STRETCHED / CUT ground (was 0.012 from nothing everywhere), taken from the nearest own stock within worksStockM (none there: the STRETCHED rate, unpaid: the crew's own carrying). */
  worksRefill: [0.012, 0.006, 0] as readonly number[],
  worksStockM: 900,
  /** Posture (SUPPLY_AB.posture). The army's aggression x (1 - stretchedAggr x share STRETCHED - cutAggr x share CUT), not below aggrFloor. */
  stretchedAggr: 0.5,
  cutAggr: 1,
  aggrFloor: 0.25,
  /** A front with this share of its armed units CUT (past the grace) does not start a push. */
  holdFrontShare: 0.5,
  /** A STRETCHED unit is handed ammunition at this share of its rate. */
  stretchedRefill: 0.5,
  /** A threat whose head is within this of an interdicted or cut feed route of ours is a SERIOUS threat for the defender's ladder (m). */
  feedThreatM: 260,
  /** `feedThreats`: hits on feed routes nearer than this are one record (m); the known enemy within feedEnemyM of a hit is its cause. */
  feedMergeM: 220,
  feedEnemyM: 300,
} as const;

export type SupplyLevel = 0 | 1 | 2; // FULL, STRETCHED, CUT
interface UnitState { level: SupplyLevel; since: number; want: SupplyLevel; wantSince: number; routSince: number; pocket: number; /** In a SEALED pocket that has a captor (the surrender's conditions). */ caught: boolean }
const states = new WeakMap<Unit, UnitState>();
const blank = (now: number): UnitState => ({ level: 0, since: now, want: 0, wantSince: now, routSince: -1, pocket: 0, caught: false });

export const statesOn = (): boolean => SUPPLY_AB.field && SUPPLY_AB.states;

/** The supply level of `u`: 0 FULL, 1 STRETCHED, 2 CUT (as held for `holdS`). */
export const supplyLevel = (u: Unit): SupplyLevel => (statesOn() ? (states.get(u)?.level ?? 0) : 0);
/** CUT and past the grace: the penalties count. */
function cutNow(u: Unit, now: number): boolean {
  const s = states.get(u);
  return !!s && s.level === 2 && now - s.since >= SUPPLY_STATE.graceS;
}
export const isCutOff = (world: World, u: Unit): boolean => statesOn() && cutNow(u, world.time);
/** What `Unit.supplyRatio` carries (the one writer, convoy.convoySecond, asks): FULL 1, STRETCHED 0.5, CUT 0. */
export const stateRatio = (u: Unit): number => [1, 0.5, 0][supplyLevel(u)];

/** Fire interval x of the supply state (combat.intervalMul takes the larger of this and the low-ammunition factor). */
export function supplyIntervalMul(world: World, u: Unit): number {
  if (!statesOn()) return 1;
  const s = states.get(u);
  if (!s || s.level === 0) return 1;
  const row = SUPPLY_STATE.interval[u.def.id] ?? SUPPLY_STATE.interval.other;
  return s.level === 2 && world.time - s.since >= SUPPLY_STATE.graceS ? row[1] : row[0];
}

/** Move speed x of the supply state; 0: a vehicle out of fuel. */
export const supplyMoveMul = (world: World, u: Unit): number => supplyMoveMulAs(world, u, u.def.kind === 'vehicle');
/** The same for `u` taken as a vehicle or not (a gun behind its tow truck is one: movement.speedOf, tow.towStep). */
export function supplyMoveMulAs(world: World, u: Unit, vehicle: boolean): number {
  if (!statesOn()) return 1;
  const s = states.get(u);
  if (!s || s.level !== 2 || world.time - s.since < SUPPLY_STATE.graceS) return 1;
  if (!vehicle) return SUPPLY_STATE.cutMoveFoot;
  if (!isSupplyTruck(u.def) && world.time - s.since >= SUPPLY_STATE.vehicleFuelS && s.pocket < 0) return 0;
  return SUPPLY_STATE.cutMoveVehicle;
}
/** A vehicle that stands for want of fuel. */
export const outOfFuel = (world: World, u: Unit): boolean => u.def.kind === 'vehicle' && supplyMoveMul(world, u) === 0;

const dryTold = new WeakMap<Unit, V2 | null>();
/**
 * B3: a vehicle with no fuel STANDS, and says so (movement.moveStep asks before it tries to walk): status
 * `status.noFuel`, its owner is told once, and again for every new destination it is given while dry (the answer to a
 * player's move order). True: the step is skipped and the stuck watchdog must not count it (the order is kept: the
 * vehicle drives on when it is fed).
 */
export function noFuelStop(world: World, u: Unit, wantsMove: boolean): boolean {
  if (u.def.kind !== 'vehicle' || !statesOn()) return false;
  if (!outOfFuel(world, u)) { if (dryTold.has(u)) dryTold.delete(u); return false; }
  u.status = 'status.noFuel';
  const told = dryTold.get(u);
  const dest = wantsMove || u.dest ? u.dest : null;
  if (told === undefined || (dest && (!told || dist(told, dest) > 20))) {
    dryTold.set(u, dest ? { x: dest.x, z: dest.z } : (told ?? null));
    world.note(u.owner, 'log.noFuel', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'warn');
  }
  return true;
}

/** Does a broken squad here lay down its arms instead of rallying (morale.ts asks before it lets a rout end)? */
export function holdsNoRally(world: World, u: Unit): boolean {
  if (!statesOn() || !SUPPLY_AB.surrender) return false;
  const s = states.get(u);
  // (only where it could surrender: sealed, with a captor. A body cut off by a blown bridge with nobody round it rallies as anywhere.)
  return !!s && s.level === 2 && s.caught && s.routSince >= 0 && u.morale < SUPPLY_STATE.surrenderMorale + 10 && world.time - s.since >= SUPPLY_STATE.graceS;
}

function surrender(world: World, u: Unit, p: Pocket): void {
  removeUnit(world, u, 'surrendered', p.captor); // (damage.ts: the one door beside applyDamage)
  world.note(u.owner, 'log.surrendered', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'warn');
  if (p.captor >= 0) world.note(p.captor, 'log.prisoners', { x: Math.round(u.pos.x), z: Math.round(u.pos.z) }, 'info');
}

interface Verdict { reason: TaskReason; since: number }
interface PartyWatch { lowSince: number; noRouteSince: number; verdict: Verdict | null; halted: boolean }
const watches = new WeakMap<Task, PartyWatch>();
const alerted = new WeakMap<Faction, Map<number, number[]>>();

/** Blocked by supply (and which reason), or null. */
export function supplyVerdict(t: Task): TaskReason | null {
  return watches.get(t)?.verdict?.reason ?? null;
}
/** May the operations layer recall this party: blocked by supply for `giveUpS`? (sectorAxis.ts reads it.) */
export function supplyGivesUp(world: World, t: Task): boolean {
  if (!statesOn() || !SUPPLY_AB.culmination) return false;
  const v = watches.get(t)?.verdict;
  return !!v && world.time - v.since >= SUPPLY_STATE.giveUpS;
}

function judgeParties(world: World, f: Faction): void {
  if (!SUPPLY_AB.culmination) return;
  const board = f.command.tasks;
  if (!board) return;
  const now = world.time;
  const fd = supplyField(world, f.id);
  for (const m of missionsOf(world, f.id).values()) {
    if (m.kind !== 'party' || !m.key.startsWith('p')) continue;
    const t = board.list.find((x) => x.id === Number(m.key.slice(1)));
    if (!t || t.kind !== 'axis' || taskOver(t) || t.pocketId !== undefined) continue;
    let w = watches.get(t);
    if (!w) watches.set(t, (w = { lowSince: -1, noRouteSince: -1, verdict: null, halted: false }));
    const starving = m.meanAmmo < SUPPLY_STATE.culminateAmmo && m.givenRate < m.useRate;
    w.lowSince = starving ? (w.lowSince < 0 ? now : w.lowSince) : -1;
    w.noRouteSince = !m.fed ? (w.noRouteSince < 0 ? now : w.noRouteSince) : -1;
    let sealed = false;
    if (fd && m.trace === 2) { const k = readCell(fd, m.mid); const pid = k >= 0 ? fd.pocketId[k] : 0; sealed = pid > 0 && fd.pockets[pid - 1].sealed; }
    const reason: TaskReason | null = sealed ? 'cutOff' : w.noRouteSince >= 0 && now - w.noRouteSince >= SUPPLY_STATE.noRouteS ? 'noSupply' : w.lowSince >= 0 && now - w.lowSince >= SUPPLY_STATE.culminateS ? 'culminated' : null;
    if (reason) {
      if (!w.verdict || w.verdict.reason !== reason) {
        w.verdict = { reason, since: w.verdict?.since ?? now };
        // B3: the PLAYER's own arrow is never halted by supply: he is told, and it goes on
        if (t.manual) { world.note(f.id, `log.axis.${reason}`, { n: t.id }, 'warn'); continue; }
        // it halts where it is and holds (drawnAxis: a defensive party stands and is not "stalled")
        setHold(t, 'supply', true); // (one reason of several: tasks.setHold; the neck / ring / partner holds are the operations layer's)
        w.halted = true;
        setTask(t, 'blocked', reason);
        world.note(f.id, `log.axis.${reason}`, { n: t.id }, 'warn');
      }
    } else if (w.verdict && m.fed && (m.meanAmmo >= SUPPLY_STATE.resumeAmmo || w.verdict.reason !== 'culminated')) {
      // fed again: it goes on
      setHold(t, 'supply', false);
      w.halted = false;
      w.verdict = null;
      if (unblock(t, 'supply')) t.progressAt = now; // (only a block that supply made)
    }
  }
}

/** Once a second from sim.step (after the field's tick): unit states, surrender, the verdict on parties. */
export function supplyStateSecond(world: World): void {
  if (!statesOn()) return;
  const now = world.time;
  const fields: (SupplyField | null)[] = world.factions.map((f) => (f.alive ? supplyField(world, f.id) : null));
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed) continue;
    const fd = fields[u.owner];
    if (!fd) continue;
    let s = states.get(u);
    if (!s) states.set(u, (s = blank(now)));
    const k = u.rail?.stage === 'aboard' ? -2 : readCell(fd, u.pos);
    const want: SupplyLevel = k === -2 ? 0 : k < 0 ? 2 : (Math.min(2, fd.trace[k]) as SupplyLevel);
    if (want !== s.want) { s.want = want; s.wantSince = now; }
    if (s.level !== s.want && now - s.wantSince >= SUPPLY_STATE.holdS) { s.level = s.want; s.since = now; }
    const pid = k >= 0 ? fd.pocketId[k] : 0;
    const p = pid > 0 ? fd.pockets[pid - 1] : null;
    // pocket: 0 none, +id a pocket with stock, -id one without (vehicles run dry)
    s.pocket = p ? (p.stockSp >= SUPPLY_STATE.vehicleFuelStock ? p.id : -p.id) : s.level === 2 ? -1 : 0;
    s.caught = !!p && p.sealed && p.captor >= 0 && p.sealQuality >= SUPPLY_STATE.surrenderSeal;
    s.routSince = u.routing ? (s.routSince < 0 ? now : s.routSince) : -1;
    if (SUPPLY_AB.surrender && p && s.level === 2 && u.routing && s.caught
      && now - s.since >= SUPPLY_STATE.graceS && now - s.routSince >= SUPPLY_STATE.surrenderAfterS && u.morale < SUPPLY_STATE.surrenderMorale && !isSupplyTruck(u.def)) surrender(world, u, p);
  }
  for (const f of world.factions) {
    if (!f.alive) continue;
    judgeParties(world, f);
    // alerts: a sealed pocket of ours is new / gone (and its captor is told)
    const fd = fields[f.id];
    if (!fd) continue;
    let seen = alerted.get(f);
    if (!seen) alerted.set(f, (seen = new Map()));
    const live = new Set<number>();
    for (const p of fd.pockets) {
      if (!p.sealed || p.armed < SUPPLY_NET.pocketMinUnits) continue;
      live.add(p.id);
      if (seen.has(p.id)) { seen.set(p.id, p.units.slice()); continue; }
      if (now - p.since < SUPPLY_STATE.holdS) { live.delete(p.id); continue; }
      seen.set(p.id, p.units.slice());
      world.note(f.id, 'log.pocketFormed', { n: p.units.length, x: Math.round(p.centre.x), z: Math.round(p.centre.z) }, 'alert');
      if (p.captor >= 0) world.note(p.captor, 'log.enemyPocket', { n: p.units.length, x: Math.round(p.centre.x), z: Math.round(p.centre.z) }, 'info');
    }
    // gone: relieved when most of those who were in it still live, destroyed otherwise
    for (const [id, units] of [...seen]) {
      if (live.has(id)) continue;
      seen.delete(id);
      const left = units.filter((u) => world.unitAlive(u)).length;
      world.note(f.id, left * 2 >= units.length ? 'log.pocketRelieved' : 'log.pocketDestroyed', { n: left }, left * 2 >= units.length ? 'info' : 'alert');
    }
  }
}

/**
 * Where a routed or withdrawing unit goes (tacticsFallback.routPoint asks first): in a cut pocket the pocket's centre
 * of mass; else `retreatM` back along its line of communication toward the capital (round denied ground). Null: no field, or no route
 * (the old rule then: toward the capital).
 */
export function retreatToward(world: World, u: Unit): V2 | null {
  if (!statesOn() || !SUPPLY_AB.retreat) return null;
  const fd = supplyField(world, u.owner);
  if (!fd) return null;
  const k = readCell(fd, u.pos);
  const pid = k >= 0 ? fd.pocketId[k] : 0;
  if (pid > 0 && fd.pockets[pid - 1].sealed) return fd.pockets[pid - 1].centre;
  if (k < 0 || fd.trace[k] === 2) return null;
  // (the line of communication from the capital, not the nearest depot: that may lie forward)
  let r = capitalRoute(world, u.owner, fd, u.pos);
  if (!r.ok) r = feedRouteIn(fd, u.pos);
  if (!r.ok || r.path.length < 2) return null;
  let left: number = SUPPLY_STATE.retreatM;
  for (let i = r.path.length - 1; i > 0; i--) {
    const seg = dist(r.path[i], r.path[i - 1]);
    if (seg >= left) { const t = left / Math.max(1, seg); return { x: r.path[i].x + (r.path[i - 1].x - r.path[i].x) * t, z: r.path[i].z + (r.path[i - 1].z - r.path[i].z) * t }; }
    left -= seg;
  }
  return r.path[0];
}

/** Is the ground at `p` cut off from `f`'s capital (reinforcements and lifts are not sent there: cityai.ts, liftRide.ts)? */
export function cutAt(world: World, f: number, p: V2): boolean {
  if (!statesOn()) return false;
  const fd = supplyField(world, f);
  if (!fd) return false;
  const k = readCell(fd, p);
  return k < 0 || fd.trace[k] === 2;
}

// ---- posture: lowered intents by supply state (docs/SUPPLY_DESIGN.md 5.6; switch SUPPLY_AB.posture) ----

interface Posture { at: number; aggr: number; cutByFront: Map<number, number> }
const postures = new WeakMap<Faction, Posture>();
function postureOf(world: World, f: Faction): Posture {
  let p = postures.get(f);
  if (p && p.at === Math.floor(world.time)) return p;
  let n = 0;
  let stretched = 0;
  let cut = 0;
  const all = new Map<number, number>();
  const cutN = new Map<number, number>();
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0 || u.fixed || u.primary === null || isSupplyTruck(u.def)) continue;
    n++;
    const lv = supplyLevel(u);
    if (lv === 1) stretched++;
    const isCut = lv === 2 && cutNow(u, world.time);
    if (isCut) cut++;
    all.set(u.frontId, (all.get(u.frontId) ?? 0) + 1);
    if (isCut) cutN.set(u.frontId, (cutN.get(u.frontId) ?? 0) + 1);
  }
  const aggr = n > 0 ? Math.max(SUPPLY_STATE.aggrFloor, 1 - (SUPPLY_STATE.stretchedAggr * stretched + SUPPLY_STATE.cutAggr * cut) / n) : 1;
  const cutByFront = new Map<number, number>();
  for (const [id, k] of all) cutByFront.set(id, (cutN.get(id) ?? 0) / k);
  postures.set(f, (p = { at: Math.floor(world.time), aggr, cutByFront }));
  return p;
}
const postureOn = (): boolean => statesOn() && SUPPLY_AB.posture;

/** The army's aggression x of its supply state (command.ts: one multiplier). 1 with the switch off. */
export const supplyAggression = (world: World, f: Faction): number => (postureOn() ? postureOf(world, f).aggr : 1);
/** Front `frontId` of `f` holds: half its armed units are cut off (frontSpear.ts: no new push; a bound order still counts). */
export const supplyHoldsFront = (world: World, f: Faction, frontId: number): boolean =>
  postureOn() && (postureOf(world, f).cutByFront.get(frontId) ?? 0) >= SUPPLY_STATE.holdFrontShare;
/** The share of its rate a unit is handed ammunition at (convoy.handOver): STRETCHED half. */
export const supplyRefillMul = (u: Unit): number => (postureOn() && supplyLevel(u) === 1 ? SUPPLY_STATE.stretchedRefill : 1);

/**
 * The defender's reader (defence.ts, one hook in the threat level): the enemy body whose head is at `head` stands on a
 * feed route of ours that the field already calls interdicted or cut. Such a threat is SERIOUS whatever its size: the
 * ladder then commits the operational reserve against it (which reopens the route), and its withdraw-before-closure
 * rules see it.
 */
export function feedHit(world: World, f: number, head: V2 | null): boolean {
  if (!postureOn() || !head) return false;
  for (const m of missionsOf(world, f).values()) {
    if (m.trace === 0 || m.route.length < 2) continue;
    // (not the last neckLookM before the supply point: an enemy there is the mission's own front, not a threat to its feed)
    let n = m.route.length;
    for (let left: number = SUPPLY_NET.neckLookM; n > 2 && left > 0; n--) left -= dist(m.route[n - 1], m.route[n - 2]);
    if (routeDist(n === m.route.length ? m.route : m.route.slice(0, n), head) <= SUPPLY_STATE.feedThreatM) return true;
  }
  return false;
}

/**
 * Works consume supply (docs/SUPPLY_DESIGN.md 2.6; supply.supplyTick's fixed branch asks). Under the old rule, still in force
 * with SUPPLY_AB.works off, a fixed unit regained 1.2 % of a load per second from nothing, wherever it stood. By this one, by the state of its ground: FULL twice that, drawn
 * from the nearest own stock; STRETCHED today's rate; CUT nothing: what it holds is all it has, then it is silent.
 * False: the switch is off and the caller keeps the old rule.
 */
export function worksRefill(world: World, u: Unit, seconds: number): boolean {
  if (!statesOn() || !SUPPLY_AB.works) return false;
  if (u.ammo >= 1) return true;
  const fd = supplyField(world, u.owner);
  const k = fd ? readCell(fd, u.pos) : -1;
  let lv = !fd ? 0 : k < 0 ? 2 : Math.min(2, fd.trace[k]);
  let rate = SUPPLY_STATE.worksRefill[lv];
  if (rate <= 0) return true;
  const want = Math.min(1 - u.ammo, rate * seconds);
  const sp = want * u.def.supplyDemand;
  const from = lv === 0 ? nearestStock(world, u.owner, u.pos, sp, SUPPLY_STATE.worksStockM) : null;
  if (lv === 0 && !from) { lv = 1; rate = SUPPLY_STATE.worksRefill[1]; }
  const add = Math.min(1 - u.ammo, rate * seconds);
  if (from) from.stock -= add * u.def.supplyDemand;
  u.ammo += add;
  return true;
}

/**
 * A place where a feed route of ours is interdicted or cut, with the known enemy that does it (docs/SUPPLY_DESIGN.md
 * 5.10). For the operations layer: the material of an operation "reopen the route". Read-only.
 */
export interface FeedThreat {
  /** The middle of the stretch of route the enemy holds or has under fire, and its length along the route (m). */
  readonly at: V2;
  readonly lengthM: number;
  /** 1 interdicted (under fire: trucks cross at half capacity), 2 cut (denied ground on the line of communication). */
  readonly state: 1 | 2;
  /** The known hostile armed units within feedEnemyM of it (ids), their number, value (strength.unitValue) and the faction most of them belong to (-1: none known). */
  readonly enemies: readonly number[];
  readonly strength: number;
  readonly by: number;
  /** The missions (supplyMission keys) whose line of communication runs through it, and those of them with no truck route left at all. */
  readonly missions: readonly string[];
  readonly unfed: readonly string[];
  /** Armed units of ours in those missions. */
  readonly units: number;
}
const feedThreatCache = new WeakMap<World, { tick: number; by: (FeedThreat[] | undefined)[] }>();

/**
 * Where `f`'s lines of communication are interdicted or cut now, worst first (cut before interdicted, then by the
 * units behind it). The line of a mission is its capital route over the BARE map (the road it would use with no
 * enemy about): the stretches of it that lie on ground the field calls denied or under fire are the hits. Cached for
 * the second. Empty with the states or the missions off.
 */
export function feedThreats(world: World, f: number): readonly FeedThreat[] {
  if (!statesOn()) return [];
  let c = feedThreatCache.get(world);
  if (!c || c.tick !== world.tick) feedThreatCache.set(world, (c = { tick: world.tick, by: [] }));
  const had = c.by[f];
  if (had) return had;
  const out: { at: V2; lengthM: number; state: 1 | 2; missions: string[]; unfed: string[]; units: number }[] = [];
  const fd = supplyField(world, f);
  if (fd) for (const m of missionsOf(world, f).values()) {
    if (m.count <= 0) continue;
    const path = capitalRoute(world, f, null, m.mid).path;
    let run: V2[] = [];
    let worst: 1 | 2 = 1;
    const close = (): void => {
      if (run.length === 0) return;
      let len = SUPPLY_NET.stepM;
      for (let i = 1; i < run.length; i++) len += dist(run[i - 1], run[i]);
      const at = run[Math.floor(run.length / 2)];
      // (the last stretch before the mission's own body is its front, not a threat to its feed)
      if (dist(at, m.mid) > SUPPLY_STATE.feedThreatM) {
        const o = out.find((x) => dist(x.at, at) <= SUPPLY_STATE.feedMergeM);
        if (o) { o.missions.push(m.key); if (!m.fed) o.unfed.push(m.key); o.units += m.count; if (worst > o.state) o.state = worst; o.lengthM = Math.max(o.lengthM, len); }
        else out.push({ at: { x: at.x, z: at.z }, lengthM: len, state: worst, missions: [m.key], unfed: m.fed ? [] : [m.key], units: m.count });
      }
      run = [];
      worst = 1;
    };
    for (const p of path) {
      const d = fd.deny[cellOf(fd.grid, p)];
      if (d !== 0) { run.push(p); if (d === 2) worst = 2; } else close();
    }
    close();
  }
  const list: FeedThreat[] = out.map((o) => {
    const ids: number[] = [];
    let strength = 0;
    const per = new Map<number, number>();
    for (const u of world.spatial.query(o.at.x, o.at.z, SUPPLY_STATE.feedEnemyM + o.lengthM / 2)) {
      if (u.hp <= 0 || u.primary === null || u.routing || !world.isHostile(f, u.owner) || !world.knows(f, u)) continue;
      ids.push(u.id);
      strength += unitValue(u);
      per.set(u.owner, (per.get(u.owner) ?? 0) + 1);
    }
    ids.sort((a, b) => a - b);
    let by = -1;
    for (const [k, n] of per) if (by < 0 || n > per.get(by)! || (n === per.get(by)! && k < by)) by = k;
    return { ...o, enemies: ids, strength, by };
  }).sort((a, b) => b.state - a.state || b.units - a.units || a.at.x - b.at.x || a.at.z - b.at.z);
  c.by[f] = list;
  return list;
}

/**
 * B2 (stage D review): where "the rear" is for a unit that is CUT OFF. The older rules all took the capital for it
 * (a hurt unit walks to the capital zone, a squad falls back toward the capital's exit, a crew sites its gun on the
 * capital's side, an empty unit walks to a stock), and never asked the trace: from a pocket that is a walk into the
 * ring. For a unit on ground with no way home: the middle of its pocket; with no pocket on record, the nearest own
 * source on its own ground; else where it stands. NULL for a unit on linked ground (the old rule is right there) and
 * with the states off. One helper, called by behaviorUtil.homeFor (every fall-back bound), behavior.ts (the hurt
 * unit's retreat), crewai.ts (the gun's rear) and settlements.rearmDuty (through `sameGround`).
 */
export function rearOf(world: World, u: Unit): V2 | null {
  if (!statesOn() || !SUPPLY_AB.retreat) return null;
  const fd = supplyField(world, u.owner);
  if (!fd) return null;
  const k = readCell(fd, u.pos);
  if (k >= 0 && fd.comp[k] === fd.home) return null;
  const pid = k >= 0 ? fd.pocketId[k] : 0;
  if (pid > 0) return fd.pockets[pid - 1].centre;
  let best: V2 | null = null;
  let bd = Infinity;
  if (k >= 0) for (const s of fd.sources) {
    if (fd.comp[s.cell] !== fd.comp[k]) continue;
    const d = dist(s.pos, u.pos);
    if (d < bd) { bd = d; best = s.pos; }
  }
  return best ?? { x: u.pos.x, z: u.pos.z };
}

/** `a` and `b` lie on the same ground of `f` (no denied ground or water between them on foot); true with the field off. */
export function sameGround(world: World, f: number, a: V2, b: V2): boolean {
  if (!statesOn()) return true;
  const fd = supplyField(world, f);
  if (!fd) return true;
  const ka = readCell(fd, a);
  const kb = readCell(fd, b);
  return ka < 0 || kb < 0 || fd.comp[ka] === fd.comp[kb];
}
