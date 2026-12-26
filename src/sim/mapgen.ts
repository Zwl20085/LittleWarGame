import type { CityDef, MapDef, MapFeature, ObjectiveDef, RiverDef } from './mapdef';
import { CAPITAL_ROADS, CAPITAL_HOUSES, CAPITAL_TOWN_R, planCapitalRoads, type CapitalRing } from './capitalRoads';
import { NameGen } from './names';
import { ValueNoise } from './noise';
import { Rng } from './rng';
import { generateRails, roadRiverCrossings, type RailApproachNote } from './railgen';
import { arcOf, crossingsS, fordPoints, narrowed, waterClips, pointAtS, projectOnRiver, RIVER, riverLength, widthAtS, widthProfile, withFords } from './riverProfile';
import { clamp, dist, type V2 } from './vec';

export type MapSize = 'medium' | 'large';

export interface GenOptions {
  readonly seed: number;
  readonly factions: number;
  readonly size: MapSize;
  /** Straight rail approaches to bridges (railgen RAIL_APPROACH); default on. Tests and probes switch it off. */
  readonly railApproach?: boolean;
  /** Tests and probes: railgen's note for every crossing that needed a straight approach. */
  readonly onRailApproach?: (n: RailApproachNote) => void;
}

const CELL = 4;
/** City–city rail links up to this length (m; rules.json transport.rail.city_link_max_m documents it). */
const RAIL_CITY_LINK_M = 1400;

/** Generic 8-neighbour A* on a coarse grid. Returns cell centres or null. */
function gridPath(nx: number, nz: number, cell: number, cost: (i: number, j: number) => number, a: V2, b: V2): V2[] | null {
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
function simplify(pts: V2[], eps: number): V2[] {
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
function chaikin(pts: V2[], iters: number): V2[] {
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

function distToPolyline(p: V2, pts: V2[]): { d: number; i: number; t: number } {
  let best = { d: Infinity, i: 0, t: 0 };
  for (let i = 0; i < pts.length - 1; i++) {
    const a = pts[i];
    const b = pts[i + 1];
    const vx = b.x - a.x;
    const vz = b.z - a.z;
    const l2 = vx * vx + vz * vz || 1;
    const t = clamp(((p.x - a.x) * vx + (p.z - a.z) * vz) / l2, 0, 1);
    const d = Math.hypot(p.x - (a.x + vx * t), p.z - (a.z + vz * t));
    if (d < best.d) best = { d, i, t };
  }
  return best;
}

interface Range {
  spine: V2[];
  h: number;
  w: number;
  passes: V2[];
}

/**
 * Procedural battlefield: mountain ranges with passes, rivers that follow valleys,
 * towns on flat ground (often by rivers), capitals per faction, road network, forests.
 * Deterministic for a given seed.
 */
export function generateMap(opt: GenOptions): MapDef {
  const rng = new Rng(opt.seed * 7919 + 13);
  const noise = new ValueNoise(opt.seed);
  const ridgeNoise = new ValueNoise(opt.seed + 101);
  const names = new NameGen(new Rng(opt.seed + 77));
  const n = clamp(opt.factions, 2, 4);
  // User decision 2026-10-02: bigger maps (1.4× per side) with about 3× the villages.
  const scale = (opt.size === 'large' ? 1.3 : 1) * 1.4;
  const W = Math.round((n === 2 ? 2400 : 2600) * scale / 8) * 8;
  const D = Math.round((n === 2 ? 1600 : 2600) * scale / 8) * 8;
  const cx = W / 2;
  const cz = D / 2;

  // --- capitals ---
  const capitals: V2[] = [];
  if (n === 2) {
    const off = rng.range(-0.12, 0.12) * D;
    capitals.push({ x: 230, z: cz + off }, { x: W - 230, z: cz - off });
  } else {
    const R = Math.min(W, D) * 0.38;
    const a0 = rng.range(0, Math.PI * 2);
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * Math.PI * 2;
      capitals.push({ x: cx + Math.cos(a) * R, z: cz + Math.sin(a) * R });
    }
  }
  const nearCapital = (p: V2, r: number): boolean => capitals.some((c) => dist(c, p) < r);

  // --- mountain ranges ---
  const ranges: Range[] = [];
  const wantRanges = n === 2 ? 2 + (rng.chance(0.5) ? 1 : 0) : 3 + (rng.chance(0.5) ? 1 : 0);
  for (let tries = 0; tries < 200 && ranges.length < wantRanges; tries++) {
    const start = { x: rng.range(0.1, 0.9) * W, z: rng.range(0.1, 0.9) * D };
    const ang = rng.range(0, Math.PI * 2);
    const len = rng.range(500, 1100) * scale;
    const spine: V2[] = [];
    for (let k = 0; k <= 5; k++) {
      const t = k / 5;
      const wob = rng.range(-90, 90);
      spine.push({ x: start.x + Math.cos(ang) * len * t - Math.sin(ang) * wob, z: start.z + Math.sin(ang) * len * t + Math.cos(ang) * wob });
    }
    if (spine.some((p) => nearCapital(p, 420) || p.x < 60 || p.z < 60 || p.x > W - 60 || p.z > D - 60)) continue;
    if (ranges.some((r) => r.spine.some((a) => spine.some((b) => dist(a, b) < 380)))) continue;
    const passes: V2[] = [];
    const np = 1 + (rng.chance(0.6) ? 1 : 0);
    for (let k = 0; k < np; k++) {
      const s = 1 + Math.floor(rng.next() * 3);
      passes.push({ x: (spine[s].x + spine[s + 1].x) / 2, z: (spine[s].z + spine[s + 1].z) / 2 });
    }
    ranges.push({ spine, h: rng.range(85, 135), w: rng.range(150, 220) * scale, passes });
  }
  const hills: { x: number; z: number; r: number; h: number }[] = [];
  const wantHills = Math.round((W * D) / 380000);
  for (let tries = 0; tries < 300 && hills.length < wantHills; tries++) {
    const p = { x: rng.range(0.06, 0.94) * W, z: rng.range(0.06, 0.94) * D };
    if (nearCapital(p, 260)) continue;
    hills.push({ x: p.x, z: p.z, r: rng.range(70, 160), h: rng.range(14, 45) });
  }

  // --- heightfield ---
  const nx = Math.floor(W / CELL) + 1;
  const nz = Math.floor(D / CELL) + 1;
  const H = new Float32Array(nx * nz);
  // Each range only shapes cells within 2.2 widths of its spine: skip the rest by bounding box.
  const rangeBox = ranges.map((r) => {
    const m = r.w * 2.2;
    return { x0: Math.min(...r.spine.map((p) => p.x)) - m, x1: Math.max(...r.spine.map((p) => p.x)) + m, z0: Math.min(...r.spine.map((p) => p.z)) - m, z1: Math.max(...r.spine.map((p) => p.z)) + m };
  });
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = i * CELL;
      const z = j * CELL;
      let h = 14 + 22 * (noise.fbm(x / 800, z / 800, 3) - 0.5) * 2 + 7 * (noise.fbm(x / 160 + 9, z / 160 + 3, 2) - 0.5);
      for (let ri = 0; ri < ranges.length; ri++) {
        const r = ranges[ri];
        const bx = rangeBox[ri];
        if (x < bx.x0 || x > bx.x1 || z < bx.z0 || z > bx.z1) continue;
        const q = distToPolyline({ x, z }, r.spine);
        if (q.d > r.w * 2.2) continue;
        const tAlong = (q.i + q.t) / (r.spine.length - 1);
        const endFade = clamp(Math.min(tAlong, 1 - tAlong) * 5 + 0.15, 0, 1);
        const ridged = 0.45 + 0.55 * (1 - Math.abs(2 * ridgeNoise.fbm(x / 120, z / 120, 4) - 1));
        let contrib = r.h * ridged * Math.exp(-((q.d / r.w) ** 2) * 2.2) * endFade;
        for (const ps of r.passes) contrib *= 1 - 0.8 * Math.exp(-((dist(ps, { x, z }) / 85) ** 2));
        h += contrib;
      }
      for (const hl of hills) {
        const d2 = ((x - hl.x) ** 2 + (z - hl.z) ** 2) / (hl.r * hl.r);
        if (d2 < 9) h += hl.h * Math.exp(-d2 * 2.2);
      }
      // Capitals sit on gentle ground.
      for (const c of capitals) {
        const d = dist(c, { x, z });
        if (d < 300) {
          const w = clamp(1.2 - d / 300, 0, 1);
          h = h * (1 - w * 0.8) + 16 * w * 0.8;
        }
      }
      H[j * nx + i] = Math.max(0, h);
    }
  }
  const hAt = (x: number, z: number): number => H[clamp(Math.round(z / CELL), 0, nz - 1) * nx + clamp(Math.round(x / CELL), 0, nx - 1)];

  // --- rivers: valley-following paths edge to edge ---
  const rivers: RiverDef[] = [];
  const features: MapFeature[] = [];
  const wantRivers = n === 2 ? 2 : 2 + (rng.chance(0.5) ? 1 : 0);
  const riverSamples: V2[][] = [];
  const RC = 24;
  const rnx = Math.floor(W / RC) + 1;
  const rnz = Math.floor(D / RC) + 1;
  const edgePoint = (side: number, t: number): V2 =>
    side === 0 ? { x: t * W, z: 0 } : side === 1 ? { x: W, z: t * D } : side === 2 ? { x: t * W, z: D } : { x: 0, z: t * D };
  const riverSurf: number[][] = [];
  /** Lower the ground toward the river's surface: fully within `halfAt(s)` of the centre line, fading over ~`fadeM` beyond. */
  const carveValley = (pts: V2[], surf: number[], halfAt: (s: number) => number, maxHalf = 0, fadeM = 80): void => {
    const arc = arcOf(pts);
    const bestD = new Float32Array(nx * nz).fill(Infinity);
    const bestS = new Float32Array(nx * nz);
    const reach = fadeM * 1.75;
    const R = reach + maxHalf;
    for (let s = 0; s < pts.length - 1; s++) {
      const p0 = pts[s];
      const p1 = pts[s + 1];
      const steps = Math.max(1, Math.ceil(dist(p0, p1) / 8));
      for (let k = 0; k <= steps; k++) {
        const t = k / steps;
        const px = p0.x + (p1.x - p0.x) * t;
        const pz = p0.z + (p1.z - p0.z) * t;
        const sv = surf[s] + (surf[s + 1] - surf[s]) * t;
        const half = halfAt(arc[s] + (arc[s + 1] - arc[s]) * t);
        const i0 = Math.max(0, Math.floor((px - R) / CELL));
        const i1 = Math.min(nx - 1, Math.ceil((px + R) / CELL));
        const j0 = Math.max(0, Math.floor((pz - R) / CELL));
        const j1 = Math.min(nz - 1, Math.ceil((pz + R) / CELL));
        for (let j = j0; j <= j1; j++) {
          for (let i = i0; i <= i1; i++) {
            const d = Math.max(0, Math.hypot(i * CELL - px, j * CELL - pz) - half);
            const idx = j * nx + i;
            if (d < bestD[idx]) {
              bestD[idx] = d;
              bestS[idx] = sv;
            }
          }
        }
      }
    }
    for (let k = 0; k < H.length; k++) {
      if (bestD[k] > reach) continue;
      const w = Math.exp(-((bestD[k] / fadeM) ** 2));
      H[k] = Math.min(H[k], H[k] * (1 - w) + (bestS[k] + 3) * w);
    }
  };
  for (let tries = 0; tries < 30 && rivers.length < wantRivers; tries++) {
    const s0 = Math.floor(rng.next() * 4);
    const s1 = (s0 + 2) % 4;
    const a = edgePoint(s0, rng.range(0.15, 0.85));
    const b = edgePoint(s1, rng.range(0.15, 0.85));
    const path = gridPath(rnx, rnz, RC, (i, j) => {
      const x = i * RC;
      const z = j * RC;
      if (nearCapital({ x, z }, 280)) return Infinity;
      for (const rv of riverSamples) for (const q of rv) if (Math.abs(q.x - x) < 220 && Math.abs(q.z - z) < 220) return 40;
      return 1 + hAt(x, z) * 0.12 + noise.sample(x / 150 + 50, z / 150) * 3;
    }, a, b);
    if (!path) continue;
    const pts = chaikin(simplify(path, 18), 3);
    // Downhill surface: running minimum from the higher end.
    const flip = hAt(pts[0].x, pts[0].z) < hAt(pts[pts.length - 1].x, pts[pts.length - 1].z);
    const ordered = flip ? [...pts].reverse() : pts;
    const surf: number[] = [];
    let run = Infinity;
    for (const p of ordered) {
      run = Math.min(run, hAt(p.x, p.z));
      surf.push(run);
    }
    // 6.0 width profile (riverProfile.ts): its own RNG stream, so the rest of the map draws as before.
    const profile0 = widthProfile(riverLength({ points: ordered }), new Rng(opt.seed * 31 + 977 + rivers.length * 101));
    const profiled: RiverDef = { points: ordered, width: profile0.reduce((m, st) => Math.min(m, st.width), Infinity), fords: [], profile: profile0 };
    // Carve a valley toward the surface so the river reads as lying in low ground (as before 6.0: later rivers and
    // the towns read this ground; the valley is widened to the channel's own width once the towns stand, below).
    carveValley(ordered, surf, () => 0);
    riverSurf.push(surf);
    // The pre-6.0 draws (one or two ford points, a 20-30 m width) are still made so the main stream is unchanged; fords
    // now come from the profile, once the roads and rails are known (withFords below).
    const nf = 1 + (rng.chance(0.5) ? 1 : 0);
    for (let k = 0; k < nf; k++) rng.range(0.25, 0.75);
    rng.range(20, 30);
    rivers.push(profiled);
    riverSamples.push(ordered.filter((_, i) => i % 6 === 0));
    features.push({ kind: 'river', name: names.river(), pos: ordered[Math.floor(ordered.length * 0.4)], radius: 60 });
  }
  // Raster of distance-to-river (16 m cells, capped at 400 m) so later queries are O(1).
  const RQ = 16;
  const qnx = Math.floor(W / RQ) + 1;
  const qnz = Math.floor(D / RQ) + 1;
  const riverDist = new Float32Array(qnx * qnz).fill(400);
  /** 6.0 distance to the water's edge (m; negative inside the channel), from the width profile; filled once the towns have narrowed it. */
  const riverEdge = new Float32Array(qnx * qnz).fill(400);
  const rasterRivers = (out: Float32Array, edge: boolean): void => {
   for (const r of rivers) {
    const arc = arcOf(r.points);
    for (let s = 0; s < r.points.length - 1; s++) {
      const p0 = r.points[s];
      const p1 = r.points[s + 1];
      const steps = Math.max(1, Math.ceil(dist(p0, p1) / 8));
      for (let k = 0; k <= steps; k++) {
        const px = p0.x + ((p1.x - p0.x) * k) / steps;
        const pz = p0.z + ((p1.z - p0.z) * k) / steps;
        const half = edge ? widthAtS(r, arc[s] + ((arc[s + 1] - arc[s]) * k) / steps) / 2 : 0;
        const R = 400;
        const i0 = Math.max(0, Math.floor((px - R) / RQ));
        const i1 = Math.min(qnx - 1, Math.ceil((px + R) / RQ));
        const j0 = Math.max(0, Math.floor((pz - R) / RQ));
        const j1 = Math.min(qnz - 1, Math.ceil((pz + R) / RQ));
        for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
          const d = Math.hypot(i * RQ - px, j * RQ - pz);
          const idx = j * qnx + i;
          if (d - half < out[idx]) out[idx] = d - half;
        }
      }
    }
   }
  };
  rasterRivers(riverDist, false);
  const nearRiver = (p: V2): number => riverDist[clamp(Math.round(p.z / RQ), 0, qnz - 1) * qnx + clamp(Math.round(p.x / RQ), 0, qnx - 1)];
  /** Distance to the nearest water's edge (m, capped at 400; <= 0 in the channel). */
  const nearWater = (p: V2): number => riverEdge[clamp(Math.round(p.z / RQ), 0, qnz - 1) * qnx + clamp(Math.round(p.x / RQ), 0, qnx - 1)];

  // --- towns ---
  const slopeAt = (x: number, z: number): number => {
    const e = 24;
    return (Math.atan(Math.hypot(hAt(x + e, z) - hAt(x - e, z), hAt(x, z + e) - hAt(x, z - e)) / (2 * e)) * 180) / Math.PI;
  };
  // Settlement tiers (user: "far more villages; some cities with high towers; towns with far more houses").
  type Kind = 'village' | 'town' | 'city';
  const towns: { x: number; z: number; r: number; buildings: number; big: boolean; kind: Kind; name: { zh: string; en: string } }[] = [];
  const base = (W * D) / 110000;
  const wantBig = Math.round(base * 0.35);
  const wantVillages = Math.round(base);
  let big = 0;
  let villages = 0;
  const cands: { p: V2; s: number }[] = [];
  for (let z = 120; z < D - 120; z += 40) {
    for (let x = 120; x < W - 120; x += 40) {
      const p = { x: x + rng.range(-12, 12), z: z + rng.range(-12, 12) };
      if (nearCapital(p, 400)) continue;
      const sl = Math.max(slopeAt(p.x, p.z), slopeAt(p.x + 40, p.z), slopeAt(p.x - 40, p.z), slopeAt(p.x, p.z + 40), slopeAt(p.x, p.z - 40));
      if (sl > 8) continue;
      const dr = nearRiver(p);
      if (dr < 70) continue;
      const s = rng.next() + (dr < 220 ? 0.8 : 0) - sl * 0.05 - hAt(p.x, p.z) * 0.004;
      cands.push({ p, s });
    }
  }
  cands.sort((a, b) => b.s - a.s);
  for (const c of cands) {
    if (big >= wantBig && villages >= wantVillages) break;
    const roll = rng.next();
    let kind: Kind = roll < 0.1 ? 'city' : roll < 0.35 ? 'town' : 'village';
    if (kind !== 'village' && big >= wantBig) kind = 'village';
    if (kind === 'village' && villages >= wantVillages) kind = 'town';
    const r = kind === 'city' ? 150 : kind === 'town' ? 95 : 48;
    // Villages may sit closer together (hamlets along roads and rivers); towns keep room.
    const gap = kind === 'village' ? 45 : 70;
    if (towns.some((t) => dist(t, c.p) < t.r + r + (t.kind === 'village' ? gap : 70))) continue;
    if (kind === 'village') villages++;
    else big++;
    const buildings = kind === 'city' ? 220 : kind === 'town' ? 90 : 18 + Math.floor(rng.next() * 18);
    towns.push({ x: c.p.x, z: c.p.z, r, buildings, big: kind !== 'village', kind, name: kind === 'city' ? names.city() : names.town(kind === 'town') });
  }

  // 6.0 a river is narrower where a settlement stands right on it: the towns are placed as before 6.0 (70 m and more
  // from the centre line), and a wide stretch would put their near side under water. Narrowing never floods anything.
  rivers.forEach((r, ri) => {
    let profile = r.profile!;
    const L = riverLength(r);
    for (const t of [...capitals.map((c) => ({ x: c.x, z: c.z, r: CAPITAL_TOWN_R })), ...towns]) {
      const h = projectOnRiver(r, t);
      // The water may come up to the settlement's core (half its radius, 40 m at most) less townClearM: only a place
      // that hugs the river narrows it, and never below the narrow class.
      const allowed = 2 * (h.d - Math.min(t.r * 0.5, 40) - RIVER.townClearM);
      if (allowed >= RIVER.wideM[1]) continue;
      const reach = t.r * 0.6 + RIVER.transitionM;
      profile = narrowed(profile, Math.max(0, h.s - reach), Math.min(L, h.s + reach), Math.max(RIVER.narrowM[0], Math.round(allowed)));
    }
    rivers[ri] = { ...r, profile, width: profile.reduce((m, st) => Math.min(m, st.width), Infinity) };
    // The valley floor as wide as the water now is, with a short fade beyond the banks: the towns were sited on the
    // ground as it was, and the country away from the river keeps its pre-6.0 shape.
    carveValley(r.points, riverSurf[ri], (at) => widthAtS(rivers[ri], at) / 2, RIVER.wideM[1] / 2, RIVER.valleyFadeM);
  });
  rasterRivers(riverEdge, true);

  // --- objectives: contested towns between capitals + one observation height ---
  const wantObj = Math.min(towns.length, 2 * n + 1);
  const contest = (p: V2): number => {
    const ds = capitals.map((c) => dist(c, p)).sort((a, b) => a - b);
    return -Math.abs(ds[0] - ds[1]) / 100 - Math.max(0, ds[0] - 900) / 300;
  };
  // Objectives prefer towns and cities (villages only if needed).
  const objTowns = [...towns].sort((a, b) => contest(b) + (b.kind !== 'village' ? 0.8 : 0) - contest(a) - (a.kind !== 'village' ? 0.8 : 0)).slice(0, wantObj);
  const strategicSet = new Set(objTowns);
  // Every settlement is a capturable place; the most contested ones are strategic (majority bleed).
  const objectives: ObjectiveDef[] = towns.map((t, k) => ({
    id: `obj_${k}`, type: k % 2 === 0 ? 'industry' : 'manpower', pos: { x: t.x, z: t.z }, name: t.name,
    kind: t.kind, strategic: strategicSet.has(t), radius: Math.max(30, Math.min(70, t.r * 0.55)),
  }));
  const centralHill = [...hills].sort((a, b) => dist(a, { x: cx, z: cz }) - dist(b, { x: cx, z: cz }))[0];
  if (centralHill && !objectives.some((o) => dist(o.pos, centralHill) < 250)) {
    const nm = names.hill();
    objectives.push({ id: `obj_${objectives.length}`, type: 'observation', pos: { x: centralHill.x, z: centralHill.z }, name: nm, kind: 'point', strategic: true, radius: 30 });
    features.push({ kind: 'hill', name: nm, pos: { x: centralHill.x, z: centralHill.z }, radius: centralHill.r });
  }

  // --- roads: MST + extra links between capitals and towns, routed over terrain ---
  const cityNames = capitals.map(() => names.city());
  const nodes: V2[] = [...capitals, ...towns.map((t) => ({ x: t.x, z: t.z }))];
  const edges = new Set<string>();
  const inTree = new Set<number>([0]);
  while (inTree.size < nodes.length) {
    let best: [number, number, number] = [-1, -1, Infinity];
    for (const a of inTree) for (let b = 0; b < nodes.length; b++) {
      if (inTree.has(b)) continue;
      const d = dist(nodes[a], nodes[b]);
      if (d < best[2]) best = [a, b, d];
    }
    inTree.add(best[1]);
    edges.add(`${Math.min(best[0], best[1])}-${Math.max(best[0], best[1])}`);
  }
  nodes.forEach((p, a) => {
    const near = nodes.map((q, b) => ({ b, d: dist(p, q) })).filter((x) => x.b !== a).sort((x, y) => x.d - y.d).slice(0, 2);
    for (const x of near) if (x.d < 900) edges.add(`${Math.min(a, x.b)}-${Math.max(a, x.b)}`);
  });
  const RD = 16;
  const dnx = Math.floor(W / RD) + 1;
  const dnz = Math.floor(D / RD) + 1;
  const roads: V2[][] = [];
  for (const e of edges) {
    const [a, b] = e.split('-').map(Number);
    const path = gridPath(dnx, dnz, RD, (i, j) => {
      const x = i * RD;
      const z = j * RD;
      const sl = slopeAt(x, z);
      if (sl > 22) return Infinity;
      // 6.0 every cell of the channel costs: a road crosses square to the river and at a narrow place.
      const water = nearWater({ x, z }) < 8 ? RIVER.roadCrossCost * (RD / RIVER.roadCrossRefM) * 2 : 0;
      return 1 + sl * sl * 0.03 + water;
    }, nodes[a], nodes[b]);
    if (path) roads.push(simplify(path, 10));
  }

  // 6.0 no dry land cut off by water: with rivers 45-140 m wide a strip between a river and the map edge (or between
  // two rivers) that no road reaches is an island for every vehicle. Each such piece of RIVER.pocketMinHa or more gets
  // a road over the water at the nearest place to the land the first capital stands on (terrain.ts builds the bridge).
  {
    const dry = new Uint8Array(dnx * dnz);
    for (let j = 0; j < dnz; j++) for (let i = 0; i < dnx; i++) dry[j * dnx + i] = nearWater({ x: i * RD, z: j * RD }) > RIVER.pocketBankM ? 1 : 0;
    for (const road of roads) for (let s = 0; s + 1 < road.length; s++) {
      const steps = Math.max(1, Math.ceil(dist(road[s], road[s + 1]) / (RD / 2)));
      for (let k = 0; k <= steps; k++) {
        const i = clamp(Math.round((road[s].x + ((road[s + 1].x - road[s].x) * k) / steps) / RD), 0, dnx - 1);
        const j = clamp(Math.round((road[s].z + ((road[s + 1].z - road[s].z) * k) / steps) / RD), 0, dnz - 1);
        dry[j * dnx + i] = 1;
      }
    }
    const label = (): { comp: Int32Array; cells: number[][] } => {
      const comp = new Int32Array(dnx * dnz).fill(-1);
      const cells: number[][] = [];
      for (let k0 = 0; k0 < comp.length; k0++) {
        if (dry[k0] === 0 || comp[k0] >= 0) continue;
        const id = cells.length;
        const list = [k0];
        comp[k0] = id;
        for (let q = 0; q < list.length; q++) {
          const k = list[q];
          const i = k % dnx;
          const j = (k - i) / dnx;
          for (const [di, dj] of [[1, 0], [-1, 0], [0, 1], [0, -1]]) {
            const a = i + di;
            const b = j + dj;
            if (a < 0 || b < 0 || a >= dnx || b >= dnz) continue;
            const n = b * dnx + a;
            if (dry[n] === 1 && comp[n] < 0) { comp[n] = id; list.push(n); }
          }
        }
        cells.push(list);
      }
      return { comp, cells };
    };
    const at = (k: number): V2 => ({ x: (k % dnx) * RD, z: Math.floor(k / dnx) * RD });
    for (let round = 0; round < RIVER.pocketRounds; round++) {
      const { comp, cells } = label();
      const main = comp[clamp(Math.round(capitals[0].z / RD), 0, dnz - 1) * dnx + clamp(Math.round(capitals[0].x / RD), 0, dnx - 1)];
      if (main < 0) break;
      const pocket = cells.map((list, id) => ({ list, id })).filter((c) => c.id !== main && c.list.length * RD * RD >= RIVER.pocketMinHa * 1e4).sort((a, b) => b.list.length - a.list.length)[0];
      if (!pocket) break;
      // The shortest way over: the pair of cells, one of the pocket and one of the main land, nearest each other.
      const shore = pocket.list.filter((k) => nearWater(at(k)) < RIVER.pocketBankM + 2 * RD);
      let best: { a: V2; b: V2; d: number } | null = null;
      const reach = Math.ceil((RIVER.wideM[1] + 4 * RD) / RD);
      for (const k of shore) {
        const i = k % dnx;
        const j = (k - i) / dnx;
        for (let b = Math.max(0, j - reach); b <= Math.min(dnz - 1, j + reach); b++) for (let a = Math.max(0, i - reach); a <= Math.min(dnx - 1, i + reach); a++) {
          if (comp[b * dnx + a] !== main) continue;
          const d = Math.hypot(a - i, b - j) * RD;
          if (!best || d < best.d) best = { a: at(k), b: { x: a * RD, z: b * RD }, d };
        }
      }
      if (!best) { for (const k of pocket.list) dry[k] = 0; continue; } // out of reach of the main land: left as it is
      // The road runs on RIVER.pocketRoadM past each bank, so the bridge has a road at both ends.
      const u = { x: (best.b.x - best.a.x) / best.d, z: (best.b.z - best.a.z) / best.d };
      const ends = [{ x: best.a.x - u.x * RIVER.pocketRoadM, z: best.a.z - u.z * RIVER.pocketRoadM }, { x: best.b.x + u.x * RIVER.pocketRoadM, z: best.b.z + u.z * RIVER.pocketRoadM }]
        .map((q) => ({ x: clamp(q.x, 24, W - 24), z: clamp(q.z, 24, D - 24) }));
      roads.push(ends);
      const steps = Math.ceil(best.d / (RD / 2)) + 2;
      for (let k = 0; k <= steps; k++) dry[clamp(Math.round((best.a.z + ((best.b.z - best.a.z) * k) / steps) / RD), 0, dnz - 1) * dnx + clamp(Math.round((best.a.x + ((best.b.x - best.a.x) * k) / steps) / RD), 0, dnx - 1)] = 1;
    }
  }

  // 6.0 the capitals' ring roads and avenues (capitalRoads.ts), before the rails: a station keeps off them.
  const rings: (CapitalRing | null)[] = capitals.map((c) => {
    const plan = planCapitalRoads(roads, c, (Math.atan2(cz - c.z, cx - c.x) * 180) / Math.PI, CAPITAL_TOWN_R, { width: W, depth: D, wet: (p) => nearWater(p) < CAPITAL_ROADS.wetM, slopeDeg: (p) => slopeAt(p.x, p.z) });
    roads.splice(0, roads.length, ...plan.roads);
    return plan.ring;
  });

  // 3.0 railways (railgen.ts): no RNG draws, so every other part of the map is unchanged.
  // The rail router and its approaches ask for the distance to water: the bank's, now that the channel has a width.
  const weaves: V2[] = [];
  // `last`: the routing the map keeps (the rounds before it prepare the rivers, the same whatever opt.railApproach says).
  const rails = (last: boolean): ReturnType<typeof generateRails> => generateRails({
    width: W, depth: D, capitals, towns, slopeAt, nearRiver: (p) => Math.max(0, nearWater(p)), riverCellCost: RIVER.railCellCost,
    riverCostMul: (p) => (weaves.some((w) => dist(w, p) < RIVER.railWeaveM) ? RIVER.railWeaveMul : 1), gridPath, smooth: (p) => chaikin(simplify(p, 8), 2), cityLinkMaxM: RAIL_CITY_LINK_M,
    roadCrossings: roadRiverCrossings(roads, rivers), rivers, roads, approach: last ? opt.railApproach : undefined, onApproach: last ? opt.onRailApproach : undefined,
  });
  // 6.0 a railway crosses narrow water: the lines are routed once to learn where they cross, the rivers are narrowed
  // there (RIVER.railCrossM for railReachM either side), and the lines are routed again on the rivers as they now are,
  // so the straight approach of each rail bridge is laid across a deck it can span.
  let railNet = rails(false);
  // One line over water twice in a short way (a bend, or two rivers at their meeting): no bridges there, the next
  // routing pays for the water round the middle of the two and crosses once elsewhere or keeps to a bank.
  const crossed = (pts: readonly V2[]): { ri: number; s: number; p: V2 }[] => rivers.flatMap((r, ri) => crossingsS(r, [pts]).map((s) => ({ ri, s, p: pointAtS(r, s) as V2 })));
  const prepared: { ri: number; s: number }[] = [];
  const stationDry = new Set<number>();
  const railReach = RIVER.railReachM + RIVER.transitionM;
  // A routing may cross somewhere new once the rivers changed: a few rounds, until every crossing is on prepared water.
  for (let round = 0; round < RIVER.railRounds; round++) {
    let fresh = 0;
    const woven = new Set<string>();
    for (const l of railNet.rails) {
      const cs = crossed(l.pts);
      for (let a = 0; a < cs.length; a++) for (let b = a + 1; b < cs.length; b++) {
        if (dist(cs[a].p, cs[b].p) > RIVER.railWeaveM) continue;
        const mid = { x: (cs[a].p.x + cs[b].p.x) / 2, z: (cs[a].p.z + cs[b].p.z) / 2 };
        woven.add(`${cs[a].ri}:${cs[a].s}`).add(`${cs[b].ri}:${cs[b].s}`);
        if (weaves.some((w) => dist(w, mid) < RIVER.railWeaveM / 2)) continue;
        weaves.push(mid);
        fresh++;
      }
    }
    rivers.forEach((r, ri) => {
      const L = riverLength(r);
      let profile = r.profile!;
      for (const s of crossingsS(r, railNet.rails.map((l) => l.pts))) {
        if (woven.has(`${ri}:${s}`) || prepared.some((q) => q.ri === ri && Math.abs(q.s - s) < RIVER.railReachM)) continue;
        prepared.push({ ri, s });
        fresh++;
        profile = narrowed(profile, Math.max(0, s - railReach), Math.min(L, s + railReach), RIVER.railCrossM);
        // A broad valley there: the approach of the line is laid on ground under the rail grade limit.
        const arc = arcOf(r.points);
        const k0 = Math.max(0, arc.findIndex((a) => a >= s - railReach) - 1);
        const k1e = arc.findIndex((a) => a >= s + railReach);
        const k1 = k1e < 0 ? arc.length - 1 : k1e;
        if (k1 > k0) carveValley(r.points.slice(k0, k1 + 1), riverSurf[ri].slice(k0, k1 + 1), () => RIVER.railCrossM / 2, RIVER.railCrossM / 2, RIVER.railValleyFadeM);
      }
      // A station in or at the water (stations stand at their settlement's edge toward the line, placed before the
      // routing): the river is drawn in there until the station is stationClearM from it (seed 12: a station in a 45 m
      // river, its line's last 22 m a rail bridge laid over the town's road bridge).
      railNet.stations.forEach((st, si) => {
        if (stationDry.has(si) || nearWater(st.pos) >= RIVER.stationClearM) return;
        const h = projectOnRiver(r, st.pos);
        const allowed = Math.max(RIVER.stationMinM, Math.floor(2 * (h.d - RIVER.stationClearM)));
        if (h.d > RIVER.wideM[1] / 2 + RIVER.stationClearM || widthAtS({ ...r, profile }, h.s) <= allowed) return;
        stationDry.add(si);
        fresh++;
        profile = narrowed(profile, Math.max(0, h.s - railReach), Math.min(L, h.s + railReach), allowed);
      });
      rivers[ri] = { ...r, profile, width: profile.reduce((m, st) => Math.min(m, st.width), Infinity) };
    });
    if (fresh === 0) break;
    rasterRivers(riverEdge, true);
    railNet = rails(false);
  }
  // The notes of the approaches as they ended, or the lines as routed (opt.railApproach false: tests): one more
  // routing of the same input (no RNG: the same lines, on the same rivers).
  if (opt.onRailApproach || opt.railApproach === false) railNet = rails(true);
  // 6.0 fordable stretches, now that every crossing is known: narrow water away from bridges and capitals, and at
  // least one per RIVER.fordEveryM of river (riverProfile.withFords).
  const railLines = railNet.rails.map((l) => l.pts);
  rivers.forEach((r0, ri) => {
    const L = riverLength(r0);
    // A rail line or road that only clips the water (the bank of a wide stretch swings out beside it) would get a bridge a
    // few metres long, or lie as a spit in the river: the river is narrowed there instead, down to RIVER.railClipMinM at most.
    let clipped = r0.profile!;
    for (const line of [...railLines, ...roads]) {
      for (const c of waterClips(r0, line, (p) => nearWater(p) < 40)) clipped = narrowed(clipped, Math.max(0, c.s0 - RIVER.transitionM), Math.min(L, c.s1 + RIVER.transitionM), Math.max(RIVER.railClipMinM, c.width));
    }
    const r: RiverDef = { ...r0, profile: clipped };
    const profile = withFords(r.profile!, L, crossingsS(r, [...roads, ...railLines]), (s) => nearCapital(pointAtS(r, s), RIVER.fordCapitalClearM), new Rng(opt.seed * 53 + 4441 + ri * 131));
    const fords = fordPoints(r, profile);
    rivers[ri] = { points: r.points, width: profile.reduce((m, st) => Math.min(m, st.width), Infinity), fords, profile };
    for (const st of profile) {
      if (!st.fordable) continue;
      const m = pointAtS(r, (st.s0 + st.s1) / 2);
      features.push({ kind: 'ford', name: { zh: '浅滩', en: 'Ford' }, pos: { x: m.x, z: m.z }, radius: Math.max(20, (st.s1 - st.s0) / 2) });
    }
  });
  const roadMask = new Uint8Array(qnx * qnz);
  // Forests keep off roads and the rail bed.
  for (const r of [...roads, ...railNet.rails.map((l) => l.pts)]) for (let s = 0; s < r.length - 1; s++) {
    const steps = Math.max(1, Math.ceil(dist(r[s], r[s + 1]) / 8));
    for (let k = 0; k <= steps; k++) {
      const px = r[s].x + ((r[s + 1].x - r[s].x) * k) / steps;
      const pz = r[s].z + ((r[s + 1].z - r[s].z) * k) / steps;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const i = clamp(Math.round(px / RQ) + di, 0, qnx - 1);
        const j = clamp(Math.round(pz / RQ) + dj, 0, qnz - 1);
        roadMask[j * qnx + i] = 1;
      }
    }
  }

  // --- forests ---
  const forests: { x: number; z: number; r: number }[] = [];
  const fnoise = new ValueNoise(opt.seed + 404);
  for (let z = 40; z < D - 40; z += 34) {
    for (let x = 40; x < W - 40; x += 34) {
      const v = fnoise.fbm(x / 300, z / 300, 3);
      if (v < 0.58) continue;
      const p = { x: x + rng.range(-10, 10), z: z + rng.range(-10, 10) };
      if (nearCapital(p, 260) || nearWater(p) < 18 || slopeAt(p.x, p.z) > 26) continue;
      if (towns.some((t) => dist(t, p) < t.r + 25)) continue;
      if (roadMask[clamp(Math.round(p.z / RQ), 0, qnz - 1) * qnx + clamp(Math.round(p.x / RQ), 0, qnx - 1)]) continue;
      forests.push({ x: p.x, z: p.z, r: 24 });
    }
  }
  // Name a few of the densest forest areas.
  for (let k = 0; k < 4 && forests.length > 0; k++) {
    const f = forests[Math.floor(rng.next() * forests.length)];
    const count = forests.filter((g) => dist(g, f) < 150).length;
    if (count > 10 && !features.some((x) => x.kind === 'forest' && dist(x.pos, f) < 400)) features.push({ kind: 'forest', name: names.forest(), pos: f, radius: 150 });
  }
  const mud = rivers.flatMap((r) => [r.points[Math.floor(r.points.length * 0.3)], r.points[Math.floor(r.points.length * 0.7)]])
    .filter((p) => !nearCapital(p, 300)).map((p) => ({ x: p.x + 40, z: p.z + 30, r: 26 }));

  // --- features: mountains, passes, towns, capitals ---
  for (const r of ranges) {
    let peak = r.spine[0];
    let ph = -1;
    for (const p of r.spine) if (hAt(p.x, p.z) > ph) { ph = hAt(p.x, p.z); peak = p; }
    features.push({ kind: 'mountain', name: names.mountain(), pos: peak, radius: r.w });
    for (const ps of r.passes) features.push({ kind: 'pass', name: names.pass(), pos: ps, radius: 60 });
  }
  for (const h of hills) if (h.h > 30 && !features.some((f) => f.kind === 'hill' && dist(f.pos, h) < 200)) features.push({ kind: 'hill', name: names.hill(), pos: { x: h.x, z: h.z }, radius: h.r });
  for (const t of towns) features.push({ kind: t.kind === 'village' ? 'town' : t.kind === 'town' ? 'town' : 'city', name: t.name, pos: { x: t.x, z: t.z }, radius: t.r });

  // --- capitals as cities ---
  const cities: CityDef[] = capitals.map((c, k) => {
    const toward = Math.atan2(cz - c.z, cx - c.x);
    const fx = Math.cos(toward);
    const fz = Math.sin(toward);
    const at = (d: number, side = 0): V2 => ({ x: c.x + fx * d - fz * side, z: c.z + fz * d + fx * side });
    features.push({ kind: 'city', name: cityNames[k], pos: c, radius: 150 });
    return {
      name: cityNames[k], hq: c, exit: at(70), truck: at(190),
      vanguard: [at(330, -70), at(330, 0), at(330, 70)], recon: at(300, -120),
      strongpoints: [{ pos: at(110, -60), facingDeg: (toward * 180) / Math.PI }, { pos: at(110, 60), facingDeg: (toward * 180) / Math.PI }],
      forwardDeg: (toward * 180) / Math.PI, ring: rings[k] ?? undefined,
    };
  });
  const capitalTowns = capitals.map((c) => ({ x: c.x, z: c.z, r: CAPITAL_TOWN_R, buildings: CAPITAL_HOUSES, kind: 'capital' as const }));

  return {
    id: `gen_${opt.seed}_${n}_${opt.size}`,
    name: { zh: `生成战场 #${opt.seed}`, en: `Generated front #${opt.seed}` },
    width: W, depth: D, seed: opt.seed, baseHeight: 0, noiseAmp: 0,
    hills: [], ridges: [], roads, forests,
    towns: [...capitalTowns, ...towns.map((t) => ({ x: t.x, z: t.z, r: t.r, buildings: t.buildings, kind: t.kind }))],
    mud, rivers, cities, objectives, features, heightfield: H, rails: railNet.rails, stations: railNet.stations,
  };
}
