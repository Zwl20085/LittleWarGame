import { ValueNoise } from './noise';

/**
 * The shape of high ground on a generated map: ridges and gullies cut by running water. `lift` says how high the
 * ground should stand on average (smooth domes along the ranges and under the hills); this returns that ground after
 * erosion, so every slope drains into a gully, gullies join on the way down and the crests between them stay sharp.
 * The means over ~100 m follow `lift`: passes, ranges and hill tops stay where mapgen.ts puts them.
 *
 * Stream-power erosion solved implicitly along the drainage tree (Braun and Willett 2013), on an 8 m grid; only
 * cells with lift take part, the low ground round them is the outlet. Deterministic: no clock, no Math.random.
 */
export const MASSIF = {
  /** Grid step (in map cells) of the erosion; the result is interpolated back. */
  step: 2,
  /** Lift up to this (m) is left out: that is low ground, untouched, and what the water runs to. */
  floorM: 2,
  /** Rock is not even: the way down is judged with up to this share of chance, so gullies wander instead of following the grid. */
  wander: 0.45,
  rounds: 24,
  /** Share of `lift` raised again each round, and how strongly the water cuts. */
  raise: 0.09,
  cut: 0.16,
  /** Share of the way each cell creeps to its neighbours' mean each round: rounds the spurs and spaces the gullies ~80-150 m apart. */
  creep: 0.2,
  /** Roughness of the ground the first gullies start on (share of the lift). */
  seedK: 0.7,
  /** Box radius (erosion cells) over which the eroded ground keeps the mean of the lift. */
  meanR: 7,
  /** Steepest slope that stands (rise per metre): what is steeper slides down. */
  talus: 0.68,
  slideRounds: 6,
} as const;

const DI = [1, -1, 0, 0, 1, 1, -1, -1] as const;
const DJ = [0, 0, 1, -1, 1, -1, 1, -1] as const;

/** Mean over a square of (2r + 1)^2 cells, separable with running sums (edges clamp). */
function boxMean(src: Float32Array, nx: number, nz: number, r: number): Float32Array {
  const tmp = new Float32Array(src.length);
  const out = new Float32Array(src.length);
  const pass = (a: Float32Array, b: Float32Array, n: number, stride: number, lines: number, lineStride: number): void => {
    for (let l = 0; l < lines; l++) {
      const o = l * lineStride;
      const at = (k: number): number => a[o + Math.min(n - 1, Math.max(0, k)) * stride];
      let s = 0;
      for (let k = -r; k <= r; k++) s += at(k);
      for (let k = 0; k < n; k++) {
        b[o + k * stride] = s / (2 * r + 1);
        s += at(k + r + 1) - at(k - r);
      }
    }
  };
  pass(src, tmp, nx, 1, nz, nx);
  pass(tmp, out, nz, nx, nx, 1);
  return out;
}

/** Eroded height (m) over the low ground for each map cell; 0 away from the lift (what slides down settles on the cells beside it). */
export function erodeMassif(lift: Float32Array, nx: number, nz: number, cell: number, seed: number): Float32Array {
  const M = MASSIF;
  const cx = Math.ceil((nx - 1) / M.step) + 1;
  const cz = Math.ceil((nz - 1) / M.step) + 1;
  const d = cell * M.step;
  const L = new Float32Array(cx * cz);
  const h = new Float32Array(cx * cz);
  const noise = new ValueNoise(seed);
  const cells: number[] = [];
  for (let j = 0; j < cz; j++) {
    for (let i = 0; i < cx; i++) {
      const k = j * cx + i;
      const l = lift[Math.min(nz - 1, j * M.step) * nx + Math.min(nx - 1, i * M.step)];
      if (l <= M.floorM) continue;
      L[k] = l - M.floorM;
      h[k] = L[k] * (1 + M.seedK * (noise.fbm((i * d) / 90, (j * d) / 90, 4) - 0.5));
      // (the rim of the map is an outlet as well: its cells never erode)
      if (i > 0 && j > 0 && i < cx - 1 && j < cz - 1) cells.push(k);
    }
  }
  const step = DI.map((di, n) => DJ[n] * cx + di);
  const len = DI.map((di, n) => d * Math.hypot(di, DJ[n]));
  const to = new Int32Array(cx * cz).fill(-1);
  const run = new Float32Array(cx * cz);
  const firstUp = new Int32Array(cx * cz);
  const nextUp = new Int32Array(cx * cz);
  const order = new Int32Array(cells.length);
  const area = new Float32Array(cx * cz);
  const was = new Float32Array(cx * cz);
  // (one value for each cell and way, the same every round: gullies settle)
  const odds = DI.map((_, q) => ({ x: 13.7 * q + 0.5, z: 7.3 * q + 0.5 }));
  const soft = new Float32Array(cells.length * 8);
  cells.forEach((k, c) => {
    const i = k % cx;
    for (let q = 0; q < 8; q++) soft[c * 8 + q] = 1 + M.wander * (noise.sample(i * 0.61 + odds[q].x, ((k - i) / cx) * 0.61 + odds[q].z) * 2 - 1);
  });
  for (let round = 0; round < M.rounds; round++) {
    // Where each cell drains: the steepest way down. Cells with none (hollows) wait until they have risen over a rim.
    firstUp.fill(-1);
    let n = 0;
    for (let c = 0; c < cells.length; c++) {
      const k = cells[c];
      let best = 0;
      to[k] = -1;
      for (let q = 0; q < 8; q++) {
        const s = ((h[k] - h[k + step[q]]) / len[q]) * soft[c * 8 + q];
        if (s > best) {
          best = s;
          to[k] = k + step[q];
          run[k] = len[q];
        }
      }
      area[k] = d * d;
    }
    for (const k of cells) {
      const t = to[k];
      if (t >= 0 && L[t] > 0) {
        nextUp[k] = firstUp[t];
        firstUp[t] = k;
      }
    }
    // Downstream first: outlets, then everything that drains into them.
    for (const k of cells) if (to[k] < 0 || L[to[k]] === 0 || !isInner(to[k], cx, cz)) order[n++] = k;
    for (let q = 0; q < n; q++) for (let u = firstUp[order[q]]; u >= 0; u = nextUp[u]) order[n++] = u;
    for (let q = n - 1; q >= 0; q--) {
      const t = to[order[q]];
      if (t >= 0) area[t] += area[order[q]];
    }
    for (let q = 0; q < n; q++) {
      const k = order[q];
      const up = h[k] + L[k] * M.raise;
      if (to[k] < 0) {
        h[k] = up;
        continue;
      }
      const f = (M.cut * Math.sqrt(area[k])) / run[k];
      h[k] = (up + f * h[to[k]]) / (1 + f);
    }
    was.set(h);
    for (const k of cells) h[k] += M.creep * ((was[k - 1] + was[k + 1] + was[k - cx] + was[k + cx]) / 4 - was[k]);
  }
  // The same mean height as the lift, over ~100 m.
  const mh = boxMean(boxMean(h, cx, cz, M.meanR), cx, cz, M.meanR);
  const ml = boxMean(boxMean(L, cx, cz, M.meanR), cx, cz, M.meanR);
  for (const k of cells) h[k] *= Math.min(6, ml[k] / Math.max(1e-3, mh[k]));
  for (let round = 0; round < M.slideRounds; round++) {
    for (const k of cells) {
      for (let q = 0; q < 8; q++) {
        const over = h[k] - h[k + step[q]] - M.talus * len[q];
        if (over <= 0) continue;
        h[k] -= over * 0.5;
        h[k + step[q]] += over * 0.5;
      }
    }
  }
  return refine(h, cx, cz, nx, nz, M.step);
}

function isInner(k: number, cx: number, cz: number): boolean {
  const i = k % cx;
  const j = (k - i) / cx;
  return i > 0 && j > 0 && i < cx - 1 && j < cz - 1;
}

/** Back to the map grid: cubic B-spline weights, so the crests keep no facets of the coarser grid. */
function refine(h: Float32Array, cx: number, cz: number, nx: number, nz: number, step: number): Float32Array {
  const w = (t: number): readonly [number, number, number, number] => {
    const s = 1 - t;
    return [(s * s * s) / 6, (3 * t * t * t - 6 * t * t + 4) / 6, (3 * s * s * s - 6 * s * s + 4) / 6, (t * t * t) / 6];
  };
  const W = Array.from({ length: step }, (_, k) => w(k / step));
  const out = new Float32Array(nx * nz);
  const at = (i: number, j: number): number => h[Math.min(cz - 1, Math.max(0, j)) * cx + Math.min(cx - 1, Math.max(0, i))];
  for (let j = 0; j < nz; j++) {
    const cj = Math.floor(j / step);
    const wj = W[j - cj * step];
    for (let i = 0; i < nx; i++) {
      const ci = Math.floor(i / step);
      const wi = W[i - ci * step];
      let s = 0;
      for (let b = 0; b < 4; b++) for (let a = 0; a < 4; a++) s += at(ci - 1 + a, cj - 1 + b) * wi[a] * wj[b];
      out[j * nx + i] = s;
    }
  }
  return out;
}
