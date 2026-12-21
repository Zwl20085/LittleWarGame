import type { CountrysideSite } from './countrysidePlacer';
import type { V2 } from './vec';

/**
 * 5.1 countryside yards and farm lanes as a "worn ground" share per terrain grid node (0..1):
 * visual data only (the ground colours yards as packed earth, keeps crops and hedges off them and
 * draws the lanes as tracks). The sim never reads it: movement, cover and LOS are unchanged.
 */

/** The grid the raster is laid on (Terrain: 4 m nodes, row-major by z). */
export interface WornGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
}

/** Lane half-width (m) and the soft edge (m) of every stamp. */
const LANE_HALF = 2.6;
const EDGE = 4;
/** Share in a yard / along a lane / round a single house's garden. */
const YARD = 0.95;
const LANE = 1;
const GARDEN = 0.6;

function stampDisc(g: WornGrid, out: Float32Array, cx: number, cz: number, r: number, v: number): void {
  const R = r + EDGE;
  const i0 = Math.max(0, Math.floor((cx - R) / g.cell));
  const i1 = Math.min(g.nx - 1, Math.ceil((cx + R) / g.cell));
  const j0 = Math.max(0, Math.floor((cz - R) / g.cell));
  const j1 = Math.min(g.nz - 1, Math.ceil((cz + R) / g.cell));
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const d = Math.hypot(i * g.cell - cx, j * g.cell - cz);
    const w = v * Math.min(1, Math.max(0, (R - d) / EDGE));
    const k = j * g.nx + i;
    if (w > out[k]) out[k] = w;
  }
}

function stampLane(g: WornGrid, out: Float32Array, pts: ReadonlyArray<V2>): void {
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2));
    for (let s = 0; s <= steps; s++) stampDisc(g, out, a.x + ((b.x - a.x) * s) / steps, a.z + ((b.z - a.z) * s) / steps, LANE_HALF, LANE);
  }
}

/** Worn share per grid node from the placed sites (yards, gardens and lanes). */
export function wornRaster(g: WornGrid, sites: ReadonlyArray<CountrysideSite>): Float32Array {
  const out = new Float32Array(g.nx * g.nz);
  for (const s of sites) {
    if (s.buildings.length > 1) stampDisc(g, out, s.x, s.z, s.yardR * 0.75, YARD);
    else stampDisc(g, out, s.x, s.z, s.yardR * 0.6, GARDEN);
    if (s.lane) stampLane(g, out, s.lane);
  }
  return out;
}

/** Lane share per grid node (the lanes alone: the ground draws them as darker earth tracks). */
export function laneRaster(g: WornGrid, sites: ReadonlyArray<CountrysideSite>): Float32Array {
  const out = new Float32Array(g.nx * g.nz);
  for (const s of sites) if (s.lane) stampLane(g, out, s.lane);
  return out;
}
