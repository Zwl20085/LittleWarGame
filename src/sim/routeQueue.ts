import { FIELD_INF } from './flowfield';
import { moveTo } from './movement';
import { NavGrid } from './nav';
import { fieldPool } from './navPool';
import type { Unit } from './types';
import type { World } from './world';

/**
 * Route-recompute cap (5.0 bridges; approved: "Yes, cap it"). After a terrain change (a bridge
 * falling or repaired, a pontoon, an engineer road) the flow fields whose search reached the
 * change are stale (nav.ts refreshArea). A unit asking one of them for a route it has not
 * searched yet does not search it on the spot (that put a whole army's re-planning into one or
 * two ticks, 200+ ms on a large map); it keeps its old route and waits in this queue.
 *
 * Each tick the queue spends at most `searchPerTick` units of search, oldest request first:
 * the field of the request at the head is rewound (if still pending) and searched until the
 * unit's start is reached, then the unit plans its route at once and leaves the queue. A
 * request the budget does not finish stays at the head and continues next tick (the search
 * resumes exactly where it stopped), so nothing behind it can overtake it and nothing starves.
 *
 * Service is skipped once after a terrain change marks fields stale (the change's own tick, or
 * the next one when the change came after this tick's service), so that tick does not also pay
 * the queue's search.
 *
 * Worst-case wait: a request waits for the search still owed by the fields of the requests ahead
 * of it, at most (rewind + one full search) = 1.25 n cells per field for an n-cell grid, at
 * `searchPerTick` per tick: ceil(1.25 n S / searchPerTick) + 2 ticks for S stale fields ahead
 * (+1 for the skipped tick of the change, once per change while waiting). Largest map:
 * n = 593 x 593 = 351 649 cells, 7 ticks per stale field ahead.
 *
 * A served unit plans with a forced moveTo, which can queue it again when its route resolves to
 * another stale field (its destination snaps to another goal cell, or a vehicle falls back to its
 * own class's grid). That re-entry goes to the back of the queue and is only served next tick
 * (each tick serves only the requests present when it starts), and every serving moves some
 * field closer to being searched as far as it was: a field stops being stale once it is (or
 * once it is searched to the end), so a unit can be re-queued only while some field it needs is
 * still being searched again, never forever.
 *
 * Deterministic: a fixed budget, FIFO order (ties impossible: one entry per unit, appended in
 * the deterministic order units ask), no clocks, no random numbers of its own. With no stale
 * field nothing is queued and every route is planned exactly as before.
 */
export const ROUTE_QUEUE = {
  /** Search per tick (cells popped; a rewind counts as `rewindShare` of the grid). */
  searchPerTick: 65536,
  /** A rewind scans the grid twice: it is charged this share of the grid's cells. */
  rewindShare: 0.25,
} as const;

interface Entry {
  readonly id: number;
  grid: NavGrid;
}

const queues = new WeakMap<World, Entry[]>();

/** Queue `u`'s route request on `grid` (it keeps its current route meanwhile). */
export function queueRoute(world: World, u: Unit, grid: NavGrid): void {
  let q = queues.get(world);
  if (!q) queues.set(world, (q = []));
  const e = q.find((x) => x.id === u.id);
  if (e) e.grid = grid;
  else q.push({ id: u.id, grid });
}

/** Units waiting for a route (tests, labs). */
export function queuedRoutes(world: World): readonly number[] {
  return (queues.get(world) ?? []).map((e) => e.id);
}

/** Is `u` waiting for a route? */
export const queuedRoute = (world: World, u: Unit): boolean => queues.get(world)?.some((e) => e.id === u.id) ?? false;

/** Once per tick (sim.ts): serve the oldest requests within the search budget. */
export function serviceRoutes(world: World): void {
  // The tick in which a terrain change marked fields stale has paid for the change already:
  // the queue's search starts with the next run.
  const pool = fieldPool(world.terrain);
  if (pool.staleMarked) {
    pool.staleMarked = false;
    return;
  }
  const q = queues.get(world);
  if (!q || q.length === 0) return;
  let budget: number = ROUTE_QUEUE.searchPerTick;
  // Only the requests present now: a unit served here that queues again waits for next tick.
  for (let n = q.length; n > 0; n--) {
    const e = q[0];
    const u = world.unitAlive(e.id);
    if (!u || !u.dest || u.rail) {
      q.shift();
      continue;
    }
    const f = e.grid.flowField(u.dest, false);
    if (f && f.stale) {
      const cell = e.grid.startCell(u.pos);
      if (f.rewindTo !== FIELD_INF || !f.isFinal(cell)) {
        if (budget <= 0) return;
        if (f.rewindTo !== FIELD_INF) {
          f.rewind();
          budget -= Math.ceil(f.n * ROUTE_QUEUE.rewindShare);
        }
        if (!f.isFinal(cell)) {
          const popped = f.settleUpTo(cell, Math.max(1, budget));
          NavGrid.expanded += popped;
          budget -= popped;
        }
        f.refreshStale();
        if (!f.isFinal(cell)) return; // its search continues next tick, still first in line
      }
    }
    q.shift();
    moveTo(world, u, u.dest, true);
  }
}
