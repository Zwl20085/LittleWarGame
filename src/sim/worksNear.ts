import type { Fort } from './types';
import type { World } from './world';

/** Side of a cell, and how far round a point `worksNear` answers for (the widest question: trenchSlots.refreshTrenchSlot). */
const CELL_M = 32;
export const WORKS_NEAR_M = 40;
const NONE: readonly Fort[] = [];

interface Grid { n: number; last: Fort | undefined; cells: Map<number, Fort[]> }
const grids = new WeakMap<World, Grid>();
const key = (i: number, j: number): number => i * 4096 + j;

/**
 * Every work whose centre may lie within WORKS_NEAR_M of (x, z), in the order of `world.forts`; the caller tests the
 * distance, the state and the owner. Each unit asks this several times a second, and late in a war there are hundreds of
 * works. A work never moves, so the grid stands until one is added (always at the end of the list) or taken away.
 */
export function worksNear(world: World, x: number, z: number): readonly Fort[] {
  const forts = world.forts;
  const n = forts.length;
  if (n === 0) return NONE;
  let g = grids.get(world);
  if (!g || g.n !== n || g.last !== forts[n - 1]) {
    g = { n, last: forts[n - 1], cells: new Map() };
    for (const f of forts) {
      const i1 = Math.floor((f.pos.x + WORKS_NEAR_M) / CELL_M);
      const j1 = Math.floor((f.pos.z + WORKS_NEAR_M) / CELL_M);
      for (let i = Math.floor((f.pos.x - WORKS_NEAR_M) / CELL_M); i <= i1; i++) {
        for (let j = Math.floor((f.pos.z - WORKS_NEAR_M) / CELL_M); j <= j1; j++) {
          const at = g.cells.get(key(i, j));
          if (at) at.push(f); else g.cells.set(key(i, j), [f]);
        }
      }
    }
    grids.set(world, g);
  }
  return g.cells.get(key(Math.floor(x / CELL_M), Math.floor(z / CELL_M))) ?? NONE;
}
