import { dist, type V2 } from './vec';

/**
 * Rail geometry helpers (5.0, railgen and railApproach): polyline measures and the faired-curve
 * solver. Pure functions, no state.
 */

/** Segment a-b against c-d: the intersection point, or null. */
export function segCross(a: V2, b: V2, c: V2, d: V2): V2 | null {
  const rx = b.x - a.x, rz = b.z - a.z, qx = d.x - c.x, qz = d.z - c.z;
  const den = rx * qz - rz * qx;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * qz - (c.z - a.z) * qx) / den;
  const u = ((c.x - a.x) * rz - (c.z - a.z) * rx) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + rx * t, z: a.z + rz * t };
}

export function arcLengths(pts: readonly V2[]): number[] {
  const s = [0];
  for (let k = 1; k < pts.length; k++) s.push(s[k - 1] + dist(pts[k - 1], pts[k]));
  return s;
}

export function unit(from: V2, to: V2): V2 {
  const l = dist(from, to) || 1;
  return { x: (to.x - from.x) / l, z: (to.z - from.z) / l };
}

export function pointAt(pts: readonly V2[], arc: readonly number[], s: number): V2 {
  let k = 0;
  while (k < pts.length - 2 && arc[k + 1] < s) k++;
  const t = Math.max(0, Math.min(1, (s - arc[k]) / (arc[k + 1] - arc[k] || 1)));
  return { x: pts[k].x + (pts[k + 1].x - pts[k].x) * t, z: pts[k].z + (pts[k + 1].z - pts[k].z) * t };
}

/** Points along a polyline at arc lengths s (clamped to it). */
export function pointsAt(pts: readonly V2[], arc: readonly number[], ss: readonly number[]): V2[] {
  return ss.map((s) => pointAt(pts, arc, s));
}

export function distToPolyline(p: V2, pts: readonly V2[]): number {
  let best = Infinity;
  for (let k = 0; k < pts.length - 1; k++) {
    const a = pts[k], b = pts[k + 1];
    const dx = b.x - a.x, dz = b.z - a.z;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2)) : 0;
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z));
  }
  return best;
}

/** Solve the dense n x n system A x = b in place (partial pivoting); null if singular. */
export function solveDense(A: Float64Array, b: Float64Array, n: number): Float64Array | null {
  for (let c = 0; c < n; c++) {
    let piv = c;
    for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[piv * n + c])) piv = r;
    if (Math.abs(A[piv * n + c]) < 1e-12) return null;
    if (piv !== c) {
      for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[piv * n + k]; A[piv * n + k] = t; }
      const t = b[c]; b[c] = b[piv]; b[piv] = t;
    }
    for (let r = c + 1; r < n; r++) {
      const f = A[r * n + c] / A[c * n + c];
      if (f === 0) continue;
      for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k];
      b[r] -= f * b[c];
    }
  }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) {
    let v = b[r];
    for (let k = r + 1; k < n; k++) v -= A[r * n + k] * x[k];
    x[r] = v / A[r * n + r];
  }
  return x;
}

/** Sixth difference: the faired curve is a discrete quintic, so curvature as well as heading run on smoothly into the clamps. */
export const FAIR_STENCIL = [1, -6, 15, -20, 15, -6, 1] as const;

/** Ghost points held at each end of a faired run (half the stencil). */
export const FAIR_GHOSTS = 3;

/** k points from p along unit d, spacing h (the first one h away). */
export function ray(p: V2, d: V2, h: number): V2[] {
  return Array.from({ length: FAIR_GHOSTS }, (_, k) => ({ x: p.x + d.x * h * (k + 1), z: p.z + d.z * h * (k + 1) }));
}

/**
 * Smoothest curve through evenly spaced points: the free ones (free[i]) are moved so every sixth
 * difference centred on them is zero; the others and FAIR_GHOSTS ghost points before (nearest
 * first) and after the run hold position, heading and curvature there.
 */
export function elastic(pts: readonly V2[], free: readonly boolean[], before: readonly V2[], after: readonly V2[]): V2[] | null {
  const m = pts.length - 1;
  const at = (i: number): V2 => (i < 0 ? before[-i - 1] : i > m ? after[i - m - 1] : pts[i]);
  const col = new Int32Array(m + 1).fill(-1);
  const cols: number[] = [];
  for (let i = 0; i <= m; i++) if (free[i]) { col[i] = cols.length; cols.push(i); }
  const n = cols.length;
  if (n === 0) return [...pts];
  const A = new Float64Array(n * n);
  const bx = new Float64Array(n);
  const bz = new Float64Array(n);
  cols.forEach((i, r) => {
    for (let o = -FAIR_GHOSTS; o <= FAIR_GHOSTS; o++) {
      const j = i + o;
      const w = FAIR_STENCIL[o + FAIR_GHOSTS];
      if (j >= 0 && j <= m && free[j]) A[r * n + col[j]] += w;
      else { const q = at(j); bx[r] -= w * q.x; bz[r] -= w * q.z; }
    }
  });
  const xs = solveDense(A.slice(), bx, n);
  const zs = solveDense(A, bz, n);
  if (!xs || !zs) return null;
  return pts.map((p, i) => (free[i] ? { x: xs[col[i]], z: zs[col[i]] } : p));
}
