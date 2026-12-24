import type { GoalRecord } from './goalState';
import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';
import { isSupplyTruck } from './formulas';

/** 5.2 what became of the movement goals of one role (goalState.ts); each goal counts once, by what it ended as. */
export interface GoalCount {
  /** Goals given (the same order repeated or drifting a little is one goal). */
  issued: number;
  /** Ended or standing at the stand point within the order's tolerance. */
  arrived: number;
  /** Own ground exists near the wanted point, but only outside the order's tolerance. */
  movedOutside: number;
  /** No own ground near it at all. */
  unreachable: number;
  /** Was blocked at some time (no route, dropped by the watchdog, a wait that timed out). */
  blocked: number;
  /** Goals of a capture errand (an `occupy` role with an objective) that ended inside / short of its capture radius, or called off on the way. */
  captureInside: number;
  captureShort: number;
  captureOff: number;
}

const empty = (): GoalCount => ({ issued: 0, arrived: 0, movedOutside: 0, unreachable: 0, blocked: 0, captureInside: 0, captureShort: 0, captureOff: 0 });
const counts = new WeakMap<World, Map<string, GoalCount>>();

/** The role a goal is counted under. */
export const goalRole = (u: Unit): string =>
  u.manual ? 'manual' : isSupplyTruck(u.def) ? 'truck' : u.opRole === 'line' && u.spearhead ? 'spearhead' : u.opRole;

function add(to: GoalCount, g: GoalRecord, u: Unit): void {
  if (g.verdict === 'unreachable') {
    if (g.reason === 'cut off') to.unreachable++;
    else to.movedOutside++;
  } else if (g.reached) to.arrived++;
  if (g.wasBlocked) to.blocked++;
  if (!g.capture) return;
  if (dist(u.pos, g.capture) <= g.capture.r) to.captureInside++;
  else if (g.reached || g.state === 'blocked' || g.state === 'unreachable') to.captureShort++;
  else to.captureOff++;
}

/** A new goal was given to `u`; `old` = the one it replaces. */
export function countGoal(world: World, u: Unit, old: GoalRecord | undefined, role: string): void {
  let m = counts.get(world);
  if (!m) counts.set(world, (m = new Map()));
  const row = (r: string): GoalCount => {
    const c = m.get(r) ?? empty();
    m.set(r, c);
    return c;
  };
  if (old) add(row(old.role), old, u);
  row(role).issued++;
}

/** Counts per role since the start of the match, the goals of living units included as they stand now. Read-only. */
export function goalCounters(world: World): Readonly<Record<string, Readonly<GoalCount>>> {
  const out: Record<string, GoalCount> = {};
  for (const [r, c] of counts.get(world) ?? []) out[r] = { ...c };
  for (const u of world.units.values()) if (u.goal && u.hp > 0) add((out[u.goal.role] ??= empty()), u.goal, u);
  return out;
}

/** The counters as text lines, one per role (scripts/quickwar, labs). */
export function goalCounterLines(world: World): readonly string[] {
  const rows = Object.entries(goalCounters(world)).sort(([a], [b]) => (a < b ? -1 : 1));
  return rows.map(([r, c]) => {
    const capture = c.captureInside + c.captureShort + c.captureOff > 0 ? ` | capture: inside ${c.captureInside}, short ${c.captureShort}, called off ${c.captureOff}` : '';
    return `${r.padEnd(10)} issued ${c.issued}, arrived ${c.arrived}, outside ${c.movedOutside}, unreachable ${c.unreachable}, blocked ${c.blocked}${capture}`;
  });
}
