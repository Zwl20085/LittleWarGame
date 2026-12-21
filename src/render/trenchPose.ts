import { FIELDWORKS_TABLE } from '../sim/fieldworksTable';
import { isCommTrench, trenchPieces } from '../sim/trenchSlots';
import type { Fort } from '../sim/types';
import type { World } from '../sim/world';
import { CUT, endKey } from './fieldWorksBays';
import { CUT_FLOOR, cutLateral } from './trenchCut';

/**
 * 5.1 squads drawn IN a trench bay: a halted foot squad whose centre stands within `inTrenchM` of a
 * finished bay's axis is strung out along the drawn floor of the cut, one man every `stepM`,
 * following the zig-zag of the bay chain (the bays are the slanted pieces between the traverse
 * points, so a line across the trace's facing would cross from the rear lip onto the spoil bank).
 * A squad longer than its bay goes on into the neighbouring finished bays that no other squad
 * stands in (a free stretch between two squads is shared at its middle); what still does not fit
 * forms a second, staggered row on the rear side of the floor. The lateral offsets come from the
 * cut's own profile (trenchCut.ts CUT_FLOOR, cutLateral), so the men and the drawn floor cannot drift.
 */

export const TRENCH_POSE = {
  /** Interval between men along the floor (m, drawn): figures are drawn ~2.9x, so ~3 m reads as spaced. */
  stepM: 3,
  /** Stable per-man jitter: along the floor and across it (m; the floor band is ~1.1 m wide). */
  jitterAlongM: 0.3,
  jitterLatM: 0.1,
  /** Men keep this far from a chain's open end, where the cut tapers to a scrape (m). */
  endClearM: 1.5,
  /** Most men laid out per squad (the cache in units/trenchView.ts holds this many). */
  maxMen: 16,
} as const;

/** Halted squads per bay tracked for sharing it (more stand where the last one does). */
const MAX_OCC = 4;
/** Occupancy grid cell (m). */
const CELL = 32;

/**
 * Finished fire bays, chained end to end like fieldWorks.chainEarth, with the halted foot squads
 * standing in each (per tick). Rebuilt only when the finished set changes.
 */
export interface TrenchIndex {
  tick: number;
  forts: number;
  setKey: number;
  /** Changes when the finished set or any bay's occupants change: the drawn layouts' key. */
  token: number;
  readonly bays: readonly Fort[];
  readonly len: Float64Array;
  /** Arc length along its chain where each bay starts (m). */
  readonly arc0: Float64Array;
  readonly prev: Int32Array;
  readonly next: Int32Array;
  /** Unit normal toward the cut's enemy side (the side sweepCut draws the bank on). */
  readonly nx: Float64Array;
  readonly nz: Float64Array;
  readonly grid: Map<number, number[]>;
  readonly occN: Uint8Array;
  readonly occId: Float64Array;
  readonly occT: Float64Array;
}

const indices = new WeakMap<World, TrenchIndex>();

const isFinishedBay = (f: Fort): boolean => f.progress >= 1 && !isCommTrench(f);

/** A key of the finished bay set: count and ids. */
function finishedKey(pieces: readonly Fort[]): number {
  let n = 0;
  let h = 0;
  for (const f of pieces) {
    if (!isFinishedBay(f)) continue;
    n++;
    h = (Math.imul(h ^ f.id, 0x9e3779b1) + 0x7f4a7c15) | 0;
  }
  return n * 4294967296 + (h >>> 0);
}

const cellKey = (cx: number, cz: number): number => cx * 65536 + cz;

function gridOf(bays: readonly Fort[]): Map<number, number[]> {
  const g = new Map<number, number[]>();
  const r = FIELDWORKS_TABLE.inTrenchM;
  bays.forEach((f, i) => {
    const x0 = Math.floor((Math.min(f.start!.x, f.end!.x) - r) / CELL);
    const x1 = Math.floor((Math.max(f.start!.x, f.end!.x) + r) / CELL);
    const z0 = Math.floor((Math.min(f.start!.z, f.end!.z) - r) / CELL);
    const z1 = Math.floor((Math.max(f.start!.z, f.end!.z) + r) / CELL);
    for (let cx = x0; cx <= x1; cx++) for (let cz = z0; cz <= z1; cz++) {
      const k = cellKey(cx, cz);
      const list = g.get(k);
      if (list) list.push(i);
      else g.set(k, [i]);
    }
  });
  return g;
}

/** Chain links (start of one = end of the other) and arc lengths from each chain's head. */
function linkChains(ix: TrenchIndex): void {
  const { bays, prev, next, arc0, len } = ix;
  const byStart = new Map<string, number>();
  bays.forEach((f, i) => byStart.set(endKey(f.start!), i));
  bays.forEach((f, i) => {
    const j = byStart.get(endKey(f.end!));
    if (j !== undefined && j !== i && prev[j] < 0) { next[i] = j; prev[j] = i; }
  });
  const seen = new Uint8Array(bays.length);
  const walk = (h: number): void => {
    let a = 0;
    for (let i = h; i >= 0 && !seen[i]; i = next[i]) { seen[i] = 1; arc0[i] = a; a += len[i]; }
  };
  for (let i = 0; i < bays.length; i++) if (prev[i] < 0) walk(i);
  // A closed ring has no head: cut it at its first bay.
  for (let i = 0; i < bays.length; i++) if (!seen[i]) { if (prev[i] >= 0) next[prev[i]] = -1; prev[i] = -1; walk(i); }
}

function buildIndex(pieces: readonly Fort[], setKey: number): TrenchIndex {
  const bays = pieces.filter(isFinishedBay);
  const n = bays.length;
  const ix: TrenchIndex = {
    tick: -1, forts: -1, setKey, token: 0, bays,
    len: new Float64Array(n), arc0: new Float64Array(n), prev: new Int32Array(n).fill(-1), next: new Int32Array(n).fill(-1),
    nx: new Float64Array(n), nz: new Float64Array(n), grid: gridOf(bays),
    occN: new Uint8Array(n), occId: new Float64Array(n * MAX_OCC), occT: new Float64Array(n * MAX_OCC),
  };
  bays.forEach((f, i) => {
    const dx = f.end!.x - f.start!.x;
    const dz = f.end!.z - f.start!.z;
    const l = Math.hypot(dx, dz) || 1;
    // fieldWorks.chainSweep: enemy on the axis' left ((-dz, dx)) → side +1.
    const side = Math.cos(f.facing) * -dz + Math.sin(f.facing) * dx >= 0 ? 1 : -1;
    ix.len[i] = l;
    ix.nx[i] = (-dz / l) * side;
    ix.nz[i] = (dx / l) * side;
  });
  linkChains(ix);
  return ix;
}

/** Result of `bayAt` (module scratch). */
const _hit = { i: -1, t: 0 };

/** The finished bay whose axis is nearest (x, z) within inTrenchM (`_hit.i`, -1 if none) and the place along it (`_hit.t`, 0..1). */
function bayAt(ix: TrenchIndex, x: number, z: number): typeof _hit {
  _hit.i = -1;
  const list = ix.grid.get(cellKey(Math.floor(x / CELL), Math.floor(z / CELL)));
  if (!list) return _hit;
  let best: number = FIELDWORKS_TABLE.inTrenchM;
  for (const i of list) {
    const f = ix.bays[i];
    const vx = f.end!.x - f.start!.x;
    const vz = f.end!.z - f.start!.z;
    const t = Math.max(0, Math.min(1, ((x - f.start!.x) * vx + (z - f.start!.z) * vz) / (ix.len[i] * ix.len[i])));
    const d = Math.hypot(x - f.start!.x - vx * t, z - f.start!.z - vz * t);
    if (d <= best) { best = d; _hit.i = i; _hit.t = t; }
  }
  return _hit;
}

/** Note unit `id` standing at t in bay i (occupants kept sorted by t; at most MAX_OCC). */
function addOccupant(ix: TrenchIndex, i: number, id: number, t: number): void {
  const o = i * MAX_OCC;
  let n = ix.occN[i];
  if (n >= MAX_OCC) return;
  let k = n;
  while (k > 0 && ix.occT[o + k - 1] > t) {
    ix.occT[o + k] = ix.occT[o + k - 1];
    ix.occId[o + k] = ix.occId[o + k - 1];
    k--;
  }
  ix.occT[o + k] = t;
  ix.occId[o + k] = id;
  ix.occN[i] = ++n;
}

/** Which halted foot squads stand in which bay; the token mixes the set key with every (bay, squad). */
function fillOccupancy(w: World, ix: TrenchIndex): void {
  ix.occN.fill(0);
  let h = (ix.setKey % 4294967296) | 0;
  for (const u of w.aliveUnits) {
    if (u.hp <= 0 || u.moving || u.def.kind !== 'infantry' || u.mounted || u.ridingTankId != null) continue;
    const b = bayAt(ix, u.pos.x, u.pos.z);
    if (b.i < 0) continue;
    addOccupant(ix, b.i, u.id, b.t);
    h = (Math.imul(h ^ (b.i + 1), 0x85ebca6b) ^ Math.imul(u.id + 1, 0xc2b2ae35)) | 0;
  }
  ix.token = Math.floor(ix.setKey / 4294967296) * 4294967296 + (h >>> 0);
}

/** The world's trench index, refreshed once per tick (null when there are no works at all). */
export function trenchIndex(w: World): TrenchIndex | null {
  if (!w.forts || w.forts.length === 0) return null;
  let ix = indices.get(w);
  if (ix && ix.tick === w.tick && ix.forts === w.forts.length) return ix;
  const pieces = trenchPieces(w);
  const key = finishedKey(pieces);
  if (!ix || ix.setKey !== key) {
    ix = buildIndex(pieces, key);
    indices.set(w, ix);
  }
  ix.tick = w.tick;
  ix.forts = w.forts.length;
  fillOccupancy(w, ix);
  return ix;
}

/** Key of everything the bay layouts read (finished bays and who stands in them); 0 with no works. */
export function trenchToken(w: World): number {
  return trenchIndex(w)?.token ?? 0;
}

/** Free length next to bay i in direction dir (±1) this squad may use: all of it at a chain end, half if another squad stands beyond. */
function freeReach(ix: TrenchIndex, i: number, dir: number): number {
  const step = dir < 0 ? ix.prev : ix.next;
  let acc = 0;
  let j = step[i];
  while (j >= 0 && ix.occN[j] === 0) {
    acc += ix.len[j];
    j = step[j];
  }
  return j < 0 ? acc - TRENCH_POSE.endClearM : acc / 2;
}

/** Result of `rangeOf` (module scratch): the arc interval a squad may fill. */
const _range = { lo: 0, hi: 0 };

/** Arc interval for unit `id` standing in bay i: its share of the bay, plus free neighbours at either end. */
function rangeOf(ix: TrenchIndex, i: number, id: number): typeof _range {
  const o = i * MAX_OCC;
  const n = ix.occN[i];
  let r = -1;
  for (let k = 0; k < n; k++) if (ix.occId[o + k] === id) r = k;
  const a0 = ix.arc0[i];
  const l = ix.len[i];
  // Not listed (halted in the view before the sim, or a fifth squad in one bay): its own bay only.
  if (r < 0) {
    _range.lo = a0;
    _range.hi = a0 + l;
    return _range;
  }
  _range.lo = a0 + (r === 0 ? 0 : (ix.occT[o + r - 1] + ix.occT[o + r]) / 2) * l;
  _range.hi = a0 + (r === n - 1 ? 1 : (ix.occT[o + r] + ix.occT[o + r + 1]) / 2) * l;
  if (r === 0) _range.lo -= freeReach(ix, i, -1);
  if (r === n - 1) _range.hi += freeReach(ix, i, 1);
  if (_range.hi < _range.lo) _range.lo = _range.hi = (_range.lo + _range.hi) / 2;
  return _range;
}

/** World point at arc `a` along bay i's chain, `lat` (m) toward the cut's enemy side; into out[o], out[o + 1]. */
function chainPoint(ix: TrenchIndex, i: number, a: number, lat: number, out: Float64Array, o: number): void {
  let j = i;
  while (a < ix.arc0[j] && ix.prev[j] >= 0) j = ix.prev[j];
  while (a > ix.arc0[j] + ix.len[j] && ix.next[j] >= 0) j = ix.next[j];
  const f = ix.bays[j];
  const u = Math.max(0, Math.min(1, (a - ix.arc0[j]) / ix.len[j]));
  out[o] = f.start!.x + (f.end!.x - f.start!.x) * u + ix.nx[j] * lat;
  out[o + 1] = f.start!.z + (f.end!.z - f.start!.z) * u + ix.nz[j] * lat;
}

/**
 * Lay n men of the squad `id` (look seed `seed`) standing at (x, z) along the floor of the finished
 * bay there: their (x, z) pairs go to out[o ..]. Returns the bay index, or -1 when not in one.
 */
export function layBay(ix: TrenchIndex, x: number, z: number, id: number, n: number, seed: number, out: Float64Array, o: number): number {
  const b = bayAt(ix, x, z);
  if (b.i < 0) return -1;
  const i = b.i;
  const s = ix.arc0[i] + b.t * ix.len[i];
  const { lo, hi } = rangeOf(ix, i, id);
  const S = TRENCH_POSE.stepM;
  const m = Math.min(n, TRENCH_POSE.maxMen);
  const row1 = Math.min(m, Math.max(1, Math.floor((hi - lo) / S + 1e-9) + 1));
  const row2 = m - row1;
  const c = clampCentre(s, lo, hi, (row1 - 1) * S);
  // Row two sits between the men of row one (staggered by half a step where they would line up).
  const shift2 = (row1 - row2) % 2 === 0 ? S / 2 : 0;
  // The front row stands at the fire step, against the enemy-side parapet (chest-deep from that side).
  const front = cutLateral(CUT_FLOOR.fireStepL, 1, CUT.lateral);
  const rear = cutLateral(CUT_FLOOR.rearL, 1, CUT.lateral);
  for (let k = 0; k < m; k++) {
    const second = k >= row1;
    const q = second ? k - row1 : k;
    const nRow = second ? row2 : row1;
    let a = c + (q - (nRow - 1) / 2) * S + (second ? shift2 : 0) + (hash01(seed, k, 1) - 0.5) * 2 * TRENCH_POSE.jitterAlongM;
    a = Math.max(lo, Math.min(hi, a));
    const lat = (second ? rear : front) + (hash01(seed, k, 2) - 0.5) * 2 * TRENCH_POSE.jitterLatM;
    chainPoint(ix, i, a, lat, out, o + k * 2);
  }
  return i;
}

/** Centre of a row `span` long kept inside [lo, hi] as near s as it fits (the interval's middle if it does not). */
function clampCentre(s: number, lo: number, hi: number, span: number): number {
  if (hi - lo <= span) return (lo + hi) / 2;
  return Math.max(lo + span / 2, Math.min(hi - span / 2, s));
}

/** Facing of finished bay `i` for `owner` (a captured bay faces the other way). */
export function bayFacingFor(ix: TrenchIndex, i: number, owner: number): number {
  const f = ix.bays[i];
  return f.owner === owner ? f.facing : f.facing + Math.PI;
}

function hash01(seed: number, k: number, salt: number): number {
  let h = (seed ^ Math.imul(k + 1, 374761393) ^ Math.imul(salt, 668265263)) >>> 0;
  h = Math.imul(h ^ (h >>> 13), 1274126177) >>> 0;
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}
