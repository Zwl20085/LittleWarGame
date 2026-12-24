import { TERRAIN_MOVE } from './config';
import { EdgeTable, FIELD_INF, FlowField } from './flowfield';
import {
  FieldPool, fieldPool, NAV_CELL, navBase, sampleBase, searchScratch, setFieldBudgetBytes,
  type NavBase, type SearchScratch,
} from './navPool';
import { bankNode, GOAL_LATTICE } from './goalLattice';
import { sameGround } from './reachSlots';
import { ROUTE_TAIL_AB } from './routeTail';
import { labelRegions, pruneIslandsIn, updateRegions } from './navRegions';
import { FORD_RULES } from './riverProfile';
import { slopeSpeedMul } from './slopeTable';
import { Ground, type Terrain } from './terrain';
import { clamp, dist2, type V2 } from './vec';

export { setFieldBudgetBytes };

/** Passable regions of at most this many cells are closed (pathing traps, see pruneIslands). */
const ISLAND_MAX_CELLS = 6;
/**
 * refreshArea recomputes this many cells around the changed box: an island the change opens or
 * closes touches the box and spans at most ISLAND_MAX_CELLS cells, and every island that reaches
 * that far is then wholly inside the margin.
 */
const REFRESH_MARGIN = 2 * (ISLAND_MAX_CELLS + 1);
/**
 * Cells an incremental relabel may visit (navRegions.ts). A fallen bridge usually leaves its two
 * banks joined far away, round another crossing; proving that costs more than labelling the
 * grid again (a few ms), so the search gives up early and the labels are rebuilt at next use.
 */
const REGION_SEARCH_CELLS = 4096;

/** Smallest distance the field's search has settled in [i0,i1]×[j0,j1] (FIELD_INF: none). */
function settledMin(f: FlowField, nx: number, i0: number, i1: number, j0: number, j1: number): number {
  let m = FIELD_INF;
  for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) {
    const v = f.value(j * nx + i);
    if (v < m) m = v;
  }
  return m;
}

export interface NavClass {
  readonly vehicle: boolean;
  readonly maxSlopeDeg: number;
  /** 6.0: a foot class that does not wade (a squad riding its trucks, the crew of a towed gun: riverProfile.wadesFords). */
  readonly noFord?: boolean;
  /** 3.0 (transport.ts): speed multiplier per ground type; default the 2.2 table. */
  readonly mul?: (g: Ground) => number;
  /** 3.0: extra travel cost (×) of a ford cell (routes prefer bridges). */
  readonly ford?: number;
  /** A* heuristic factor: the cheapest cost per metre of any cell (2.2: 1 / 1.35). */
  readonly hMul?: number;
  /**
   * 5.1 march grid (march.ts): open ground costs at least this many times a flat road cell, every
   * other off-road ground the same factor more (forest, mud, fords keep their extra cost). Road and
   * town-street cells are unchanged, so the cheapest cost per metre (hMul) is unchanged too.
   */
  readonly marchCost?: number;
  /** 5.1 (navWorks.ts): cost factor of a cell crossed by a finished trench bay (trucks x8, tanks x1.5; unset = 1). */
  readonly trenchCost?: number;
}

/** Off-road cost factor of a march grid: lifts open ground to `marchCost` × a road cell (1 when unset). */
export function marchBias(cls: NavClass): number {
  if (!cls.marchCost) return 1;
  const mul = cls.mul ?? ((g: Ground): number => groundSpeedMul(g, cls.vehicle));
  return Math.max(1, (cls.marchCost * mul(Ground.Open)) / mul(Ground.Road));
}

const groundKey = (g: Ground): keyof typeof TERRAIN_MOVE =>
  g === Ground.Road ? 'road' : g === Ground.Forest ? 'forest' : g === Ground.Town ? 'town' : g === Ground.Ford ? 'ford' : g === Ground.Mud ? 'mud' : 'open';

/** Movement multiplier from ground type (BALANCE_SPEC §7). */
export function groundSpeedMul(g: Ground, vehicle: boolean): number {
  return TERRAIN_MOVE[groundKey(g)][vehicle ? 1 : 0];
}

/**
 * `partial`: the path stops at the horizon short of the goal (the mover must ask for the rest).
 * `bestEffort`: the goal is cut off on this grid; the path only gets as close as possible.
 * `tail` (5.2): only the last leg, from the shared lattice goal on, is missing or best effort (routeTail.ts).
 */
export type PathResult = { ok: true; points: V2[]; partial: boolean; bestEffort?: true; tail?: true } | { ok: false; reason: 'UNREACHABLE' | 'OUT_OF_BOUNDS' | 'STALE' };

/** Coarse navigation grid (8 m) per movement class; derived from the same Terrain as LOS. */
export class NavGrid {
  readonly cell = NAV_CELL;
  readonly nx: number;
  readonly nz: number;
  readonly cost: Float32Array; // 0 = blocked, else seconds-per-metre multiplier
  /** A* scratch, shared by every movement class of the terrain (searches never overlap). */
  private readonly search: SearchScratch;

  /** 1 where a cell touches a building: string-pulling then checks the 2 m raster too. */
  private readonly built: Uint8Array;
  /** 1 = walkable ignoring buildings (water/slope only); movement pairs it with the 2 m raster. */
  private readonly walk: Uint8Array;
  /** Cost factor of off-road cells (march grids, 5.1); 1 on ordinary grids. */
  private readonly offRoadBias: number;

  constructor(private readonly terrain: Terrain, readonly cls: NavClass) {
    this.offRoadBias = marchBias(cls);
    this.nx = Math.floor(terrain.width / this.cell) + 1;
    this.nz = Math.floor(terrain.depth / this.cell) + 1;
    const n = this.nx * this.nz;
    this.cost = new Float32Array(n);
    this.search = searchScratch(terrain, n);
    this.built = new Uint8Array(n);
    this.walk = new Uint8Array(n);
    const base = navBase(terrain);
    for (let j = 0; j < this.nz; j++) for (let i = 0; i < this.nx; i++) this.cost[j * this.nx + i] = this.cellCost(base, i, j);
    this.pruneIslands();
    this.pool = fieldPool(terrain);
    this.pool.grids.push(this);
  }

  /**
   * Close tiny islands: a few passable cells joined to the rest only across a diagonal corner
   * (between two cells too steep for this class) are never on a route, but per-tick movement and
   * separation can push a unit in across the corner, and it can then never be routed out (2.2
   * soak: supply trucks jammed for minutes in one such 22° cell). Closed, they are ordinary
   * blocked ground: nothing walks in, and a unit already there escapes to the nearest open cell.
   */
  private pruneIslands(): void {
    const lab = this.buildRegions();
    // Only islands cut off by terrain (slope, water): a street pocket between town blocks is cut
    // off on the 8 m graph by houses but walkable on the 2 m raster, and stays open.
    const keep = new Set<number>();
    const nx = this.nx;
    for (let k = 0; k < lab.length; k++) {
      if (lab[k] === 0 || this.regionSize[lab[k]] > ISLAND_MAX_CELLS) continue;
      if (this.built[k]) { keep.add(lab[k]); continue; }
      const ci = k % nx;
      const cj = (k / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= nx || j >= this.nz) continue;
        const n = j * nx + i;
        if (this.cost[n] <= 0 && this.walk[n] === 1) keep.add(lab[k]);
      }
    }
    for (let k = 0; k < lab.length; k++) {
      if (lab[k] !== 0 && this.regionSize[lab[k]] <= ISLAND_MAX_CELLS && !keep.has(lab[k])) {
        this.cost[k] = 0;
        this.walk[k] = 0;
        lab[k] = 0;
      }
    }
    this.regions = lab;
  }

  /** Travel-cost multiplier of cell (i, j) from the current terrain (0 = blocked). */
  private cellCost(base: NavBase, i: number, j: number): number {
    const k = j * this.nx + i;
    const g = base.ground[k] as Ground;
    this.walk[k] = 0;
    // 6.0 (riverProfile.ts): a ford carries foot troops only; a vehicle needs a deck (a bridge, a pontoon: road cells).
    if (g === Ground.Water || (g === Ground.Ford && (this.cls.vehicle || this.cls.noFord) && !FORD_RULES.vehiclesWade)) return 0;
    const slope = base.slope[k];
    if (slope > this.cls.maxSlopeDeg) return 0;
    const mul = this.cls.mul ? this.cls.mul(g) : groundSpeedMul(g, this.cls.vehicle);
    const slopeMul = slopeSpeedMul(this.cls.vehicle, slope, this.cls.maxSlopeDeg);
    // Buildings: cells mostly inside one are walls; partly built-up cells are costly, so routes
    // follow the streets (the 2 m raster in movement does the exact collision).
    const built = base.built[k];
    this.built[k] = built > 0 ? 1 : 0;
    this.walk[k] = 1;
    if (built > 0.55 || base.house[k] === 1) return 0;
    const fordMul = g === Ground.Ford ? this.cls.ford ?? 1 : 1;
    const bias = g === Ground.Road || g === Ground.Town ? 1 : this.offRoadBias;
    const works = base.trench[k] > 0 ? this.cls.trenchCost ?? 1 : 1;
    return (works * bias * fordMul * (1 + built * (this.cls.vehicle ? 4 : 2))) / (mul * slopeMul);
  }

  /**
   * Recompute the grid after a runtime terrain change inside the box [x0,x1]×[z0,z1] (metres): a
   * pontoon or engineer road, a bridge falling or repaired. The result equals a grid built from
   * scratch on the new terrain (costs, walkability, island closing; region labels up to renaming),
   * but the work is local so the event does not stall the tick (5.0 bridges):
   * - costs are recomputed, and tiny islands closed again, only within `REFRESH_MARGIN` cells of the
   *   box: an island is at most ISLAND_MAX_CELLS cells, so any island the change can open or close
   *   lies inside that margin (navRegions.ts pruneIslandsIn);
   * - region labels are updated in place where that is quick (added cells, small splits), else
   *   rebuilt at their next use (navRegions.ts updateRegions);
   * - the edge table is patched in place around the cells whose cost changed;
   * - a cached flow field is kept when its search has not settled any cell within one cell of a
   *   changed cell. An edge whose weight changed has a changed cell as an end or a corner, so both
   *   its ends lie within that ring: every relaxation the search made (always from a settled
   *   cell) used an unchanged edge, and a new field on the new costs would have done exactly the
   *   same work up to the same frontier. Its values and its resumable state (tentative distances,
   *   buckets) are therefore those of a new field (flowfield.ts). A field that settled such a cell
   *   is rewound at its next use to the smallest distance it settled there (FlowField.rewind),
   *   below which nothing can have changed.
   * Deterministic: depends only on terrain state.
   */
  refreshArea(terrain: Terrain, x0: number, z0: number, x1: number, z1: number): void {
    const i0 = clamp(Math.floor(Math.min(x0, x1) / this.cell), 0, this.nx - 1);
    const i1 = clamp(Math.ceil(Math.max(x0, x1) / this.cell), 0, this.nx - 1);
    const j0 = clamp(Math.floor(Math.min(z0, z1) / this.cell), 0, this.nz - 1);
    const j1 = clamp(Math.ceil(Math.max(z0, z1) / this.cell), 0, this.nz - 1);
    // Resample the shared terrain base first (idempotent: every grid refreshes the same box).
    const base = navBase(terrain);
    for (let j = j0; j <= j1; j++) for (let i = i0; i <= i1; i++) sampleBase(base, terrain, i, j);
    const m = REFRESH_MARGIN;
    const e = { i0: Math.max(0, i0 - m), i1: Math.min(this.nx - 1, i1 + m), j0: Math.max(0, j0 - m), j1: Math.min(this.nz - 1, j1 + m) };
    const w = e.i1 - e.i0 + 1;
    const before = new Float32Array(w * (e.j1 - e.j0 + 1));
    for (let j = e.j0; j <= e.j1; j++) for (let i = e.i0; i <= e.i1; i++) before[(j - e.j0) * w + i - e.i0] = this.cost[j * this.nx + i];
    for (let j = e.j0; j <= e.j1; j++) for (let i = e.i0; i <= e.i1; i++) this.cost[j * this.nx + i] = this.cellCost(base, i, j);
    pruneIslandsIn({ cost: this.cost, walk: this.walk, built: this.built, nx: this.nx, nz: this.nz }, e, ISLAND_MAX_CELLS);
    this.updateRegionsLocal(e, before, w);
    // Cells whose cost actually changed (their bounding box) decide the edges and fields affected.
    let ci0 = Infinity, ci1 = -1, cj0 = Infinity, cj1 = -1;
    for (let j = e.j0; j <= e.j1; j++) {
      for (let i = e.i0; i <= e.i1; i++) {
        if (this.cost[j * this.nx + i] === before[(j - e.j0) * w + i - e.i0]) continue;
        if (i < ci0) ci0 = i;
        if (i > ci1) ci1 = i;
        if (j < cj0) cj0 = j;
        if (j > cj1) cj1 = j;
      }
    }
    if (ci1 < 0) return;
    if (!this.edges || !this.edges.update(this.cost, ci0, ci1, cj0, cj1)) {
      this.edges = null;
      for (const f of this.fields.values()) this.pool.dropped(f);
      this.fields.clear();
      return;
    }
    const ti0 = Math.max(0, ci0 - 1), ti1 = Math.min(this.nx - 1, ci1 + 1), tj0 = Math.max(0, cj0 - 1), tj1 = Math.min(this.nz - 1, cj1 + 1);
    for (const f of this.fields.values()) {
      const d0 = settledMin(f, this.nx, ti0, ti1, tj0, tj1);
      if (d0 === FIELD_INF) continue;
      if (d0 < f.rewindTo) f.rewindTo = d0;
      f.markStale();
      this.pool.staleMarked = true;
    }
  }

  /** Region labels after refreshArea changed box `e` (`before`: old costs, row width `w`); navRegions.ts. */
  private updateRegionsLocal(e: { i0: number; i1: number; j0: number; j1: number }, before: Float32Array, w: number): void {
    if (!this.regions) return;
    const removed: number[] = [];
    const added: number[] = [];
    for (let j = e.j0; j <= e.j1; j++) {
      for (let i = e.i0; i <= e.i1; i++) {
        const k = j * this.nx + i;
        const was = before[(j - e.j0) * w + i - e.i0] > 0;
        const now = this.cost[k] > 0;
        if (was && !now) removed.push(k);
        else if (!was && now) added.push(k);
      }
    }
    if (removed.length === 0 && added.length === 0) return;
    // Removed cells may split a region, and proving they do not usually means searching round to
    // another crossing: labelling the grid again at the next use is cheaper (labelRegions).
    if (removed.length > 0) {
      this.regions = null;
      return;
    }
    const r = { lab: this.regions, size: this.regionSize, cost: this.cost, nx: this.nx, nz: this.nz };
    if (!updateRegions(r, removed, added, REGION_SEARCH_CELLS)) this.regions = null;
  }



  /** Connected-component label per cell (0 = blocked), built lazily; see `regionAt`. */
  private regions: Int32Array | null = null;
  /** Cells per region label (index = label). */
  private regionSize: number[] = [0];

  /**
   * Label the connected regions of passable cells, with the moves of `findPath` (8-way, no diagonal
   * squeeze). A diagonal step needs both corner cells open, which also join the two cells, so the
   * regions are the 4-connected components: a two-pass union-find (5.0; faster than the flood fill
   * it replaces), labels numbered in raster order of each region's first cell, as before.
   */
  private buildRegions(): Int32Array {
    const r = labelRegions(this.cost, this.nx, this.nz);
    this.regionSize = r.size;
    return r.lab;
  }

  /** Region label of the cell under `p` (0 = blocked cell). Equal labels = mutually reachable. */
  regionAt(p: V2): number {
    this.regions ??= this.buildRegions();
    return this.regions[this.idx(p)];
  }

  /**
   * Last-resort way out for a unit that has not got anywhere for a minute: the open cell centre
   * (passable, in `region`, not built on) of the nearest ring around `p` (8–24 m, never its own
   * cell) that lies closest to `toward`. Null when there is none.
   */
  unstickPoint(p: V2, region: number, toward: V2): V2 | null {
    this.regions ??= this.buildRegions();
    const lab = this.regions;
    const ci = Math.round(p.x / this.cell);
    const cj = Math.round(p.z / this.cell);
    for (let r = 1; r <= 3; r++) {
      let best: V2 | null = null;
      let bd = Infinity;
      for (let dj = -r; dj <= r; dj++) {
        for (let di = -r; di <= r; di++) {
          if (Math.max(Math.abs(di), Math.abs(dj)) !== r) continue;
          const i = ci + di;
          const j = cj + dj;
          if (i < 0 || j < 0 || i >= this.nx || j >= this.nz || lab[j * this.nx + i] !== region) continue;
          const q = { x: i * this.cell, z: j * this.cell };
          if (this.terrain.buildingH(q.x, q.z) > 0) continue;
          const d = dist2(q, toward);
          if (d < bd) { bd = d; best = q; }
        }
      }
      if (best) return best;
    }
    return null;
  }

  /** Number of cells in region `r` (0 for the blocked label). */
  regionCells(r: number): number {
    this.regions ??= this.buildRegions();
    return this.regionSize[r] ?? 0;
  }

  /** Region a unit standing at `p` moves in (its own cell, or the nearest passable one it escapes to). */
  regionFrom(p: V2): number {
    const r = this.regionAt(p);
    if (r !== 0) return r;
    const q = this.nearestPassable(p, 24);
    return q ? this.regionAt(q) : 0;
  }

  /**
   * A destination a unit in region `region` can actually reach near `p`: `p` itself when its cell
   * is passable and in that region (a point in a house there is left to `Terrain.freeNear`); else
   * the nearest cell centre of the region within `maxDist` m; null when none is that close.
   */
  reachableNear(p: V2, region: number, maxDist = 48): V2 | null {
    this.regions ??= this.buildRegions();
    const lab = this.regions;
    if (region === 0) return null;
    if (lab[this.idx(p)] === region) return p;
    const ci = Math.round(p.x / this.cell);
    const cj = Math.round(p.z / this.cell);
    const R = Math.ceil(maxDist / this.cell);
    let best = -1;
    let bestD = Infinity;
    for (let dj = -R; dj <= R; dj++) {
      const j = cj + dj;
      if (j < 0 || j >= this.nz) continue;
      for (let di = -R; di <= R; di++) {
        const i = ci + di;
        if (i < 0 || i >= this.nx) continue;
        const d = di * di + dj * dj;
        if (d >= bestD || lab[j * this.nx + i] !== region) continue;
        bestD = d;
        best = j * this.nx + i;
      }
    }
    if (best < 0 || Math.sqrt(bestD) * this.cell > maxDist) return null;
    return { x: (best % this.nx) * this.cell, z: ((best / this.nx) | 0) * this.cell };
  }

  /** Cell a search from `p` starts at (`p`'s cell, or the nearest passable one within 24 m). */
  startCell(p: V2): number {
    return this.idx(this.nearestPassable(p, 24) ?? p);
  }

  private idx(p: V2): number {
    const i = clamp(Math.round(p.x / this.cell), 0, this.nx - 1);
    const j = clamp(Math.round(p.z / this.cell), 0, this.nz - 1);
    return j * this.nx + i;
  }

  passable(p: V2): boolean {
    return this.cost[this.idx(p)] > 0;
  }

  /** Allocation-free `idx` for hot loops. */
  private idxXZ(x: number, z: number): number {
    const i = clamp(Math.round(x / this.cell), 0, this.nx - 1);
    const j = clamp(Math.round(z / this.cell), 0, this.nz - 1);
    return j * this.nx + i;
  }

  /** `walkableXZ` as a reusable callback for local searches. */
  readonly walkFn = (x: number, z: number): boolean => this.walk[this.idxXZ(x, z)] === 1;

  /** Terrain-only walkability (ignores buildings) for per-tick movement; see `walk`. */
  walkableXZ(x: number, z: number): boolean {
    return this.walk[this.idxXZ(x, z)] === 1;
  }

  /** Allocation-free `passable` for hot per-tick movement code. */
  passableXZ(x: number, z: number): boolean {
    return this.cost[this.idxXZ(x, z)] > 0;
  }

  /** Nearest passable cell centre within maxDist metres (spiral search). */
  nearestPassable(p: V2, maxDist = 40): V2 | null {
    // A passable cell can still have a house on part of it: a point inside the house is not a
    // place to stand (a unit spawned there walked out through the wall into a closed yard and
    // stayed there for the rest of the war). The cell centre (never built on) is used instead.
    if (this.passable(p) && this.terrain.buildingH(p.x, p.z) === 0) return p;
    const ci = Math.round(p.x / this.cell);
    const cj = Math.round(p.z / this.cell);
    const R = Math.ceil(maxDist / this.cell);
    let best: V2 | null = null;
    let bestD = Infinity;
    for (let dj = -R; dj <= R; dj++) {
      for (let di = -R; di <= R; di++) {
        const i = ci + di;
        const j = cj + dj;
        if (i < 0 || j < 0 || i >= this.nx || j >= this.nz) continue;
        if (this.cost[j * this.nx + i] <= 0) continue;
        const d = di * di + dj * dj;
        if (d < bestD) {
          bestD = d;
          best = { x: i * this.cell, z: j * this.cell };
        }
      }
    }
    return best && Math.sqrt(bestD) * this.cell <= maxDist ? best : null;
  }

  /** Straight walk check used for string-pulling. */
  private lineClear(a: V2, b: V2): boolean {
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.ceil(len / (this.cell * 0.5));
    // Do not shortcut through slower ground than the segment start (keeps road following).
    // 5.1 march grids: than either end. With the slower end as the reference, a route from a start
    // off the road was pulled straight across country to a road point up to 24 cells on (the march
    // went 250 m over open ground to join the road far along instead of at the nearest point).
    const ca = this.cost[this.idx(a)];
    const cb = this.cost[this.idx(b)];
    const ref = (this.offRoadBias > 1 ? Math.min(ca, cb) : Math.max(ca, cb)) * 1.15;
    const cost = this.cost;
    const built = this.built;
    let touchesBuilt = built[this.idx(a)] | built[this.idx(b)];
    const nx = this.nx;
    const last = cost.length - 1;
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const k2 = this.idxXZ(a.x + (b.x - a.x) * t, a.z + (b.z - a.z) * t);
      const c = cost[k2];
      if (c <= 0 || c > ref) return false;
      // Include the 4-neighbourhood so a segment clipping a built cell's corner is not missed.
      touchesBuilt |= built[k2] | built[k2 > 0 ? k2 - 1 : 0] | built[k2 < last ? k2 + 1 : last] | built[k2 >= nx ? k2 - nx : 0] | built[k2 + nx <= last ? k2 + nx : last];
    }
    // The fine 1.5 m building pass only matters where the segment crosses built-up cells
    // (open country, the common case, skips it entirely).
    return touchesBuilt === 0 || this.clearOfBuildings(a, b, len);
  }

  /**
   * Greedy string pulling with a bounded look-ahead: from `anchor`, keep the farthest point
   * (within `look` steps) that is reachable in a straight clear line. Open ground succeeds on
   * the first try; otherwise a binary search finds a clear cut in O(log look) line checks
   * instead of scanning every candidate.
   */
  private pull(anchor: V2, pts: V2[], look: number, out: V2[]): void {
    let i = 0;
    while (i < pts.length) {
      const hi = Math.min(pts.length - 1, i + look);
      let far = i;
      if (hi > i && this.lineClear(anchor, pts[hi])) far = hi;
      else if (hi > i) {
        let lo = i;
        let up = hi;
        while (up - lo > 1) {
          const m = (lo + up) >> 1;
          if (this.lineClear(anchor, pts[m])) lo = m;
          else up = m;
        }
        far = lo;
      }
      out.push(pts[far]);
      anchor = pts[far];
      i = far + 1;
    }
  }

  /** Fine check against the building raster, only where the segment touches built-up cells. */
  private clearOfBuildings(a: V2, b: V2, len: number): boolean {
    const n = Math.ceil(len / 1.5);
    for (let k = 1; k < n; k++) {
      const t = k / n;
      const x = a.x + (b.x - a.x) * t;
      const z = a.z + (b.z - a.z) * t;
      if (this.built[this.idxXZ(x, z)] && this.terrain.buildingH(x, z) > 0) return false;
    }
    return true;
  }

  static builds = 0;
  /** Flow-field cache hits (perf diagnostics; builds = misses). */
  static fieldHits = 0;
  /** Cache evictions and distinct goal cells ever requested (perf diagnostics). */
  static evictions = 0;
  /** Builds of a goal this grid's cache had evicted before (perf diagnostics). */
  static rebuilds = 0;
  static readonly goalCells = new Set<number>();
  /** Cells settled by flow-field searches (perf diagnostics). */
  static expanded = 0;
  private readonly fields = new Map<number, FlowField>();
  /** Goal cells evicted from this grid's cache (for the rebuild count). */
  private readonly evicted = new Set<number>();
  private readonly pool: FieldPool;
  private edges: EdgeTable | null = null;

  /** Bytes of flow-field storage cached for this grid's terrain, all movement classes (diagnostics). */
  get fieldPoolBytes(): number {
    return this.pool.bytes;
  }

  /** Cold fields made dense again to expand further (diagnostics). */
  static get fieldWarms(): number {
    return FieldPool.warms;
  }

  /** The passable cell a long route to `goal` is searched for: its lattice node on the goal's own bank (goalLattice.ts) and connected ground (reachSlots.ts), else its own cell. */
  private fieldGoal(goal: V2): V2 | null {
    const wet = (x: number, z: number): boolean => this.terrain.groundAt(x, z) === Ground.Water;
    const own = this.nearestPassable(goal, 48);
    const cellOf = (n: V2): V2 | null => this.nearestPassable(n, GOAL_LATTICE.stepM * 0.75);
    return bankNode(goal, own ? sameGround(this, own, cellOf) : cellOf, wet) ?? own;
  }

  /**
   * Dijkstra cost-to-goal field shared by every unit heading to the same (quantised) goal.
   * Thousands of units can then path in O(path length) instead of one A* each. The field is
   * expanded lazily (see flowfield.ts); call `settle(start)` before reading it.
   */
  flowField(goal: V2, rewindNow = true): FlowField | null {
    // Snap goals to a coarse lattice so whole formations (and successive horizon stretches)
    // share one field; the exact last stretch is a short local search (pathByField).
    const g0 = this.fieldGoal(goal);
    if (!g0) return null;
    const gi = this.idx(g0);
    const pool = this.pool;
    const hit = this.fields.get(gi);
    if (hit) {
      // A terrain change reached this field's search: rewind it to what is still exact.
      // (A queued request leaves that to the route queue, routeQueue.ts.)
      if (rewindNow && hit.rewindTo !== FIELD_INF) hit.rewind();
      hit.used = ++pool.clock;
      NavGrid.fieldHits++;
      return hit;
    }
    if (this.evicted.delete(gi)) NavGrid.rebuilds++;
    if (NavGrid.goalCells.size < 50000) NavGrid.goalCells.add(gi * 4 + (this.cls.vehicle ? 1 : 0) + (this.cls.maxSlopeDeg === 25 ? 2 : 0));
    this.edges ??= new EdgeTable(this.cost, this.nx, this.nz, this.cell);
    const field = pool.create(this.edges, this.nx * this.nz, gi);
    field.used = ++pool.clock;
    this.fields.set(gi, field);
    NavGrid.builds++;
    pool.trim(field);
    return field;
  }

  /** Drop the cached field of goal cell `k` (the shared cache's eviction). Returns it. */
  evictField(k: number): FlowField | undefined {
    const f = this.fields.get(k);
    if (!f) return undefined;
    this.fields.delete(k);
    this.evicted.add(k);
    this.pool.dropped(f);
    NavGrid.evictions++;
    return f;
  }

  /** Least recently used cached field of this grid other than `except` (the shared cache's eviction). */
  oldestField(except: FlowField): { k: number; used: number } | null {
    let k = -1;
    let used = Infinity;
    for (const [key, f] of this.fields) if (f !== except && f.used < used) { used = f.used; k = key; }
    return k < 0 ? null : { k, used };
  }

  private static readonly descent = new Int32Array(4096);

  /**
   * Path from `start` by descending a flow field toward `dest`, with bounded look-ahead smoothing.
   * `horizonCells` caps the path length (cells); a capped path is marked `partial` and the mover
   * asks for the next stretch when it gets there, so the per-call cost is bounded no matter how
   * far the goal is (the field itself is shared and cached).
   */
  pathByField(start: V2, dest: V2, horizonCells = 4000, queued = false): PathResult {
    const field = this.flowField(dest, !queued);
    if (!field) return { ok: false, reason: 'UNREACHABLE' };
    let cur = this.startCell(start);
    // 5.0 route-recompute cap: a stale field not yet searched as far as this start is not
    // searched here; the caller queues the request (routeQueue.ts) and keeps its old route.
    if (queued && field.stale && (field.rewindTo !== FIELD_INF || !field.isFinal(cur))) return { ok: false, reason: 'STALE' };
    NavGrid.expanded += field.settle(cur);
    field.refreshStale();
    // Start and goal in different pockets: get as close as the local search allows.
    if (field.value(cur) === FIELD_INF) {
      const local = this.findPath(start, dest, 4000);
      return local.ok ? local : this.findPath(start, dest, 4000, true);
    }
    const nx = this.nx;
    const nz = this.nz;
    // Every cell on a steepest descent from a settled start is final (strictly cheaper than the
    // start, hence below the frontier), so raw distances can be read without the frontier test.
    const cells = NavGrid.descent;
    const limit = Math.min(cells.length, horizonCells);
    let n = 0;
    cells[n++] = cur;
    while (n < limit && field.at(cur) > 0) {
      const ci = cur % nx;
      const cj = (cur / nx) | 0;
      let best = cur;
      let bv = field.at(cur);
      const i0 = ci > 0 ? -1 : 0;
      const i1 = ci < nx - 1 ? 1 : 0;
      const j0 = cj > 0 ? -1 : 0;
      const j1 = cj < nz - 1 ? 1 : 0;
      for (let dj = j0; dj <= j1; dj++) {
        const row = (cj + dj) * nx + ci;
        for (let di = i0; di <= i1; di++) {
          const v = field.at(row + di);
          if (v < bv) { bv = v; best = row + di; }
        }
      }
      if (best === cur) break;
      cur = best;
      cells[n++] = cur;
    }
    const partial = field.at(cur) > 0;
    const pts: V2[] = new Array(n);
    for (let k = 0; k < n; k++) pts[k] = { x: (cells[k] % nx) * this.cell, z: ((cells[k] / nx) | 0) * this.cell };
    // Last stretch from the shared lattice goal to the exact destination.
    const tail = pts[n - 1];
    // 5.2: a last leg that is missing or stops short leaves the route short of its goal: say so.
    let short = !partial && !this.passable(dest);
    if (!partial && !short && dist2(tail, dest) > 1) {
      if (this.lineClear(tail, dest)) pts.push({ ...dest });
      else {
        const local = this.findPath(tail, dest, 3000);
        if (local.ok) pts.push(...local.points);
        short = !local.ok || local.partial;
      }
    }
    const out: V2[] = [];
    // Pull from the unit's real position, past its own cell centre (which may lie behind it).
    this.pull(start, pts.length > 1 ? pts.slice(1) : pts, 24, out);
    return short && ROUTE_TAIL_AB.on ? { ok: true, points: out, partial: true, bestEffort: true, tail: true } : { ok: true, points: out, partial };
  }

  /**
   * A* on the coarse grid. `relaxCorners` allows diagonal steps between two blocked cells: not
   * for normal routes (it would cut river and wall corners) but as an escape for a unit that
   * drove into a graph island through such a squeeze (continuous movement allows it).
   */
  findPath(start: V2, goal: V2, maxExpand = 30000, relaxCorners = false): PathResult {
    const s0 = this.nearestPassable(start, 24) ?? start;
    const g0 = this.nearestPassable(goal, 40);
    if (!g0) return { ok: false, reason: 'UNREACHABLE' };
    const si = this.idx(s0);
    const gi = this.idx(g0);
    if (si === gi) return { ok: true, points: [g0], partial: false };
    const sc = this.search;
    const gen = ++sc.gen;
    const gArr = sc.g;
    const from = sc.from;
    const stamp = sc.stamp;
    const nx = this.nx;
    const gx = gi % nx;
    const gz = (gi / nx) | 0;
    const heap = sc.heap;
    heap.clear();
    const hMul = this.cls.hMul ?? 0.74;
    gArr[si] = 0;
    stamp[si] = gen;
    from[si] = -1;
    heap.push(si, 0);
    // Closed set as a generation-stamped array (no per-search Set allocation).
    const closed = sc.closedAt;
    let found = false;
    let expanded = 0;
    // Best effort: when the goal is cut off (a pocket behind steep ground, an island), the path
    // goes to the reachable cell nearest the goal instead of failing outright.
    let closest = si;
    let closestD = Infinity;
    while (heap.size > 0) {
      const cur = heap.pop();
      if (cur === gi) {
        found = true;
        break;
      }
      if (closed[cur] === gen) continue;
      closed[cur] = gen;
      {
        const dx = (cur % nx) - gx;
        const dz = ((cur / nx) | 0) - gz;
        const dd = dx * dx + dz * dz;
        if (dd < closestD) { closestD = dd; closest = cur; }
      }
      if (++expanded > maxExpand) break;
      const ci = cur % nx;
      const cj = (cur / nx) | 0;
      for (let dj = -1; dj <= 1; dj++) {
        for (let di = -1; di <= 1; di++) {
          if (di === 0 && dj === 0) continue;
          const ni = ci + di;
          const nj = cj + dj;
          if (ni < 0 || nj < 0 || ni >= nx || nj >= this.nz) continue;
          const nidx = nj * nx + ni;
          const c = this.cost[nidx];
          if (c <= 0) continue;
          if (!relaxCorners && di !== 0 && dj !== 0 && (this.cost[cj * nx + ni] <= 0 || this.cost[nj * nx + ci] <= 0)) continue;
          const step = (di !== 0 && dj !== 0 ? 1.4142 : 1) * this.cell * (c + this.cost[cur]) * 0.5;
          const ng = gArr[cur] + step;
          if (stamp[nidx] === gen && ng >= gArr[nidx]) continue;
          stamp[nidx] = gen;
          gArr[nidx] = ng;
          from[nidx] = cur;
          const hx = Math.abs(ni - gx);
          const hz = Math.abs(nj - gz);
          const h = (Math.max(hx, hz) + 0.4142 * Math.min(hx, hz)) * this.cell * hMul;
          heap.push(nidx, ng + h);
        }
      }
    }
    if (!found && closest === si) return { ok: false, reason: 'UNREACHABLE' };
    const raw: V2[] = [];
    for (let c = found ? gi : closest; c !== -1 && c !== si; c = from[c]) raw.push({ x: (c % nx) * this.cell, z: ((c / nx) | 0) * this.cell });
    raw.reverse();
    if (found) raw[raw.length - 1] = g0;
    const out: V2[] = [];
    this.pull(start, raw, 48, out);
    return found ? { ok: true, points: out, partial: false } : { ok: true, points: out, partial: true, bestEffort: true };
  }

  /** Can `a` reach `b` on this grid (O(1) via precomputed connected regions)? */
  connected(a: V2, b: V2): boolean {
    const g0 = this.fieldGoal(b);
    if (!g0) return false;
    const s0 = this.nearestPassable(a, 24);
    if (!s0) return false;
    const ra = this.regionAt(s0);
    return ra !== 0 && ra === this.regionAt(g0);
  }
}
