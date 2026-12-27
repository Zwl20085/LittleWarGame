import { homeGrowM } from './capitalSize';
import { SECTORS } from './sectorTable';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage B: where the front runs (docs/V6_DESIGN.md section 3.1). The ground-control field (frontline.ts) follows
 * the units, so its contact cells exist only where two bodies of troops already meet: a stretch nobody stands on has
 * no line at all. The front that is to be manned is therefore read from the holdings: every held place (settlement or
 * capital) owns the ground nearer to it than to any other held place, and the front of a side is the edge of its
 * ground against a hostile side's, where both are within SECTORS.maxPlaceDistM of a place of theirs. It is continuous,
 * it does not depend on where anybody stands, and it moves only when a place changes hands.
 *
 * Pure geometry, one map per world for all sides, rebuilt when a place changed hands (two chamfer passes over a
 * 32 m grid).
 */

export interface PlaceMap {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Owner of the nearest held place per cell (-1 = none). */
  readonly owner: Int8Array;
  /** Distance to it (m). */
  readonly distM: Float32Array;
  readonly sig: string;
}

/** A stretch of front: vertices in order along it. */
export interface FrontRun {
  readonly pts: V2[];
  readonly lengthM: number;
}

const maps = new WeakMap<World, PlaceMap>();

function signature(world: World): string {
  let s = '';
  for (const f of world.factions) s += f.alive ? '1' : '0';
  for (const o of world.objectives) s += `,${o.owner}`;
  return s;
}

/** The ground of every held place (see the file comment). */
export function placeMap(world: World): PlaceMap {
  const sig = signature(world);
  const hit = maps.get(world);
  if (hit && hit.sig === sig) return hit;
  const cell = SECTORS.cellM;
  const nx = Math.ceil(world.terrain.width / cell);
  const nz = Math.ceil(world.terrain.depth / cell);
  const owner = new Int8Array(nx * nz).fill(-1);
  const d = new Float32Array(nx * nz).fill(1e9);
  const seed = (p: V2, o: number, head: number): void => {
    const i = Math.min(nx - 1, Math.max(0, Math.floor(p.x / cell)));
    const j = Math.min(nz - 1, Math.max(0, Math.floor(p.z / cell)));
    const k = j * nx + i;
    const v = Math.hypot((i + 0.5) * cell - p.x, (j + 0.5) * cell - p.z) - head;
    if (v < d[k]) { d[k] = v; owner[k] = o; }
  };
  for (const f of world.factions) if (f.alive) seed(world.hqPos(f.id), f.id, SECTORS.capitalReachM + homeGrowM(world, f.id));
  for (const o of world.objectives) if (o.owner >= 0 && world.factions[o.owner]?.alive) seed(o.pos, o.owner, 0);
  const a = cell;
  const b = cell * Math.SQRT2;
  const relax = (k: number, from: number, w: number): void => {
    const v = d[from] + w;
    if (v < d[k]) { d[k] = v; owner[k] = owner[from]; }
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (i > 0) relax(k, k - 1, a);
    if (j > 0) {
      relax(k, k - nx, a);
      if (i > 0) relax(k, k - nx - 1, b);
      if (i < nx - 1) relax(k, k - nx + 1, b);
    }
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    if (i < nx - 1) relax(k, k + 1, a);
    if (j < nz - 1) {
      relax(k, k + nx, a);
      if (i < nx - 1) relax(k, k + nx + 1, b);
      if (i > 0) relax(k, k + nx - 1, b);
    }
  }
  const out = { nx, nz, cell, owner, distM: d, sig };
  maps.set(world, out);
  return out;
}

/** Cells of `f`'s ground that touch hostile ground, both within reach of their place. */
function frontCells(world: World, f: number, m: PlaceMap): number[] {
  const { nx, nz, owner, distM } = m;
  const hostile = world.factions.map((e) => e.alive && e.id !== f && world.opposes(f, e.id)); // (also one whose pact with us is under notice: the line stands before the war does)
  const foe = (k: number): boolean => owner[k] >= 0 && hostile[owner[k]] && distM[k] <= SECTORS.maxPlaceDistM;
  const out: number[] = [];
  if (!world.factions[f]?.alive) return out;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (owner[k] !== f || distM[k] > SECTORS.maxPlaceDistM) continue;
    if ((i > 0 && foe(k - 1)) || (i < nx - 1 && foe(k + 1)) || (j > 0 && foe(k - nx)) || (j < nz - 1 && foe(k + nx))) out.push(k);
  }
  return out;
}

/** Breadth-first depths over the 8-neighbours of `cells` from `start`; returns the cells in visiting order. */
function sweep(start: number, inSet: Set<number>, nx: number, depth: Map<number, number>): number[] {
  depth.clear();
  depth.set(start, 0);
  const order = [start];
  for (let h = 0; h < order.length; h++) {
    const k = order[h];
    const i = k % nx;
    const dk = depth.get(k)!;
    for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
      if ((di === 0 && dj === 0) || i + di < 0 || i + di >= nx) continue;
      const q = k + dj * nx + di;
      if (!inSet.has(q) || depth.has(q)) continue;
      depth.set(q, dk + 1);
      order.push(q);
    }
  }
  return order;
}

const polyLen = (pts: readonly V2[]): number => {
  let l = 0;
  for (let i = 1; i < pts.length; i++) l += dist(pts[i - 1], pts[i]);
  return l;
};

/** One connected piece of front cells as a line: from one end to the other (a ring: once round from its lowest cell). */
function chain(part: number[], m: PlaceMap): V2[] {
  const { nx, cell } = m;
  const at = (k: number): V2 => ({ x: ((k % nx) + 0.5) * cell, z: (Math.floor(k / nx) + 0.5) * cell });
  const inSet = new Set(part);
  const depth = new Map<number, number>();
  const first = sweep(part[0], inSet, nx, depth);
  const end = first[first.length - 1];
  const order = sweep(end, inSet, nx, depth);
  const levels: number[][] = [];
  for (const k of order) (levels[depth.get(k)!] ??= []).push(k);
  // A ring shows as a level whose cells lie apart (the sweep ran round both ways): then by bearing round its middle.
  const ring = levels.some((lv) => lv.some((k) => Math.abs((k % nx) - (lv[0] % nx)) > 2 || Math.abs(Math.floor(k / nx) - Math.floor(lv[0] / nx)) > 2));
  if (ring) {
    const pts = part.map(at);
    const c = { x: pts.reduce((s, p) => s + p.x, 0) / pts.length, z: pts.reduce((s, p) => s + p.z, 0) / pts.length };
    return pts.sort((p, q) => Math.atan2(p.z - c.z, p.x - c.x) - Math.atan2(q.z - c.z, q.x - c.x));
  }
  return levels.map((lv) => {
    const ps = lv.map(at);
    return { x: ps.reduce((s, p) => s + p.x, 0) / ps.length, z: ps.reduce((s, p) => s + p.z, 0) / ps.length };
  });
}

/** The front of `f` as stretches of line (longest first is not promised: in grid order of their first cell, so stable). */
export function frontRuns(world: World, f: number): FrontRun[] {
  const m = placeMap(world);
  const cells = frontCells(world, f, m);
  const left = new Set(cells);
  const scratch = new Map<number, number>();
  const out: FrontRun[] = [];
  for (const k of cells) {
    if (!left.has(k)) continue;
    const part = sweep(k, left, m.nx, scratch);
    for (const q of part) left.delete(q);
    const pts = chain(part, m);
    // A straight run starts at its end nearer the map's origin, whatever cell the sweep found first.
    const last = pts[pts.length - 1];
    if (pts.length > 1 && (last.z < pts[0].z || (last.z === pts[0].z && last.x < pts[0].x))) pts.reverse();
    const lengthM = polyLen(pts);
    if (lengthM >= SECTORS.minRunM) out.push({ pts, lengthM });
  }
  return out;
}

/** The piece of `pts` between arc lengths `from` and `to` (m), ends interpolated. */
export function slicePolyline(pts: readonly V2[], from: number, to: number): V2[] {
  const out: V2[] = [];
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1];
    const b = pts[i];
    const l = dist(a, b);
    const lo = acc;
    const hi = acc + l;
    acc = hi;
    if (hi < from || l === 0) continue;
    if (lo > to) break;
    const p = (s: number): V2 => ({ x: a.x + ((b.x - a.x) * (s - lo)) / l, z: a.z + ((b.z - a.z) * (s - lo)) / l });
    if (out.length === 0) out.push(p(Math.max(lo, from)));
    out.push(p(Math.min(hi, to)));
  }
  return out.length > 0 ? out : [{ ...pts[0] }];
}

/** The point at arc length `s` (m) along `pts`. */
export function pointAlong(pts: readonly V2[], s: number): V2 {
  let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const l = dist(pts[i - 1], pts[i]);
    if (acc + l >= s && l > 0) {
      const t = (s - acc) / l;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, z: pts[i - 1].z + (pts[i].z - pts[i - 1].z) * t };
    }
    acc += l;
  }
  return { ...pts[pts.length - 1] };
}

export { polyLen };

/** `run` cut into equal pieces of about `lengthM`. */
export function cutRun(pts: readonly V2[], lengthM: number): V2[][] {
  const total = polyLen(pts);
  const n = Math.max(1, Math.round(total / lengthM));
  const out: V2[][] = [];
  for (let k = 0; k < n; k++) out.push(slicePolyline(pts, (k * total) / n, ((k + 1) * total) / n));
  return out;
}

/** Distance from `p` to the nearest of `pts` (vertices only: they are a cell apart). */
export function nearestVertexM(p: V2, pts: readonly V2[]): number {
  let bd = Infinity;
  for (const q of pts) {
    const d = (q.x - p.x) * (q.x - p.x) + (q.z - p.z) * (q.z - p.z);
    if (d < bd) bd = d;
  }
  return Math.sqrt(bd);
}
