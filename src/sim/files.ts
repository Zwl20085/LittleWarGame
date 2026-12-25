import { sameGroup } from './groups/contracts';
import { COLUMN, FORMATION, MARCH_FILES, formationKindOf } from './formationTable';
import type { NavGrid } from './nav';
import { Ground } from './terrain';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 march files (owner: "units are always very crowded").
 *
 * Diagnosis (.probe/5.1/movement/clusters_s7_before.log): groups on the march were the largest
 * source of crowding. Flow-field goals snap to a 128 m lattice, so a spearhead or an assault line
 * walking to its slots follows one shared field: everyone takes the same waypoints and the group
 * walks 2-3 abreast at the separation distance, then fans out only at the lattice point.
 *
 * Fix, applied once per route plan (not per tick):
 * - File: the unit's rank by id among its group mates round it (same owner and formation kind, same
 *   front or a goal close to its own) picks one of 1-3 files (MARCH_FILES); held while the goal stays
 *   put, so re-plans of the same order never switch files (no zig-zag).
 * - Offset: every route vertex is moved sideways by the file's offset (mitred at bends, a parallel
 *   route of the same length), kept on the centre line where the offset point or leg is not clear
 *   (defiles, houses, water), near a bridge and on a ford (one file there), and limited to one file
 *   per side on a road. Spacing along each file is the column rule's (column.ts).
 * - Arrival: from MARCH_FILES.arrivalM out the unit leaves the route straight for its own slot when
 *   that line is clear, instead of walking to the shared lattice point first.
 */

interface HeldFile { readonly offset: number; readonly gx: number; readonly gz: number }

const held = new WeakMap<Unit, HeldFile>();
/** Shares of the file offset tried at a vertex, in order. */
const OFFSET_TRIES = [1, 0.5] as const;
const scratch: Unit[] = [];

/** Group mates of `u` heading for `dest`: count and how many have a lower id. */
function groupRank(world: World, u: Unit, dest: V2): { n: number; rank: number } {
  const kind = formationKindOf(u);
  const near = world.spatial.queryOwners(u.pos.x, u.pos.z, MARCH_FILES.groupR, 1 << u.owner, scratch);
  const r2 = MARCH_FILES.goalR * MARCH_FILES.goalR;
  let n = 1;
  let rank = 0;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner || o.fixed || formationKindOf(o) !== kind) continue;
    const sameGoal = o.dest !== null && (o.dest.x - dest.x) ** 2 + (o.dest.z - dest.z) ** 2 < r2;
    if (!sameGoal && !sameGroup(o, u)) continue;
    n++;
    if (o.id < u.id) rank++;
  }
  return { n, rank };
}

/** Signed sideways offset (m, + = left of the route) of `u`'s file for the goal `dest`; held per goal. */
export function fileOffset(world: World, u: Unit, dest: V2): number {
  const h = held.get(u);
  if (h && Math.abs(h.gx - dest.x) < MARCH_FILES.goalR && Math.abs(h.gz - dest.z) < MARCH_FILES.goalR) return h.offset;
  const { n, rank } = groupRank(world, u, dest);
  const files = n >= MARCH_FILES.threeFiles ? 3 : n >= MARCH_FILES.twoFiles ? 2 : 1;
  const s = FORMATION[formationKindOf(u)].lateralM * MARCH_FILES.spacingShare;
  const k = rank % files;
  // 3 files: centre, left, right; 2 files: half an interval each side of the route.
  const offset = files === 3 ? [0, s, -s][k] : files === 2 ? (k === 0 ? s / 2 : -s / 2) : 0;
  held.set(u, { offset, gx: dest.x, gz: dest.z });
  return offset;
}

/** The side (+1 left of the route, -1 right) of `u`'s file on roads and decks: the centre file takes one by id parity. */
const sideOf = (u: Unit, off: number): number => (off > 0 || (off === 0 && u.id % 2 === 1) ? 1 : -1);
export const fileSide = (world: World, u: Unit, dest: V2): number => sideOf(u, fileOffset(world, u, dest));

/** Near a bridge (MARCH_FILES.bridgeM + half the deck) or on a ford: the two foot lanes. */
function narrowAt(world: World, p: V2): boolean {
  const t = world.terrain;
  if (t.groundAt(p.x, p.z) === Ground.Ford) return true;
  for (const b of t.bridges) {
    const r = MARCH_FILES.bridgeM + b.length / 2;
    if (Math.abs(p.x - b.x) < r && Math.abs(p.z - b.z) < r && (p.x - b.x) ** 2 + (p.z - b.z) ** 2 < r * r) return true;
  }
  return false;
}

/** Can a unit of `nav`'s class walk the straight leg a-b and stand at b (no house, own ground)? */
function legClear(world: World, nav: NavGrid, a: V2, b: V2): boolean {
  return nav.walkFn(b.x, b.z) && world.terrain.buildingH(b.x, b.z) === 0 && world.terrain.wallFree(a, b, nav.walkFn, MARCH_FILES.checkStepM);
}

/** Vertex `p` (incoming direction from `a`, outgoing toward `c`) moved sideways by `off` (mitred). */
function shifted(a: V2, p: V2, c: V2 | null, off: number): V2 {
  let ix = p.x - a.x;
  let iz = p.z - a.z;
  const il = Math.hypot(ix, iz) || 1;
  ix /= il;
  iz /= il;
  let ox = ix;
  let oz = iz;
  if (c) {
    const ol = Math.hypot(c.x - p.x, c.z - p.z) || 1;
    ox = (c.x - p.x) / ol;
    oz = (c.z - p.z) / ol;
  }
  let bx = ix + ox;
  let bz = iz + oz;
  const bl = Math.hypot(bx, bz);
  if (bl < 1e-6) { bx = ix; bz = iz; } else { bx /= bl; bz /= bl; }
  // Mitre: the offset along the bisector normal that keeps both legs `off` away (clamped at sharp bends).
  const cosHalf = Math.max(0.5, bx * ix + bz * iz);
  const m = off / cosHalf;
  return { x: p.x - bz * m, z: p.z + bx * m };
}

/** Vertex p needs a file offset even for the centre file: a road or a narrow point. */
const sidedAt = (world: World, p: V2): boolean => world.terrain.groundAt(p.x, p.z) === Ground.Road || narrowAt(world, p);

/**
 * The file's offset at vertex p: one file per side on a road; where narrow, the deck's two foot lanes.
 * 5.1 round 5: the centre file takes a side by id parity there (it walked the road's crown 8 m from both
 * side files, inside the march separation, and blocked both deck lanes).
 */
function offsetAt(world: World, u: Unit, p: V2, off: number): number {
  const side = sideOf(u, off);
  if (narrowAt(world, p)) return side * COLUMN.footLaneM;
  if (world.terrain.groundAt(p.x, p.z) === Ground.Road) return side * MARCH_FILES.roadSideM;
  return off;
}

/**
 * `u`'s route `pts` (from its position to `dest`; `partial` = a horizon stretch that does not reach
 * it yet) moved onto its march file, with the arrival leg straight to the slot. Foot units only; a
 * new array, or `pts` itself when nothing changes. Cost: one spatial query when a file is assigned,
 * one clearance test per vertex.
 */
export function fileRoute(world: World, u: Unit, nav: NavGrid, pts: readonly V2[], dest: V2, partial: boolean): V2[] {
  if (u.def.kind === 'vehicle' || pts.length === 0) return pts as V2[];
  const off = fileOffset(world, u, dest);
  // Last vertex kept before the arrival leg: the last one outside arrivalM (all of them on a horizon stretch).
  let keep = pts.length - 1;
  if (!partial) {
    keep = -1;
    for (let i = pts.length - 2; i >= 0; i--) if (dist(pts[i], dest) > MARCH_FILES.arrivalM) { keep = i; break; }
  }
  if (off === 0 && keep === pts.length - 1 && !pts.some((p) => sidedAt(world, p))) return pts as V2[];
  const out: V2[] = [];
  let prevIn: V2 = u.pos;
  let prevOut: V2 = u.pos;
  for (let i = 0; i <= keep; i++) {
    const p = pts[i];
    const o = offsetAt(world, u, p, off);
    let q = p;
    // The full offset, else half of it (the inside of a bend round an obstacle), else the centre line.
    for (let k = 0; o !== 0 && k < OFFSET_TRIES.length && q === p; k++) {
      const cand = shifted(prevIn, p, i + 1 < pts.length ? pts[i + 1] : null, o * OFFSET_TRIES[k]);
      if (legClear(world, nav, prevOut, cand)) q = cand;
    }
    out.push(q);
    prevIn = p;
    prevOut = q;
  }
  if (keep === pts.length - 1) return out;
  // Arrival: straight from the last kept vertex to the slot when clear, else the original tail.
  const end = pts[pts.length - 1];
  if (legClear(world, nav, prevOut, end)) out.push(end);
  else for (let i = keep + 1; i < pts.length; i++) out.push(pts[i]);
  return out;
}
