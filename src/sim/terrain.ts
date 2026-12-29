import type { MapDef, TownDef } from './mapdef';
import { offStrip, overStrip, STRIP, type Strip } from './airstrip';
import { nearWall } from './buildings';
import { CAPITAL_CITY_R } from './capitalRoads';
import { SEA } from './naval/coast';
import { reliefAt } from './relief';
import { CAPITAL_TOWN, clearOfRoads, roadsRound, layoutCapital, layoutRingFarms, ringedCity } from './capitalTown';
import { placeRural } from './countryside';
import { rectsClear } from './countrysideField';
import { ValueNoise } from './noise';
import { arcOf, fordIntervals, RIVER, widthAtS } from './riverProfile';
import { TOWN_STREET_M, townBlockM } from './roadShape';
import { Rng } from './rng';
import { clamp, type V2 } from './vec';
import { stampWonder } from './wonder';

export const enum Ground {
  Open = 0,
  Road = 1,
  Forest = 2,
  Town = 3,
  Mud = 4,
  /** Deep river water: impassable, no cover, does not block LOS. */
  Water = 5,
  /** Shallow ford: passable, slow (as mud). */
  Ford = 6,
}

/** Left open at each corner of a block (m). */
const TOWN_CORNER_M = 7;
/** Between a terrace and what is not of it (m). */
const TOWN_YARD_M = 5;

export type BuildingKind = 'house' | 'barn' | 'block' | 'tower' | 'church' | 'factory';

export interface Building {
  readonly x: number;
  readonly z: number;
  readonly w: number;
  readonly d: number;
  readonly h: number;
  readonly rot: number;
  /** Visual archetype (houses have gable roofs; blocks/towers flat roofs; church has a steeple). */
  readonly kind: BuildingKind;
}

export interface Bridge {
  /** 'pontoon' = built during the match by engineers. */
  readonly kind?: 'fixed' | 'pontoon';
  readonly x: number;
  readonly z: number;
  /** Road direction across the river (radians, sim heading). */
  readonly angle: number;
  readonly length: number;
  readonly deckY: number;
  /** A pontoon that was taken away (Terrain.removeBridge): the slot stays so deck ids (indices) never shift; it lies off the map with no length. */
  readonly gone?: true;
}

export interface Tree {
  readonly x: number;
  readonly z: number;
  readonly s: number;
}

/** Heightfield + ground-type grid. All LOS / slope queries use this single source. */
export class Terrain {
  readonly cell = 4;
  readonly nx: number;
  readonly nz: number;
  readonly heights: Float32Array;
  readonly ground: Uint8Array;
  readonly buildings: Building[] = [];
  readonly trees: Tree[] = [];
  readonly bridges: Bridge[] = [];
  /** Water surface height per cell (NaN = no water). Rendering only; sim uses `ground`. */
  readonly waterSurface: Float32Array;
  /**
   * Heights for drawing only: identical to `heights` except the river channel continues under
   * bridges (the sim keeps the causeway at deck height so units cross on the bridge).
   */
  visualHeights: Float32Array = new Float32Array(0);
  /**
   * Bumped by every runtime write to `heights`, `ground` or `waterSurface` after construction
   * (addBridge, bridgeCut cut / restore, transportjobs.paintRoad), on whichever thread's terrain
   * was written. Read-only counter for caches (render/terrainView.ts surfaceRev); not serialised.
   */
  surfaceRev = 0;
  /** Bumped whenever `bridges` changes after construction (addBridge, removeBridge). */
  bridgesRev = 0;
  maxHeight = 0;
  /**
   * Building occupancy raster (user request: buildings have collision and stop shells).
   * 2 m cells holding the roof height in metres (0 = open). Enclosed courtyards count as
   * low walls so nothing can get trapped inside a block.
   */
  readonly bcell = 2;
  bnx = 0;
  bnz = 0;
  bldH: Uint8Array = new Uint8Array(0);
  /** The street grids of the towns and cities (layoutSettlement): a crossing of two streets at (x, z), blocks of `block` m, streets of `street` m between them, one way of them along `ang`. */
  readonly streetGrids: Array<{ readonly x: number; readonly z: number; readonly ang: number; readonly block: number; readonly street: number }> = [];

  constructor(readonly def: MapDef) {
    this.nx = Math.floor(def.width / this.cell) + 1;
    this.nz = Math.floor(def.depth / this.cell) + 1;
    this.heights = new Float32Array(this.nx * this.nz);
    this.ground = new Uint8Array(this.nx * this.nz);
    this.waterSurface = new Float32Array(this.nx * this.nz).fill(NaN);
    this.buildHeights();
    this.paintGround();
    this.carveRivers();
    this.floodSea();
    this.scatterProps();
    this.rasterizeBuildings();
  }

  private rasterizeBuildings(): void {
    const c = this.bcell;
    this.bnx = Math.ceil(this.def.width / c) + 1;
    this.bnz = Math.ceil(this.def.depth / c) + 1;
    const H = (this.bldH = new Uint8Array(this.bnx * this.bnz));
    for (const b of this.buildings) {
      // Three.js Y rotation (as drawn): local (lx, lz) = (dx cos − dz sin, dx sin + dz cos).
      const cs = Math.cos(b.rot);
      const sn = Math.sin(b.rot);
      const hw = b.w / 2;
      const hd = b.d / 2;
      const r = Math.hypot(hw, hd);
      const h = Math.min(255, Math.ceil(b.h));
      const i0 = Math.max(0, Math.floor((b.x - r) / c));
      const i1 = Math.min(this.bnx - 1, Math.ceil((b.x + r) / c));
      const j0 = Math.max(0, Math.floor((b.z - r) / c));
      const j1 = Math.min(this.bnz - 1, Math.ceil((b.z + r) / c));
      for (let j = j0; j <= j1; j++) {
        for (let i = i0; i <= i1; i++) {
          const dx = i * c - b.x;
          const dz = j * c - b.z;
          if (Math.abs(dx * cs - dz * sn) <= hw && Math.abs(dx * sn + dz * cs) <= hd) {
            const k = j * this.bnx + i;
            if (H[k] < h) H[k] = h;
          }
        }
      }
    }
    for (const f of this.def.features ?? []) stampWonder(f, H, this.bnx, this.bnz, c);
    this.sealCourtyards();
  }

  /**
   * Flood open ground from the map border and from objective / city squares; open cells it
   * cannot reach (closed courtyards) become 3 m walls.
   */
  private sealCourtyards(): void {
    const H = this.bldH;
    const nx = this.bnx;
    const nz = this.bnz;
    const seen = new Uint8Array(nx * nz);
    const queue = new Int32Array(nx * nz);
    let head = 0;
    let tail = 0;
    const push = (k: number): void => {
      if (seen[k] || H[k] > 0) return;
      seen[k] = 1;
      queue[tail++] = k;
    };
    for (let i = 0; i < nx; i++) {
      push(i);
      push((nz - 1) * nx + i);
    }
    for (let j = 0; j < nz; j++) {
      push(j * nx);
      push(j * nx + nx - 1);
    }
    // Squares around objectives and city points stay open even inside a closed ring of houses.
    const seeds: V2[] = [...this.def.objectives.map((o) => o.pos), ...this.def.cities.flatMap((c) => [c.hq, c.exit, c.truck])];
    const R = 6;
    for (const p of seeds) {
      const ci = Math.round(p.x / this.bcell);
      const cj = Math.round(p.z / this.bcell);
      for (let dj = -R; dj <= R; dj++) {
        for (let di = -R; di <= R; di++) {
          const i = ci + di;
          const j = cj + dj;
          if (i >= 0 && j >= 0 && i < nx && j < nz) push(j * nx + i);
        }
      }
    }
    while (head < tail) {
      const k = queue[head++];
      const i = k % nx;
      if (i > 0) push(k - 1);
      if (i < nx - 1) push(k + 1);
      if (k >= nx) push(k - nx);
      if (k < (nz - 1) * nx) push(k + nx);
    }
    for (let k = 0; k < H.length; k++) if (!seen[k] && H[k] === 0) H[k] = 3;
  }

  /** Roof height of the building occupying (x, z), 0 if open ground. */
  buildingH(x: number, z: number): number {
    const i = Math.round(x / this.bcell);
    const j = Math.round(z / this.bcell);
    if (!(i >= 0 && j >= 0 && i < this.bnx && j < this.bnz)) return 0; // also rejects NaN
    return this.bldH[j * this.bnx + i];
  }

  /** Building cells within radius `r` of (x, z) — 8 m nav cells use this for their cost. */
  buildingCover(x: number, z: number, r: number): number {
    const c = this.bcell;
    const i0 = Math.max(0, Math.round((x - r) / c));
    const i1 = Math.min(this.bnx - 1, Math.round((x + r) / c));
    const j0 = Math.max(0, Math.round((z - r) / c));
    const j1 = Math.min(this.bnz - 1, Math.round((z + r) / c));
    let n = 0;
    let b = 0;
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        n++;
        if (this.bldH[j * this.bnx + i] > 0) b++;
      }
    }
    return n > 0 ? b / n : 0;
  }

  /**
   * Local detour around buildings: breadth-first search on the 2 m raster inside a square
   * window around `from`, returning waypoints to the reachable cell closest to `to`.
   * Called only when a unit is actually blocked by a building (rare, ≈2 000 cells).
   */
  detour(from: V2, to: V2, radius = 40, walk: Walk = ALWAYS, tight = false): V2[] | null {
    const c = this.bcell;
    const R = Math.ceil(radius / c);
    const W = 2 * R + 1;
    const ci = Math.round(from.x / c);
    const cj = Math.round(from.z / c);
    const prev = (Terrain.detourPrev.length >= W * W ? Terrain.detourPrev : (Terrain.detourPrev = new Int32Array(W * W)));
    prev.fill(-2, 0, W * W);
    const queue = Terrain.detourQueue.length >= W * W ? Terrain.detourQueue : (Terrain.detourQueue = new Int32Array(W * W));
    const free = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < this.bnx && j < this.bnz && this.bldH[j * this.bnx + i] === 0 && walk(i * c, j * c);
    // Keep one cell of clearance from walls (relaxed right next to the start; `tight`: none, so a 2-4 m gap between houses is a way).
    const open = (li: number, lj: number): boolean => {
      const i = ci + li - R;
      const j = cj + lj - R;
      if (!free(i, j)) return false;
      if (tight || (Math.abs(li - R) <= 1 && Math.abs(lj - R) <= 1)) return true;
      return free(i + 1, j) && free(i - 1, j) && free(i, j + 1) && free(i, j - 1);
    };
    const start = R * W + R;
    prev[start] = -1;
    let head = 0;
    let tail = 0;
    queue[tail++] = start;
    let best = start;
    let bestD = Infinity;
    const tx = to.x / c - ci + R;
    const tz = to.z / c - cj + R;
    while (head < tail) {
      const k = queue[head++];
      const li = k % W;
      const lj = (k - li) / W;
      const d = (li - tx) * (li - tx) + (lj - tz) * (lj - tz);
      if (d < bestD) {
        bestD = d;
        best = k;
      }
      for (let n = 0; n < 8; n++) {
        const ni = li + DI[n];
        const nj = lj + DJ[n];
        if (ni < 0 || nj < 0 || ni >= W || nj >= W) continue;
        const nk = nj * W + ni;
        if (prev[nk] !== -2 || !open(ni, nj)) continue;
        // No corner cutting through a wall.
        if (n >= 4 && (!open(li + DI[n], lj) || !open(li, lj + DJ[n]))) continue;
        prev[nk] = k;
        queue[tail++] = nk;
      }
    }
    if (best === start) return null;
    const cells: number[] = [];
    for (let k = best; k !== -1 && k !== start; k = prev[k]) cells.push(k);
    cells.reverse();
    // String-pull: keep only corner points whose straight legs stay clear of every wall.
    const at = (k: number): V2 => ({ x: (ci + (k % W) - R) * c, z: (cj + Math.floor(k / W) - R) * c });
    const pts: V2[] = [];
    let anchor: V2 = from;
    let s = 0;
    while (s < cells.length) {
      let far = s;
      for (let m = cells.length - 1; m > s; m--) {
        if (this.wallFree(anchor, at(cells[m]), walk, tight ? 0.2 : 0.8)) {
          far = m;
          break;
        }
      }
      anchor = at(cells[far]);
      pts.push(anchor);
      s = far + 1;
    }
    return pts;
  }

  /** Straight segment clear of buildings (0.8 m samples on the 2 m raster; `stepM` finer to catch clipped corners). */
  wallFree(a: V2, b: V2, walk: Walk = ALWAYS, stepM = 0.8): boolean {
    const n = Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / stepM);
    for (let k = 1; k <= n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      if (this.buildingH(x, z) > 0 || !walk(x, z)) return false;
    }
    return true;
  }

  private static detourPrev = new Int32Array(0);
  private static detourQueue = new Int32Array(0);

  /** Nearest point not inside a building (spiral on the 2 m raster), or `p` itself. */
  freeNear(p: V2, maxR = 40): V2 {
    if (this.buildingH(p.x, p.z) === 0) return p;
    const c = this.bcell;
    const ci = Math.round(p.x / c);
    const cj = Math.round(p.z / c);
    const R = Math.ceil(maxR / c);
    for (let rr = 1; rr <= R; rr++) {
      let best = -1;
      let bd = Infinity;
      for (let dj = -rr; dj <= rr; dj++) {
        for (let di = -rr; di <= rr; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== rr) continue;
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= this.bnx || j >= this.bnz || this.bldH[j * this.bnx + i] > 0) continue;
          const d = di * di + dj * dj;
          if (d < bd) {
            bd = d;
            best = j * this.bnx + i;
          }
        }
      }
      if (best >= 0) return { x: (best % this.bnx) * c, z: Math.floor(best / this.bnx) * c };
    }
    return p;
  }

  get width(): number {
    return this.def.width;
  }
  get depth(): number {
    return this.def.depth;
  }

  private rawHeight(x: number, z: number, noise: ValueNoise): number {
    const d = this.def;
    const h = reliefAt(d, x, z, d.baseHeight + d.noiseAmp * (noise.fbm(x / 140, z / 140, 3) - 0.5) * 2);
    return Math.max(0, h);
  }

  private buildHeights(): void {
    const noise = new ValueNoise(this.def.seed);
    const hf = this.def.heightfield;
    if (hf && hf.length === this.heights.length) this.heights.set(hf);
    else {
      for (let j = 0; j < this.nz; j++) {
        for (let i = 0; i < this.nx; i++) {
          this.heights[j * this.nx + i] = this.rawHeight(i * this.cell, j * this.cell, noise);
        }
      }
    }
    // Flatten around cities and along roads so traffic flows (GAME_DESIGN §5.1.1).
    for (const town of this.def.towns) this.flattenDisc(town.x, town.z, town.r, 0.85);
    for (const c of this.def.cities) if (c.strip) this.level(c.strip);
    for (const road of this.def.roads) {
      for (let s = 0; s < road.length - 1; s++) this.smoothSegment(road[s], road[s + 1], 10);
    }
    for (let k = 0; k < this.heights.length; k++) this.maxHeight = Math.max(this.maxHeight, this.heights[k]);
  }

  /** The ground of an airfield: one level, with a bank round it. */
  private level(s: Strip): void {
    let sum = 0;
    let n = 0;
    overStrip(s, STRIP.capitalW, 0, 12, (p) => { sum += this.sampleRaw(p.x, p.z); n++; return true; });
    const at = sum / n;
    this.forCells(s.x, s.z, STRIP.halfL + STRIP.capitalW + 50, (idx) => {
      const i = idx % this.nx;
      const w = clamp(1.15 - offStrip(s, STRIP.capitalW, { x: i * this.cell, z: ((idx - i) / this.nx) * this.cell }) / 45, 0, 1);
      this.heights[idx] += (at - this.heights[idx]) * w * w * (3 - 2 * w);
    });
  }

  private flattenDisc(cx: number, cz: number, r: number, strength: number): void {
    const target = this.sampleRaw(cx, cz);
    this.forCells(cx, cz, r * 1.3, (idx, d) => {
      const w = strength * clamp(1.3 - d / r, 0, 1);
      this.heights[idx] = this.heights[idx] * (1 - w) + target * w;
    });
  }

  private smoothSegment(a: V2, b: V2, halfWidth: number): void {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.ceil(len / this.cell);
    for (let s = 0; s <= steps; s++) {
      const t = s / steps;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      // Cap road grade by easing the centre toward a local average.
      const avg = (this.sampleRaw(x - 12, z) + this.sampleRaw(x + 12, z) + this.sampleRaw(x, z - 12) + this.sampleRaw(x, z + 12)) / 4;
      this.forCells(x, z, halfWidth * 2, (idx, d) => {
        const w = 0.6 * clamp(1.5 - d / halfWidth, 0, 1);
        this.heights[idx] = this.heights[idx] * (1 - w) + avg * w;
      });
    }
  }

  private sampleRaw(x: number, z: number): number {
    const i = clamp(Math.round(x / this.cell), 0, this.nx - 1);
    const j = clamp(Math.round(z / this.cell), 0, this.nz - 1);
    return this.heights[j * this.nx + i];
  }

  private forCells(cx: number, cz: number, r: number, fn: (idx: number, d: number) => void): void {
    const i0 = Math.max(0, Math.floor((cx - r) / this.cell));
    const i1 = Math.min(this.nx - 1, Math.ceil((cx + r) / this.cell));
    const j0 = Math.max(0, Math.floor((cz - r) / this.cell));
    const j1 = Math.min(this.nz - 1, Math.ceil((cz + r) / this.cell));
    for (let j = j0; j <= j1; j++) {
      for (let i = i0; i <= i1; i++) {
        const d = Math.hypot(i * this.cell - cx, j * this.cell - cz);
        if (d <= r) fn(j * this.nx + i, d);
      }
    }
  }

  private paintGround(): void {
    for (const m of this.def.mud) this.forCells(m.x, m.z, m.r, (idx) => (this.ground[idx] = Ground.Mud));
    for (const f of this.def.forests) this.forCells(f.x, f.z, f.r, (idx) => (this.ground[idx] = Ground.Forest));
    // (a capital: its city; its suburbs are open country but for the ground round each house, paintPlots)
    for (const t of this.def.towns) this.forCells(t.x, t.z, t.kind === 'capital' ? Math.min(t.r, CAPITAL_CITY_R) : t.r, (idx) => (this.ground[idx] = Ground.Town));
    for (const road of this.def.roads) {
      for (let s = 0; s < road.length - 1; s++) {
        const a = road[s];
        const b = road[s + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const steps = Math.ceil(len / 2);
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          this.forCells(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t, 8, (idx) => (this.ground[idx] = Ground.Road));
        }
      }
    }
  }

  /** 1 where a cell lies within 9 m of a road centreline (built once, for river carving). */
  private nearRoadMask: Uint8Array | null = null;

  private nearRoad(idx: number): boolean {
    if (!this.nearRoadMask) {
      const mask = (this.nearRoadMask = new Uint8Array(this.nx * this.nz));
      for (const road of this.def.roads) {
        for (let s = 0; s < road.length - 1; s++) {
          const a = road[s];
          const b = road[s + 1];
          const steps = Math.max(1, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 2));
          for (let k = 0; k <= steps; k++) this.forCells(a.x + ((b.x - a.x) * k) / steps, a.z + ((b.z - a.z) * k) / steps, 9, (i, d) => { if (d < 9) mask[i] = 1; });
        }
      }
    }
    return this.nearRoadMask[idx] === 1;
  }

  /**
   * Carve river channels after roads are painted: deep water is impassable, fords are
   * shallow; road crossings stay as causeways and are reported as bridges.
   */
  private carveRivers(): void {
    const n = this.nx * this.nz;
    for (const river of this.def.rivers) {
      const pts = river.points;
      const arc = arcOf(pts);
      // 6.0 (riverProfile.ts): the width varies along a profiled river and its shallows are whole stretches; a river
      // without a profile keeps one width and is shallow around its ford points (bed and banks as before 6.0).
      const profiled = !!river.profile;
      const fords = fordIntervals(river);
      /** Per touched cell: distance to the water's edge (<= 0 in the channel), from the centre-line sample that gives the least. */
      const edge = new Float32Array(n).fill(Infinity);
      const surf = new Float32Array(n);
      const bankOf = new Float32Array(n);
      const fordAt = new Uint8Array(n);
      const deepAt = new Float32Array(n);
      const cells: number[] = [];
      for (let s = 0; s < pts.length - 1; s++) {
        const a = pts[s];
        const b = pts[s + 1];
        const len = Math.hypot(b.x - a.x, b.z - a.z);
        const steps = Math.max(1, Math.ceil(len / 3));
        for (let k = 0; k <= steps; k++) {
          const t = k / steps;
          const cx = a.x + (b.x - a.x) * t;
          const cz = a.z + (b.z - a.z) * t;
          const at = arc[s] + len * t;
          const half = widthAtS(river, at) / 2;
          const ford = fords.some((f) => at >= f.s0 && at <= f.s1);
          // Deep water beside a fordable stretch shelves up toward it (profiled rivers): 0 at the ford's end, 1 from fordShelveM on.
          const off = ford || !profiled ? 1 : fords.reduce((m, f) => Math.min(m, at < f.s0 ? f.s0 - at : at - f.s1), Infinity) / RIVER.fordShelveM;
          const deepK = ford ? 0 : Math.min(1, off) ** 2 * (3 - 2 * Math.min(1, off));
          const bank = profiled ? (ford ? RIVER.bankM.ford : RIVER.bankM.deep) : RIVER.bankM.deep;
          // The surface follows the (pre-carve) valley floor along the centre line.
          const level = this.sampleRaw(cx, cz) - 2.5;
          this.forCells(cx, cz, half + bank, (idx, d) => {
            const e = d - half;
            if (e >= edge[idx]) return;
            if (edge[idx] === Infinity) cells.push(idx);
            edge[idx] = e;
            surf[idx] = level;
            bankOf[idx] = bank;
            fordAt[idx] = ford ? 1 : 0;
            deepAt[idx] = deepK;
          });
        }
      }
      const D = RIVER.depthM;
      for (const idx of cells) {
        if (this.ground[idx] === Ground.Road) continue; // bridge causeway
        if (this.nearRoad(idx)) continue;
        const e = edge[idx];
        const ford = fordAt[idx] === 1;
        if (e <= 0) {
          // A profiled river shelves from its banks: a ford is ankle-deep at the edge, deep water drops off over 10 m.
          const shelf = profiled ? clamp(-e / (ford ? 14 : 10), 0, 1) : 1;
          const depth = ford ? D.ford * (0.35 + 0.65 * shelf) : (D.ford + (D.deep - D.ford) * deepAt[idx]) * (0.3 + 0.7 * shelf);
          this.heights[idx] = Math.min(this.heights[idx], surf[idx] - depth);
          this.ground[idx] = ford ? Ground.Ford : Ground.Water;
          this.waterSurface[idx] = surf[idx];
        } else {
          // Bank: ease down toward the water line.
          const w = 1 - e / bankOf[idx];
          const target = surf[idx] + 0.3;
          if (this.heights[idx] > target) this.heights[idx] = this.heights[idx] * (1 - w * 0.85) + target * w * 0.85;
          // 6.0: ground lower than the water beside a wide channel is raised to the bank line (no water standing on the bank).
          else if (profiled && this.heights[idx] < target) this.heights[idx] += (target - this.heights[idx]) * Math.min(1, w * 3);
          this.waterSurface[idx] = surf[idx]; // water continues under the bank; terrain clips a smooth shoreline
        }
      }
      // Visual channel under the road crossing (the bridge model spans it).
      if (this.visualHeights.length === 0) this.visualHeights = this.heights.slice();
      for (const idx of cells) {
        if (this.ground[idx] !== Ground.Road || edge[idx] > 0) continue;
        this.visualHeights[idx] = Math.min(this.visualHeights[idx], surf[idx] - D.deep);
        this.waterSurface[idx] = surf[idx];
      }
      // Bridges = road segments crossing the river centreline.
      const legacyHalf = river.width / 2;
      for (const road of this.def.roads) {
        for (let r = 0; r < road.length - 1; r++) {
          for (let s = 0; s < pts.length - 1; s++) {
            const hit = segIntersect(road[r], road[r + 1], pts[s], pts[s + 1]);
            if (!hit) continue;
            // A road over a ford point of an unprofiled river is a road ford; a profiled river's fords carry no vehicles, so it is always a bridge.
            const ford = !profiled && river.fords.some((f) => Math.hypot(f.x - hit.x, f.z - hit.z) < legacyHalf + 8);
            if (ford || this.bridges.some((b) => Math.hypot(b.x - hit.x, b.z - hit.z) < 10)) continue;
            const width = widthAtS(river, arc[s] + Math.hypot(hit.x - pts[s].x, hit.z - pts[s].z));
            this.bridges.push({
              x: hit.x, z: hit.z, angle: Math.atan2(road[r + 1].z - road[r].z, road[r + 1].x - road[r].x),
              length: width + 14, deckY: this.heightAt(hit.x, hit.z) + 0.4,
            });
          }
        }
      }
    }
    this.maxHeight = 0;
    for (let k = 0; k < this.heights.length; k++) this.maxHeight = Math.max(this.maxHeight, this.heights[k]);
    if (this.visualHeights.length === 0) this.visualHeights = this.heights;
    else {
      // Carving happened before later rivers modified `heights`: re-sync non-bridge cells.
      for (let k = 0; k < this.heights.length; k++) {
        if (!(this.ground[k] === Ground.Road && !Number.isNaN(this.waterSurface[k]))) this.visualHeights[k] = this.heights[k];
      }
    }
  }

  /** The sea (naval/coast.ts): its bed, its surface and the beach; over the river mouths, which run out into it. */
  private floodSea(): void {
    const sea = this.def.sea;
    if (!sea) return;
    const ownVisual = this.visualHeights !== this.heights;
    for (let k = 0; k < this.heights.length; k++) {
      const m = sea.shore[k];
      if (m > SEA.beachWidthM) continue;
      if (m >= 0) {
        // The beach slopes to the water line; the water runs on under it so that the ground clips a smooth shore.
        if (this.ground[k] === Ground.Water || this.ground[k] === Ground.Ford) continue;
        const t = m / SEA.beachWidthM;
        this.heights[k] = Math.min(this.heights[k], sea.level + 0.25 + (SEA.beachM - 0.25) * t * t);
        if (m < 12) this.waterSurface[k] = sea.level;
      } else {
        const d = -m;
        // (shelving over the shoal, then falling off to the deep; `shore` is told up to 127 m only)
        this.heights[k] = sea.level - Math.max(0.4, d <= SEA.shoalM ? (SEA.shoalDepthM * d) / SEA.shoalM : SEA.deepM);
        this.ground[k] = Ground.Water;
        this.waterSurface[k] = sea.level;
      }
      if (ownVisual) this.visualHeights[k] = this.heights[k];
    }
  }

  /** Is `(x, z)` at sea (not a river)? */
  isSea(x: number, z: number): boolean {
    return this.shoreM(x, z) < 0;
  }

  /** Distance to the sea's shore (m, at most 127): positive on land, negative at sea; 127 on a map without a sea. */
  shoreM(x: number, z: number): number {
    const sea = this.def.sea;
    if (!sea) return 127;
    const i = clamp(Math.round(x / this.cell), 0, this.nx - 1);
    const j = clamp(Math.round(z / this.cell), 0, this.nz - 1);
    return sea.shore[j * this.nx + i];
  }

  /** THE answer to "is this on the land of this map": `m` or more from the map's edge and from the sea (m; at most 120 from the sea). */
  onLand(p: V2, m = 0): boolean {
    return p.x >= m && p.z >= m && p.x <= this.width - m && p.z <= this.depth - m && this.shoreM(p.x, p.z) >= Math.min(m, 120);
  }

  /** `p`, or the ground nearest the way from it to the middle of the land that is `onLand` by `m`. */
  landward(p: V2, m = 0): V2 {
    const l = this.def.sea?.land ?? { x0: 0, z0: 0, x1: this.width, z1: this.depth };
    const q = { x: clamp(p.x, l.x0 + m, l.x1 - m), z: clamp(p.z, l.z0 + m, l.z1 - m) };
    const c = { x: this.width / 2, z: this.depth / 2 };
    const L = Math.hypot(c.x - q.x, c.z - q.z);
    for (let d = 0; d < L && !this.onLand(q, m); d += 16) {
      q.x += ((c.x - q.x) / Math.max(16, L - d)) * 16;
      q.z += ((c.z - q.z) / Math.max(16, L - d)) * 16;
    }
    return q;
  }

  /** How far the land goes from `p` along the unit vector (ux, uz), looked at up to `mostM` (m). */
  landRoomM(p: V2, ux: number, uz: number, mostM: number): number {
    const to = (q: number, u: number, max: number): number => (Math.abs(u) > 1e-9 ? ((u > 0 ? max : 0) - q) / u : Infinity);
    const edge = Math.max(0, Math.min(mostM, to(p.x, ux, this.width), to(p.z, uz, this.depth)));
    if (this.def.sea) for (let d = 0; d < edge; d += 16) if (this.isSea(p.x + ux * d, p.z + uz * d)) return Math.max(0, d - 16);
    return edge;
  }

  private scatterProps(): void {
    const rng = new Rng(this.def.seed ^ 0x5eed);
    for (const t of this.def.towns) this.layoutSettlement(t, rng);
    for (const f of this.def.forests) {
      const count = Math.round((f.r * f.r) / 70);
      for (let k = 0; k < count; k++) {
        const a = rng.next() * Math.PI * 2;
        const r = Math.sqrt(rng.next()) * f.r;
        const x = f.x + Math.cos(a) * r;
        const z = f.z + Math.sin(a) * r;
        if (this.groundAt(x, z) !== Ground.Forest) continue;
        this.trees.push({ x, z, s: rng.range(0.8, 1.35) });
      }
    }
    // 6.0 farmsteads outside the capitals' ring roads (before the country's own: those keep off them).
    this.buildings.push(...layoutRingFarms(this, this.buildings));
    // 2.2 roadside farmsteads, then 5.1 countryside + rail corridor cleared (countryside.ts; own RNG streams).
    placeRural(this);
  }

  /** Town ground round every house of a capital's suburbs: they give cover as a town does, and the gardens and greens between them can be seen and shot across. */
  private paintPlots(t: TownDef, houses: readonly Building[]): void {
    for (const b of houses) {
      if (Math.hypot(b.x - t.x, b.z - t.z) < CAPITAL_CITY_R) continue;
      this.forCells(b.x, b.z, Math.hypot(b.w, b.d) / 2 + PLOT_M, (idx) => { if (this.ground[idx] === Ground.Open || this.ground[idx] === Ground.Forest) this.ground[idx] = Ground.Town; });
    }
  }

  /**
   * Villages: organic clusters of houses and barns. Towns and cities (capitals: capitalTown.ts): a street grid with
   * terraced blocks along streets, a church on the square, and (cities) tall towers/factories.
   */
  private layoutSettlement(t: TownDef, rng: Rng): void {
    const kind = t.kind ?? (t.buildings > 40 ? 'town' : 'village');
    if (kind === 'capital') {
      const houses = layoutCapital(t, this);
      this.buildings.push(...houses);
      this.paintPlots(t, houses);
      return;
    }
    const ringed = ringedCity(this.def, t) !== null;
    // (6.0: the whole house keeps off the road, not its middle alone: every tenth one stood with a corner on the carriageway)
    const roads = roadsRound(this.def, t, t.r + 40);
    const offRoad = (b: Building): boolean => clearOfRoads(roads, b, ringed ? CAPITAL_TOWN.roadClearM : LANE_M);
    const placed: Building[] = [];
    const fits = (x: number, z: number, w: number, d: number): boolean => {
      if (!this.inBounds(x, z)) return false;
      const g = this.groundAt(x, z);
      if (g === Ground.Road || g === Ground.Water || g === Ground.Ford) return false;
      if (this.slopeAt(x, z) > 14) return false;
      const rr = Math.max(w, d) * 0.55;
      for (const b of placed) if (Math.hypot(b.x - x, b.z - z) < rr + Math.max(b.w, b.d) * 0.55) return false;
      return true;
    };
    /** Dry level ground, and a passage to every house that stands already (those of one terrace are put down together). */
    const standsWell = (b: Building): boolean => {
      if (!this.inBounds(b.x, b.z) || this.slopeAt(b.x, b.z) > 14) return false;
      const g = this.groundAt(b.x, b.z);
      return g !== Ground.Road && g !== Ground.Water && g !== Ground.Ford && placed.every((o) => rectsClear(o, b, TOWN_YARD_M));
    };
    const add = (b: Building): void => {
      placed.push(b);
      this.buildings.push(b);
    };
    if (kind === 'village') {
      for (let tries = 0; tries < t.buildings * 14 && placed.length < t.buildings; tries++) {
        const a = rng.next() * Math.PI * 2;
        const r = Math.sqrt(rng.next()) * t.r * 0.95;
        const x = t.x + Math.cos(a) * r;
        const z = t.z + Math.sin(a) * r;
        const barn = rng.chance(0.18);
        const w = barn ? rng.range(12, 18) : rng.range(6, 11);
        const d = barn ? rng.range(8, 11) : rng.range(5, 8);
        if (!fits(x, z, w, d)) continue;
        // Houses face the village centre (roughly).
        const rot = Math.atan2(t.z - z, t.x - x) + (rng.chance(0.5) ? 0 : Math.PI / 2) + rng.range(-0.2, 0.2);
        if (!offRoad({ x, z, w, d, h: 0, rot, kind: 'house' })) continue;
        add({ x, z, w, d, h: barn ? rng.range(6, 9) : rng.range(4.5, 7.5), rot, kind: barn ? 'barn' : 'house' });
      }
      return;
    }
    // Street grid, rotated to the town's local orientation.
    const lot = rng.range(0, Math.PI / 2);
    const ang = t.streetAng ?? lot;
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const block = townBlockM(kind);
    const street = TOWN_STREET_M;
    this.streetGrids.push({ x: t.x, z: t.z, ang, block, street });
    const toWorld = (u: number, v: number): { x: number; z: number } => ({ x: t.x + u * ca - v * sa, z: t.z + u * sa + v * ca });
    const big = kind === 'city';
    // Landmarks first: church on the square; towers near the centre of cities.
    const corner = block / 2 + street / 2;
    for (const [u, v] of [[corner, corner], [-corner, corner], [-corner, -corner], [corner, -corner]]) {
      const b: Building = { ...toWorld(u, v), w: 26, d: 13, h: 14, rot: -ang, kind: 'church' };
      if (!fits(b.x, b.z, 14, 26) || !offRoad(b)) continue;
      add(b);
      break;
    }
    if (big) {
      const towers = 4;
      for (let k = 0, tries = 0; k < towers && tries < 60; tries++) {
        const a = rng.next() * Math.PI * 2;
        const r = rng.range(15, t.r * 0.45);
        const p = { x: t.x + Math.cos(a) * r, z: t.z + Math.sin(a) * r };
        const w = rng.range(12, 18);
        if (!fits(p.x, p.z, w, w)) continue;
        const b: Building = { x: p.x, z: p.z, w, d: w * rng.range(0.8, 1.2), h: rng.range(22, 38), rot: -ang, kind: 'tower' };
        if (!offRoad(b)) continue;
        add(b);
        k++;
      }
    }
    const half = t.r;
    const cell = block + street;
    // (the middle of the place is a crossing of two streets)
    const rows = Math.ceil(half / cell);
    for (let i = -rows; i < rows; i++) {
      for (let j = -rows; j < rows; j++) {
        const gu = (i + 0.5) * cell;
        const gv = (j + 0.5) * cell;
        // One terrace along each side of the block, its fronts on the street. The corners stay open: that is the way into the yard behind them.
        for (let side = 0; side < 4; side++) {
          const turn = [0, Math.PI / 2, Math.PI, -Math.PI / 2][side];
          const cs = Math.cos(turn);
          const sn = Math.sin(turn);
          // Density falls off toward the edge (suburbs), keep a round silhouette.
          const mid = Math.hypot(gu + sn * (block / 2), gv - cs * (block / 2)) / half;
          if (mid > 1 || rng.chance(mid * 0.12)) continue;
          const core = mid < 0.45;
          const works = !core && big && rng.chance(0.15);
          const deep = works ? 15 : rng.range(8, 11);
          const free = block - 2 * TOWN_CORNER_M;
          const n = works ? 1 : Math.floor(free / 9);
          const w = works ? 20 : free / n - 0.7;
          const run: Building[] = [];
          for (let k = 0; k < n; k++) {
            if (placed.length + run.length >= t.buildings) break;
            if (!works && rng.chance(mid * 0.16)) continue; // (a garden, a gap)
            const along = -free / 2 + (k + 0.5) * (free / n);
            const out = -(block / 2 - deep / 2);
            const u = gu + along * cs - out * sn;
            const v = gv + along * sn + out * cs;
            const p = toWorld(u, v);
            const b: Building = {
              x: p.x, z: p.z, w, d: deep,
              h: works ? rng.range(9, 13) : core ? rng.range(big ? 11 : 8, big ? 18 : 12) : rng.range(5.5, 9),
              // 2.1: the footprint / draw convention is lx = dx cos(rot) − dz sin(rot), so the long side lies along the
              // street axis (cos ang, sin ang) only with rot = −(ang + turn); +ang turned every house by 2·ang.
              rot: -(ang + turn), kind: works ? 'factory' : core && big ? 'block' : 'house',
            };
            if (standsWell(b) && offRoad(b)) run.push(b);
          }
          run.forEach(add);
        }
      }
    }
  }

  /**
   * Runtime bridge (engineer pontoon): water cells along a→b become road at deck height so the
   * sim can cross; the visual channel stays carved so water still shows under the deck.
   */
  addBridge(a: V2, b: V2, width: number): void {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const steps = Math.max(1, Math.ceil(len / 2));
    const deck = new Map<number, number>();
    for (let k = 0; k <= steps; k++) {
      const x = a.x + ((b.x - a.x) * k) / steps;
      const z = a.z + ((b.z - a.z) * k) / steps;
      this.forCells(x, z, width / 2 + 2, (idx) => {
        const g = this.ground[idx];
        if (g !== Ground.Water && g !== Ground.Ford) return;
        const surf = Number.isNaN(this.waterSurface[idx]) ? this.heights[idx] : this.waterSurface[idx];
        deck.set(idx, surf + 0.35);
      });
    }
    if (this.visualHeights === this.heights) this.visualHeights = this.heights.slice();
    let surface = false;
    for (const [idx, y] of deck) {
      this.heights[idx] = y;
      this.ground[idx] = Ground.Road;
      // A deck over water is what the rendered surface reads (render/terrainView.ts surfaceInto).
      if (!Number.isNaN(this.waterSurface[idx])) surface = true;
    }
    if (surface) this.surfaceRev++;
    this.bridges.push({ kind: 'pontoon', x: (a.x + b.x) / 2, z: (a.z + b.z) / 2, angle: Math.atan2(b.z - a.z, b.x - a.x), length: len + 6, deckY: this.heightAt((a.x + b.x) / 2, (a.z + b.z) / 2) });
    this.bridgesRev++;
  }

  /**
   * Take a runtime deck (a pontoon laid with addBridge) out of `bridges`. Deck ids are indices of that list and are
   * held by routes, gates and traffic records, so the slot is kept: it becomes a `gone` entry far off the map with no
   * length, which no geometric test can match, and is never reused. `bridgesRev` moves (caches keyed on it or on the
   * list's length refresh). The caller restores the cells the deck covered (pontoonDeck.liftDeck keeps what they were)
   * and refreshes navigation. Returns the index, or -1 (not a deck of this terrain, or a fixed bridge).
   */
  removeBridge(deck: Bridge): number {
    const k = this.bridges.indexOf(deck);
    if (k < 0 || deck.kind !== 'pontoon' || deck.gone) return -1;
    this.bridges[k] = { kind: 'pontoon', gone: true, x: -1e7, z: -1e7, angle: 0, length: 0, deckY: 0 };
    this.bridgesRev++;
    return k;
  }

  inBounds(x: number, z: number): boolean {
    return x >= 0 && z >= 0 && x <= this.def.width && z <= this.def.depth;
  }

  heightAt(x: number, z: number): number {
    const fx = clamp(x / this.cell, 0, this.nx - 1.0001);
    const fz = clamp(z / this.cell, 0, this.nz - 1.0001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const h = this.heights;
    const n = this.nx;
    const a = h[j * n + i];
    const b = h[j * n + i + 1];
    const c = h[(j + 1) * n + i];
    const d = h[(j + 1) * n + i + 1];
    return a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
  }

  /** What a shell coming down at `(x, z)` meets: the ground, or the sea. */
  surfaceAt(x: number, z: number): number {
    const h = this.heightAt(x, z);
    return this.def.sea && h < this.def.sea.level && this.isSea(x, z) ? this.def.sea.level : h;
  }

  groundAt(x: number, z: number): Ground {
    const i = clamp(Math.round(x / this.cell), 0, this.nx - 1);
    const j = clamp(Math.round(z / this.cell), 0, this.nz - 1);
    return this.ground[j * this.nx + i] as Ground;
  }

  /** Slope in degrees at (x,z), from central differences. */
  slopeAt(x: number, z: number): number {
    const e = this.cell;
    const dx = (this.heightAt(x + e, z) - this.heightAt(x - e, z)) / (2 * e);
    const dz = (this.heightAt(x, z + e) - this.heightAt(x, z - e)) / (2 * e);
    return (Math.atan(Math.hypot(dx, dz)) * 180) / Math.PI;
  }

  /** Directional slope (deg, positive = uphill) along heading. */
  gradeAlong(x: number, z: number, heading: number): number {
    const e = 3;
    const h0 = this.heightAt(x, z);
    const h1 = this.heightAt(x + Math.cos(heading) * e, z + Math.sin(heading) * e);
    return (Math.atan((h1 - h0) / e) * 180) / Math.PI;
  }

  /**
   * 3D line of sight between two points with eye heights. Blocked by terrain, by
   * more than `forestDepth` metres of canopy (≈12 m tall), by street clutter in towns and by
   * every building (the occupancy raster, with real roof heights).
   */
  los(ax: number, ay: number, az: number, bx: number, by: number, bz: number, forestDepth = 45, townDepth = 40, buildings = true): boolean {
    const len = Math.hypot(bx - ax, bz - az);
    if (len < 1) return true;
    const step = 4;
    const n = Math.ceil(len / step);
    let canopy = 0;
    let town = 0;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const x = ax + (bx - ax) * t;
      const z = az + (bz - az) * t;
      const y = ay + (by - ay) * t;
      const g = this.heightAt(x, z);
      if (y < g + 0.3) return false;
      if (buildings && y < g + this.buildingH(x, z)) return false;
      const gt = this.groundAt(x, z);
      if (gt === Ground.Forest && y < g + 12) {
        canopy += step;
        if (canopy > forestDepth) return false;
      } else if (gt === Ground.Town && y < g + 7) {
        town += step;
        if (town > townDepth) return false;
      }
    }
    return true;
  }

  /**
   * Cover an infantry/crew unit standing here gets from terrain: 0 none, 1 light (forest),
   * 2 heavy (town), 3 = within 3 m of a building wall (garrison; directional, see buildings.ts).
   */
  coverAt(x: number, z: number): 0 | 1 | 2 | 3 {
    if (nearWall(this, x, z)) return 3;
    const g = this.groundAt(x, z);
    if (g === Ground.Town) return 2;
    if (g === Ground.Forest) return 1;
    return 0;
  }
}

/** A house's plot reaches this far beyond its walls (m; paintPlots). */
const PLOT_M = 5;
/** Walls of a village's or town's house stand this far off the middle of a road (m; the carriageway is 7.8 m wide). */
const LANE_M = 5;

/** Extra walkability test for local searches (e.g. a unit class's slope/water limits). */
export type Walk = (x: number, z: number) => boolean;
const ALWAYS: Walk = () => true;
const DI = [1, -1, 0, 0, 1, 1, -1, -1];
const DJ = [0, 0, 1, -1, 1, -1, 1, -1];

function segIntersect(a: V2, b: V2, c: V2, d: V2): V2 | null {
  const r = { x: b.x - a.x, z: b.z - a.z };
  const q = { x: d.x - c.x, z: d.z - c.z };
  const den = r.x * q.z - r.z * q.x;
  if (Math.abs(den) < 1e-9) return null;
  const t = ((c.x - a.x) * q.z - (c.z - a.z) * q.x) / den;
  const u = ((c.x - a.x) * r.z - (c.z - a.z) * r.x) / den;
  if (t < 0 || t > 1 || u < 0 || u > 1) return null;
  return { x: a.x + r.x * t, z: a.z + r.z * t };
}
