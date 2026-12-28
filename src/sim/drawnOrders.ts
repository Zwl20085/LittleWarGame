import { type Level } from './orderPriority';
import type { Faction } from './types';
import type { Task, TaskReason, TaskState } from './tasks';
import { segDist, type V2 } from './vec';

/**
 * 6.0 stage B drawn orders (docs/V6_DESIGN.md 3.2): the two objects a commander draws on the map.
 *  - A DEFENCE LINE is a polyline the infantry groups near it are to hold (groups/playerOrders.ts).
 *  - An ATTACK AXIS is a polyline from a start position (tail) to an objective (head). It is a task of kind `axis` on the
 *    task board (tasks.ts), carried out by battle groups (groups/playerOrders.ts).
 * Both are plain data on the faction (snapshot-safe) and are made through one function each (`openDefenceLine`,
 * `openAxisTask`), which the player's commands and the AI planners call alike (V6 section 1: automatic by default,
 * the player may override). This file holds only the data, the tables and the read accessors: it imports no sim logic,
 * so any module may read it.
 */

export const DRAWN = {
  /** A drawn line: shortest and longest (m, along the polyline), most vertices. */
  minLineM: 60,
  maxLineM: 1600,
  maxPoints: 24,
  /** An attack axis: shortest (m), most vertices. */
  minAxisM: 80,
  maxAxisPoints: 8,
} as const;

/** A drawn defence line (plain data on `Faction.drawn`): the infantry groups near it hold it (groups/playerOrders.ts). */
export interface DrawnLine {
  readonly id: number;
  readonly points: V2[];
  /** +1: the enemy is to the left of the drawing direction, -1: to the right (chosen away from the capital; `flip` reverses it). */
  readonly side: 1 | -1;
  readonly createdAt: number;
  /** Battle groups holding it now (groups/playerOrders.ts). */
  groups: number;
  /** The player took its last group off it: it asks for nobody else until he gives it a level or draws it anew. */
  left: boolean;
  /** orderPriority.ts: the command's level (absent: normal). */
  level?: Level;
}

export interface DrawnOrders {
  seq: number;
  lines: DrawnLine[];
}

export function drawnOf(f: Faction): DrawnOrders {
  return (f.drawn ??= { seq: 1, lines: [] });
}

/** Unit normal of segment a-b on the line's enemy side. */
export function sideNormal(a: V2, b: V2, side: number): V2 {
  const l = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  return { x: (-(b.z - a.z) / l) * side, z: ((b.x - a.x) / l) * side };
}

/** Distance from p to a polyline (m). */
export function polyDist(p: V2, pts: readonly V2[]): number {
  let d = Infinity;
  for (let i = 1; i < pts.length; i++) d = Math.min(d, segDist(p, pts[i - 1], pts[i]));
  return pts.length === 1 ? Math.hypot(p.x - pts[0].x, p.z - pts[0].z) : d;
}

export const polyLength = (pts: readonly V2[]): number => pts.slice(1).reduce((s, p, i) => s + Math.hypot(p.x - pts[i].x, p.z - pts[i].z), 0);

/** What the sector code and the UI read of an attack axis. */
export interface AttackAxisView {
  readonly id: number;
  /** Tail (start line position) ... head (objective). */
  readonly points: readonly V2[];
  readonly objective: V2;
  /** Unit ids on it now. */
  readonly force: readonly number[];
  readonly state: TaskState;
  readonly reason: TaskReason;
  readonly issuedAt: number;
  /** orderPriority.ts: the level the player gave it (default normal). */
  readonly level: Level;
  /** 6.0 battle groups: own worth : the enemy known at the tip (absent: no enemy known there). */
  readonly ratio?: number;
}

const axisView = (t: Task): AttackAxisView => ({
  id: t.id, points: t.axis, objective: t.axis[t.axis.length - 1], force: t.force,
  state: t.state, reason: t.reason, issuedAt: t.issuedAt, level: t.level ?? 'normal', ...(t.ratio !== undefined ? { ratio: t.ratio } : {}),
});

/**
 * HOOK (sector code, UI): the attack axes on a faction's task board, finished ones included until the
 * board drops them.
 */
export function attackAxes(f: Faction | undefined): AttackAxisView[] {
  return (f?.command.tasks.list ?? []).map(axisView);
}
