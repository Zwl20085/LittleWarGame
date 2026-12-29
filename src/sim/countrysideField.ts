import { STRIP, stripDiscs } from './airstrip';
import { extentAlong } from './buildings';
import { arcOf, widthAtS } from './riverProfile';
import { COUNTRYSIDE, type CountrysideRules } from './countrysideRules';
import type { MapDef, SettlementKind } from './mapdef';
import { ValueNoise } from './noise';
import type { RoadsideGround } from './roadside';
import { Ground, type Building } from './terrain';
import type { V2 } from './vec';

/**
 * 5.1 countryside density field (countryside.ts): rasters and indices built once per terrain so
 * every placement query is O(1) or a short bucket scan. Pure geometry on the MapDef / Terrain.
 */

const S = 16;
const SEG_BUCKET = 64;
const RIVER_CAP = 200;

/** Nearest point on a set of polylines: distance and unit tangent. */
export interface Nearest {
  readonly d: number;
  readonly ux: number;
  readonly uz: number;
  /** Closest point on the polyline. */
  readonly px: number;
  readonly pz: number;
  /** Index of the polyline. */
  readonly line: number;
}
const FAR: Nearest = { d: Infinity, ux: 1, uz: 0, px: 0, pz: 0, line: -1 };

/** Bucketed segment index for polylines (roads, rails). */
export class SegIndex {
  private readonly seg: number[] = [];
  private readonly lineOf: number[] = [];
  private readonly cells = new Map<number, number[]>();

  constructor(lines: ReadonlyArray<ReadonlyArray<V2>>, reach: number) {
    lines.forEach((l, li) => {
      for (let s = 0; s < l.length - 1; s++) this.add(l[s], l[s + 1], reach, li);
    });
  }

  private add(a: V2, b: V2, reach: number, line: number): void {
    const id = this.seg.length / 4;
    this.seg.push(a.x, a.z, b.x, b.z);
    this.lineOf.push(line);
    const i0 = Math.floor((Math.min(a.x, b.x) - reach) / SEG_BUCKET);
    const i1 = Math.floor((Math.max(a.x, b.x) + reach) / SEG_BUCKET);
    const j0 = Math.floor((Math.min(a.z, b.z) - reach) / SEG_BUCKET);
    const j1 = Math.floor((Math.max(a.z, b.z) + reach) / SEG_BUCKET);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const k = i * 65536 + j;
      const list = this.cells.get(k);
      if (list) list.push(id);
      else this.cells.set(k, [id]);
    }
  }

  /** Nearest segment within the build reach of p (else d = Infinity); `skip` = a polyline to ignore. */
  nearest(x: number, z: number, skip = -1): Nearest {
    const list = this.cells.get(Math.floor(x / SEG_BUCKET) * 65536 + Math.floor(z / SEG_BUCKET));
    if (!list) return FAR;
    let best = Infinity;
    let bu = 1;
    let bv = 0;
    let bx = 0;
    let bz = 0;
    let bl = -1;
    for (const id of list) {
      if (this.lineOf[id] === skip) continue;
      const ax = this.seg[id * 4];
      const az = this.seg[id * 4 + 1];
      const vx = this.seg[id * 4 + 2] - ax;
      const vz = this.seg[id * 4 + 3] - az;
      const l2 = vx * vx + vz * vz;
      const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - ax) * vx + (z - az) * vz) / l2)) : 0;
      const d = Math.hypot(x - ax - vx * t, z - az - vz * t);
      if (d < best) {
        best = d;
        const L = Math.sqrt(l2) || 1;
        bu = vx / L;
        bv = vz / L;
        bx = ax + vx * t;
        bz = az + vz * t;
        bl = this.lineOf[id];
      }
    }
    return best === Infinity ? FAR : { d: best, ux: bu, uz: bv, px: bx, pz: bz, line: bl };
  }
}

/** Bucketed keep-out discs. */
export class KeepOut {
  private readonly cells = new Map<number, number[]>();
  private readonly disc: number[] = [];

  add(p: V2, r: number): void {
    const id = this.disc.length / 3;
    this.disc.push(p.x, p.z, r);
    for (let j = Math.floor((p.z - r) / SEG_BUCKET); j <= Math.floor((p.z + r) / SEG_BUCKET); j++) {
      for (let i = Math.floor((p.x - r) / SEG_BUCKET); i <= Math.floor((p.x + r) / SEG_BUCKET); i++) {
        const k = i * 65536 + j;
        const list = this.cells.get(k);
        if (list) list.push(id);
        else this.cells.set(k, [id]);
      }
    }
  }

  /** A disc of radius `extra` around p touches a keep-out disc. */
  hits(x: number, z: number, extra: number): boolean {
    const r = Math.ceil(extra / SEG_BUCKET);
    const ci = Math.floor(x / SEG_BUCKET);
    const cj = Math.floor(z / SEG_BUCKET);
    for (let j = cj - r; j <= cj + r; j++) for (let i = ci - r; i <= ci + r; i++) {
      for (const id of this.cells.get(i * 65536 + j) ?? []) {
        if (Math.hypot(this.disc[id * 3] - x, this.disc[id * 3 + 1] - z) < this.disc[id * 3 + 2] + extra) return true;
      }
    }
    return false;
  }
}

export interface CountrysideField {
  readonly rules: CountrysideRules;
  readonly roads: SegIndex;
  readonly rails: SegIndex;
  readonly keep: KeepOut;
  /** Suburb pressure 0..1 (falls from each settlement edge). */
  pressure(x: number, z: number): number;
  /** Ribbon reach 0..1 (longer falloff, used along roads). */
  reach(x: number, z: number): number;
  /** Centre of the settlement whose pressure dominates here (houses face it), or null. */
  owner(x: number, z: number): V2 | null;
  /** Distance from the nearest river's water edge (m, capped). */
  riverEdge(x: number, z: number): number;
  /** Dispersal multiplier (nucleated .. dispersed country). */
  dispersal(x: number, z: number): number;
  /** Clustering gain: high inside farm groups, near zero in the empty stretches between them. */
  cluster(x: number, z: number): number;
  /** Regional field-system orientation (rad): neighbouring farms share it. */
  grain(x: number, z: number): number;
  /** Share of forest ground in a 24 m ring around p. */
  forestShare(x: number, z: number): number;
  /** 0..1 suitability from slope, flood plain and forest. */
  suit(x: number, z: number): number;
}

const kindOf = (k: SettlementKind | undefined): SettlementKind => k ?? 'village';

interface Rasters {
  readonly nx: number;
  readonly nz: number;
  readonly pressure: Float32Array;
  readonly reach: Float32Array;
  readonly owner: Int32Array;
  readonly river: Float32Array;
}

function stampSettlements(def: MapDef, r: Rasters, rules: CountrysideRules): void {
  def.towns.forEach((tw, ti) => {
    const kind = kindOf(tw.kind);
    const lf = rules.fringeM[kind];
    const lr = rules.ribbonM[kind];
    const R = tw.r + lr * 3;
    const i0 = Math.max(0, Math.floor((tw.x - R) / S));
    const i1 = Math.min(r.nx - 1, Math.ceil((tw.x + R) / S));
    const j0 = Math.max(0, Math.floor((tw.z - R) / S));
    const j1 = Math.min(r.nz - 1, Math.ceil((tw.z + R) / S));
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
      const d = Math.max(0, Math.hypot(i * S - tw.x, j * S - tw.z) - tw.r);
      const k = j * r.nx + i;
      const p = lf > 0 ? Math.exp(-d / lf) : 0; // villages: no suburbs, only ribbons
      if (p > r.pressure[k]) {
        r.pressure[k] = p;
        r.owner[k] = ti;
      }
      r.reach[k] = Math.max(r.reach[k], Math.exp(-d / lr));
    }
  });
}

function stampRivers(def: MapDef, r: Rasters): void {
  for (const rv of def.rivers) {
    // 6.0: the river's own half width along its length (riverProfile.ts); without a profile, `width` throughout.
    const arc = arcOf(rv.points);
    for (let s = 0; s < rv.points.length - 1; s++) {
      const a = rv.points[s];
      const b = rv.points[s + 1];
      const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 8));
      for (let k = 0; k <= steps; k++) {
        const px = a.x + ((b.x - a.x) * k) / steps;
        const pz = a.z + ((b.z - a.z) * k) / steps;
        const half = (rv.profile ? widthAtS(rv, arc[s] + ((arc[s + 1] - arc[s]) * k) / steps) : rv.width) / 2;
        const R = RIVER_CAP + half;
        for (let j = Math.max(0, Math.floor((pz - R) / S)); j <= Math.min(r.nz - 1, Math.ceil((pz + R) / S)); j++) {
          for (let i = Math.max(0, Math.floor((px - R) / S)); i <= Math.min(r.nx - 1, Math.ceil((px + R) / S)); i++) {
            const d = Math.hypot(i * S - px, j * S - pz) - half;
            const idx = j * r.nx + i;
            if (d < r.river[idx]) r.river[idx] = d;
          }
        }
      }
    }
  }
}

function rasters(t: RoadsideGround, rules: CountrysideRules): Rasters {
  const nx = Math.floor(t.width / S) + 2;
  const nz = Math.floor(t.depth / S) + 2;
  const r: Rasters = {
    nx, nz, pressure: new Float32Array(nx * nz), reach: new Float32Array(nx * nz),
    owner: new Int32Array(nx * nz).fill(-1), river: new Float32Array(nx * nz).fill(RIVER_CAP),
  };
  stampSettlements(t.def, r, rules);
  stampRivers(t.def, r);
  return r;
}

/** Bilinear sample of a raster at (x, z). */
function sample(a: Float32Array, nx: number, nz: number, x: number, z: number): number {
  const fx = Math.max(0, Math.min(nx - 1.001, x / S));
  const fz = Math.max(0, Math.min(nz - 1.001, z / S));
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const k = j * nx + i;
  return (a[k] * (1 - tx) + a[k + 1] * tx) * (1 - tz) + (a[k + nx] * (1 - tx) + a[k + nx + 1] * tx) * tz;
}

/** Fixed points to keep clear (bridges, fords, passes, stations, objectives, city points, settlements, capital glacis). */
function keepOut(t: RoadsideGround, rules: CountrysideRules): KeepOut {
  const c = rules.clear;
  const k = new KeepOut();
  for (const b of t.bridges) k.add(b, Math.max(c.bridgeM, b.length / 2 + c.bridgeHeadM)); // (a long bridge's heads lie past the disc round its middle)
  for (const rv of t.def.rivers) for (const f of rv.fords) k.add(f, c.fordM);
  for (const f of t.def.features ?? []) if (f.kind === 'pass' || f.kind === 'wonder') k.add(f.pos, f.radius + c.passM);
  for (const s of t.def.stations ?? []) k.add(s.pos, c.stationM);
  for (const o of t.def.objectives) k.add(o.pos, (o.radius ?? 30) + c.objectiveM);
  for (const city of t.def.cities) {
    for (const p of [city.hq, city.exit, city.truck, city.recon, ...city.vanguard, ...city.strongpoints.map((s) => s.pos)]) k.add(p, c.pointM);
  }
  for (const tw of t.def.towns) k.add(tw, tw.r + (tw.kind === 'capital' ? c.capitalGlacisM : c.settlementM));
  // 6.0 (a small town with ring roads: the glacis lies before its ring; a big one's own reaches farther)
  for (const city of t.def.cities) if (city.ring) k.add(city.hq, city.ring.outerM + c.ringGlacisM);
  for (const city of t.def.cities) if (city.strip) for (const p of stripDiscs(city.strip)) k.add(p, STRIP.capitalW + 25);
  return k;
}

const smooth = (lo: number, hi: number, v: number): number => {
  const x = Math.max(0, Math.min(1, (v - lo) / (hi - lo)));
  return x * x * (3 - 2 * x);
};

/** Build the field for terrain `t` (deterministic in the map seed). */
export function buildField(t: RoadsideGround, rules: CountrysideRules = COUNTRYSIDE): CountrysideField {
  const r = rasters(t, rules);
  const noise = new ValueNoise((t.def.seed * 31 + 0xc5) >>> 0);
  const roads = new SegIndex(t.def.roads, 160);
  const rails = new SegIndex((t.def.rails ?? []).map((l) => l.pts), 40);
  const forestShare = (x: number, z: number): number => {
    let n = t.groundAt(x, z) === Ground.Forest ? 1 : 0;
    for (let a = 0; a < 8; a++) if (t.groundAt(x + Math.cos((a * Math.PI) / 4) * 24, z + Math.sin((a * Math.PI) / 4) * 24) === Ground.Forest) n++;
    return n / 9;
  };
  const riverEdge = (x: number, z: number): number => sample(r.river, r.nx, r.nz, x, z);
  return {
    rules, roads, rails, keep: keepOut(t, rules), forestShare, riverEdge,
    pressure: (x, z) => sample(r.pressure, r.nx, r.nz, x, z),
    reach: (x, z) => sample(r.reach, r.nx, r.nz, x, z),
    owner: (x, z) => {
      const o = r.owner[Math.max(0, Math.min(r.nz - 1, Math.round(z / S))) * r.nx + Math.max(0, Math.min(r.nx - 1, Math.round(x / S)))];
      return o >= 0 ? t.def.towns[o] : null;
    },
    dispersal: (x, z) => {
      const v = noise.fbm(x / rules.dispersalM, z / rules.dispersalM, 2);
      return rules.dispersal[0] + (rules.dispersal[1] - rules.dispersal[0]) * smooth(0.3, 0.7, v);
    },
    cluster: (x, z) => rules.clusterGain * smooth(rules.clusterBand[0], rules.clusterBand[1], noise.fbm(x / rules.clusterM + 71, z / rules.clusterM - 13, 2)),
    grain: (x, z) => noise.sample(x / 1600 + 40, z / 1600 - 40) * Math.PI,
    suit: (x, z) => {
      const sl = Math.max(t.slopeAt(x, z), t.slopeAt(x + 8, z), t.slopeAt(x, z + 8));
      const slope = 1 - smooth(rules.slopeDeg[0], rules.slopeDeg[1], sl);
      if (slope <= 0 || riverEdge(x, z) < rules.floodM) return 0;
      const f = forestShare(x, z);
      return f >= rules.forestMax ? 0 : slope * (1 - (0.5 * f) / rules.forestMax);
    },
  };
}

/**
 * True when footprints a and b are at least `gap` apart along one of their four edge axes
 * (separating-axis test; a sufficient condition for a wall-to-wall distance of `gap`).
 */
export function rectsClear(a: Building, b: Building, gap: number): boolean {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  for (const r of [a.rot, b.rot]) {
    // Local axes of the raster convention: lx = dx cos − dz sin, lz = dx sin + dz cos.
    const cs = Math.cos(r);
    const sn = Math.sin(r);
    for (const [ax, az] of [[cs, -sn], [sn, cs]]) {
      if (Math.abs(dx * ax + dz * az) >= extentAlong(a, ax, az) + extentAlong(b, ax, az) + gap) return true;
    }
  }
  return false;
}

/** Footprint sample points of `b` grown by `margin` (≈2 m grid), raster rotation convention. */
export function footprintPoints(b: Building, margin: number, out: V2[] = []): V2[] {
  let n = 0;
  const cs = Math.cos(b.rot);
  const sn = Math.sin(b.rot);
  const hw = b.w / 2 + margin;
  const hd = b.d / 2 + margin;
  const nx = Math.max(1, Math.ceil(hw));
  const nz = Math.max(1, Math.ceil(hd));
  for (let a = 0; a <= nx; a++) for (let c = 0; c <= nz; c++) {
    const lx = -hw + (2 * hw * a) / nx;
    const lz = -hd + (2 * hd * c) / nz;
    const x = b.x + lx * cs + lz * sn;
    const z = b.z - lx * sn + lz * cs;
    if (n < out.length) { out[n].x = x; out[n].z = z; } else out.push({ x, z });
    n++;
  }
  out.length = n;
  return out;
}
