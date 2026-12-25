import type { Level } from './orderPriority';
import type { V2 } from './vec';

/**
 * THE PLAYER'S ARROWS (attack axes; docs/V6_DESIGN.md 3.2). An arrow drawn on the map is a record on this board: a
 * polyline tail -> objective, the units on it, its level and a state reported up. The battle groups bound to it carry
 * the attack (groups/playerOrders.ts opens, steps and closes the records). Plain data: it travels in the snapshot with
 * HighCommand.
 */
export type TaskState = 'forming' | 'active' | 'blocked' | 'done' | 'failed';

/** Why an arrow is blocked or failed ('' = nothing to say). */
export type TaskReason = '' | 'stalled' | 'gone' | 'ammo' | 'cut';

export interface Task {
  readonly id: number;
  /** Tail ... objective. */
  axis: V2[];
  /** Units on it now. */
  force: number[];
  /** Its groups' worth : the enemy known at its tip (absent: no enemy known there). */
  ratio?: number;
  state: TaskState;
  reason: TaskReason;
  /** orderPriority.ts: the level the player gave it (absent: normal). */
  level?: Level;
  readonly issuedAt: number;
}

export interface TaskBoard {
  seq: number;
  list: Task[];
}

export const createTaskBoard = (): TaskBoard => ({ seq: 1, list: [] });

/** Put an arrow on the board. */
export function openTask(b: TaskBoard, axis: V2[], now: number, level?: Level): Task {
  const t: Task = { id: b.seq++, axis, force: [], state: 'forming', reason: '', issuedAt: now, ...(level ? { level } : {}) };
  b.list = [...b.list, t];
  return t;
}

export function setTask(t: Task, state: TaskState, reason: TaskReason = ''): void {
  t.state = state;
  t.reason = reason;
}
