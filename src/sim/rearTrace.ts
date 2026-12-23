import { rearPlaces, takeable } from './rearSet';
import type { Faction, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 debug counters: what happens to each open place behind a side's front line, HQ think by HQ think, and when
 * it is taken. Observation only (nothing in the sim reads it); off unless a tool sets REAR_TRACE.on. The quick-war
 * tool prints `rearTraceOf(world)`.
 */
export const REAR_TRACE = { on: false };

export type RearEvent =
  /** Per HQ think and open place. */
  | 'issued' | 'working' | 'skipCap' | 'skipRange' | 'skipPool' | 'skipThreat' | 'skipRetry' | 'finisher'
  /** Per squad taken off the job. */
  | 'homeGuard' | 'interrupted' | 'expired' | 'outside' | 'failed';

export interface RearTraceRow {
  readonly faction: number;
  readonly place: string;
  readonly kind: string;
  /** Distance from the capital (m). */
  readonly homeM: number;
  /** When it was first seen open behind the line, and when it became ours (-1 = still open). */
  readonly since: number;
  takenAt: number;
  /** Hostile owner's at some time. */
  enemyHeld: boolean;
  readonly n: Partial<Record<RearEvent, number>>;
}

interface TraceState { readonly rows: Map<string, RearTraceRow>; readonly sets: Map<number, Set<string>> }

const states = new WeakMap<World, TraceState>();

function stateOf(world: World): TraceState {
  let s = states.get(world);
  if (!s) {
    s = { rows: new Map(), sets: new Map() };
    states.set(world, s);
  }
  return s;
}

/** Once per HQ think: note the open places behind `f`'s line and the ones taken since. */
export function traceRearThink(world: World, f: Faction): void {
  if (!REAR_TRACE.on) return;
  const st = stateOf(world);
  const set = rearPlaces(world, f, st.sets.get(f.id) ?? new Set());
  st.sets.set(f.id, set);
  for (const o of world.objectives) {
    const key = `${f.id}:${o.id}`;
    const row = st.rows.get(key);
    if (row) {
      if (o.owner === f.id) row.takenAt = row.takenAt < 0 ? world.time : row.takenAt;
      else if (o.owner >= 0) row.enemyHeld = true;
    } else if (set.has(o.id) && takeable(world, f.id, o)) {
      st.rows.set(key, { faction: f.id, place: o.id, kind: o.kind, homeM: Math.round(dist(world.hqPos(f.id), o.pos)), since: world.time, takenAt: -1, enemyHeld: o.owner >= 0, n: {} });
    }
  }
}

/** Count `ev` for place `id` of side `f` when it is a traced rear place that is still open. */
export function traceRear(world: World, f: number, id: string | null, ev: RearEvent): void {
  if (!REAR_TRACE.on || !id) return;
  const row = states.get(world)?.rows.get(`${f}:${id}`);
  if (row && row.takenAt < 0) row.n[ev] = (row.n[ev] ?? 0) + 1;
}

/** Count `ev` for the place squad `u` was on its way to take. */
export function traceSquad(world: World, u: Unit, ev: RearEvent): void {
  if (REAR_TRACE.on && u.opRole === 'occupy') traceRear(world, u.owner, u.opObjective, ev);
}

export const rearTraceOf = (world: World): RearTraceRow[] => [...(states.get(world)?.rows.values() ?? [])];
