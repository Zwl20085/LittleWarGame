import { GOAL, STAND, MOVE_CONTRACT_AB, type WaitCause } from './goalTable';
import type { StandPoint } from './standPoint';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 a goal is a contract (docs/COMBAT_MOVEMENT.md axiom 2). The movement layer keeps one record per unit of what it was sent
 * to do and what became of it; whoever gave the order reads `goalState(unit)`. `Unit.status` stays display text.
 *
 * - `unreachable`: no ground the unit can reach lies within the order's tolerance. Known the moment the order is given; the
 *   unit still walks to the best point there is.
 * - `blocked`: the goal is good but the unit gets nowhere: no route (`route`), the stuck watchdog dropped it (`stuck`), or
 *   it made no headway for GOAL.waitS of the thing that holds it (`gate`, `column`, `halt`, `setup`, `queue`, `stall`). It ends by itself when
 *   the unit gets GOAL.headwayM on.
 * - `arrived`: standing at the stand point (which may be `movedM` from the wanted one).
 * - `moving`: everything else; `reason` then names a wait in progress, or `stopped` when the holder halted it on the way.
 */
export type GoalStateName = 'moving' | 'arrived' | 'blocked' | 'unreachable';

export interface GoalStatus {
  readonly state: GoalStateName;
  readonly reason?: string;
  /** Sim time (s) at which it came into this state (compare with world.time). */
  readonly sinceS: number;
  /** How far the stand point is from the wanted point (m). */
  readonly movedM: number;
  /** The point asked for (null = no goal yet). */
  readonly wanted: V2 | null;
}

/** The unit's goal record (`Unit.goal`); written by the movement layer only, updated in place (per-tick scratch). */
export interface GoalRecord {
  wanted: V2;
  point: V2;
  withinM: number | undefined;
  verdict: StandPoint['verdict'];
  movedM: number;
  state: GoalStateName;
  reason: string | undefined;
  since: number;
  /** False after stop(): the holder halted it; the same order resumes it. */
  walking: boolean;
  /** Where the unit last made headway, and when. */
  anchor: V2;
  anchorAt: number;
  checkedAt: number;
  retryAt: number;
  /** For the counters (goalCounters.ts). */
  readonly role: string;
  readonly capture: { readonly x: number; readonly z: number; readonly r: number } | null;
  reached: boolean;
  wasBlocked: boolean;
}

const NO_GOAL: GoalStatus = { state: 'arrived', reason: 'none', sinceS: 0, movedM: 0, wanted: null };

/** What became of the unit's last movement goal (see the file comment); `arrived` with reason `none` before its first one. */
export function goalState(u: Pick<Unit, 'goal'>): GoalStatus {
  const g = u.goal;
  if (!g) return NO_GOAL;
  const reason = !g.walking && g.state === 'moving' ? 'stopped' : g.reason;
  return { state: g.state, ...(reason ? { reason } : {}), sinceS: g.since, movedM: g.movedM, wanted: g.wanted };
}

function enter(g: GoalRecord, state: GoalStateName, reason: string | undefined, time: number): void {
  if (g.state !== state) g.since = time;
  g.state = state;
  g.reason = reason;
}

const sameGoal = (g: GoalRecord, wanted: V2): boolean => dist(g.wanted, wanted) < GOAL.sameM;

/** Why a goal is out of tolerance: nothing of its own ground near at all, or only farther off than the order allows. */
const farReason = (movedM: number): string => (movedM <= STAND.searchM ? 'out of tolerance' : 'cut off');

/** Is the record's stand point still good for `wanted` (the same point, looked up lately)? */
export const goalFresh = (world: World, g: GoalRecord, wanted: V2, withinM?: number): boolean =>
  dist(g.wanted, wanted) < 1e-6 && g.withinM === withinM && world.time - g.checkedAt < GOAL.recheckS;

/** The order `wanted` with its stand point: a new record, or the same order resumed / re-checked. Returns true for a new goal. */
export function openGoal(world: World, u: Unit, wanted: V2, sp: StandPoint, withinM: number | undefined, capture: GoalRecord['capture'], role: string): boolean {
  const time = world.time;
  const g = u.goal;
  if (g && sameGoal(g, wanted) && g.role === role) {
    if (!g.walking) {
      g.walking = true;
      g.anchorAt = time;
    }
    g.wanted = { x: wanted.x, z: wanted.z };
    g.point = sp.point;
    g.withinM = withinM;
    g.checkedAt = time;
    g.movedM = sp.movedM;
    if (g.verdict !== sp.verdict) {
      g.verdict = sp.verdict;
      if (sp.verdict === 'unreachable') enter(g, 'unreachable', farReason(sp.movedM), time);
      else if (g.state === 'unreachable') enter(g, 'moving', undefined, time);
    }
    return false;
  }
  const far = sp.verdict === 'unreachable';
  u.goal = {
    wanted: { x: wanted.x, z: wanted.z }, point: sp.point, withinM, verdict: sp.verdict, movedM: sp.movedM,
    state: far ? 'unreachable' : 'moving', reason: far ? farReason(sp.movedM) : undefined, since: time, walking: true,
    anchor: { x: u.pos.x, z: u.pos.z }, anchorAt: time, checkedAt: time, retryAt: 0, role, capture, reached: false, wasBlocked: false,
  };
  return true;
}

/** The route to the goal failed (`route`) or the watchdog dropped it (`stuck`): not planned again unchanged before GOAL.retryS. */
export function failGoal(world: World, u: Unit, reason: 'route' | 'stuck'): void {
  const g = u.goal;
  if (!g || !MOVE_CONTRACT_AB.goal) return;
  g.retryAt = world.time + GOAL.retryS;
  if (g.state === 'unreachable') return;
  g.wasBlocked = true;
  enter(g, 'blocked', reason, world.time);
}

/** Does the order `dest` repeat a goal that failed a moment ago (moveTo: leave it be)? */
export const goalRests = (world: World, u: Unit, dest: V2): boolean =>
  MOVE_CONTRACT_AB.goal && u.pathFailed && !!u.goal && world.time < u.goal.retryAt && dist(u.goal.wanted, dest) < 4;

/** stop(): the holder halted the unit. */
export function pauseGoal(u: Unit): void {
  if (u.goal) u.goal.walking = false;
}

/** At the best point of an unreachable goal: the order has failed here, as every reader of `pathFailed` / `dest` knows it. */
export function settleShort(world: World, u: Unit, g: GoalRecord): void {
  u.path = [];
  u.pathIdx = 0;
  u.pathPartial = false;
  u.pathFailed = true;
  u.dest = { ...g.wanted };
  g.retryAt = world.time + GOAL.retryS;
}

/** Is the unit's goal reported blocked (movement.ts: a wait that has timed out no longer holds off the watchdog)? */
export const goalBlocked = (u: Unit): boolean => MOVE_CONTRACT_AB.goal && u.goal?.state === 'blocked';

/** Every GOAL.checkTicks per unit, after its step: `causeOf` = what holds it now. */
export function goalTick(world: World, u: Unit, causeOf: () => WaitCause): void {
  const g = u.goal;
  if (!g || !MOVE_CONTRACT_AB.goal || (world.tick + u.id) % GOAL.checkTicks !== 0) return;
  const time = world.time;
  const still = u.path.length === 0 && !u.pathPartial;
  const d = dist(u.pos, g.point);
  if (dist(u.pos, g.anchor) > GOAL.headwayM) {
    g.anchor = { x: u.pos.x, z: u.pos.z };
    g.anchorAt = time;
    if (g.state === 'blocked') enter(g, 'moving', undefined, time);
  }
  if (still && d <= GOAL.arriveM) {
    g.reached = true;
    if (g.verdict !== 'unreachable') enter(g, 'arrived', g.verdict === 'moved' ? 'moved' : undefined, time);
    else if (!u.pathFailed && g.walking) settleShort(world, u, g);
    return;
  }
  if (g.state === 'unreachable' || !g.walking) return;
  if (g.state === 'arrived') {
    if (still && d <= GOAL.leaveM) return;
    g.anchorAt = time;
    enter(g, 'moving', undefined, time);
  }
  if (g.state === 'blocked') return;
  const cause = causeOf();
  const held = time - g.anchorAt;
  if (held >= GOAL.waitS[cause]) {
    g.wasBlocked = true;
    enter(g, 'blocked', cause, time);
  } else g.reason = held > GOAL.showWaitS ? cause : undefined;
}
