import { NO_SHORE, SHORE_CAP_M, shoreLevels, smoothSurface } from './waterField';


/**
 * Per-vertex shore data for the ground shader's shore term (water stage 2): the nearest water
 * level, the signed distance from the waterline (negative under water) and how far up the bank
 * the shore band may reach. The width follows the bank: a gentle bank gets a narrow strand of
 * pebbles and mud, a steep bank its face, and nothing ever reaches more than SHORE_BAND.maxWidth
 * from the water, so the band cannot spill into fields. The distance is smoothed on the bank side
 * (the exact distance to the waterline's crossing points scallops between grid lines).
 */
export const SHORE_BAND = {
  /** Band width (m from the waterline): a gentle bank's strand, a steep bank's face. */
  minWidth: 1.2,
  maxWidth: 3,
  /** Bank slope (rise / run) from which the band widens up the face, and where it is full. */
  steepFrom: 0.25,
  steepFull: 0.9,
  /** Vertices within this many cells of water carry a level. */
  reach: 5,
} as const;

export interface ShoreGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  readonly waterSurface: ArrayLike<number>;
  /** The drawn (render) ground heights. */
  readonly heights: ArrayLike<number>;
}

export interface ShoreData {
  /** Nearest water level (NO_SHORE: none within reach). */
  readonly level: Float32Array;
  /** Signed distance from the waterline (m): negative under water. */
  readonly dist: Float32Array;
  /** How far from the waterline the band reaches here (m); 0 without water near. */
  readonly width: Float32Array;
}

const smooth = (a: number, b: number, x: number): number => {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
};

export function shoreField(g: ShoreGrid): ShoreData {
  const { nx, nz, cell, heights } = g;
  const S = smoothSurface(g.waterSurface, nx, nz);
  const level = shoreLevels(S, nx, nz, SHORE_BAND.reach);
  const wet = new Uint8Array(nx * nz);
  const dry = new Uint8Array(nx * nz);
  for (let k = 0; k < wet.length; k++) {
    const w = level[k] > NO_SHORE && heights[k] < level[k] - 0.02;
    wet[k] = w ? 1 : 0;
    dry[k] = w ? 0 : 1;
  }
  // The waterline itself: where the drawn ground crosses the water level along each grid edge
  // between a wet and a dry vertex (sub-cell precise), bucketed by cell.
  const owner: number[] = [];
  const px: number[] = [];
  const pz: number[] = [];
  const addCross = (k: number, q: number): void => {
    const a = level[k] - heights[k];
    const b = heights[q] - level[q];
    const t = a / Math.max(1e-4, a + b);
    px.push(((k % nx) + ((q % nx) - (k % nx)) * t) * cell);
    pz.push((Math.floor(k / nx) + (Math.floor(q / nx) - Math.floor(k / nx)) * t) * cell);
    owner.push(k);
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!wet[k]) continue;
      if (i > 0 && dry[k - 1]) addCross(k, k - 1);
      if (i < nx - 1 && dry[k + 1]) addCross(k, k + 1);
      if (j > 0 && dry[k - nx]) addCross(k, k - nx);
      if (j < nz - 1 && dry[k + nx]) addCross(k, k + nx);
    }
  }
  // Points per cell (counting sort): start[k] .. start[k + 1].
  const start = new Int32Array(nx * nz + 1);
  for (const k of owner) start[k + 1]++;
  for (let k = 0; k < nx * nz; k++) start[k + 1] += start[k];
  const fill = start.slice(0, nx * nz);
  const cxs = new Float32Array(owner.length);
  const czs = new Float32Array(owner.length);
  owner.forEach((k, n) => {
    const at = fill[k]++;
    cxs[at] = px[n];
    czs[at] = pz[n];
  });
  const dist = new Float32Array(nx * nz);
  const width = new Float32Array(nx * nz);
  // Searched within 2 cells (8 m; the band reaches at most 5 m): beyond that only "far" matters.
  const R = 2;
  const nearest = (i: number, j: number): number => {
    let best = Infinity;
    const x = i * cell;
    const z = j * cell;
    for (let jj = Math.max(0, j - R); jj <= Math.min(nz - 1, j + R); jj++) {
      for (let ii = Math.max(0, i - R); ii <= Math.min(nx - 1, i + R); ii++) {
        const k = jj * nx + ii;
        for (let c = start[k]; c < start[k + 1]; c++) {
          const d = (cxs[c] - x) * (cxs[c] - x) + (czs[c] - z) * (czs[c] - z);
          if (d < best) best = d;
        }
      }
    }
    best = Math.sqrt(best);
    return Math.min(best, R * cell + cell);
  };
  const h = (i: number, j: number): number => heights[Math.min(nz - 1, Math.max(0, j)) * nx + Math.min(nx - 1, Math.max(0, i))];
  const isDry = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < nz && dry[j * nx + i] === 1;
  const slope1 = (i: number, j: number, di: number, dj: number): number => {
    const a = isDry(i - di, j - dj) ? h(i - di, j - dj) : h(i, j);
    const b = isDry(i + di, j + dj) ? h(i + di, j + dj) : h(i, j);
    const n = (isDry(i - di, j - dj) ? 1 : 0) + (isDry(i + di, j + dj) ? 1 : 0);
    return n ? (b - a) / (n * cell) : 0;
  };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (level[k] <= NO_SHORE) {
        dist[k] = SHORE_CAP_M;
        continue;
      }
      dist[k] = wet[k] ? -nearest(i, j) : nearest(i, j);
      // Bank slope from the dry neighbours only (the drop into the river bed is not the bank).
      const sx = slope1(i, j, 1, 0);
      const sz = slope1(i, j, 0, 1);
      const slope = Math.hypot(sx, sz);
      // Narrow strand on a gentle bank, the eroded face of a steep one (up to maxWidth).
      width[k] = SHORE_BAND.minWidth + (SHORE_BAND.maxWidth - SHORE_BAND.minWidth) * smooth(SHORE_BAND.steepFrom, SHORE_BAND.steepFull, slope);
    }
  }
  // Two 3 x 3 passes on the bank side: the union of circles round the crossing points draws
  // scallops a band edge would trace.
  let d = dist;
  for (let pass = 0; pass < 2; pass++) {
    const o = d.slice();
    for (let j = 1; j < nz - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const k = j * nx + i;
        if (d[k] <= 0 || level[k] <= NO_SHORE) continue;
        let sum = 0;
        let n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const q = k + dj * nx + di;
          if (level[q] <= NO_SHORE) continue;
          sum += d[q];
          n++;
        }
        o[k] = Math.max(0.05, sum / n);
      }
    }
    d = o;
  }
  // The width too: a slope measured per vertex jumps from cell to cell, which scalloped the edge.
  let w = width;
  for (let pass = 0; pass < 2; pass++) {
    const o = w.slice();
    for (let j = 1; j < nz - 1; j++) {
      for (let i = 1; i < nx - 1; i++) {
        const k = j * nx + i;
        if (level[k] <= NO_SHORE) continue;
        let sum = 0;
        let n = 0;
        for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
          const q = k + dj * nx + di;
          if (level[q] <= NO_SHORE) continue;
          sum += w[q];
          n++;
        }
        o[k] = sum / n;
      }
    }
    w = o;
  }
  return { level, dist: d, width: w };
}

/** Rock fades back in from this far from the water (m). */
export const BANK_ROCK = { from: 6, full: 12 } as const;

/**
 * The ground plan's bank weights (groundBlend b.y) switched off (the shore term draws the bank),
 * and with `shore` also the slope rock (b.x) on river banks: eased banks are steep only because
 * the channel was carved, and drew as a wide pale band of rock along the water.
 */
export function bankWeightsOff(b: Float32Array, shore?: ShoreData): Float32Array {
  const out = b.slice();
  for (let k = 1; k < out.length; k += 4) out[k] = 0;
  if (shore) {
    for (let v = 0; v < shore.level.length; v++) {
      if (shore.level[v] <= NO_SHORE) continue;
      out[v * 4] *= smooth(BANK_ROCK.from, BANK_ROCK.full, shore.dist[v]);
    }
  }
  return out;
}
