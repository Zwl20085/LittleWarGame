import { FLOW, downstreamSign, fordBlend, flowIndex, pierFoamAt, shoreDistance, smoothSurface, type PierSpot, type RiverLine, type WaterGrid } from './waterField';

/**
 * Vertex arrays of the 5.0 river sheet: every cell with water, plus its dry neighbours (they take
 * the neighbouring surface so the sheet runs under the bank and the terrain depth-clips a smooth
 * shoreline, as in the 4.x sheet). Per vertex: position, flow (downstream direction x speed) and
 * info = (water depth over the drawn ground, ford, distance to the bank, pier foam).
 */
export interface WaterArrays {
  readonly position: Float32Array;
  readonly flow: Float32Array;
  readonly info: Float32Array;
  readonly index: Uint32Array;
  readonly vertexCount: number;
}

export function buildWaterArrays(g: WaterGrid, heights: ArrayLike<number>, rivers: readonly RiverLine[], piers: readonly PierSpot[]): WaterArrays | null {
  const { nx, nz, cell } = g;
  const S = smoothSurface(g.waterSurface, nx, nz);
  const has = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < nz && !Number.isNaN(S[j * nx + i]);
  const surfAt = (i: number, j: number): number => {
    if (has(i, j)) return S[j * nx + i];
    let s = 0;
    let n = 0;
    for (let dj = -2; dj <= 2; dj++) for (let di = -2; di <= 2; di++) if (has(i + di, j + dj)) { s += S[(j + dj) * nx + i + di]; n++; }
    return n ? s / n : NaN;
  };
  // Visible water: the surface above the drawn ground.
  const wet = new Uint8Array(nx * nz);
  for (let k = 0; k < wet.length; k++) wet[k] = !Number.isNaN(S[k]) && S[k] - heights[k] > 0.05 ? 1 : 0;
  const shore = shoreDistance(wet, nx, nz, cell);
  const signs = rivers.map((r) => downstreamSign(g, S, r));
  const flowAt = flowIndex(rivers, signs);
  const fordOf = fordBlend(g);
  const vIndex = new Int32Array(nx * nz).fill(-1);
  const pos: number[] = [];
  const flow: number[] = [];
  const info: number[] = [];
  const idx: number[] = [];
  const vert = (i: number, j: number): number => {
    const k = j * nx + i;
    if (vIndex[k] >= 0) return vIndex[k];
    const x = i * cell;
    const z = j * cell;
    const y = surfAt(i, j);
    vIndex[k] = pos.length / 3;
    pos.push(x, y, z);
    // Dry vertices (outside the sim river) never show water; their true (negative) depth keeps
    // the shore contour smooth.
    const depth = has(i, j) ? y - heights[k] : Math.min(y - heights[k], -0.4);
    const ford = fordOf[k];
    const f = flowAt(x, z);
    let fx = 0.8;
    let fz = 0.6;
    let speed = FLOW.speed * FLOW.bankK;
    if (f) {
      fx = f.dx;
      fz = f.dz;
      const u = Math.min(1, f.d / Math.max(1, f.half));
      speed = FLOW.speed * (FLOW.bankK + (1 - FLOW.bankK) * (1 - u * u)) * (1 + (FLOW.fordGain - 1) * ford);
    }
    flow.push(fx * speed, fz * speed);
    info.push(depth, ford, shore[k], piers.length ? pierFoamAt(piers, x, z, fx, fz) : 0);
    return vIndex[k];
  };
  for (let j = 0; j < nz - 1; j++) {
    for (let i = 0; i < nx - 1; i++) {
      if (!has(i, j) && !has(i + 1, j) && !has(i, j + 1) && !has(i + 1, j + 1)) continue;
      const a = vert(i, j);
      const b = vert(i + 1, j);
      const c = vert(i, j + 1);
      const d = vert(i + 1, j + 1);
      idx.push(a, c, b, b, c, d);
    }
  }
  if (idx.length === 0) return null;
  return { position: new Float32Array(pos), flow: new Float32Array(flow), info: new Float32Array(info), index: new Uint32Array(idx), vertexCount: pos.length / 3 };
}

/** Side of a drawn water tile (m). */
export const WATER_TILE = 512;

/** Largest differences a merged quad may make to what the sheet carries at the vertices it drops (m, m/s, shares). */
const MERGE = { surface: 0.02, flow: 0.03, depth: 0.15, depthShare: 0.06, minDepth: 1.5, ford: 0.02, shore: 0.75, foam: 0.02 } as const;
/** Sides of merged quads (cells), largest first. */
const MERGE_CELLS = [32, 16, 8, 4, 2] as const;

/**
 * The same sheet with fewer triangles: wherever surface, flow, depth and shore distance run straight
 * across a square of cells (open sea, the middle of lakes and wide rivers) the square becomes one quad.
 * A corner of any quad on the edge of a larger one is a vertex of that one too, so no gap opens. A map with a
 * coast had 1.3 million triangles of flat water.
 */
export function simplifyWater(a: WaterArrays, nx: number, nz: number, cell: number): WaterArrays {
  const at = new Int32Array(nx * nz).fill(-1);
  for (let v = 0; v < a.vertexCount; v++) at[Math.round(a.position[v * 3 + 2] / cell) * nx + Math.round(a.position[v * 3] / cell)] = v;
  // 1 = a cell of the sheet not yet in a quad.
  const open = new Uint8Array(nx * nz);
  for (let k = 0; k < a.index.length; k += 6) {
    const v = a.index[k];
    open[Math.round(a.position[v * 3 + 2] / cell) * nx + Math.round(a.position[v * 3] / cell)] = 1;
  }
  const straight = (i0: number, j0: number, s: number): boolean => {
    const q = [at[j0 * nx + i0], at[j0 * nx + i0 + s], at[(j0 + s) * nx + i0], at[(j0 + s) * nx + i0 + s]];
    for (let j = 0; j <= s; j++) {
      for (let i = 0; i <= s; i++) {
        if (i < s && j < s && !open[(j0 + j) * nx + i0 + i]) return false;
        const v = at[(j0 + j) * nx + i0 + i];
        const u = i / s, w = j / s;
        const off = (d: Float32Array, stride: number, c: number): number =>
          Math.abs(d[v * stride + c] - ((d[q[0] * stride + c] * (1 - u) + d[q[1] * stride + c] * u) * (1 - w) + (d[q[2] * stride + c] * (1 - u) + d[q[3] * stride + c] * u) * w));
        const depth = a.info[v * 4];
        if (depth < MERGE.minDepth || off(a.info, 4, 0) > MERGE.depth + MERGE.depthShare * depth) return false;
        if (off(a.position, 3, 1) > MERGE.surface || off(a.flow, 2, 0) > MERGE.flow || off(a.flow, 2, 1) > MERGE.flow) return false;
        if (off(a.info, 4, 1) > MERGE.ford || off(a.info, 4, 2) > MERGE.shore || off(a.info, 4, 3) > MERGE.foam) return false;
      }
    }
    return true;
  };
  const quads: [number, number, number][] = [];
  const corner = new Uint8Array(nx * nz);
  const take = (i: number, j: number, s: number): void => {
    quads.push([i, j, s]);
    for (let y = j; y < j + s; y++) open.fill(0, y * nx + i, y * nx + i + s);
    for (const [ci, cj] of [[i, j], [i + s, j], [i, j + s], [i + s, j + s]]) corner[cj * nx + ci] = 1;
  };
  for (const s of MERGE_CELLS) for (let j = 0; j + s < nz; j += s) for (let i = 0; i + s < nx; i += s) if (open[j * nx + i] && straight(i, j, s)) take(i, j, s);
  for (let j = 0; j < nz - 1; j++) for (let i = 0; i < nx - 1; i++) if (open[j * nx + i]) take(i, j, 1);
  const to = new Int32Array(a.vertexCount).fill(-1);
  const kept: number[] = [];
  const idx: number[] = [];
  const vert = (i: number, j: number): number => {
    const v = at[j * nx + i];
    if (to[v] < 0) { to[v] = kept.length; kept.push(v); }
    return to[v];
  };
  for (const [i, j, s] of quads) {
    // Its outline in the winding of the single cells: down the left side, along the bottom, up, and back.
    const ring: number[] = [];
    const add = (x: number, y: number): void => { if (corner[y * nx + x]) ring.push(vert(x, y)); };
    for (let k = 0; k < s; k++) add(i, j + k);
    for (let k = 0; k < s; k++) add(i + k, j + s);
    for (let k = 0; k < s; k++) add(i + s, j + s - k);
    for (let k = 0; k < s; k++) add(i + s - k, j);
    if (ring.length === 4) idx.push(ring[0], ring[1], ring[3], ring[3], ring[1], ring[2]);
    else {
      const mid = vert(i + s / 2, j + s / 2);
      for (let k = 0; k < ring.length; k++) idx.push(mid, ring[k], ring[(k + 1) % ring.length]);
    }
  }
  const pick = (d: Float32Array, stride: number): Float32Array => {
    const out = new Float32Array(kept.length * stride);
    kept.forEach((v, k) => { for (let c = 0; c < stride; c++) out[k * stride + c] = d[v * stride + c]; });
    return out;
  };
  return { position: pick(a.position, 3), flow: pick(a.flow, 2), info: pick(a.info, 4), index: new Uint32Array(idx), vertexCount: kept.length };
}

/** The sheet's triangles split by map tile (each goes whole to the tile of its middle). */
export function waterTiles(a: Pick<WaterArrays, 'position' | 'index'>, size = WATER_TILE): Uint32Array[] {
  const tiles = new Map<string, number[]>();
  const mid = (k: number, c: number): number => (a.position[a.index[k] * 3 + c] + a.position[a.index[k + 1] * 3 + c] + a.position[a.index[k + 2] * 3 + c]) / 3;
  for (let k = 0; k < a.index.length; k += 3) {
    const key = `${Math.floor(mid(k, 0) / size)},${Math.floor(mid(k, 2) / size)}`;
    let t = tiles.get(key);
    if (!t) tiles.set(key, (t = []));
    t.push(a.index[k], a.index[k + 1], a.index[k + 2]);
  }
  return [...tiles.values()].map((t) => new Uint32Array(t));
}
