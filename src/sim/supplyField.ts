import { beatenGround } from './fireMission';
import { bridgeCutVersion } from './bridgeLedger';
import { weaponOf } from './structures';
import { isCombatant, isSupplyTruck } from './formulas';
import { SECTORS } from './sectorTable';
import { fedBySea } from './naval/seaLink';
import { placeMap } from './sectorLine';
import { SUPPLY_AB, SUPPLY_NET } from './supplyTable';
import { Ground } from './terrain';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage D, step 1: THE DENIAL FIELD AND THE SUPPLY TRACE (docs/SUPPLY_DESIGN.md section 5.2; docs/COMBAT_MOVEMENT.md
 * axiom 11: encirclement is connectivity). Units are free, so "surrounded" and "rear cut" are not adjacency: they are
 * the question "is there a way from a source to this ground that the enemy does not deny?".
 *
 * One FIELD per (subject, viewer): the supply of side `subject` as side `viewer` knows it (viewer = subject: its own
 * supply; else an enemy's supply worked out from what the viewer knows: fog-honest, `world.knows`). On the 32 m
 * holdings grid (sectorTable SECTORS.cellM, the grid of sectorLine.placeMap):
 *
 *   static (per world, rebuilt when a bridge is built, blown or repaired): which cells a man on foot and a truck can
 *     stand on and which neighbours they can step to (from the 8 m nav grids, so a river is a wall and a bridge, a
 *     pontoon or, for foot, a ford is a door), and which cells carry a road.
 *   deny      0 free, 1 under fire, 2 denied: stamped from every KNOWN hostile armed unit by its weapon's range
 *             (garrisons, fixed weapons and pillbox crews included: they are units). Own armed units keep the ground
 *             they stand on passable for their side.
 *   ground    components of the not-denied ground; the one with the capital is LINKED. A widest-path (maximin)
 *             flood from the capital over the clearance to denied ground gives the neck of the best way to each cell.
 *   trucks    a least-cost flood on the wheeled class from the capital and every stocked place: route cost, metres
 *             under fire on it, and the parent pointers every feed route is read from (supplyNet.ts).
 *   trace     per cell: 0 open, 1 interdicted, 2 cut. A unit's or a mission's state is an array read.
 *   pockets   components that hold units of the subject and have no way home: sealed (cut) or, when the only ways
 *             out lead through ground under fire, leaky (interdicted, with the gap named).
 *
 * Cost: a few cell writes per known hostile unit, two chamfer passes, two labellings, two floods and two window
 * filters over about 12,600 cells: measured in `SUPPLY_COST` (tests/supply60.test.ts prints it).
 */

export type Trace = 'open' | 'interdicted' | 'cut';
export const TRACE: readonly Trace[] = ['open', 'interdicted', 'cut'];

export interface Pocket {
  /** Stable while the pocket lasts (its units carry it from one rebuild to the next). */
  readonly id: number;
  readonly subject: number;
  /** Game second it was first seen. */
  readonly since: number;
  /** Sealed: no way out over ground that is not denied (trace cut). Not sealed: the ways out lead through fire (leaky). */
  readonly sealed: boolean;
  /** Share of its perimeter that is denied or impassable (not merely under fire); 1 when sealed. */
  readonly sealQuality: number;
  /** Cell indices of its ground, and its outline as line segments (x1, z1, x2, z2, ...) for the overlay. */
  readonly cells: Int32Array;
  readonly edges: Float32Array;
  /** Unit ids of the subject inside (as the viewer knows them), their number of armed ones, their centre of mass. */
  readonly units: readonly number[];
  readonly armed: number;
  readonly centre: V2;
  /** Stock of the subject's places inside (cargo units; 0 for an enemy's pocket: a viewer does not read enemy stocks). */
  readonly stockSp: number;
  /** Where the wall is thinnest or open (leaky: the widest way out under fire), and the nearest ground linked to home beyond it. */
  readonly gapAt: V2 | null;
  readonly reliefFrom: V2 | null;
  /** The side with the most denial on its perimeter (-1: nobody, it is cut off by ground alone). */
  readonly captor: number;
}

export interface SupplySource { readonly pos: V2; readonly placeId: string; readonly cell: number; readonly capital: boolean; readonly linked: boolean; readonly stock: number }

export interface StaticGrid {
  readonly sig: string;
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** 1 = a man on foot / a truck can stand in the cell; edge bits: 1 east, 2 south, 4 south-east, 8 south-west. */
  readonly foot: Uint8Array;
  readonly footEdge: Uint8Array;
  readonly truck: Uint8Array;
  readonly truckEdge: Uint8Array;
  /** Per cell, bit `dir` (0..7: E, W, S, N, SE, NW, SW, NE) set when one may step that way (the edge bits unfolded). */
  readonly footOpen: Uint8Array;
  readonly truckOpen: Uint8Array;
  readonly road: Uint8Array;
  /** Metres to the nearest ground no man can walk or to the map's edge, up to SUPPLY_NET.clearCapM (the other wall of a corridor along a river or the edge). */
  readonly wallM: Float32Array;
  /** A point of the cell a truck can stand on (the cell's middle where it cannot). */
  readonly tx: Float32Array;
  readonly tz: Float32Array;
}

export interface SupplyField {
  readonly subject: number;
  readonly viewer: number;
  /** Game second and tick of the rebuild; a number that changes with every rebuild. */
  readonly at: number;
  readonly tick: number;
  readonly version: number;
  readonly grid: StaticGrid;
  readonly deny: Uint8Array;
  /** Side whose unit denies the cell (-1). */
  readonly denier: Int8Array;
  readonly own: Uint8Array;
  /** Hard components (-1: wall); `home` is the capital's. Soft components count ground under fire as a wall. */
  readonly comp: Int16Array;
  readonly home: number;
  readonly soft: Int16Array;
  readonly homeSoft: number;
  /** Widest-way clearance level to the cell (x LEVEL_M metres; -1: none) and the same read over the look window, with the cell of the neck. */
  readonly best: Int8Array;
  readonly neckLvl: Int8Array;
  readonly neckIdx: Int32Array;
  /** Truck flood: cost in road metres (Infinity: none), metres under fire on the way, parent cell (-1 at a source), source index. */
  readonly truckCost: Float32Array;
  readonly truckFire: Float32Array;
  readonly truckParent: Int32Array;
  readonly truckSrc: Int16Array;
  /** 0 a clean truck route reaches the ground near, 1 only under fire, 2 none. */
  readonly truckGrade: Uint8Array;
  /** 0 open, 1 interdicted, 2 cut, 255 wall. */
  readonly trace: Uint8Array;
  readonly pocketId: Int16Array;
  readonly pockets: readonly Pocket[];
  readonly sources: readonly SupplySource[];
  /** Where the units stand that deny ground to the subject (the walls of every corridor). */
  readonly walls: readonly V2[];
  /** Milliseconds the rebuild took, and the stamps it made. */
  readonly ms: number;
  readonly stamps: number;
}

/** Stamps are made from positions rounded to this (m). */
const STAMP_SNAP_M = 16;
/** Clearance levels are this many metres apart. */
export const LEVEL_M = 16;

/** Running cost of the rebuilds (probes, tests): the last, the sum, the number, the worst. */
/** Debug probe (off in the shipped path): with PROFILE.on, buildField adds the wall time of each pass to PROF (ms). */
export const PROFILE = { on: false };
export const PROF: Record<string, number> = { stamp: 0, clear: 0, label: 0, flood: 0, src: 0, truck: 0, pocket: 0 };
export const SUPPLY_COST = { lastMs: 0, sumMs: 0, n: 0, maxMs: 0, staticMs: 0 };

const DI = [1, -1, 0, 0, 1, -1, -1, 1];
const DJ = [0, 0, 1, -1, 1, -1, 1, -1];
/** For each of the 8 steps: the offset (in i, j) of the cell that holds the edge bit, and the bit. */
const EDGE_OI = [0, -1, 0, 0, 0, -1, 0, 1];
const EDGE_OJ = [0, 0, 0, -1, 0, -1, 0, -1];
const EDGE_BIT = [1, 1, 2, 2, 4, 4, 8, 8];

interface PreTruck { tick: number; grid: StaticGrid; cells: string; flood: TruckFlood; grade: Uint8Array }
interface State { static: StaticGrid | null; fields: Map<number, SupplyField>; seq: number; pocketSeq: number; pre: Map<number, PreTruck> }
const states = new WeakMap<World, State>();
const stateOf = (world: World): State => {
  let s = states.get(world);
  if (!s) states.set(world, (s = { static: null, fields: new Map(), seq: 1, pocketSeq: 1, pre: new Map() }));
  return s;
};

const now = (): number => (typeof performance !== 'undefined' ? performance.now() : 0);

// ------------------------------------------------------------------------------------------------ static grid

/** The largest 4-connected group of set bits in a 4 x 4 mask (bit = row x 4 + column). */
function mainGroup(mask: number): number {
  let left = mask;
  let best = 0;
  let bestN = 0;
  while (left) {
    let grp = left & -left;
    for (;;) {
      const grown = (grp | ((grp & 0x7777) << 1) | ((grp & 0xeeee) >> 1) | (grp << 4) | (grp >> 4)) & left & 0xffff;
      if (grown === grp) break;
      grp = grown;
    }
    let n = 0;
    for (let b = grp; b; b &= b - 1) n++;
    if (n > bestN) { bestN = n; best = grp; }
    left &= ~grp;
  }
  return best;
}

function classGrid(world: World, vehicle: boolean, nx: number, nz: number, cell: number): { pass: Uint8Array; edge: Uint8Array; main: Uint16Array } {
  const nav = vehicle ? world.nav(true, 22, true) : world.nav(false, 35);
  const step = nav.cell;
  const per = Math.round(cell / step);
  const w = world.terrain.width;
  const d = world.terrain.depth;
  const main = new Uint16Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    let mask = 0;
    for (let r = 0; r < per && r < 4; r++) for (let c = 0; c < per && c < 4; c++) {
      const x = i * cell + c * step;
      const z = j * cell + r * step;
      if (x <= w && z <= d && nav.walkableXZ(x, z)) mask |= 1 << (r * 4 + c);
    }
    main[j * nx + i] = mainGroup(mask);
  }
  const pass = new Uint8Array(nx * nz);
  const edge = new Uint8Array(nx * nz);
  const bit = (m: number, r: number, c: number): number => (m >> (r * 4 + c)) & 1;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const a = main[k];
    if (!a) continue;
    pass[k] = 1;
    let e = 0;
    if (i < nx - 1) { const b = main[k + 1]; for (let r = 0; r < 4; r++) if (bit(a, r, 3) & bit(b, r, 0)) { e |= 1; break; } }
    if (j < nz - 1) { const b = main[k + nx]; for (let c = 0; c < 4; c++) if (bit(a, 3, c) & bit(b, 0, c)) { e |= 2; break; } }
    // A diagonal step needs the two corner nodes and both nodes beside them (no squeeze between two walls).
    if (i < nx - 1 && j < nz - 1 && bit(a, 3, 3) && bit(main[k + nx + 1], 0, 0) && bit(main[k + 1], 3, 0) && bit(main[k + nx], 0, 3)) e |= 4;
    if (i > 0 && j < nz - 1 && bit(a, 3, 0) && bit(main[k + nx - 1], 0, 3) && bit(main[k - 1], 3, 3) && bit(main[k + nx], 0, 0)) e |= 8;
    edge[k] = e;
  }
  return { pass, edge, main };
}

/** The static layer (see the file comment); rebuilt when the bridges change. */
export function staticGrid(world: World): StaticGrid {
  const st = stateOf(world);
  const sig = `${world.terrain.bridgesRev}:${bridgeCutVersion(world)}`;
  if (st.static && st.static.sig === sig) return st.static;
  const t0 = now();
  const cell = SECTORS.cellM;
  const nx = Math.ceil(world.terrain.width / cell);
  const nz = Math.ceil(world.terrain.depth / cell);
  const foot = classGrid(world, false, nx, nz, cell);
  const truck = classGrid(world, true, nx, nz, cell);
  const road = new Uint8Array(nx * nz);
  const tx = new Float32Array(nx * nz);
  const tz = new Float32Array(nx * nz);
  const t = world.terrain;
  const step = cell / 4;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    const m = truck.main[k];
    let bx = (i + 0.5) * cell;
    let bz = (j + 0.5) * cell;
    let bd = Infinity;
    let onRoad = false;
    for (let r = 0; r < 4; r++) for (let c = 0; c < 4; c++) {
      if (!((m >> (r * 4 + c)) & 1)) continue;
      const x = i * cell + c * step;
      const z = j * cell + r * step;
      const isRoad = t.inBounds(x, z) && t.groundAt(x, z) === Ground.Road;
      // The cell's point: on the road when it has one, else its node nearest the middle.
      const dd = Math.hypot(x - (i + 0.5) * cell, z - (j + 0.5) * cell) - (isRoad ? 1000 : 0);
      if (dd < bd) { bd = dd; bx = x; bz = z; }
      onRoad ||= isRoad;
    }
    road[k] = onRoad ? 1 : 0;
    tx[k] = bx;
    tz[k] = bz;
  }
  const unfold = (edge: Uint8Array): Uint8Array => {
    const out = new Uint8Array(nx * nz);
    for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
      let m = 0;
      for (let dir = 0; dir < 8; dir++) {
        const ni = i + DI[dir];
        const nj = j + DJ[dir];
        if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
        if (edge[(j + EDGE_OJ[dir]) * nx + i + EDGE_OI[dir]] & EDGE_BIT[dir]) m |= 1 << dir;
      }
      out[j * nx + i] = m;
    }
    return out;
  };
  const wallM = new Float32Array(nx * nz).fill(SUPPLY_NET.clearCapM);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    if (!foot.pass[k]) wallM[k] = 0;
    else if (i === 0 || j === 0 || i === nx - 1 || j === nz - 1) wallM[k] = cell / 2;
  }
  chamfer(wallM, nx, nz, cell);
  st.static = { sig, nx, nz, cell, wallM, foot: foot.pass, footEdge: foot.edge, truck: truck.pass, truckEdge: truck.edge, footOpen: unfold(foot.edge), truckOpen: unfold(truck.edge), road, tx, tz };
  SUPPLY_COST.staticMs = now() - t0;
  return st.static;
}

export const cellOf = (g: StaticGrid, p: V2): number =>
  Math.min(g.nz - 1, Math.max(0, Math.floor(p.z / g.cell))) * g.nx + Math.min(g.nx - 1, Math.max(0, Math.floor(p.x / g.cell)));
export const cellPos = (g: StaticGrid, k: number): V2 => ({ x: ((k % g.nx) + 0.5) * g.cell, z: (Math.floor(k / g.nx) + 0.5) * g.cell });
export const truckPos = (g: StaticGrid, k: number): V2 => ({ x: g.tx[k], z: g.tz[k] });

// ------------------------------------------------------------------------------------------------ who denies, who holds

/** Does `u` deny ground: armed, in the fight, with a round to fire? (zoc.holdsLine leaves out garrisons, detachments and fixed weapons: as a denial stamp they deny.) */
export function deniesGround(u: Unit): boolean {
  if (u.hp <= 0 || u.primary === null || u.routing || u.mounted || u.behavior === 'evacuate' || u.rail?.stage === 'aboard') return false;
  if (!isCombatant(u.def)) return false;
  if (SUPPLY_NET.dryDeniesNothing && !u.fixed && u.ammo + 1e-9 < weaponOf(u)!.ammoCost) return false;
  return true;
}

/** Metres round `u` that are denied, and that are under its fire (0: an indirect-fire weapon beats no ground by itself). */
export function denyRadii(u: Unit): { deny: number; fire: number } {
  const w = u.primary!;
  if (w.fireMode === 'ballistic') return { deny: SUPPLY_NET.denyMinM, fire: 0 };
  return { deny: Math.min(SUPPLY_NET.denyMaxM, Math.max(SUPPLY_NET.denyMinM, w.range * SUPPLY_NET.denyShare)), fire: Math.min(SUPPLY_NET.fireMaxM, w.range * SUPPLY_NET.fireShare) };
}

// ------------------------------------------------------------------------------------------------ the rebuild

/** Two chamfer passes: `d` (metres, seeded) becomes the distance to the nearest seed. */
function chamfer(d: Float32Array, nx: number, nz: number, cell: number): void {
  const a = cell;
  const b = cell * Math.SQRT2;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const k = j * nx + i;
    let v = d[k];
    if (i > 0 && d[k - 1] + a < v) v = d[k - 1] + a;
    if (j > 0) {
      if (d[k - nx] + a < v) v = d[k - nx] + a;
      if (i > 0 && d[k - nx - 1] + b < v) v = d[k - nx - 1] + b;
      if (i < nx - 1 && d[k - nx + 1] + b < v) v = d[k - nx + 1] + b;
    }
    d[k] = v;
  }
  for (let j = nz - 1; j >= 0; j--) for (let i = nx - 1; i >= 0; i--) {
    const k = j * nx + i;
    let v = d[k];
    if (i < nx - 1 && d[k + 1] + a < v) v = d[k + 1] + a;
    if (j < nz - 1) {
      if (d[k + nx] + a < v) v = d[k + nx] + a;
      if (i < nx - 1 && d[k + nx + 1] + b < v) v = d[k + nx + 1] + b;
      if (i > 0 && d[k + nx - 1] + b < v) v = d[k + nx - 1] + b;
    }
    d[k] = v;
  }
}

/** A binary heap of (cost, cell) for the truck flood. */
class Heap {
  private cost = new Float32Array(1024);
  private cellIx = new Int32Array(1024);
  n = 0;
  push(c: number, k: number): void {
    if (this.n === this.cost.length) {
      const nc = new Float32Array(this.n * 2); nc.set(this.cost); this.cost = nc;
      const nk = new Int32Array(this.n * 2); nk.set(this.cellIx); this.cellIx = nk;
    }
    let i = this.n++;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (this.cost[p] <= c) break;
      this.cost[i] = this.cost[p]; this.cellIx[i] = this.cellIx[p];
      i = p;
    }
    this.cost[i] = c; this.cellIx[i] = k;
  }
  /** Pops the least; its cost is left in `top`. */
  top = 0;
  pop(): number {
    const out = this.cellIx[0];
    this.top = this.cost[0];
    const c = this.cost[--this.n];
    const k = this.cellIx[this.n];
    let i = 0;
    for (;;) {
      let l = 2 * i + 1;
      if (l >= this.n) break;
      if (l + 1 < this.n && this.cost[l + 1] < this.cost[l]) l++;
      if (this.cost[l] >= c) break;
      this.cost[i] = this.cost[l]; this.cellIx[i] = this.cellIx[l];
      i = l;
    }
    this.cost[i] = c; this.cellIx[i] = k;
    return out;
  }
}
const heap = new Heap();

export interface TruckFlood { readonly cost: Float32Array; readonly fire: Float32Array; readonly parent: Int32Array; readonly src: Int16Array }

/**
 * Least-cost flood of the truck class from `sources` over ground that is not denied: a metre of road costs 1, off the
 * road SUPPLY_NET.offRoadCost, under fire x fireCost; `penalty` (per cell, optional) multiplies, `closed` (per cell,
 * optional, 1 = shut) blocks. One call is one "re-trace" of the network.
 */
export function truckFlood(g: StaticGrid, deny: Uint8Array | null, sources: readonly number[], closed: Uint8Array | null = null, penalty: Float32Array | null = null): TruckFlood {
  const n = g.nx * g.nz;
  const cost = new Float32Array(n).fill(Infinity);
  const fire = new Float32Array(n);
  const parent = new Int32Array(n).fill(-1);
  const src = new Int16Array(n).fill(-1);
  heap.n = 0;
  sources.forEach((k, s) => {
    if (k < 0 || !g.truck[k] || (closed && closed[k])) return;
    cost[k] = 0; src[k] = s;
    heap.push(0, k);
  });
  const { nx, cell, truck, road } = g;
  const open8 = g.truckOpen;
  const diag = cell * Math.SQRT2;
  const { offRoadCost, fireCost } = SUPPLY_NET;
  // (a metre never costs less than this; under 1 only when a lab sets the costs so)
  const least = Math.min(1, offRoadCost) * Math.min(1, fireCost);
  while (heap.n > 0) {
    const k = heap.pop();
    const c = heap.top;
    if (c > cost[k]) continue;
    const open = open8[k];
    const onRoad = road[k] !== 0;
    for (let dir = 0; dir < 8; dir++) {
      if (!((open >> dir) & 1)) continue;
      const q = k + DJ[dir] * nx + DI[dir];
      // (no way in is cheaper than the least a step can cost: a cell already reached for less is not looked at any further)
      const len = dir < 4 ? cell : diag;
      if (!penalty && c + len * least >= cost[q]) continue;
      if (!truck[q] || (closed && closed[q])) continue;
      const dq = deny ? deny[q] : 0;
      if (dq === 2) continue;
      if (dir >= 4 && deny && (deny[k + DI[dir]] === 2 || deny[k + DJ[dir] * nx] === 2)) continue;
      let w = len * (onRoad && road[q] ? 1 : offRoadCost);
      if (dq === 1) w *= fireCost;
      if (penalty) w *= penalty[q];
      const v = c + w;
      if (v < cost[q]) {
        cost[q] = v; parent[q] = k; src[q] = src[k];
        fire[q] = fire[k] + (dq === 1 ? len : 0);
        heap.push(v, q);
      }
    }
  }
  return { cost, fire, parent, src };
}

/** Label the 4-connected groups of cells where `open(k)`; walls get -1. Returns the labels and the number of groups. */
function label(g: StaticGrid, open8: Uint8Array, open: (k: number) => boolean, out: Int16Array): number {
  const { nx, nz } = g;
  out.fill(-1);
  let next = 0;
  const stack: number[] = [];
  for (let s = 0; s < nx * nz; s++) {
    if (out[s] !== -1 || !open(s)) continue;
    const id = next++;
    out[s] = id;
    stack.push(s);
    while (stack.length) {
      const k = stack.pop()!;
      for (let dir = 0; dir < 4; dir++) {
        if (!((open8[k] >> dir) & 1)) continue;
        const q = k + DJ[dir] * nx + DI[dir];
        if (out[q] !== -1 || !open(q)) continue;
        out[q] = id;
        stack.push(q);
      }
    }
  }
  return next;
}

/** Window maximum (`sign` 1) or minimum (-1) of `src` over (2r + 1)^2 cells into `out`, with the cell it came from in `idx` (-1: none). Values not above `floor` (after the sign) do not count. */
export function windowBest(g: Pick<StaticGrid, 'nx' | 'nz'>, src: ArrayLike<number>, r: number, sign: 1 | -1, floor: number, out: Float32Array, idx: Int32Array): void {
  const { nx, nz } = g;
  const n = nx * nz;
  if (winV.length < n) { winV = new Float32Array(n); winI = new Int32Array(n); }
  if (winQ.length < Math.max(nx, nz)) winQ = new Int32Array(Math.max(nx, nz));
  const tmpV = winV;
  const tmpI = winI;
  // (a queue of the cells that can still be the best of a window to come, best first: each cell enters and leaves it once, however
  // wide the window. Of equals the first stays before the later one, so it is the first that is named)
  const q = winQ;
  for (let j = 0; j < nz; j++) {
    const row = j * nx;
    let head = 0;
    let tail = 0;
    let next = 0;
    for (let i = 0; i < nx; i++) {
      const hi = i + r >= nx ? nx - 1 : i + r;
      for (; next <= hi; next++) {
        const v = src[row + next] * sign;
        if (!(v > floor)) continue;
        while (tail > head && src[row + q[tail - 1]] * sign < v) tail--;
        q[tail++] = next;
      }
      while (head < tail && q[head] < i - r) head++;
      tmpV[row + i] = head < tail ? src[row + q[head]] * sign : floor;
      tmpI[row + i] = head < tail ? row + q[head] : -1;
    }
  }
  for (let i = 0; i < nx; i++) {
    let head = 0;
    let tail = 0;
    let next = 0;
    for (let j = 0; j < nz; j++) {
      const hi = j + r >= nz ? nz - 1 : j + r;
      for (; next <= hi; next++) {
        const v = tmpV[next * nx + i];
        if (!(v > floor)) continue;
        while (tail > head && tmpV[q[tail - 1] * nx + i] < v) tail--;
        q[tail++] = next;
      }
      while (head < tail && q[head] < j - r) head++;
      const k = j * nx + i;
      const from = head < tail ? q[head] * nx + i : -1;
      out[k] = from < 0 ? floor * sign : tmpV[from] * sign;
      idx[k] = from < 0 ? -1 : tmpI[from];
    }
  }
}
let winV = new Float32Array(0);
let winI = new Int32Array(0);
let winQ = new Int32Array(0);

/** Nearest cell to `k` within `r` cells for which `ok`, else -1 (rings outward; the cell itself first). */
export function nearCell(g: StaticGrid, k: number, r: number, ok: (q: number) => boolean): number {
  if (ok(k)) return k;
  const i0 = k % g.nx;
  const j0 = (k / g.nx) | 0;
  for (let ring = 1; ring <= r; ring++) {
    let best = -1;
    let bd = Infinity;
    for (let dj = -ring; dj <= ring; dj++) for (let di = -ring; di <= ring; di++) {
      if (Math.max(Math.abs(di), Math.abs(dj)) !== ring) continue;
      const i = i0 + di;
      const j = j0 + dj;
      if (i < 0 || j < 0 || i >= g.nx || j >= g.nz) continue;
      const q = j * g.nx + i;
      const d = di * di + dj * dj;
      if (d < bd && ok(q)) { bd = d; best = q; }
    }
    if (best >= 0) return best;
  }
  return -1;
}

/** Set `arr` to at least... rather: write `v` into every cell whose middle is within r (+ a third of a cell) of (x, z): `mode` 0 raise to v, 1 set v and the denier. Returns the cells written. */
function stamp(g: StaticGrid, x: number, z: number, r: number, arr: Uint8Array, v: number, denier: Int8Array | null, who: number): number {
  const { nx, nz, cell } = g;
  const rr = r + cell * 0.35;
  const r2 = rr * rr;
  const i0 = Math.max(0, Math.floor((x - rr) / cell));
  const i1 = Math.min(nx - 1, Math.floor((x + rr) / cell));
  const j0 = Math.max(0, Math.floor((z - rr) / cell));
  const j1 = Math.min(nz - 1, Math.floor((z + rr) / cell));
  let n = 0;
  for (let j = j0; j <= j1; j++) {
    const dz = (j + 0.5) * cell - z;
    for (let i = i0; i <= i1; i++) {
      const dx = (i + 0.5) * cell - x;
      if (dx * dx + dz * dz > r2) continue;
      const k = j * nx + i;
      if (arr[k] < v) arr[k] = v;
      if (denier) denier[k] = who;
      n++;
    }
  }
  return n;
}

/** Does `viewer` know `u` for the purpose of `subject`'s field? Its own units always; a unit of a side not hostile to it too. */
const knownTo = (world: World, viewer: number, u: Unit): boolean => u.owner === viewer || !world.isHostile(viewer, u.owner) || world.knows(viewer, u);

/**
 * Where hostile unit `u` denies ground as far as `viewer` knows: where it stands when he sees it; where he LAST saw it
 * for SUPPLY_NET.denyMemoryS after it left his sight (a fixed weapon or a garrison: denyMemoryFixedS); else null.
 * Before, denial came from current sight alone: an encircler that stepped out of sight stopped denying, the pocket
 * opened and `sim.inSupply` flipped with it. THE ONE PLACE that decides what the field knows of the enemy: stage E's
 * observation rework replaces this body.
 */
export function denierAt(world: World, viewer: number, u: Unit): V2 | null {
  if (knownTo(world, viewer, u)) return u.pos;
  const seen = world.lastSeen[viewer]?.get(u.id);
  if (!seen) return null;
  const keep = u.fixed || u.fortId !== null ? SUPPLY_NET.denyMemoryFixedS : SUPPLY_NET.denyMemoryS;
  return (world.tick - seen.tick) / world.tickHz <= keep ? seen.pos : null;
}

/**
 * Rebuild the field of `subject` as `viewer` knows it (see the file comment). `withTrucks`: also the truck flood (an
 * enemy's is made on demand by supplyNet).
 */
export function buildField(world: World, subject: number, viewer: number = subject, withTrucks = true): SupplyField {
  const t0 = now();
  const st = stateOf(world);
  const g = staticGrid(world);
  let tp = now();
  const { nx, nz, cell } = g;
  const n = nx * nz;
  const deny = new Uint8Array(n);
  const denier = new Int8Array(n).fill(-1);
  const own = new Uint8Array(n);
  const walls: V2[] = [];
  let stamps = 0;
  const done = new Set<number>();
  // ---- stamps: the hostile units the viewer knows deny; the subject's armed units hold
  const mine: Unit[] = [];
  for (const u of world.aliveUnits) {
    if (u.hp <= 0) continue;
    if (u.owner === subject) {
      if (viewer === subject || world.knows(viewer, u)) mine.push(u);
      continue;
    }
    if (!world.isHostile(subject, u.owner) || !deniesGround(u)) continue;
    const at = denierAt(world, viewer, u);
    if (!at) continue;
    const r = denyRadii(u);
    walls.push(at);
    // Units of one side with the same reach standing within 8 m of each other stamp once (a dense army is a few hundred stamps).
    const qx = Math.round(at.x / STAMP_SNAP_M);
    const qz = Math.round(at.z / STAMP_SNAP_M);
    const key = ((qz * 2048 + qx) * 8 + u.owner) * 65536 + Math.round(r.deny) * 300 + Math.round(r.fire);
    if (done.has(key)) continue;
    done.add(key);
    const x = qx * STAMP_SNAP_M;
    const z = qz * STAMP_SNAP_M;
    if (r.fire > r.deny) stamps += stamp(g, x, z, r.fire, deny, 1, null, -1);
    stamps += stamp(g, x, z, r.deny, deny, 2, denier, u.owner);
  }
  // 6.0 stage E: ground a hostile fire mission beats is dear to its victim, not shut (he has seen the shells; nobody else reckons with it).
  if (viewer === subject) for (const b of beatenGround(world, subject)) stamps += stamp(g, b.p.x, b.p.z, b.r, deny, 1, null, -1);
  const hq = world.hqPos(subject);
  stamp(g, hq.x, hq.z, SUPPLY_NET.capitalHoldM, own, 1, null, -1);
  done.clear();
  for (const u of mine) {
    if (u.primary === null || u.routing || isSupplyTruck(u.def)) continue;
    const k = cellOf(g, u.pos);
    own[k] = 1;
    const key = Math.round(u.pos.z / STAMP_SNAP_M) * 2048 + Math.round(u.pos.x / STAMP_SNAP_M);
    if (done.has(key)) continue;
    done.add(key);
    stamps += stamp(g, u.pos.x, u.pos.z, SUPPLY_NET.ownHoldM, own, 1, null, -1);
  }
  for (let k = 0; k < n; k++) if (own[k] && deny[k] === 2) deny[k] = 1;

  if (PROFILE.on) { PROF.stamp += now() - tp; tp = now(); }
  // ---- clearance to denied ground (two chamfer passes), in levels
  const clr = new Float32Array(n).fill(SUPPLY_NET.clearCapM);
  let anyDenied = false;
  for (let k = 0; k < n; k++) if (deny[k] === 2) { clr[k] = 0; anyDenied = true; }
  if (anyDenied) chamfer(clr, nx, nz, cell);
  const levels = Math.floor(SUPPLY_NET.clearCapM / LEVEL_M) + 1;
  const lvl = new Int8Array(n);
  // Half the width of the way at a cell: to the enemy on one side, and on the other to the enemy or to a wall of ground or the map's edge, whichever is nearer.
  const wallM = g.wallM;
  for (let k = 0; k < n; k++) lvl[k] = Math.min(levels - 1, Math.floor((clr[k] + Math.min(clr[k], wallM[k])) / 2 / LEVEL_M));

  if (PROFILE.on) { PROF.clear += now() - tp; tp = now(); }
  // ---- components: hard (walls: impassable or denied) and soft (ground under fire that nobody of ours holds is a wall too)
  const comp = new Int16Array(n);
  const soft = new Int16Array(n);
  label(g, g.footOpen, (k) => g.foot[k] === 1 && deny[k] !== 2, comp);
  label(g, g.footOpen, (k) => g.foot[k] === 1 && deny[k] !== 2 && (deny[k] === 0 || own[k] === 1), soft);
  const hqCell = nearCell(g, cellOf(g, hq), 4, (k) => comp[k] >= 0);
  const home = hqCell >= 0 ? comp[hqCell] : -2;
  const hqSoft = hqCell >= 0 ? nearCell(g, hqCell, 4, (k) => soft[k] >= 0 && comp[k] === home) : -1;
  const homeSoft = hqSoft >= 0 ? soft[hqSoft] : -2;

  // Ground with no way home by land that a port with an open sea lane feeds (naval/seaLink.ts): short of supply, not cut off, and not closed.
  const bySea = fedBySea(world, subject, viewer, home, (p) => { const k = nearCell(g, cellOf(g, p), 3, (q) => comp[q] >= 0); return k >= 0 ? comp[k] : -1; });

  if (PROFILE.on) { PROF.label += now() - tp; tp = now(); }
  // ---- widest way from the capital (maximin over the clearance levels; buckets from the widest down)
  const best = new Int8Array(n).fill(-1);
  const neckOfCell = new Int32Array(n).fill(-1);
  if (hqCell >= 0) {
    const buckets: number[][] = Array.from({ length: levels }, () => []);
    // (the capital's own streets are not a neck)
    best[hqCell] = levels - 1;
    neckOfCell[hqCell] = hqCell;
    buckets[levels - 1].push(hqCell);
    for (let b = levels - 1; b >= 0; b--) {
      const list = buckets[b];
      while (list.length) {
        const k = list.pop()!;
        if (best[k] !== b) continue;
        for (let dir = 0; dir < 8; dir++) {
          if (!((g.footOpen[k] >> dir) & 1)) continue;
          const q = k + DJ[dir] * nx + DI[dir];
          if (comp[q] !== home) continue;
          if (dir >= 4 && (comp[k + DI[dir]] < 0 || comp[k + DJ[dir] * nx] < 0)) continue;
          const v = lvl[q] < b ? lvl[q] : b;
          if (v > best[q]) {
            best[q] = v;
            neckOfCell[q] = lvl[q] < b ? q : neckOfCell[k];
            buckets[v].push(q);
          }
        }
      }
    }
  }
  const look = Math.max(1, Math.round(SUPPLY_NET.neckLookM / cell));
  const neckLvl = new Int8Array(n);
  const neckFrom = new Int32Array(n);
  const neckV = new Float32Array(n);
  windowBest(g, best, look, 1, -1, neckV, neckFrom);
  const neckIdx = new Int32Array(n);
  for (let k = 0; k < n; k++) { neckLvl[k] = neckV[k]; neckIdx[k] = neckFrom[k] >= 0 ? neckOfCell[neckFrom[k]] : -1; }

  if (PROFILE.on) { PROF.flood += now() - tp; tp = now(); }
  // ---- sources: the capital, and the subject's places with stock (as the viewer knows them: an enemy's towns and cities count as stocked)
  const sources: SupplySource[] = [];
  const minStock = SUPPLY_NET.depotMinLoads * (world.data.rules.logistics?.truck_capacity ?? 40);
  for (const p of world.places) {
    const o = p.capitalOf >= 0 ? (world.factions[p.capitalOf]?.alive ? p.capitalOf : -1) : (world.objectives[p.objIdx]?.owner ?? -1);
    if (o !== subject) continue;
    const contested = p.objIdx >= 0 && !!world.objectives[p.objIdx]?.contested;
    const stock = viewer === subject ? p.stock : minStock;
    if (p.capitalOf < 0 && (contested || stock < minStock)) continue;
    const c = nearCell(g, cellOf(g, p.pos), 3, (k) => g.truck[k] === 1 && deny[k] !== 2);
    const gc = nearCell(g, cellOf(g, p.pos), 3, (k) => comp[k] >= 0);
    sources.push({ pos: p.pos, placeId: p.id, cell: c, capital: p.capitalOf >= 0, linked: gc >= 0 && comp[gc] === home, stock });
  }
  if (!sources.some((s) => s.capital)) {
    const c = nearCell(g, cellOf(g, hq), 3, (k) => g.truck[k] === 1 && deny[k] !== 2);
    sources.unshift({ pos: hq, placeId: `cap:${subject}`, cell: c, capital: true, linked: true, stock: 0 });
  }

  if (PROFILE.on) { PROF.src += now() - tp; tp = now(); }
  // ---- truck flood and its grade over the look window
  let flood: TruckFlood;
  const truckGrade = new Uint8Array(n).fill(2);
  // (in a match the flood was run the tick before, from the field of 2 s ago: supplyFieldTick -> preTruck; so no tick pays both)
  const pre = withTrucks && viewer === subject ? st.pre.get(subject) : undefined;
  if (pre && pre.grid === g && world.tick - pre.tick <= 2 && pre.cells === sources.map((s) => s.cell).join()) {
    flood = pre.flood;
    truckGrade.set(pre.grade);
    st.pre.delete(subject);
  } else if (withTrucks) {
    flood = truckFlood(g, deny, sources.map((s) => s.cell));
    gradeTrucks(g, flood, look, truckGrade);
  } else {
    flood = { cost: new Float32Array(0), fire: new Float32Array(0), parent: new Int32Array(0), src: new Int16Array(0) };
    truckGrade.fill(0);
  }

  if (PROFILE.on) { PROF.truck += now() - tp; tp = now(); }
  // ---- pockets: soft components away from home that hold units of the subject
  const pocketId = new Int16Array(n);
  const members = new Map<number, Unit[]>();
  const softOf = (u: Unit): number => {
    const k = cellOf(g, u.pos);
    if (soft[k] >= 0) return soft[k];
    const q = nearCell(g, k, 2, (c) => soft[c] >= 0);
    return q >= 0 ? soft[q] : -1;
  };
  for (const u of mine) {
    if (u.rail?.stage === 'aboard') continue;
    const s = softOf(u);
    if (s < 0 || s === homeSoft) continue;
    const list = members.get(s);
    if (list) list.push(u);
    else members.set(s, [u]);
  }
  const prev = st.fields.get(subject * 64 + viewer);
  const prevOf = new Map<number, Pocket>();
  if (prev) for (const p of prev.pockets) for (const id of p.units) prevOf.set(id, p);
  const pockets: Pocket[] = [];
  const softCells = new Map<number, number[]>();
  if (members.size > 0) {
    for (let k = 0; k < n; k++) {
      const s = soft[k];
      if (s < 0 || !members.has(s)) continue;
      const l = softCells.get(s);
      if (l) l.push(k);
      else softCells.set(s, [k]);
    }
  }
  const used = new Set<number>();
  for (const [s, us] of members) {
    const cells = softCells.get(s) ?? [];
    if (cells.length === 0) continue;
    const sealed = comp[cells[0]] !== home && !bySea.has(comp[cells[0]]);
    // The pocket's SHELL: the ground under fire round it that nobody of the subject holds, as far as it goes. The
    // pocket and its shell end at denied ground, at ground no man can walk (shut) or at free ground beyond (a way out).
    const inUnion = new Set<number>(cells);
    const union = cells.slice();
    const depthOf: number[] = cells.map(() => 0);
    const shellMax = Math.ceil(SUPPLY_NET.fireMaxM / cell);
    for (let h = 0; h < union.length; h++) {
      const k = union[h];
      if (depthOf[h] >= shellMax) continue;
      for (let dir = 0; dir < 4; dir++) {
        if (!((g.footOpen[k] >> dir) & 1)) continue;
        const q = k + DJ[dir] * nx + DI[dir];
        if (inUnion.has(q) || g.foot[q] !== 1 || deny[q] !== 1 || soft[q] >= 0) continue;
        inUnion.add(q);
        union.push(q);
        depthOf.push(depthOf[h] + 1);
      }
    }
    const seg: number[] = [];
    let total = 0;
    let shut = 0;
    const tally = new Map<number, number>();
    let gap = -1;
    let gapLvl = -2;
    for (const k of union) {
      const i = k % nx;
      const j = (k / nx) | 0;
      for (let dir = 0; dir < 4; dir++) {
        const ni = i + DI[dir];
        const nj = j + DJ[dir];
        const inside = ni >= 0 && nj >= 0 && ni < nx && nj < nz;
        const q = inside ? nj * nx + ni : -1;
        if (q >= 0 && inUnion.has(q)) continue;
        total++;
        const x0 = i * cell;
        const z0 = j * cell;
        if (dir === 0) seg.push(x0 + cell, z0, x0 + cell, z0 + cell);
        else if (dir === 1) seg.push(x0, z0, x0, z0 + cell);
        else if (dir === 2) seg.push(x0, z0 + cell, x0 + cell, z0 + cell);
        else seg.push(x0, z0, x0 + cell, z0);
        const wayOut = q >= 0 && comp[q] >= 0 && ((g.footOpen[k] >> dir) & 1) === 1;
        if (!wayOut) {
          shut++;
          if (q >= 0 && deny[q] === 2 && denier[q] >= 0) tally.set(denier[q], (tally.get(denier[q]) ?? 0) + 1);
        } else if (best[q] > gapLvl) { gapLvl = best[q]; gap = k; }
      }
    }
    let captor = -1;
    let cb = 0;
    for (const [o, v] of tally) if (v > cb || (v === cb && o < captor)) { cb = v; captor = o; }
    // the nearest ground linked to home through the wall (a breadth-first search over walls from the pocket's rim)
    let gapAt: V2 | null = gap >= 0 ? cellPos(g, gap) : null;
    let reliefFrom: V2 | null = null;
    {
      const maxR = Math.round(SUPPLY_NET.reliefSearchM / cell);
      const seen = new Map<number, number>();
      let frontier: number[] = [];
      for (const k of union) seen.set(k, k);
      frontier = union.slice();
      let found = -1;
      for (let depth = 0; depth < maxR && found < 0 && frontier.length; depth++) {
        const nextF: number[] = [];
        for (const k of frontier) {
          const i = k % nx;
          const j = (k / nx) | 0;
          for (let dir = 0; dir < 4 && found < 0; dir++) {
            const ni = i + DI[dir];
            const nj = j + DJ[dir];
            if (ni < 0 || nj < 0 || ni >= nx || nj >= nz) continue;
            const q = nj * nx + ni;
            if (seen.has(q)) continue;
            // (a wall of water or rock is no way out: the search goes through ground a man could walk were it not denied)
            if (g.foot[q] !== 1) continue;
            const root = depth === 0 ? q : seen.get(k)!;
            seen.set(q, root);
            if (soft[q] === homeSoft || (comp[q] === home && deny[q] === 0)) { found = q; if (!gapAt || sealed) gapAt = cellPos(g, root); break; }
            nextF.push(q);
          }
        }
        frontier = nextF;
      }
      if (found >= 0) reliefFrom = cellPos(g, found);
    }
    let cx = 0;
    let cz = 0;
    let armed = 0;
    for (const u of us) { cx += u.pos.x; cz += u.pos.z; if (u.primary !== null) armed++; }
    let stockSp = 0;
    if (viewer === subject) for (const src of sources) if (!src.capital) { const k = cellOf(g, src.pos); const q = nearCell(g, k, 2, (c) => soft[c] >= 0); if (q >= 0 && soft[q] === s) stockSp += src.stock; }
    // identity: the pocket most of its units were in before
    const votes = new Map<number, number>();
    for (const u of us) { const p = prevOf.get(u.id); if (p) votes.set(p.id, (votes.get(p.id) ?? 0) + 1); }
    let old: Pocket | undefined;
    let ov = 0;
    for (const [id, v] of votes) if (v > ov && !used.has(id)) { ov = v; old = prev!.pockets.find((p) => p.id === id); }
    const id = old ? old.id : st.pocketSeq++;
    used.add(id);
    const pk: Pocket = {
      id, subject, since: old ? old.since : world.time, sealed, sealQuality: sealed ? 1 : Math.min(0.99, total > 0 ? shut / total : 0),
      cells: Int32Array.from(cells), edges: Float32Array.from(seg), units: us.map((u) => u.id), armed, centre: { x: cx / us.length, z: cz / us.length },
      stockSp, gapAt, reliefFrom, captor,
    };
    pockets.push(pk);
    const mark = pockets.length;
    for (const k of union) if (pocketId[k] === 0 || soft[k] === s) pocketId[k] = mark;
  }

  if (PROFILE.on) { PROF.pocket += now() - tp; tp = now(); }
  // ---- the trace per cell
  const trace = new Uint8Array(n).fill(255);
  const openLvl = SUPPLY_NET.openNeckM / 2 / LEVEL_M;
  for (let k = 0; k < n; k++) {
    if (comp[k] < 0) continue;
    if (comp[k] !== home) { trace[k] = bySea.has(comp[k]) ? 1 : 2; continue; }
    trace[k] = neckLvl[k] < openLvl || truckGrade[k] !== 0 || pocketId[k] !== 0 ? 1 : 0;
  }

  const ms = now() - t0;
  const field: SupplyField = {
    subject, viewer, at: world.time, tick: world.tick, version: st.seq++, grid: g, deny, denier, own, comp, home, soft, homeSoft, best, neckLvl, neckIdx,
    truckCost: flood.cost, truckFire: flood.fire, truckParent: flood.parent, truckSrc: flood.src, truckGrade, trace, pocketId, pockets, sources, walls, ms, stamps,
  };
  st.fields.set(subject * 64 + viewer, field);
  if (viewer === subject) {
    SUPPLY_COST.lastMs = ms; SUPPLY_COST.sumMs += ms; SUPPLY_COST.n++;
    if (ms > SUPPLY_COST.maxMs) SUPPLY_COST.maxMs = ms;
  }
  return field;
}

// ------------------------------------------------------------------------------------------------ access

/** Rebuild `f`'s own field now (tests, the lab, a caller that just moved units by hand). */
export const updateSupplyField = (world: World, f: number): SupplyField => buildField(world, f, f, true);

/**
 * `f`'s own field. The sim rebuilds it on its schedule (supplyFieldTick); where nothing does (a lab run without
 * sim.step, a test) it is rebuilt here once it is older than the period. Sim code only: the renderer reads `peekField`.
 */
export function supplyField(world: World, f: number): SupplyField | null {
  if (!SUPPLY_AB.field) return null;
  const hit = stateOf(world).fields.get(f * 64 + f);
  if (hit && world.time - hit.at < SUPPLY_NET.periodS * 1.5 && hit.grid === stateOf(world).static) return hit;
  return buildField(world, f, f, true);
}

/** The field of `enemy` as `f` knows it (no truck flood: supplyNet makes that on demand); rebuilt on demand at most every enemyPeriodS. */
export function enemyField(world: World, f: number, enemy: number): SupplyField | null {
  if (!SUPPLY_AB.field) return null;
  if (f === enemy) return supplyField(world, f);
  const hit = stateOf(world).fields.get(enemy * 64 + f);
  if (hit && world.time - hit.at < SUPPLY_NET.enemyPeriodS && hit.grid === stateOf(world).static) return hit;
  return buildField(world, enemy, f, false);
}

/** The last field built for (subject, viewer), however old; never rebuilds (renderer, HUD). */
export const peekField = (world: World, subject: number, viewer: number = subject): SupplyField | null => stateOf(world).fields.get(subject * 64 + viewer) ?? null;

/** Called every tick by sim.step: one faction's own field per slot, every SUPPLY_NET.periodS. */
/** The truck grade of every cell over the look window: 0 a clean route, 1 only under fire, 2 none. */
function gradeTrucks(g: StaticGrid, flood: TruckFlood, look: number, out: Uint8Array): void {
  const n = g.nx * g.nz;
  const fireMin = new Float32Array(n);
  const fromIdx = new Int32Array(n);
  const fin = new Float32Array(n);
  for (let k = 0; k < n; k++) fin[k] = flood.cost[k] === Infinity ? 1e9 : flood.fire[k];
  windowBest(g, fin, look, -1, -1e9, fireMin, fromIdx);
  for (let k = 0; k < n; k++) out[k] = fromIdx[k] < 0 || fireMin[k] >= 1e8 ? 2 : fireMin[k] > SUPPLY_NET.fireOkM ? 1 : 0;
}

/** The truck flood of faction `f` for its NEXT rebuild, from the field it has now (the costly pass, a tick early). */
function preTruck(world: World, f: number): void {
  const st = stateOf(world);
  const fd = st.fields.get(f * 64 + f);
  if (!fd || fd.grid !== st.static) return;
  const cells = fd.sources.map((s) => s.cell);
  const flood = truckFlood(fd.grid, fd.deny, cells);
  const grade = new Uint8Array(fd.grid.nx * fd.grid.nz);
  gradeTrucks(fd.grid, flood, Math.max(1, Math.round(SUPPLY_NET.neckLookM / fd.grid.cell)), grade);
  st.pre.set(f, { tick: world.tick, grid: fd.grid, cells: cells.join(), flood, grade });
}

export function supplyFieldTick(world: World): void {
  if (!SUPPLY_AB.field) return;
  const period = Math.max(1, Math.round(SUPPLY_NET.periodS * world.tickHz));
  const nf = world.factions.length;
  const gap = Math.max(1, Math.floor(period / nf));
  const phase = world.tick % period;
  // the tick before a faction's slot: its truck flood (about half the cost of a rebuild on the largest maps)
  if (SUPPLY_NET.splitPasses && gap >= 2 && (phase + 1) % gap === 0) {
    const g = ((phase + 1) % period) / gap;
    if (g < nf && world.factions[g].alive) preTruck(world, g);
  }
  if (phase % gap !== 0) return;
  const f = phase / gap;
  if (f < nf && world.factions[f].alive) buildField(world, f, f, true);
}

export interface TraceAt {
  readonly trace: Trace;
  /** Width of the neck of the widest way home (m; 2 x clearCapM when nothing presses), and where it is. */
  readonly neckM: number;
  readonly neckAt: V2 | null;
  /** Reached by a truck route: 'clean', only 'fire' (under fire on the way), or 'none'. */
  readonly trucks: 'clean' | 'fire' | 'none';
  /** The pocket this ground lies in (null: none). */
  readonly pocket: Pocket | null;
}

const OPEN_AT: TraceAt = { trace: 'open', neckM: SUPPLY_NET.clearCapM * 2, neckAt: null, trucks: 'clean', pocket: null };

/** The cell a point is read at: its own, or (a point in a wall: a truck on denied ground, a unit on a rock) the nearest open cell within two. */
export function readCell(fd: SupplyField, p: V2): number {
  const k = cellOf(fd.grid, p);
  if (fd.trace[k] !== 255) return k;
  // (linked ground first: a unit at the edge of a wall is on the side it can walk to)
  const q = nearCell(fd.grid, k, 2, (c) => fd.trace[c] !== 255 && fd.comp[c] === fd.home);
  return q >= 0 ? q : nearCell(fd.grid, k, 2, (c) => fd.trace[c] !== 255);
}

/** The trace of the ground at `p` in a field: one array read. */
export function traceIn(fd: SupplyField, p: V2): TraceAt {
  const k = readCell(fd, p);
  if (k < 0) return { trace: 'cut', neckM: 0, neckAt: null, trucks: 'none', pocket: null };
  const g = fd.grid;
  const pid = fd.pocketId[k];
  return {
    trace: TRACE[fd.trace[k]], neckM: fd.neckLvl[k] < 0 ? 0 : fd.neckLvl[k] * LEVEL_M * 2, neckAt: fd.neckIdx[k] >= 0 ? cellPos(g, fd.neckIdx[k]) : null,
    trucks: fd.truckGrade[k] === 0 ? 'clean' : fd.truckGrade[k] === 1 ? 'fire' : 'none', pocket: pid > 0 ? fd.pockets[pid - 1] : null,
  };
}

/** docs/SUPPLY_DESIGN.md 5.3 `traceAt`: the trace of `f`'s own ground at `p`. */
export function traceAt(world: World, f: number, p: V2): TraceAt {
  const fd = supplyField(world, f);
  return fd ? traceIn(fd, p) : OPEN_AT;
}

/** 0 open, 1 interdicted, 2 cut for `f` at `p` (the cheapest read; 0 with the field off). */
export function traceGrade(world: World, f: number, p: V2): 0 | 1 | 2 {
  const fd = supplyField(world, f);
  if (!fd) return 0;
  const k = readCell(fd, p);
  return k < 0 ? 2 : (fd.trace[k] as 0 | 1 | 2);
}

/** Is the ground at `p` linked to `f`'s capital over ground the enemy does not deny (sim.inSupply's test)? */
export function linkedAt(world: World, f: number, p: V2): boolean {
  const fd = supplyField(world, f);
  if (!fd) return true;
  const k = readCell(fd, p);
  return k >= 0 && fd.comp[k] === fd.home;
}

/** `f`'s own pockets (docs/SUPPLY_DESIGN.md 5.3), those of at least SUPPLY_NET.pocketMinUnits units unless `all`. */
export function pocketsOf(world: World, f: number, all = false): readonly Pocket[] {
  const fd = supplyField(world, f);
  if (!fd) return [];
  return all ? fd.pockets : fd.pockets.filter((p) => p.units.length >= SUPPLY_NET.pocketMinUnits);
}

/** The pocket unit `u` stands in (null: it has a way home). */
export function pocketOf(world: World, u: Unit): Pocket | null {
  const fd = supplyField(world, u.owner);
  if (!fd) return null;
  const k = readCell(fd, u.pos);
  if (k < 0) return null;
  const pid = fd.pocketId[k];
  return pid > 0 ? fd.pockets[pid - 1] : null;
}

/** The pockets of `enemy` that `f` knows of (what it sees of them). */
export function enemyPocketsOf(world: World, f: number, enemy: number): readonly Pocket[] {
  const fd = enemyField(world, f, enemy);
  return fd ? fd.pockets.filter((p) => p.units.length >= SUPPLY_NET.pocketMinUnits) : [];
}

/** Is `k` own holdings of `f` (sectorLine.placeMap: nearer a place of its own than any other side's)? */
export function ownHoldings(world: World, f: number, p: V2): boolean {
  const m = placeMap(world);
  return m.owner[Math.min(m.nz - 1, Math.max(0, Math.floor(p.z / m.cell))) * m.nx + Math.min(m.nx - 1, Math.max(0, Math.floor(p.x / m.cell)))] === f;
}
