import { clamp, type V2 } from './vec';

/** Ways over a coarse grid, and the curves made of them: rivers, roads and railways of the map (mapgen.ts) and the track engineers lay (railPlan.ts). */

/** Generic 8-neighbour A* on a coarse grid. Returns cell centres or null. */
export function gridPath(nx: number, nz: number, cell: number, cost: (i: number, j: number) => number, a: V2, b: V2): V2[] | null {
  const si = clamp(Math.round(a.x / cell), 0, nx - 1) + clamp(Math.round(a.z / cell), 0, nz - 1) * nx;
  const gi = clamp(Math.round(b.x / cell), 0, nx - 1) + clamp(Math.round(b.z / cell), 0, nz - 1) * nx;
  const g = new Float64Array(nx * nz).fill(Infinity);
  const from = new Int32Array(nx * nz).fill(-1);
  const heapK: number[] = [si];
  const heapF: number[] = [0];
  const push = (k: number, f: number): void => {
    let i = heapK.length;
    heapK.push(k);
    heapF.push(f);
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heapF[p] <= f) break;
      heapK[i] = heapK[p];
      heapF[i] = heapF[p];
      i = p;
    }
    heapK[i] = k;
    heapF[i] = f;
  };
  const pop = (): number => {
    const top = heapK[0];
    const lk = heapK.pop()!;
    const lf = heapF.pop()!;
    if (heapK.length > 0) {
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        if (l >= heapK.length) break;
        const r = l + 1;
        const c = r < heapK.length && heapF[r] < heapF[l] ? r : l;
        if (heapF[c] >= lf) break;
        heapK[i] = heapK[c];
        heapF[i] = heapF[c];
        i = c;
      }
      heapK[i] = lk;
      heapF[i] = lf;
    }
    return top;
  };
  const closed = new Uint8Array(nx * nz);
  g[si] = 0;
  const gx = gi % nx;
  const gz = Math.floor(gi / nx);
  while (heapK.length > 0) {
    const cur = pop();
    if (closed[cur]) continue;
    closed[cur] = 1;
    if (cur === gi) break;
    const ci = cur % nx;
    const cj = Math.floor(cur / nx);
    for (let dj = -1; dj <= 1; dj++) {
      for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue;
        const ni = ci + di;
        const nj = cj + dj;
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        const c = cost(ni, nj);
        if (!Number.isFinite(c)) continue;
        const k = nj * nx + ni;
        const ng = g[cur] + c * (di && dj ? 1.4142 : 1);
        if (ng >= g[k]) continue;
        g[k] = ng;
        from[k] = cur;
        push(k, ng + Math.hypot(ni - gx, nj - gz) * 0.9);
      }
    }
  }
  if (from[gi] < 0 && gi !== si) return null;
  const out: V2[] = [];
  for (let k = gi; k !== -1; k = from[k]) out.push({ x: (k % nx) * cell, z: Math.floor(k / nx) * cell });
  return out.reverse();
}

/** Ramer–Douglas–Peucker simplification. */
export function simplify(pts: V2[], eps: number): V2[] {
  if (pts.length < 3) return pts;
  const a = pts[0];
  const b = pts[pts.length - 1];
  let idx = -1;
  let best = 0;
  const L = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  for (let i = 1; i < pts.length - 1; i++) {
    const p = pts[i];
    const d = Math.abs((b.x - a.x) * (a.z - p.z) - (a.x - p.x) * (b.z - a.z)) / L;
    if (d > best) {
      best = d;
      idx = i;
    }
  }
  if (best <= eps) return [a, b];
  return [...simplify(pts.slice(0, idx + 1), eps).slice(0, -1), ...simplify(pts.slice(idx), eps)];
}

/** Chaikin corner cutting for natural river curves. */
export function chaikin(pts: V2[], iters: number): V2[] {
  let p = pts;
  for (let k = 0; k < iters; k++) {
    const out: V2[] = [p[0]];
    for (let i = 0; i < p.length - 1; i++) {
      const a = p[i];
      const b = p[i + 1];
      out.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 }, { x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 });
    }
    out.push(p[p.length - 1]);
    p = out;
  }
  return p;
}
