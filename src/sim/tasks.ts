import { claim } from './unitIntent';
import type { Level } from './orderPriority';
import { REAR_FORCE } from './rearTable';
import type { Faction, Front, Unit } from './types';
import { dist, type V2 } from './vec';

/**
 * 5.2 the HQ's task list (docs/AI_DESIGN.md section 3). A task says what is to be done, with how much and why it
 * stands where it stands; it lives across HQ thinks and travels in the snapshot with HighCommand (plain data).
 * Part 1 carries SECURE-REAR (standing) and the occupations; the other planners move onto the same calls later:
 * openTask, setTask, joinTask / leaveTask, taskSquads. A squad has one owner: `Unit.taskId` names its task, and only
 * joinTask / leaveTask / closeTask write it.
 */
/** 6.0: 'axis' = an attack along a drawn axis (drawnAxis.ts; target `axis:<n>`, its own fields below). */
/** 6.0 stage E: 'fire' = the HQ artillery group (fireMission.ts; target `fire:group`); its guns stay line units. */
/** 6.0: 'sector' = a stretch of the front to be held (sectors.ts; target `sector:<n>`); its squads stay line squads of the front that holds it. */
export type TaskKind = 'secureRear' | 'occupy' | 'axis' | 'sector' | 'reserve' | 'operation' | 'fire';

export type TaskState = 'proposed' | 'forming' | 'enRoute' | 'active' | 'blocked' | 'done' | 'failed';

/** Why a task is blocked, failed or short ('' = nothing to say). */
export type TaskReason = '' | 'noForce' | 'unreachable' | 'stalled' | 'outmatched' | 'capitalAssault' | 'lost' | 'recalled' | 'gone' | 'stretched' | 'noCrossing' | 'noSupply' | 'culminated' | 'cutOff';

export interface Task {
  readonly id: number;
  readonly kind: TaskKind;
  /** Objective id (null = a standing task). */
  readonly target: string | null;
  readonly pos: V2 | null;
  value: number;
  /** Squads wanted, and squads on it now. */
  need: number;
  assigned: number;
  /** Known enemy strength there over (theirs + ours sent): 0 … 1. */
  risk: number;
  state: TaskState;
  reason: TaskReason;
  /** orderPriority.ts: the command's level when somebody set it (the player with `setPriority`, an HQ planner); absent: `hqLevel(t)` says (the player's: normal). */
  level?: Level;
  /** Who runs it: the HQ's ordinary planners, or the standing SECURE-REAR task. */
  owner: 'hq' | 'rear' | 'front';
  readonly issuedAt: number;
  /** Next look; for a failed task: not tried again before this. */
  reviewAt: number;
  /** Capture tasks: nearest a squad has come (m) and when it last got nearer; routes tried; stand-point set in use. */
  bestM: number;
  progressAt: number;
  reroutes: number;
  standTry: number;
  /** 6.0 axis tasks (drawnAxis.ts): the polyline tail -> objective, the unit ids on it, whether the player drew it. */
  axis?: V2[];
  force?: number[];
  /** 6.0 battle groups, a player's arrow (groups/playerOrders.ts): its groups' worth : the enemy known at its tip (absent: no enemy known there). */
  ratio?: number;
  manual?: boolean;
  /** 6.0 operations (sectorAxis.ts): an arm that waits at its tail for the other (`hold`), and says when its body is assembled (`ready`). */
  hold?: boolean;
  ready?: boolean;
  /** Stage E (firePlan.ts): the preparation for this main effort falls until then; when its body was ready; H-hour has passed; its rolling barrage was opened. */
  prepUntil?: number;
  prepReadyAt?: number;
  prepDone?: boolean;
  rolled?: boolean;
  /**
   * 6.0 P1 an intent-mode axis (drawnAxis.ts): who owns its force (an arm of an operation, a counter-stroke); its PARTY
   * (a front off the roll, planned by the front planner); the point of `axis` the party is going for; and what the
   * operation asks of the party: `press` (it goes in as an assault), `defensive` (it holds where it is: a consolidation,
   * a block, a ring), `tempo`.
   */
  mission?: 'axis' | 'counter' | 'arrow';
  party?: Front;
  leg?: number;
  press?: boolean;
  /**
   * WHY the party holds where it is (`setHold`, the one writer): its neck cannot be kept open, supply said so (culminated
   * / no supply / cut off), it is a ring, a shoulder / block, a fixing party (holding attack, probe), or the other arm
   * of its pincer is halted. `defensive` is derived: true while any reason stands. Nobody writes `defensive` directly.
   */
  holds?: HoldReason[];
  defensive?: boolean;
  tempo?: 'deliberate' | 'fast';
  /** A shoulder party of the arm with this task id (sectorAxis.shoulders): it stands on a wall of that arm's corridor. `neckHeld`: this arm was halted because its neck could not be kept open. */
  shoulderOf?: number;
  neckHeld?: boolean;
  /** The way the plan was contracted for (sectorAxis.routeContract; thinned), read by the side's own demolition verdict. */
  route?: V2[];
  /** Vehicles phased behind the deck ordered at `deckAt` (they join when their grid has a way); asked again at `laterAt`. */
  later?: number[];
  deckAt?: V2;
  laterAt?: number;
  /** No new shoulder is asked for this arm before this (a refused one costs a contract). */
  shoulderAt?: number;
  /** Bypasses this party has made (bypassTable.ts), when it may look for the next, and whether this standing party is the screen one left. */
  bypassed?: number;
  bypassAt?: number;
  screen?: boolean;
  /** Group 3 marks: the pinning party of a pincer; an arm that was already followed by an exploitation; an exploitation. */
  pin?: boolean;
  /** hqOps.ts: a holding attack or a probe of the HQ (it fixes by fire and ends at `holdUntil`), the sector it stands before; the main effort's wanted strength; a pocket's relief (the pocket's id). */
  holding?: 'hold' | 'probe';
  holdUntil?: number;
  sectorId?: number;
  reliefOf?: number;
  /** hqOps.ts: the party that reopens a line of communication (the hit it goes for). */
  reopen?: V2;
  /** hqOps.BOLD: how bold this arm was ordered (0 at parity .. 1): its assembling time, the ratio it goes in at, the losses it is kept on with. */
  bold?: number;
  exploited?: boolean;
  /** hqOps.ts: how often this main effort went on to a place beyond the one it took; how often it was re-aimed, and when the HQ next looks at it. */
  carried?: number;
  redirected?: number;
  redirectAt?: number;
  exploit?: boolean;
  /** An arm that does not end on its objective (its operation has a sequel: the rings of a pincer); it reports `reached` instead. */
  stay?: boolean;
  reached?: boolean;
  /** A pocket's party (pocketCommand.ts): the pocket it is of (supplyField Pocket.id), its ring (all-round defence) and since when, and its break-out. */
  pocketId?: number;
  ring?: { centre: V2; r: number };
  ringSince?: number;
  breakout?: boolean;
}

export interface TaskBoard {
  seq: number;
  list: Task[];
}

export const createTaskBoard = (): TaskBoard => ({ seq: 1, list: [] });

/** `bestM` before anyone set out. */
export const NO_WAY_YET = 1e9;

export const taskOver = (t: Task): boolean => t.state === 'done' || t.state === 'failed';

export interface TaskSpec {
  readonly kind: TaskKind;
  readonly target: string | null;
  readonly pos: V2 | null;
  readonly value: number;
  readonly need: number;
  readonly owner: Task['owner'];
}

/** Put a task on the board. It replaces a finished one on the same target and goes on from that one's stand points. */
export function openTask(b: TaskBoard, spec: TaskSpec, now: number): Task {
  const old = b.list.find((t) => t.kind === spec.kind && t.target === spec.target);
  const t: Task = {
    ...spec, pos: spec.pos ? { ...spec.pos } : null, id: b.seq++, assigned: 0, risk: 0, state: 'proposed', reason: '', issuedAt: now, reviewAt: now,
    bestM: NO_WAY_YET, progressAt: now, reroutes: 0, standTry: old?.state === 'failed' ? old.standTry + 1 : 0,
  };
  b.list = [...b.list.filter((x) => x !== old), t];
  return t;
}

export type HoldReason = 'neck' | 'supply' | 'ring' | 'shoulder' | 'fixing' | 'partner';
/** Add or lift ONE reason for the party of `t` to hold; `defensive` (and `neckHeld`) follow. True when something changed. */
export function setHold(t: Task, why: HoldReason, on: boolean): boolean {
  const has = !!t.holds?.includes(why);
  if (has !== on) t.holds = on ? [...(t.holds ?? []), why] : t.holds!.filter((x) => x !== why);
  t.defensive = (t.holds?.length ?? 0) > 0;
  if (why === 'neck') t.neckHeld = on;
  return has !== on;
}
export const heldFor = (t: Task, why: HoldReason): boolean => !!t.holds?.includes(why);
/** `blocked` back to `active`, by the layer whose reason blocked it; never while supply holds the party (only supply lifts its own verdict). */
export function unblock(t: Task, by: 'supply' | 'march'): boolean {
  if (t.state !== 'blocked') return false;
  const supply = t.reason === 'culminated' || t.reason === 'noSupply' || t.reason === 'cutOff';
  if (by === 'supply' ? !supply : supply || heldFor(t, 'supply')) return false;
  setTask(t, 'active');
  return true;
}

export function setTask(t: Task, state: TaskState, reason: TaskReason = ''): void {
  t.state = state;
  t.reason = reason;
}

/** The task under way on `target`, if any. */
export const liveTask = (b: TaskBoard, target: string): Task | undefined => b.list.find((t) => t.target === target && !taskOver(t));

/** Did a task on `target` fail so lately that it is not to be tried again yet? */
export const taskRests = (b: TaskBoard, target: string, now: number): boolean => b.list.some((t) => t.target === target && t.state === 'failed' && now < t.reviewAt);

export const standingTask = (b: TaskBoard, kind: TaskKind): Task | undefined => b.list.find((t) => t.kind === kind && t.target === null);

/** Drop finished tasks; failed ones stay (they remember what was tried) while `keep` says their target is still open. */
export function pruneTasks(b: TaskBoard, keep: (target: string) => boolean): void {
  b.list = b.list.filter((t) => t.target === null || (t.state !== 'done' && (t.state !== 'failed' || keep(t.target))));
}

/** The task squad `u` belongs to (none once another planner gave it a different role). */
export function taskOf(f: Faction, u: Unit): Task | undefined {
  if (u.taskId === undefined || (u.opRole !== 'occupy' && u.opRole !== 'line')) return undefined;
  const t = f.command.tasks.list.find((x) => x.id === u.taskId);
  return t && u.opRole === roleOf(t.kind) ? t : undefined;
}

/** The role a task's squads carry: a sector's squads stay line squads, every other task's are a detachment. */
export const roleOf = (kind: TaskKind): Unit['opRole'] => (kind === 'sector' || kind === 'reserve' || kind === 'operation' || kind === 'fire' ? 'line' : 'occupy');

/** Is `u` on SECURE-REAR's own force? Finisher, duel, binding orders and the standing garrison leave it alone. */
export const rearSquad = (f: Faction, u: Unit): boolean => u.opRole === 'occupy' && taskOf(f, u)?.owner === 'rear';

export function joinTask(t: Task, u: Unit): void {
  if (t.kind === 'sector') {
    u.taskId = t.id;
    return;
  }
  if (!claim(u, 'detach')) return;
  u.opRole = 'occupy';
  u.opObjective = t.target;
  u.opTarget = null;
  u.taskId = t.id;
  if (u.behavior === 'rally') u.behavior = 'advance';
}

/** Back to its front. */
export function releaseSquad(u: Unit): void {
  u.taskId = undefined;
  if (u.opRole !== 'occupy') return;
  u.opRole = 'line';
  u.opObjective = null;
  u.opTarget = null;
}

/** Another planner takes `u`: its task is told why it is short. Call before the role changes. */
export function leaveTask(f: Faction, u: Unit, reason: TaskReason): void {
  const t = taskOf(f, u);
  u.taskId = undefined;
  if (!t || taskOver(t)) return;
  t.assigned = Math.max(0, t.assigned - 1);
  setTask(t, 'blocked', reason);
}

/** Squads by task id; a squad whose role was changed by somebody else, or whose task has left the board, is struck off. */
export function taskSquads(units: Iterable<Unit>, b: TaskBoard): Map<number, Unit[]> {
  const out = new Map<number, Unit[]>();
  const kinds = new Map(b.list.map((t) => [t.id, t.kind]));
  for (const u of units) {
    if (u.taskId === undefined) continue;
    const kind = kinds.get(u.taskId);
    if (u.hp <= 0 || kind === undefined || u.opRole !== roleOf(kind)) {
      u.taskId = undefined;
      continue;
    }
    const list = out.get(u.taskId);
    if (list) list.push(u);
    else out.set(u.taskId, [u]);
  }
  return out;
}

export function closeTask(t: Task, squads: readonly Unit[], state: 'done' | 'failed', reason: TaskReason, reviewAt: number): void {
  for (const u of squads) releaseSquad(u);
  t.assigned = 0;
  t.reviewAt = reviewAt;
  setTask(t, state, reason);
}

/** A rear party squad with a trip worth a truck (liftRide.offerMoveLift). */
export const rearRide = (f: Faction, u: Unit): boolean =>
  u.taskId !== undefined && u.opTarget !== null && dist(u.pos, u.opTarget) >= REAR_FORCE.rideMinTripM && rearSquad(f, u);
