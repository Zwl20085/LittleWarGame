import { TRENCH_NAV } from './formationTable';
import { NAV_CELL, navBase, type NavBase } from './navPool';
import { Ground, type Terrain } from './terrain';
import type { Fort } from './types';
import { clamp, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1: finished trench bays on the vehicle nav grids (trucks stood across trenches). A bay marks
 * the nav cells within TRENCH_NAV.bandM of its line (never road cells) in the terrain's NavBase
 * (`trench`, a count, so overlapping bays add and remove cleanly); the vehicle grids' cellCost
 * multiplies those cells by their class's trenchCost. Once per TRENCH_NAV.syncSeconds the mask is
 * compared with the finished, standing trench forts, and each bay that appeared or went away goes
 * through the existing terrain-change refresh (world.onTerrainChanged -> NavGrid.refreshArea on
 * every built grid). Polling keeps every place that finishes, damages or clears a work untouched.
 * Deterministic: forts in array order, ids only.
 */

interface Applied { readonly cells: readonly number[]; readonly a: V2; readonly b: V2 }
interface MaskState { world: World | null; readonly applied: Map<number, Applied>; nextAt: number; /** Counts the changes of the mask. */ rev: number }

const states = new WeakMap<Terrain, MaskState>();

function stateOf(terrain: Terrain): MaskState {
  let s = states.get(terrain);
  if (!s) {
    s = { world: null, applied: new Map(), nextAt: 0, rev: 0 };
    states.set(terrain, s);
  }
  return s;
}

/** Nav cells (indices) within TRENCH_NAV.bandM of segment a-b, road cells excluded. */
export function trenchCells(base: NavBase, a: V2, b: V2): number[] {
  const r = TRENCH_NAV.bandM;
  const i0 = clamp(Math.floor((Math.min(a.x, b.x) - r) / NAV_CELL), 0, base.nx - 1);
  const i1 = clamp(Math.ceil((Math.max(a.x, b.x) + r) / NAV_CELL), 0, base.nx - 1);
  const j0 = clamp(Math.floor((Math.min(a.z, b.z) - r) / NAV_CELL), 0, base.nz - 1);
  const j1 = clamp(Math.ceil((Math.max(a.z, b.z) + r) / NAV_CELL), 0, base.nz - 1);
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const out: number[] = [];
  for (let j = j0; j <= j1; j++) {
    for (let i = i0; i <= i1; i++) {
      const k = j * base.nx + i;
      if (base.ground[k] === Ground.Road || base.ground[k] === Ground.Water) continue;
      const px = i * NAV_CELL - a.x;
      const pz = j * NAV_CELL - a.z;
      const t = l2 > 0 ? clamp((px * dx + pz * dz) / l2, 0, 1) : 0;
      if ((px - dx * t) ** 2 + (pz - dz * t) ** 2 <= r * r) out.push(k);
    }
  }
  return out;
}

/** Add (+1) or remove (-1) one bay's band in the terrain's mask; returns the cells. Low level (tests). */
export function markTrench(terrain: Terrain, a: V2, b: V2, delta: 1 | -1): number[] {
  const base = navBase(terrain);
  const cells = trenchCells(base, a, b);
  for (const k of cells) base.trench[k] = Math.max(0, base.trench[k] + delta);
  return cells;
}

const isNavTrench = (f: Fort): boolean => f.kind === 'trench' && f.hp > 0 && f.progress >= 1 && !!f.start && !!f.end;

/** Re-sync the mask with the world's finished trench bays (rate-limited); refreshes the grids round each change. */
export function syncTrenchNav(world: World): void {
  const s = stateOf(world.terrain);
  if (s.world !== world) resetFor(world, s);
  if (world.time < s.nextAt) return;
  s.nextAt = world.time + TRENCH_NAV.syncSeconds;
  const live = new Set<number>();
  for (const f of world.forts) {
    if (!isNavTrench(f)) continue;
    live.add(f.id);
    if (s.applied.has(f.id)) continue;
    const a = f.start!;
    const b = f.end!;
    s.applied.set(f.id, { cells: markTrench(world.terrain, a, b, 1), a, b });
    refreshBand(world, a, b);
  }
  for (const [id, ap] of s.applied) {
    if (live.has(id)) continue;
    const base = navBase(world.terrain);
    for (const k of ap.cells) base.trench[k] = Math.max(0, base.trench[k] - 1);
    s.applied.delete(id);
    refreshBand(world, ap.a, ap.b);
  }
}

/** The mask as it is now, and a number that changes with it; and the staff's copy of it (staff.ts: before the grids are refreshed). */
export const trenchRev = (terrain: Terrain): number => states.get(terrain)?.rev ?? 0;
export const trenchMask = (terrain: Terrain): Uint8Array => navBase(terrain).trench;
export const copyTrenchMask = (terrain: Terrain, mask: Uint8Array): void => navBase(terrain).trench.set(mask);

/** A new world on a terrain that carried another world's bays: clear them first. */
function resetFor(world: World, s: MaskState): void {
  const base = navBase(world.terrain);
  for (const ap of s.applied.values()) {
    for (const k of ap.cells) base.trench[k] = Math.max(0, base.trench[k] - 1);
    if (s.world) refreshBand(world, ap.a, ap.b);
  }
  s.applied.clear();
  s.world = world;
  s.nextAt = 0;
}

function refreshBand(world: World, a: V2, b: V2): void {
  stateOf(world.terrain).rev++;
  const r = TRENCH_NAV.bandM;
  world.onTerrainChanged?.({ x: Math.min(a.x, b.x) - r, z: Math.min(a.z, b.z) - r }, { x: Math.max(a.x, b.x) + r, z: Math.max(a.z, b.z) + r });
}

/** Is p on a nav cell crossed by a finished trench bay (no parking for vehicles)? */
export function onTrenchCell(terrain: Terrain, p: V2): boolean {
  const base = navBase(terrain);
  const i = clamp(Math.round(p.x / NAV_CELL), 0, base.nx - 1);
  const j = clamp(Math.round(p.z / NAV_CELL), 0, base.nz - 1);
  return base.trench[j * base.nx + i] > 0;
}

/** Rings (nav cells) searched for a parking point off a trench band. */
const OFF_TRENCH_RINGS = 3;

/**
 * A vehicle's goal on a trench band moves to the nearest cell centre off it (passable for `nav`, no
 * house, same connected ground) within OFF_TRENCH_RINGS cells; else it stays (the route still works,
 * trench cells are only costly).
 */
export function offTrench(world: World, nav: { passableXZ(x: number, z: number): boolean; regionAt(p: V2): number }, p: V2): V2 {
  if (!onTrenchCell(world.terrain, p)) return p;
  const base = navBase(world.terrain);
  const ci = Math.round(p.x / NAV_CELL);
  const cj = Math.round(p.z / NAV_CELL);
  const region = nav.regionAt(p);
  for (let r = 1; r <= OFF_TRENCH_RINGS; r++) {
    let best: V2 | null = null;
    let bd = Infinity;
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= base.nx || j >= base.nz || base.trench[j * base.nx + i] > 0) continue;
        const q = { x: i * NAV_CELL, z: j * NAV_CELL };
        if (!nav.passableXZ(q.x, q.z) || world.terrain.buildingH(q.x, q.z) > 0 || nav.regionAt(q) !== region) continue;
        const d = (q.x - p.x) ** 2 + (q.z - p.z) ** 2;
        if (d < bd) { bd = d; best = q; }
      }
    }
    if (best) return best;
  }
  return p;
}
