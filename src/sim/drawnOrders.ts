import { type Level } from './orderPriority';
import type { Faction, FortKind } from './types';
import type { Task, TaskReason, TaskState } from './tasks';
import type { V2 } from './vec';

/**
 * 6.0 stage B drawn orders (docs/V6_DESIGN.md 3.2): the two objects a commander draws on the map.
 *  - A DEFENCE LINE is a polyline with a works template. It is a works order: the HQ's engineers build the template's
 *    works along it (drawnLines.ts), and it is a line to be manned (`defenceLines`, the hook for the sector code).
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
  /** Sites of one line under construction at once, and sites started per HQ think. */
  maxOpen: 4,
  startsPerThink: 3,
  /** Free engineers are called from this far (m); a site that could not start is tried again after this (s). */
  retryS: 15,
  /** An attack axis: shortest (m), most vertices. */
  minAxisM: 80,
  maxAxisPoints: 8,
} as const;

/** Works templates of a drawn defence line. */
export const DEFENCE_TEMPLATES = ['trench1', 'trench2', 'trench3', 'trench4', 'trenchMg', 'obstacle', 'gunLine', 'strongpoint', 'wire', 'wireTrench'] as const;
export type DefenceTemplate = typeof DEFENCE_TEMPLATES[number];

/** A building of the template (structures.ts kinds; prices and build times are those of rules.json). */
export type TemplateWork = Extract<FortKind, 'pillbox' | 'bunker' | 'at_emplacement'>;

/** A work repeated along the line: every `everyM`, the first at `phase` x everyM, `backM` behind the line. */
export interface WorkEvery { readonly kind: TemplateWork; readonly everyM: number; readonly phase: number; readonly backM: number }
/** A work at each end of the line: `alongM` inward from the end point, `backM` behind the line. */
export interface WorkAtEnd { readonly kind: TemplateWork; readonly alongM: number; readonly backM: number }

export interface TemplateRule {
  /** Trench level dug along the line (0 = none; 2-4 are raised by the trench-level planner, beltPlan.ts, paid as sections start). */
  readonly trench: 0 | 1 | 2 | 3 | 4;
  readonly every: readonly WorkEvery[];
  readonly ends: readonly WorkAtEnd[];
  /** Minefields end to end, this far ahead of the line (m); null = none. */
  readonly minesAheadM: number | null;
  /** 6.0 stage C: a wire belt end to end, this far ahead of the line (m); absent / null = none (wire.ts). */
  readonly wireAheadM?: number | null;
}

/**
 * The templates (one table; costs come from the works tables: fieldworks.bayCostP, rules.json structures, minefield,
 * belts.levels, engineerTable.WIRE). 6.0 stage C: barbed wire is a work of its own (wire.ts, templates `wire` and
 * `wireTrench`); a level-4 trench still brings its built-in wire (belts.levels[3].wire).
 */
export const TEMPLATE_RULES: Record<DefenceTemplate, TemplateRule> = {
  trench1: { trench: 1, every: [], ends: [], minesAheadM: null },
  trench2: { trench: 2, every: [], ends: [], minesAheadM: null },
  trench3: { trench: 3, every: [], ends: [], minesAheadM: null },
  trench4: { trench: 4, every: [], ends: [], minesAheadM: null },
  /** A plain trench with pillboxes (each has its own MG) behind it. */
  trenchMg: { trench: 1, every: [{ kind: 'pillbox', everyM: 90, phase: 0.5, backM: 12 }], ends: [], minesAheadM: null },
  obstacle: { trench: 0, every: [], ends: [], minesAheadM: 0 },
  /** Turret group: pillboxes with AT emplacements between and behind them. */
  gunLine: {
    trench: 0, minesAheadM: null, ends: [],
    every: [{ kind: 'pillbox', everyM: 70, phase: 0.5, backM: 0 }, { kind: 'at_emplacement', everyM: 140, phase: 1, backM: 16 }],
  },
  /** A cluster at each end of the line: a bunker, two pillboxes on its flanks, an AT emplacement behind. */
  strongpoint: {
    trench: 0, minesAheadM: null, every: [],
    ends: [{ kind: 'bunker', alongM: 0, backM: 0 }, { kind: 'pillbox', alongM: 22, backM: -4 }, { kind: 'pillbox', alongM: -22, backM: -4 }, { kind: 'at_emplacement', alongM: 0, backM: 20 }],
  },
  /** A wire belt alone, on the line. */
  wire: { trench: 0, every: [], ends: [], minesAheadM: null, wireAheadM: 0 },
  /** A plain trench with a wire belt in front of it. */
  wireTrench: { trench: 1, every: [], ends: [], minesAheadM: null, wireAheadM: 16 },
};

export type DrawnLineState = 'planned' | 'building' | 'blocked' | 'done';
/** Why a line is blocked ('' = it is not). */
export type DrawnLineReason = '' | 'enemy' | 'site' | 'noEngineer';

/** A drawn defence line (plain data on `Faction.drawn`). */
export interface DrawnLine {
  readonly id: number;
  readonly points: V2[];
  readonly template: DefenceTemplate;
  /** +1: the enemy is to the left of the drawing direction, -1: to the right (chosen away from the capital; `flip` reverses it). */
  readonly side: 1 | -1;
  /** Drawn by the player (false: an AI planner's). */
  readonly manual: boolean;
  readonly createdAt: number;
  /** orderPriority.ts: the command's level (absent: normal); engineers go to the line of the higher level first. */
  level?: Level;
  state: DrawnLineState;
  reason: DrawnLineReason;
  /** Sites of the template that can be built, and how many are finished. */
  sites: number;
  built: number;
  /** Price paid when it was ordered, and what of it is not yet spent on a started site (given back on cancel). */
  readonly costP: number;
  readonly costM: number;
  escrowP: number;
  escrowM: number;
  /** Engineers the player put on it (unit ids; the planner adds the nearest free ones). */
  engineers: number[];
  /** Troops are to man it. */
  man: boolean;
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

function segDist(p: V2, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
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
