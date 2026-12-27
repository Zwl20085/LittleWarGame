import { CAPITAL_CITY_R } from '../sim/capitalRoads';
import { capitalSquare } from '../sim/capitalTown';
import type { Building, Terrain } from '../sim/terrain';

/**
 * The streets of the towns as the picture needs them, from the grids the sim laid them out on (`Terrain.streetGrids`): terraced
 * houses round square blocks, on a grid of its own angle. Villages are organic clusters and get no grid.
 */

export interface TownGrid {
  readonly x: number;
  readonly z: number;
  /** Grid rotation: grid +u axis = (cos ang, sin ang), +v = (−sin ang, cos ang). */
  readonly ang: number;
  /** Block centres at −half + k·cell along u and v. */
  readonly half: number;
  readonly cell: number;
  readonly block: number;
  readonly street: number;
  /** Radius the streets are clipped to (m). */
  readonly reach: number;
  readonly kind: 'town' | 'city' | 'capital';
  /** Street centre lines, world space: [x0, z0, x1, z1] per segment. */
  readonly streets: Float32Array;
  /** Town square at a central crossing (world x, z, radius m), or null when none is free. */
  readonly square: { x: number; z: number; r: number } | null;
  /** 6.0 a capital is built round its avenues and ring roads (sim/capitalTown.ts): their middles, [x0, z0, x1, z1] each; it has no street grid (`streets` empty, `cell` CAPITAL_CELL). */
  readonly avenues: Float32Array | null;
  /** Buildings within the town radius. */
  readonly buildings: readonly Building[];
}

/**
 * The street surfaces (setts, kerbs, pavements: terrainMaterial.ts, the snow on them, the lamps) are drawn for a street of so
 * much of the width the towns have: 14 m of setts and 5 m of pavement either side in a street of 36 m from front to front, and
 * front gardens.
 */
export const STREET_SCALE = 0.5;
/**
 * `cell` of a town without a street grid: no street line falls within its reach. The terrain shader knows a capital by it
 * (terrainMaterial.ts), and by what it is more than this how deep the suburbs round the city are (m).
 */
export const CAPITAL_CELL = 4096;
/** The roads of a capital are paved and lit this far from its middle (m; terrainMaterial.ts: 110 m into the suburbs). */
export const CAPITAL_PAVED_M = CAPITAL_CITY_R + 110;
/** Square radius (m): the crossing plus a ring of paving. */
const SQUARE_R = 13;

/** Distance (m) from (x, z) to a building's drawn footprint (0 inside). */
function footprintDist(b: Building, x: number, z: number): number {
  const dx = x - b.x;
  const dz = z - b.z;
  const cs = Math.cos(b.rot);
  const sn = Math.sin(b.rot);
  const lx = Math.abs(dx * cs - dz * sn) - b.w / 2;
  const lz = Math.abs(dx * sn + dz * cs) - b.d / 2;
  return Math.hypot(Math.max(0, lx), Math.max(0, lz));
}

export function townGrids(t: Terrain): TownGrid[] {
  const out: TownGrid[] = [];
  for (const town of t.def.towns) {
    const kind = town.kind ?? (town.buildings > 40 ? 'town' : 'village');
    if (kind === 'village') continue;
    const bs = t.buildings.filter((b) => Math.hypot(b.x - town.x, b.z - town.z) < town.r + 12);
    if (kind === 'capital') {
      const segs: number[] = [];
      for (const l of t.def.roads) for (let i = 1; i < l.length; i++) if (segDist([l[i - 1].x, l[i - 1].z, l[i].x, l[i].z], 0, town.x, town.z) < town.r) segs.push(l[i - 1].x, l[i - 1].z, l[i].x, l[i].z);
      out.push({ x: town.x, z: town.z, ang: 0, half: town.r, cell: CAPITAL_CELL + Math.max(0, town.r * 0.97 - CAPITAL_CITY_R), block: CAPITAL_CELL, street: 0, reach: town.r * 0.97, kind, streets: new Float32Array(0), square: capitalSquare(t.def, town), avenues: new Float32Array(segs), buildings: bs });
      continue;
    }
    const plan = t.streetGrids.find((g) => g.x === town.x && g.z === town.z);
    if (!plan) continue;
    const { ang, block } = plan;
    const cell = block + plan.street;
    // (its middle is a crossing: terrain.layoutSettlement)
    const half = (Math.ceil(town.r / cell) - 0.5) * cell;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    // (a street at the very edge has houses on one side only: the paving ends before it)
    const last = Math.floor(town.r / cell) * cell;
    const reach = last > town.r * 0.8 ? last - 8 : town.r * 0.97;
    const segs: number[] = [];
    const lines: number[] = [];
    for (let u = -half - cell / 2; u <= half + cell / 2; u += cell) if (Math.abs(u) < reach - 8) lines.push(u);
    for (const u of lines) {
      const l = Math.sqrt(reach * reach - u * u);
      // Along v at fixed u, and along u at fixed v (the grid is square).
      segs.push(town.x + u * ca + l * sa, town.z + u * sa - l * ca, town.x + u * ca - l * sa, town.z + u * sa + l * ca);
      segs.push(town.x - u * sa - l * ca, town.z + u * ca - l * sa, town.x - u * sa + l * ca, town.z + u * ca + l * sa);
    }
    // The square: a central crossing, as wide as the houses around it allow (8.5–13 m).
    let square: TownGrid['square'] = null;
    let best = -Infinity;
    for (const u of lines) {
      for (const v of lines) {
        const d = Math.hypot(u, v);
        const px = town.x + u * ca - v * sa;
        const pz = town.z + u * sa + v * ca;
        let r = SQUARE_R;
        for (const b of bs) r = Math.min(r, footprintDist(b, px, pz) - 0.8);
        if (r < 7.5 || d > town.r * 0.75) continue;
        const score = r * 4 - d * 0.15;
        if (score <= best) continue;
        best = score;
        square = { x: px, z: pz, r };
      }
    }
    out.push({ x: town.x, z: town.z, ang, half, cell, block, street: plan.street, reach, kind: kind as TownGrid['kind'], streets: new Float32Array(segs), square, avenues: null, buildings: bs });
  }
  return out;
}

/** Distance from (x, z) to segment k (4 floats) of `segs`. */
export function segDist(segs: Float32Array | readonly number[], k: number, x: number, z: number): number {
  const ax = segs[k];
  const az = segs[k + 1];
  const dx = segs[k + 2] - ax;
  const dz = segs[k + 3] - az;
  const l2 = dx * dx + dz * dz;
  const u = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * dx + (z - az) * dz) / l2)) : 0;
  return Math.hypot(x - (ax + dx * u), z - (az + dz * u));
}

/** Far value of the town-square distance (m). */
export const SQUARE_FAR = 40;

/**
 * Per grid-node town attributes for the terrain shader, 5 floats per node:
 * [u', v', cell, inside, square] where (u', v') are grid coordinates shifted so street centre
 * lines fall on multiples of `cell` (affine in x, z, so the GPU interpolates them exactly and
 * the fragment shader computes crisp street distances), `cell` = 0 outside towns, `inside` =
 * reach − distance from the town centre (m, negative beyond the streets' end), `square` =
 * distance to the town-square centre minus its radius plus 13 m (SQUARE_FAR when far).
 */
export function townField(t: Terrain, grids: readonly TownGrid[]): Float32Array {
  const nx = t.nx;
  const nz = t.nz;
  const out = new Float32Array(nx * nz * 5);
  for (let k = 0; k < nx * nz; k++) out[k * 5 + 4] = SQUARE_FAR;
  for (const g of grids) {
    const r = g.reach + 24;
    const ca = Math.cos(g.ang);
    const sa = Math.sin(g.ang);
    const off = g.half + g.cell / 2;
    const i0 = Math.max(0, Math.floor((g.x - r) / t.cell));
    const i1 = Math.min(nx - 1, Math.ceil((g.x + r) / t.cell));
    const j0 = Math.max(0, Math.floor((g.z - r) / t.cell));
    const j1 = Math.min(nz - 1, Math.ceil((g.z + r) / t.cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const dx = i * t.cell - g.x;
        const dz = j * t.cell - g.z;
        const k = (j * nx + i) * 5;
        const u = dx * ca + dz * sa;
        const v = -dx * sa + dz * ca;
        out[k] = u + off;
        out[k + 1] = v + off;
        out[k + 2] = g.cell;
        out[k + 3] = g.reach - Math.hypot(dx, dz);
        // Stored relative to a 13 m square so the shader's fixed ring radius fits any size.
        if (g.square) out[k + 4] = Math.min(out[k + 4], Math.hypot(i * t.cell - g.square.x, j * t.cell - g.square.z) - g.square.r + SQUARE_R);
      }
    }
  }
  return out;
}
