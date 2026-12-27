import { erodeMassif } from './massif';
import { capitalGrowM } from './capitalSize';
import type { CityDef, MapDef, MapFeature, ObjectiveDef, RiverDef } from './mapdef';
import { CAPITAL_ROADS, CAPITAL_HOUSES, CAPITAL_CITY_R, capitalEdgeM, planCapitalRoads, type CapitalRing } from './capitalRoads';
import { NameGen } from './names';
import { ValueNoise } from './noise';
import { shapeRoads } from './roadShape';
import { Rng } from './rng';
import { HIGHLAND, highland } from './highland';
import { levelWonder, obeliskAt, siteWonder } from './wonder';
import { generateRails, roadRiverCrossings, type RailApproachNote } from './railgen';
import { arcOf, crossingsS, fordPoints, narrowed, waterClips, pointAtS, projectOnRiver, RIVER, riverLength, widthAtS, widthProfile, withFords } from './riverProfile';
import { clamp, dist, type V2 } from './vec';
import { Coast, moved, SEA, type HarbourDef } from './naval/coast';

export type MapSize = 'medium' | 'large';
/** The land: plains with ranges and hills on them, or mountains everywhere with valleys between (highland.ts). */
export type MapLand = 'plains' | 'mountains';

export interface GenOptions {
  readonly seed: number;
  readonly factions: number;
  readonly size: MapSize;
  /** Default: plains. */
  readonly land?: MapLand;
  /** Straight rail approaches to bridges (railgen RAIL_APPROACH); default on. Tests and probes switch it off. */
  readonly railApproach?: boolean;
  /** Tests and probes: railgen's note for every crossing that needed a straight approach. */
  readonly onRailApproach?: (n: RailApproachNote) => void;
}

const CELL = 4;
/** City–city rail links up to this length (m; rules.json transport.rail.city_link_max_m documents it). */
const RAIL_CITY_LINK_M = 1400;

/** Cities and towns set before the villages, per place of the map's measure (`base` in generateMap). */
const BIG_SHARE = { city: 0.037, town: 0.17 } as const;

/**
 * 6.0 the ground of a capital with four ring roads (capitalRoads.ts) and the places round it.
 * `edgeM`: a capital stands this far from the map's edge; mountains, hills, rivers and forests keep `mountainM` ... `forestM` from its HQ,
 * the ground is levelled out to `levelM`. `placeClearM`: no settlement's edge nearer to the HQ than this. `near`: the towns outside the 4th
 * ring that are set first, `n` of them within `m`, at random bearings and distances (`villageP`: share of villages, and never
 * a city), the first `closeN` of them within `closeM`, so that every side starts with places of its own (capitalSize.startPlacesM).
 * More may come to stand among them, as the map needs its places, up to `most` of them, the
 * next figure only when the rest of the map has no room left: one capital with thirty places before its gates against another
 * with twelve would decide the war on the map.
 */
const CAPITAL_GROUND = { edgeM: 480 + SEA.landM, mountainM: 640, hillM: 450, riverM: 470, forestM: 440, levelM: 560, placeClearM: 465, near: { m: [520, 850], n: [5, 8], closeM: 600, closeN: 4, most: [16, 20, 24], villageP: 0.75, linkDeg: 45 } } as const;

/**
 * The harbours (docs/NAVAL_DESIGN.md 2.2): one town each capital starts near, one between every two neighbours, and a second one of each capital's own. The town stands
 * `inM` behind its quay, `riverM` or more from a river, on ground no steeper than `slopeDeg` (the second figures only when no such site is left), `apartM` or more from the next harbour.
 */
const HARBOUR = { inM: 110, riverM: [190, 120], slopeDeg: [10, 14], apartM: 420 } as const;

/** Every point of `v` ({x, z}, at any depth) moved into the frame of the whole map (the sea lies round the land frame). */
function shifted<T>(v: T): T {
  if (Array.isArray(v)) return v.map((q) => shifted(q)) as T;
  if (v === null || typeof v !== 'object' || ArrayBuffer.isView(v)) return v;
  const out: Record<string, unknown> = {};
  // (`out`: the way a gate faces, capitalRoads.ts RingGate; the one direction among the points)
  for (const [k, q] of Object.entries(v)) out[k] = k === 'out' ? q : shifted(q);
  if (typeof out.x === 'number' && typeof out.z === 'number') Object.assign(out, moved(out as unknown as V2));
  return out as T;
}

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

/** The wonder keeps so far from every capital's middle (m): outside its suburbs and its first line. */
const WONDER_CAPITAL_M = 620;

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
  /** Unit vector along the range (a pass crosses it). */
  dir: V2;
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
  // W × D is the LAND FRAME: the sea lies round it (naval/coast.ts), and the points move into the whole map's frame at the end.
  const inlandW = Math.round((n === 2 ? 2400 : 2600) * scale / 8) * 8;
  const inlandD = Math.round((n === 2 ? 1600 : 2600) * scale / 8) * 8;
  const W = inlandW + 2 * SEA.landM;
  const D = inlandD + 2 * SEA.landM;
  const cx = W / 2;
  const cz = D / 2;

  // --- capitals ---
  const capitals: V2[] = [];
  if (n === 2) {
    const off = rng.range(-0.12, 0.12) * D;
    capitals.push({ x: CAPITAL_GROUND.edgeM, z: cz + off }, { x: W - CAPITAL_GROUND.edgeM, z: cz - off });
  } else {
    const R = Math.min(Math.min(W, D) * 0.38, Math.min(W, D) / 2 - CAPITAL_GROUND.edgeM);
    const a0 = rng.range(0, Math.PI * 2);
    for (let k = 0; k < n; k++) {
      const a = a0 + (k / n) * Math.PI * 2;
      capitals.push({ x: cx + Math.cos(a) * R, z: cz + Math.sin(a) * R });
    }
  }
  const nearCapital = (p: V2, r: number): boolean => capitals.some((c) => dist(c, p) < r);
  const coast = new Coast(W, D, opt.seed, capitals);
  const shoreAt = (p: V2): number => coast.at(p.x, p.z);

  /** The land of peaks: its mountains and valleys take the place of the ranges and hills. */
  const peaks = opt.land === 'mountains' ? highland({ width: W, depth: D, cell: CELL, seed: opt.seed, capitals, shoreAt }) : null;

  // --- mountain ranges ---
  const ranges: Range[] = [];
  const wantRanges = peaks ? 0 : n === 2 ? 2 + (rng.chance(0.5) ? 1 : 0) : 3 + (rng.chance(0.5) ? 1 : 0);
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
    if (spine.some((p) => nearCapital(p, CAPITAL_GROUND.mountainM) || p.x < 60 || p.z < 60 || p.x > W - 60 || p.z > D - 60)) continue;
    if (ranges.some((r) => r.spine.some((a) => spine.some((b) => dist(a, b) < 380)))) continue;
    const passes: V2[] = [];
    const np = 1 + (rng.chance(0.6) ? 1 : 0);
    for (let k = 0; k < np; k++) {
      const s = 1 + Math.floor(rng.next() * 3);
      passes.push({ x: (spine[s].x + spine[s + 1].x) / 2, z: (spine[s].z + spine[s + 1].z) / 2 });
    }
    ranges.push({ spine, dir: { x: Math.cos(ang), z: Math.sin(ang) }, h: rng.range(85, 135), w: rng.range(150, 220) * scale, passes });
  }
  const hills: { x: number; z: number; r: number; h: number }[] = [];
  const wantHills = peaks ? 0 : Math.round((W * D) / 380000);
  for (let tries = 0; tries < 300 && hills.length < wantHills; tries++) {
    const p = { x: rng.range(0.06, 0.94) * W, z: rng.range(0.06, 0.94) * D };
    if (nearCapital(p, CAPITAL_GROUND.hillM)) continue;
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
  // Low ground (H) and, apart from it, how high the ranges and hills lift it on average: massif.ts gives the lift its ridges and gullies.
  const lift = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const x = i * CELL;
      const z = j * CELL;
      // Broad rises, and swells of ~200 m on them: gentle in the plains, strong in the rolling parts of the map.
      const rolling = clamp((noise.fbm(x / 1100 + 40, z / 1100 + 17, 2) - 0.4) * 5, 0, 1);
      let h = 14 + 22 * (noise.fbm(x / 800, z / 800, 3) - 0.5) * 2 + (9 + (peaks ? 8 : 24) * rolling) * (noise.fbm(x / 210 + 9, z / 210 + 3, 3) - 0.5);
      let up = peaks ? peaks.lift[j * nx + i] : 0;
      for (let ri = 0; ri < ranges.length; ri++) {
        const r = ranges[ri];
        const bx = rangeBox[ri];
        if (x < bx.x0 || x > bx.x1 || z < bx.z0 || z > bx.z1) continue;
        const q = distToPolyline({ x, z }, r.spine);
        if (q.d > r.w * 2.2) continue;
        const tAlong = (q.i + q.t) / (r.spine.length - 1);
        const endFade = clamp(Math.min(tAlong, 1 - tAlong) * 5 + 0.15, 0, 1);
        // (peaks and saddles along the range)
        const crest = 0.45 + 0.65 * ridgeNoise.fbm(x / 260, z / 260, 2);
        // (the foot runs out in spurs and draws back in coves)
        const wide = r.w * (0.62 + 0.76 * ridgeNoise.fbm(x / 240 + 31, z / 240 + 8, 2));
        let contrib = r.h * crest * Math.exp(-((q.d / wide) ** 2) * 2.2) * endFade;
        // A pass is a valley right across the range, open at both ends (a round hole in the crest had no way out).
        for (const ps of r.passes) contrib *= 1 - 0.8 * Math.exp(-((((x - ps.x) * r.dir.x + (z - ps.z) * r.dir.z) / 95) ** 2));
        up += contrib;
      }
      for (const hl of hills) {
        const dx = x - hl.x;
        const dz = z - hl.z;
        if (dx * dx + dz * dz > 12 * hl.r * hl.r) continue;
        // A long back rather than a round dome: its bearing from its own place, its foot drawn in and out by noise.
        const a = ridgeNoise.sample(hl.x / 37, hl.z / 37) * Math.PI;
        const u = (dx * Math.cos(a) + dz * Math.sin(a)) / 1.35;
        const v = (dz * Math.cos(a) - dx * Math.sin(a)) * 1.2;
        const d2 = ((u * u + v * v) / (hl.r * hl.r)) * (0.55 + 0.9 * ridgeNoise.fbm(x / 95 + 5, z / 95, 2));
        if (d2 < 9) up += hl.h * Math.exp(-d2 * 2.2);
      }
      // Capitals sit on gentle ground.
      for (const c of capitals) {
        const d = dist(c, { x, z });
        if (d < CAPITAL_GROUND.levelM) {
          // (level in the city as before 6.0, then less and less to the edge of the suburbs)
          const w = clamp(1.2 - d / CAPITAL_GROUND.levelM, 0, 1);
          h = h * (1 - w * 0.8) + 16 * w * 0.8;
          up *= 1 - w * 0.8;
        }
      }
      H[j * nx + i] = h;
      lift[j * nx + i] = up;
    }
  }
  const high = erodeMassif(lift, nx, nz, CELL, opt.seed + 202);
  if (peaks) {
    for (let k = 0; k < H.length; k++) H[k] += high[k];
    high.fill(0);
    peaks.shape(H);
  }
  // The ground comes down to a beach at the shore, and nowhere lies lower than it: every river ends in the sea.
  // (`inlandH`: before that. The rivers seek their way by it, or they would all run round the island behind the beach.)
  const inlandH = new Float32Array(H.length);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const [x, z] = [i * CELL, j * CELL];
    // (the shore may lie outside the land frame, where all is beach: among peaks the ground comes down to that too)
    const t = clamp(Math.min(coast.at(x, z), peaks ? Math.min(x, z, W - x, D - z) : Infinity) / SEA.taperM, 0, 1);
    inlandH[k] = Math.max(SEA.beachM, H[k] + high[k]);
    H[k] = SEA.beachM + (inlandH[k] - SEA.beachM) * t * t * (3 - 2 * t);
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
          const dz = j * CELL - pz;
          for (let i = i0; i <= i1; i++) {
            const idx = j * nx + i;
            // (most samples lie farther off than one already taken, or out of reach: told by the square, without the root)
            const dx = i * CELL - px;
            const near = Math.min(bestD[idx], reach) + half;
            if (dx * dx + dz * dz > near * near * 1.000001) continue;
            const d = Math.max(0, Math.hypot(dx, dz) - half);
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
      if (nearCapital({ x, z }, CAPITAL_GROUND.riverM) || (peaks && dist({ x, z }, peaks.summit) < HIGHLAND.peak.riverM)) return Infinity;
      // (straight out to sea, never along the shore: water beside the sea leaves a strip no one can live on)
      const shore = coast.at(x, z);
      const coastal = RIVER.shoreCost * clamp((RIVER.shoreKeepM - shore) / RIVER.shoreKeepM, 0, 1);
      for (const rv of riverSamples) for (const q of rv) if (Math.abs(q.x - x) < 220 && Math.abs(q.z - z) < 220) return 40;
      return 1 + coastal + inlandH[clamp(Math.round(z / CELL), 0, nz - 1) * nx + clamp(Math.round(x / CELL), 0, nx - 1)] * 0.12 + noise.sample(x / 150 + 50, z / 150) * 3;
    }, a, b);
    if (!path) continue;
    const pts = chaikin(simplify(path, 18), 3);
    // Downhill surface: running minimum from the higher end.
    const flip = hAt(pts[0].x, pts[0].z) < hAt(pts[pts.length - 1].x, pts[pts.length - 1].z);
    const ordered = flip ? [...pts].reverse() : pts;
    // Both ends reach the sea: the water runs on past the edge of the land frame, and its surface comes down to the sea's at each shore.
    const past = (q: V2): V2 => ({ x: q.x <= RC ? -SEA.headM - 60 : q.x >= W - RC ? W + SEA.headM + 60 : q.x, z: q.z <= RC ? -SEA.headM - 60 : q.z >= D - RC ? D + SEA.headM + 60 : q.z });
    ordered.unshift(past(ordered[0]));
    ordered.push(past(ordered[ordered.length - 1]));
    const surf: number[] = [];
    let run = Infinity;
    for (const p of ordered) {
      run = Math.min(run, hAt(p.x, p.z));
      surf.push(run);
    }
    {
      const arc = arcOf(ordered);
      const wet = ordered.map((q) => shoreAt(q) <= 0);
      const s0 = arc[Math.max(0, wet.indexOf(false))];
      const s1 = arc[ordered.length - 1 - Math.max(0, [...wet].reverse().indexOf(false))];
      for (let k = 0; k < surf.length; k++) surf[k] = Math.min(surf[k], RIVER.mouthM + RIVER.mouthGrade * Math.max(0, Math.min(arc[k] - s0, s1 - arc[k])));
    }
    // 6.0 width profile (riverProfile.ts): its own RNG stream, so the rest of the map draws as before.
    const wide0 = widthProfile(riverLength({ points: ordered }), new Rng(opt.seed * 31 + 977 + rivers.length * 101));
    const profile0 = peaks ? narrowed(wide0, 0, riverLength({ points: ordered }), HIGHLAND.riverM) : wide0;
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
          const idx = j * qnx + i;
          const near = out[idx] + half; // (as in carveValley: told by the square first)
          if (near <= 0 || (i * RQ - px) ** 2 + (j * RQ - pz) ** 2 > near * near * 1.000001) continue;
          const d = Math.hypot(i * RQ - px, j * RQ - pz);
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
  // One wonder (wonder.ts), as near the middle as it finds room: it takes its ground first, and all that men build keeps off it.
  const wonder = peaks ? obeliskAt(peaks.summit) : siteWonder({
    width: W, depth: D, seed: opt.seed, heightM: (p) => hAt(p.x, p.z),
    clearM: (p) => Math.min(nearRiver(p) - RIVER.wideM[1] / 2 - 20, shoreAt(p) - 40, ...capitals.map((c) => dist(c, p) - WONDER_CAPITAL_M)),
  });
  const offWonder = (p: V2): number => (wonder ? dist(wonder.pos, p) - wonder.radius : Infinity);
  const towns: { x: number; z: number; r: number; buildings: number; big: boolean; kind: Kind; name: { zh: string; en: string } }[] = [];
  // (as many places as before there was a sea: the wider coast is country, not more economy)
  const base = (inlandW * inlandD) / 110000;
  const wantVillages = Math.round(base);
  let villages = 0;
  const cands: { p: V2; s: number }[] = [];
  for (let z = 120; z < D - 120; z += 40) {
    for (let x = 120; x < W - 120; x += 40) {
      const p = { x: x + rng.range(-12, 12), z: z + rng.range(-12, 12) };
      if (nearCapital(p, CAPITAL_GROUND.near.m[0])) continue;
      const sl = Math.max(slopeAt(p.x, p.z), slopeAt(p.x + 40, p.z), slopeAt(p.x - 40, p.z), slopeAt(p.x, p.z + 40), slopeAt(p.x, p.z - 40));
      if (shoreAt(p) < 60) continue;
      if (sl > 10) continue; // (a place levels its own ground: terrain.ts flattenDisc)
      const dr = nearRiver(p);
      if (dr < 70) continue;
      const s = rng.next() + (dr < 220 ? 0.8 : 0) - sl * 0.05 - hAt(p.x, p.z) * 0.004;
      cands.push({ p, s });
    }
  }
  cands.sort((a, b) => b.s - a.s);
  const put = (p: V2, kind: Kind): boolean => {
    const r = kind === 'city' ? 150 : kind === 'town' ? 95 : 48;
    // Villages may sit closer together (hamlets along roads and rivers); towns keep room. (6.0: 36 m, 45 before: the capitals take
    // four times the ground they took, and the map keeps its number of places.)
    const gap = kind === 'village' ? 36 : 70;
    if (offWonder(p) < r + 40 || shoreAt(p) < r + 12 || nearCapital(p, CAPITAL_GROUND.placeClearM + r) || towns.some((t) => dist(t, p) < t.r + r + (t.kind === 'village' ? gap : 70))) return false;
    if (kind === 'village') villages++;
    const buildings = kind === 'city' ? 220 : kind === 'town' ? 90 : 18 + Math.floor(rng.next() * 18);
    towns.push({ x: p.x, z: p.z, r, buildings, big: kind !== 'village', kind, name: kind === 'city' ? names.city() : names.town(kind === 'town') });
    return true;
  };
  // The harbour towns before all others: each side's own, then one on the coast between every two neighbours (by bearing from the middle).
  const ports: { town: number; quay: V2; berth: V2; exit: V2 }[] = [];
  const sites = coast.sites(HARBOUR.inM).map((q) => {
    const river = Math.min(nearRiver(q.town), nearRiver(q.berth));
    const slope = slopeAt(q.town.x, q.town.z);
    return { ...q, rank: HARBOUR.riverM.findIndex((m, k) => river >= m && slope <= HARBOUR.slopeDeg[k]) };
  }).filter((q) => q.rank >= 0);
  const bearing = (p: V2): number => Math.atan2(p.z - cz, p.x - cx);
  const harbour = (worth: (q: { town: V2; berth: V2 }) => number): void => {
    const best = sites.map((q) => ({ q, w: worth(q) })).filter((q) => Number.isFinite(q.w)).sort((a, b) => a.q.rank - b.q.rank || a.w - b.w);
    for (const { q } of best) {
      if (ports.some((o) => dist(o.berth, q.berth) < HARBOUR.apartM) || !put(q.town, 'town')) continue;
      ports.push({ town: towns.length - 1, quay: q.quay, berth: q.berth, exit: q.exit });
      return;
    }
  };
  for (const c of capitals) harbour((q) => dist(q.town, c));
  const round = capitals.map((c) => ({ c, a: bearing(c) })).sort((a, b) => a.a - b.a);
  round.forEach((a, k) => {
    const b = round[(k + 1) % round.length];
    const span = (((b.a - a.a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    harbour((q) => {
      const off = (((bearing(q.town) - a.a) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
      return off >= span ? Infinity : Math.abs(dist(q.town, a.c) - dist(q.town, b.c));
    });
  });
  // 6.0 the towns round each capital first (they count as every other place), where chance puts them.
  for (const c of capitals) {
    const N = CAPITAL_GROUND.near;
    const own = cands.filter((q) => dist(q.p, c) < N.m[1]).map((q) => ({ p: q.p, k: rng.next() })).sort((a, b) => a.k - b.k);
    let want = N.n[0] + Math.floor(rng.next() * (N.n[1] - N.n[0] + 1));
    let close: number = N.closeN;
    for (const q of own) if (close > 0 && dist(q.p, c) < N.closeM && put(q.p, 'village')) { close--; want--; }
    for (const q of own) if (want > 0 && put(q.p, rng.chance(N.villageP) ? 'village' : 'town')) want--;
  }
  const beltM = CAPITAL_GROUND.near.m[1];
  const crowded = (p: V2, most: number): boolean => capitals.some((q) => dist(q, p) < beltM && towns.filter((t) => dist(t, q) < beltM).length >= most);
  // 6.0 then the cities and towns, as many as the maps had before the capitals grew: they need room, and the villages would take it all.
  const placed = (kind: Kind): number => towns.filter((t) => t.kind === kind).length;
  let cityN = Math.round(base * BIG_SHARE.city);
  let townN = Math.round(base * BIG_SHARE.town) - placed('town');
  // (one candidate in ten a city, one in four a town, as before: taken from the top of the list they would all stand on river banks)
  for (let round = 0; round < 3; round++) for (const c of cands) {
    if (cityN <= 0 && townN <= 0) break;
    const roll = rng.next();
    if (roll >= 0.35) continue;
    const kind: Kind = roll < 0.1 ? 'city' : 'town';
    if ((kind === 'city' ? cityN : townN) <= 0 || crowded(c.p, CAPITAL_GROUND.near.most[0]) || !put(c.p, kind)) continue;
    if (kind === 'city') cityN--;
    else townN--;
  }
  for (const most of CAPITAL_GROUND.near.most) for (const c of cands) {
    if (villages >= wantVillages) break;
    if (!crowded(c.p, most)) put(c.p, 'village');
  }
  // A second port on each capital's own coast, where the other places leave room for it, well apart from the first ones.
  for (const c of capitals) harbour((q) => (ports.some((o) => dist(o.berth, q.berth) < HARBOUR.apartM * 1.5) || capitals.some((o) => dist(q.town, o) < dist(q.town, c)) ? Infinity : dist(q.town, c)));

  // 6.0 a river is narrower where a settlement stands right on it: the towns are placed as before 6.0 (70 m and more
  // from the centre line), and a wide stretch would put their near side under water. Narrowing never floods anything.
  rivers.forEach((r, ri) => {
    let profile = r.profile!;
    const L = riverLength(r);
    for (const t of [...capitals.map((c) => ({ x: c.x, z: c.z, r: CAPITAL_CITY_R })), ...towns]) {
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
    id: `obj_${k}`, type: 'settlement', pos: { x: t.x, z: t.z }, name: t.name,
    kind: t.kind, strategic: strategicSet.has(t), radius: Math.max(30, Math.min(70, t.r * 0.55)),
  }));
  // (on the land of peaks: before the obelisk, at the head of the road up)
  const centralHill = peaks ? null : [...hills].sort((a, b) => dist(a, { x: cx, z: cz }) - dist(b, { x: cx, z: cz }))[0];
  if (centralHill && offWonder(centralHill) > 60 && !objectives.some((o) => dist(o.pos, centralHill) < 250)) {
    const nm = names.hill();
    objectives.push({ id: `obj_${objectives.length}`, type: 'observation', pos: { x: centralHill.x, z: centralHill.z }, name: nm, kind: 'point', strategic: true, radius: 30 });
    features.push({ kind: 'hill', name: nm, pos: { x: centralHill.x, z: centralHill.z }, radius: centralHill.r });
  }

  if (peaks) {
    const top = peaks.climb[peaks.climb.length - 1];
    objectives.push({ id: `obj_${objectives.length}`, type: 'observation', pos: top, name: names.hill(), kind: 'point', strategic: true, radius: 30 });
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
  // 6.0 every part of a capital's outermost ring road has its road into the country: to the nearest place in each `linkDeg` of
  // the compass that lies within `near.m` on this side of the water (the ways above join a capital to two or three places).
  capitals.forEach((c, a) => {
    const N = CAPITAL_GROUND.near;
    const best = new Map<number, { b: number; d: number }>();
    towns.forEach((t, k) => {
      const d = dist(c, t);
      const part = Math.floor(((Math.atan2(t.z - c.z, t.x - c.x) + Math.PI) * 180) / Math.PI / N.linkDeg);
      if (d > N.m[1] || d >= (best.get(part)?.d ?? Infinity)) return;
      for (let u = 0; u <= d; u += 12) if (nearWater({ x: c.x + ((t.x - c.x) * u) / d, z: c.z + ((t.z - c.z) * u) / d }) < 12) return;
      best.set(part, { b: n + k, d });
    });
    for (const { b } of best.values()) edges.add(`${a}-${b}`);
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
      if (sl > 22 || coast.at(x, z) < 14 || offWonder({ x, z }) < 16) return Infinity;
      // 6.0 every cell of the channel costs: a road crosses square to the river and at a narrow place.
      const water = nearWater({ x, z }) < 8 ? RIVER.roadCrossCost * (RD / RIVER.roadCrossRefM) * 2 : 0;
      return 1 + sl * sl * 0.03 + water;
    }, nodes[a], nodes[b]);
    if (path) roads.push(simplify(path, 10));
  }

  // Among peaks: a place no way led to has one over the shoulder of its hill, and the road up the summit starts from the nearest road in the valleys.
  if (peaks) for (const foot of [...towns.filter((c) => !roads.some((l) => l.some((q) => dist(q, c) < c.r))), peaks.climb[0]]) {
    const on = roads.flat().reduce((a, b) => (dist(b, foot) < dist(a, foot) ? b : a));
    const path = gridPath(dnx, dnz, RD, (i, j) => (offWonder({ x: i * RD, z: j * RD }) < 16 ? Infinity : slopeAt(i * RD, j * RD) > 22 ? 8 + slopeAt(i * RD, j * RD) : 1) + (nearWater({ x: i * RD, z: j * RD }) < 8 ? 30 : 0), on, foot);
    if (path) roads.push([on, ...simplify(path, 10).slice(1, -1), { x: foot.x, z: foot.z }]);
  }

  // 6.0 no dry land cut off by water: with rivers 45-140 m wide a strip between a river and the map edge (or between
  // two rivers) that no road reaches is an island for every vehicle. Each such piece of RIVER.pocketMinHa or more gets
  // a road over the water at the nearest place to the land the first capital stands on (terrain.ts builds the bridge).
  {
    const dry = new Uint8Array(dnx * dnz);
    for (let j = 0; j < dnz; j++) for (let i = 0; i < dnx; i++) dry[j * dnx + i] = nearWater({ x: i * RD, z: j * RD }) > RIVER.pocketBankM && coast.at(i * RD, j * RD) > 0 ? 1 : 0;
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

  // One network instead of a path per pair of places (roadShape.ts), before the capitals cut their roads.
  const shaped = shapeRoads(roads, towns, { ok: (p) => p.x > 24 && p.z > 24 && p.x < W - 24 && p.z < D - 24 && nearWater(p) > 14 && shoreAt(p) > 20 && offWonder(p) > 12 && slopeAt(p.x, p.z) < 18, water: nearWater });
  roads.splice(0, roads.length, ...shaped.roads);
  if (peaks) roads.push(simplify(peaks.climb, 1.5));

  // 6.0 the capitals' ring roads and avenues (capitalRoads.ts), before the rails: a station keeps off them.
  const rings: (CapitalRing | null)[] = capitals.map((c, k) => {
    const plan = planCapitalRoads(roads, c, (Math.atan2(cz - c.z, cx - c.x) * 180) / Math.PI, CAPITAL_CITY_R, { width: W, depth: D, wet: (p) => nearWater(p) < CAPITAL_ROADS.wetM || shoreAt(p) < CAPITAL_ROADS.wetM, slopeDeg: (p) => slopeAt(p.x, p.z), grown: { seed: opt.seed * 37 + k * 101 + 5, turn: 1 } });
    roads.splice(0, roads.length, ...plan.roads);
    return plan.ring;
  });

  if (wonder) features.push(wonder);

  // 3.0 railways (railgen.ts): no RNG draws, so every other part of the map is unchanged.
  // The rail router and its approaches ask for the distance to water: the bank's, now that the channel has a width.
  const weaves: V2[] = [];
  // `last`: the routing the map keeps (the rounds before it prepare the rivers, the same whatever opt.railApproach says).
  const rails = (last: boolean): ReturnType<typeof generateRails> => generateRails({
    width: W, depth: D, capitals, towns, slopeAt: (x, z) => (coast.at(x, z) < 20 || offWonder({ x, z }) < 20 ? 90 : slopeAt(x, z)), nearRiver: (p) => Math.max(0, nearWater(p)), riverCellCost: RIVER.railCellCost,
    riverCostMul: (p) => (weaves.some((w) => dist(w, p) < RIVER.railWeaveM) ? RIVER.railWeaveMul : 1), gridPath, smooth: (p) => chaikin(simplify(p, 8), 2), cityLinkMaxM: RAIL_CITY_LINK_M, stationGradeDeg: peaks ? HIGHLAND.stationDeg : undefined,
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
    const profile = withFords(r.profile!, L, crossingsS(r, [...roads, ...railLines]), (s) => nearCapital(pointAtS(r, s), RIVER.fordCapitalClearM) || shoreAt(pointAtS(r, s)) < RIVER.fordShoreM, new Rng(opt.seed * 53 + 4441 + ri * 131));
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
      if (shoreAt(p) < 34 || nearCapital(p, CAPITAL_GROUND.forestM) || nearWater(p) < 18 || slopeAt(p.x, p.z) > 26) continue;
      if (towns.some((t) => dist(t, p) < t.r + 25) || offWonder(p) < 24) continue;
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
    .filter((p) => !nearCapital(p, CAPITAL_GROUND.riverM)).map((p) => ({ x: p.x + 40, z: p.z + 30, r: 26 }));

  // --- features: mountains, passes, towns, capitals ---
  for (const r of ranges) {
    let peak = r.spine[0];
    let ph = -1;
    for (const p of r.spine) if (hAt(p.x, p.z) > ph) { ph = hAt(p.x, p.z); peak = p; }
    features.push({ kind: 'mountain', name: names.mountain(), pos: peak, radius: r.w });
    for (const ps of r.passes) features.push({ kind: 'pass', name: names.pass(), pos: ps, radius: 60 });
  }
  for (const p of peaks?.tops ?? []) features.push({ kind: 'mountain', name: names.mountain(), pos: p, radius: 180 });
  for (const p of peaks?.passes ?? []) if (slopeAt(p.x, p.z) < 22) features.push({ kind: 'pass', name: names.pass(), pos: p, radius: 60 });
  for (const h of hills) if (h.h > 30 && !features.some((f) => f.kind === 'hill' && dist(f.pos, h) < 200)) features.push({ kind: 'hill', name: names.hill(), pos: { x: h.x, z: h.z }, radius: h.r });
  for (const t of towns) features.push({ kind: t.kind === 'village' ? 'town' : t.kind === 'town' ? 'town' : 'city', name: t.name, pos: { x: t.x, z: t.z }, radius: t.r });

  // --- capitals as cities ---
  const cities: CityDef[] = capitals.map((c, k) => {
    const toward = Math.atan2(cz - c.z, cx - c.x);
    const fx = Math.cos(toward);
    const fz = Math.sin(toward);
    const at = (d: number, side = 0): V2 => ({ x: c.x + fx * d - fz * side, z: c.z + fz * d + fx * side });
    features.push({ kind: 'city', name: cityNames[k], pos: c, radius: 150 });
    const grow = capitalGrowM({ ring: rings[k] ?? undefined }); // (outside the suburbs)
    return {
      name: cityNames[k], hq: c, exit: at(70), truck: at(190),
      vanguard: [at(330 + grow, -70), at(330 + grow, 0), at(330 + grow, 70)], recon: at(300 + grow, -120),
      strongpoints: [{ pos: at(110, -60), facingDeg: (toward * 180) / Math.PI }, { pos: at(110, 60), facingDeg: (toward * 180) / Math.PI }],
      forwardDeg: (toward * 180) / Math.PI, ring: rings[k] ?? undefined,
    };
  });
  const capitalTowns = capitals.map((c, k) => {
    const r = capitalEdgeM({ ring: rings[k] ?? undefined }, CAPITAL_CITY_R);
    return { x: c.x, z: c.z, r, buildings: CAPITAL_HOUSES.city + (r > CAPITAL_CITY_R ? CAPITAL_HOUSES.suburb : 0), kind: 'capital' as const };
  });

  const harbours: HarbourDef[] = ports.map((q) => ({ place: `obj_${q.town}`, berth: q.berth, exit: q.exit, quay: q.quay }));
  const land = {
    id: `gen_${opt.seed}_${n}_${opt.size}${peaks ? '_mountains' : ''}`,
    name: peaks ? { zh: `群山战场 #${opt.seed}`, en: `Mountain front #${opt.seed}` } : { zh: `生成战场 #${opt.seed}`, en: `Generated front #${opt.seed}` },
    width: W + 2 * SEA.marginM, depth: D + 2 * SEA.marginM, seed: opt.seed, baseHeight: 0, noiseAmp: 0,
    hills: [], ridges: [], roads, forests,
    towns: [...capitalTowns, ...towns.map((t, k) => ({ x: t.x, z: t.z, r: t.r, buildings: t.buildings, kind: t.kind, streetAng: shaped.streetAng[k] }))],
    mud, rivers, cities, objectives, features, rails: railNet.rails, stations: railNet.stations,
  };
  // (after the last valley is cut: a rail crossing near by would level it again)
  if (wonder) levelWonder(wonder, H, nx, nz, CELL);
  return { ...shifted(land), heightfield: coast.frame(H), sea: coast.def(harbours) };
}
