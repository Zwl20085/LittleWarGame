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
export const WATER_TILE = 256;

/** The sheet's triangles split by map tile (each quad goes whole to the tile of its first corner). */
export function waterTiles(a: Pick<WaterArrays, 'position' | 'index'>, size = WATER_TILE): Uint32Array[] {
  const tiles = new Map<string, number[]>();
  for (let k = 0; k < a.index.length; k += 6) {
    const v = a.index[k] * 3;
    const key = `${Math.floor(a.position[v] / size)},${Math.floor(a.position[v + 2] / size)}`;
    let t = tiles.get(key);
    if (!t) tiles.set(key, (t = []));
    for (let n = 0; n < 6; n++) t.push(a.index[k + n]);
  }
  return [...tiles.values()].map((t) => new Uint32Array(t));
}
