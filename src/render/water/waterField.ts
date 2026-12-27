/**
 * Per-vertex water data for the 5.0 river surface (pure, no three.js): the eased surface height,
 * the flow (direction along the river centreline, downstream, with speed), the distance to the
 * nearest bank and the foam behind bridge piers. The grid is the sim terrain's 4 m cell grid.
 */

/** The parts of the sim terrain the water reads (kept small so tests can build one). */
export interface WaterGrid {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Sim ground codes per cell (Ford = 6). */
  readonly ground: ArrayLike<number>;
  /** Water surface per cell (NaN = no water), as `Terrain.waterSurface`. */
  readonly waterSurface: ArrayLike<number>;
}

export interface RiverLine {
  readonly points: readonly { readonly x: number; readonly z: number }[];
  readonly width: number;
  /** 6.0 (sim riverProfile.ts): half the channel width at each point, where the river varies along its length; absent = `width / 2` throughout. */
  readonly halves?: readonly number[];
}

/** Half the channel width at share `t` of segment `s`. */
const halfOn = (r: RiverLine, s: number, t: number): number => (r.halves ? r.halves[s] + (r.halves[s + 1] - r.halves[s]) * t : r.width / 2);

/** Ground code of a ford cell (sim `Ground.Ford`). */
export const FORD_CODE = 6;

/** Ground code of a deep-water cell (sim `Ground.Water`). */
export const WATER_CODE = 5;

/**
 * 6.0 where a fordable stretch meets deep water the look changes over a band, not on the cell line (the sim's ford
 * cells end on a straight cut across the river, and the sheet showed it as a ruled seam): the ford share of a vertex
 * runs from 0 to 1 over 2 x halfM of signed distance to the boundary, the boundary itself displaced by up to noiseM
 * of value noise (wavelength noiseLenM) so it reads as a ragged bar of shallows. biasM > 0 keeps the wadeable cells
 * on the ford side of the look (what looks shallow is shallow). The bed under it already shelves (sim
 * RIVER.fordShelveM).
 */
export const FORD_BLEND = { halfM: 22, noiseM: 14, noiseLenM: 26, biasM: 8, capM: 64 } as const;

function chamfer(seed: (k: number) => boolean, nx: number, nz: number, cell: number, cap: number): Float32Array {
  const D = new Float32Array(nx * nz);
  for (let k = 0; k < D.length; k++) D[k] = seed(k) ? 0 : cap;
  const a = cell;
  const b = cell * Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    let d = D[k];
    if (d === 0) continue;
    if (i > 0 && D[k - 1] + a < d) d = D[k - 1] + a;
    if (j > 0) {
      if (D[k - nx] + a < d) d = D[k - nx] + a;
      if (i > 0 && D[k - nx - 1] + b < d) d = D[k - nx - 1] + b;
      if (i < nx - 1 && D[k - nx + 1] + b < d) d = D[k - nx + 1] + b;
    }
    D[k] = d;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    let d = D[k];
    if (d === 0) continue;
    if (i < nx - 1 && D[k + 1] + a < d) d = D[k + 1] + a;
    if (j < nz - 1) {
      if (D[k + nx] + a < d) d = D[k + nx] + a;
      if (i < nx - 1 && D[k + nx + 1] + b < d) d = D[k + nx + 1] + b;
      if (i > 0 && D[k + nx - 1] + b < d) d = D[k + nx - 1] + b;
    }
    D[k] = d;
  }
  return D;
}

const hash2 = (i: number, j: number): number => {
  let h = (Math.imul(i, 374761393) + Math.imul(j, 668265263)) | 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
};
/** Value noise in -1..1 (bilinear, smoothed), wavelength `len` m. */
function valueNoise(x: number, z: number, len: number): number {
  const u = x / len;
  const v = z / len;
  const i = Math.floor(u);
  const j = Math.floor(v);
  const fu = u - i;
  const fv = v - j;
  const su = fu * fu * (3 - 2 * fu);
  const sv = fv * fv * (3 - 2 * fv);
  const a = hash2(i, j) + (hash2(i + 1, j) - hash2(i, j)) * su;
  const b = hash2(i, j + 1) + (hash2(i + 1, j + 1) - hash2(i, j + 1)) * su;
  return (a + (b - a) * sv) * 2 - 1;
}

/**
 * Ford share 0..1 per cell (see FORD_BLEND); all 0 on a map without ford cells (no work beyond one scan). Dry cells
 * take the share of the water nearest them, so the look runs unbroken under the bank.
 */
export function fordBlend(g: WaterGrid): Float32Array {
  const { nx, nz, cell, ground } = g;
  const out = new Float32Array(nx * nz);
  let any = false;
  for (let k = 0; k < out.length && !any; k++) any = ground[k] === FORD_CODE;
  if (!any) return out;
  const F = FORD_BLEND;
  const toFord = chamfer((k) => ground[k] === FORD_CODE, nx, nz, cell, F.capM);
  const toDeep = chamfer((k) => ground[k] === WATER_CODE, nx, nz, cell, F.capM);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (toFord[k] >= F.capM) continue;
    const s = toDeep[k] - toFord[k] + F.biasM + F.noiseM * (0.65 * valueNoise(i * cell, j * cell, F.noiseLenM) + 0.35 * valueNoise(i * cell + 311, j * cell - 173, F.noiseLenM * 0.4));
    const t = Math.max(0, Math.min(1, (s + F.halfM) / (2 * F.halfM)));
    out[k] = t * t * (3 - 2 * t);
  }
  return out;
}

/** Flow speeds (m/s): mid-channel, at the banks (fraction), and the gain over a ford. */
export const FLOW = { speed: 0.55, bankK: 0.35, fordGain: 1.6 } as const;

/** Distance to the bank is tracked up to this many metres. */
export const SHORE_CAP_M = 24;

/** Average each wet cell's surface with its wet neighbours (radius 2); NaN stays dry. */
export function smoothSurface(src: ArrayLike<number>, nx: number, nz: number): Float32Array {
  const out = new Float32Array(nx * nz).fill(NaN);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      if (Number.isNaN(src[j * nx + i])) continue;
      let sum = 0;
      let n = 0;
      for (let dj = -2; dj <= 2; dj++) {
        for (let di = -2; di <= 2; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
          const v = src[jj * nx + ii];
          if (!Number.isNaN(v)) { sum += v; n++; }
        }
      }
      out[j * nx + i] = sum / n;
    }
  }
  return out;
}

/** Surface height of the river near point p (the nearest wet cell within 3 cells; NaN if none). */
function surfaceNear(g: WaterGrid, surf: ArrayLike<number>, x: number, z: number): number {
  const ci = Math.round(x / g.cell);
  const cj = Math.round(z / g.cell);
  for (let r = 0; r <= 3; r++) {
    for (let dj = -r; dj <= r; dj++) {
      for (let di = -r; di <= r; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) continue;
        const v = surf[j * g.nx + i];
        if (!Number.isNaN(v)) return v;
      }
    }
  }
  return NaN;
}

/**
 * +1 when the river runs in the order of its points (its first point lies higher than its last),
 * -1 when it runs the other way. Level rivers keep the point order.
 */
export function downstreamSign(g: WaterGrid, surf: ArrayLike<number>, r: RiverLine): number {
  const a = r.points[0];
  const b = r.points[r.points.length - 1];
  const ha = surfaceNear(g, surf, a.x, a.z);
  const hb = surfaceNear(g, surf, b.x, b.z);
  if (Number.isNaN(ha) || Number.isNaN(hb)) return 1;
  return hb > ha + 0.05 ? -1 : 1;
}

export interface FlowSample {
  /** Unit direction downstream. */
  readonly dx: number;
  readonly dz: number;
  /** Distance to the centreline (m) and the river's half width. */
  readonly d: number;
  readonly half: number;
}

/**
 * `flowAt` with the segments bucketed on a coarse grid (the sheet asks for every vertex): a
 * bucket holds every segment within `reach` m of it, so a point within `reach` of any centreline
 * gets the same answer as `flowAt`; farther points fall back to the full search.
 */
export function flowIndex(rivers: readonly RiverLine[], signs: readonly number[], reach = 96, cell = 64): (x: number, z: number) => FlowSample | null {
  const buckets = new Map<string, { r: number; s: number }[]>();
  rivers.forEach((rv, r) => {
    const p = rv.points;
    for (let s = 0; s < p.length - 1; s++) {
      const x0 = Math.floor((Math.min(p[s].x, p[s + 1].x) - reach) / cell);
      const x1 = Math.floor((Math.max(p[s].x, p[s + 1].x) + reach) / cell);
      const z0 = Math.floor((Math.min(p[s].z, p[s + 1].z) - reach) / cell);
      const z1 = Math.floor((Math.max(p[s].z, p[s + 1].z) + reach) / cell);
      for (let bz = z0; bz <= z1; bz++) {
        for (let bx = x0; bx <= x1; bx++) {
          const key = `${bx},${bz}`;
          let b = buckets.get(key);
          if (!b) buckets.set(key, (b = []));
          b.push({ r, s });
        }
      }
    }
  });
  return (x, z) => {
    const b = buckets.get(`${Math.floor(x / cell)},${Math.floor(z / cell)}`);
    if (!b) return flowAt(rivers, signs, x, z);
    let best = Infinity;
    let out: FlowSample | null = null;
    for (const { r, s } of b) {
      const f = segmentFlow(rivers[r], signs[r], s, x, z);
      if (f && f.d < best) { best = f.d; out = f; }
    }
    return out && best <= reach ? out : flowAt(rivers, signs, x, z);
  };
}

function segmentFlow(r: RiverLine, sign: number, s: number, x: number, z: number): FlowSample | null {
  const p = r.points;
  const ax = p[s].x;
  const az = p[s].z;
  const ex = p[s + 1].x - ax;
  const ez = p[s + 1].z - az;
  const L2 = ex * ex + ez * ez;
  if (L2 < 1e-6) return null;
  const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2));
  const L = Math.sqrt(L2);
  return { dx: (ex / L) * sign, dz: (ez / L) * sign, d: Math.hypot(ax + ex * t - x, az + ez * t - z), half: halfOn(r, s, t) };
}

/** Downstream direction at (x, z): the tangent of the nearest centreline segment of any river. */
export function flowAt(rivers: readonly RiverLine[], signs: readonly number[], x: number, z: number): FlowSample | null {
  let best = Infinity;
  let out: FlowSample | null = null;
  rivers.forEach((r, ri) => {
    const p = r.points;
    for (let s = 0; s < p.length - 1; s++) {
      const ax = p[s].x;
      const az = p[s].z;
      const ex = p[s + 1].x - ax;
      const ez = p[s + 1].z - az;
      const L2 = ex * ex + ez * ez;
      if (L2 < 1e-6) continue;
      const t = Math.max(0, Math.min(1, ((x - ax) * ex + (z - az) * ez) / L2));
      const d = Math.hypot(ax + ex * t - x, az + ez * t - z);
      if (d >= best) continue;
      best = d;
      const L = Math.sqrt(L2);
      out = { dx: (ex / L) * signs[ri], dz: (ez / L) * signs[ri], d, half: halfOn(r, s, t) };
    }
  });
  return out;
}

/**
 * Distance (m) from each wet cell to the nearest dry cell (8-connected chamfer, capped at
 * SHORE_CAP_M); dry cells hold 0.
 */
export function shoreDistance(wet: Uint8Array, nx: number, nz: number, cell: number): Float32Array {
  const D = new Float32Array(nx * nz);
  for (let k = 0; k < D.length; k++) D[k] = wet[k] ? SHORE_CAP_M : 0;
  const a = cell;
  const b = cell * Math.SQRT2;
  const relax = (k: number, q: number, w: number): void => { if (D[q] + w < D[k]) D[k] = D[q] + w; };
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (!wet[k]) continue;
      if (i > 0) relax(k, k - 1, a);
      if (j > 0) {
        relax(k, k - nx, a);
        if (i > 0) relax(k, k - nx - 1, b);
        if (i < nx - 1) relax(k, k - nx + 1, b);
      }
    }
  }
  for (let j = nz - 1; j >= 0; j--) {
    for (let i = nx - 1; i >= 0; i--) {
      const k = j * nx + i;
      if (!wet[k]) continue;
      if (i < nx - 1) relax(k, k + 1, a);
      if (j < nz - 1) {
        relax(k, k + nx, a);
        if (i < nx - 1) relax(k, k + nx + 1, b);
        if (i > 0) relax(k, k + nx - 1, b);
      }
    }
  }
  return D;
}

/** A bridge pier in the water (world position, radius); foam forms around and behind it. */
export interface PierSpot {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

/** Foam trail behind a pier: length (m) downstream and its width growth. */
export const PIER_FOAM = { ahead: 2.5, trail: 22, widen: 0.12 } as const;

/** Pier foam strength (0..1) at (x, z) given the local downstream direction. */
export function pierFoamAt(piers: readonly PierSpot[], x: number, z: number, dx: number, dz: number): number {
  let f = 0;
  for (const p of piers) {
    const rx = x - p.x;
    const rz = z - p.z;
    const along = rx * dx + rz * dz;
    if (along < -p.r - PIER_FOAM.ahead || along > PIER_FOAM.trail + p.r) continue;
    const across = Math.abs(-rx * dz + rz * dx);
    const w = p.r + 1.2 + Math.max(0, along) * PIER_FOAM.widen;
    if (across > w + 2) continue;
    // Bow wave around the pier, then a trail that fades and spreads downstream.
    const ring = Math.max(0, 1 - Math.max(0, Math.hypot(rx, rz) - p.r) / 2.5);
    const trail = along > 0 ? (1 - along / (PIER_FOAM.trail + p.r)) * Math.max(0, 1 - across / (w + 2)) : 0;
    f = Math.max(f, ring, trail * 0.85);
  }
  return Math.min(1, f);
}

/** No water level near this vertex (the ground shader skips its shore term). */
export const NO_SHORE = -1000;

/**
 * Water level the ground shader measures its shore band against: for every vertex within `reach`
 * cells of the river, the smoothed surface of the nearest water cell (the highest on ties);
 * NO_SHORE elsewhere. Under the water the same level gives the depth of the bed (the bed tint).
 */
export function shoreLevels(surf: ArrayLike<number>, nx: number, nz: number, reach = 4): Float32Array {
  const out = new Float32Array(nx * nz).fill(NO_SHORE);
  const best = new Float32Array(nx * nz).fill(Infinity);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const w = surf[j * nx + i];
      if (Number.isNaN(w)) continue;
      for (let dj = -reach; dj <= reach; dj++) {
        const jj = j + dj;
        if (jj < 0 || jj >= nz) continue;
        for (let di = -reach; di <= reach; di++) {
          const ii = i + di;
          if (ii < 0 || ii >= nx) continue;
          const k = jj * nx + ii;
          const d = di * di + dj * dj;
          if (d < best[k] || (d === best[k] && w > out[k])) {
            best[k] = d;
            out[k] = w;
          }
        }
      }
    }
  }
  return out;
}
