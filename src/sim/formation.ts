import { DISPERSE, formationOf, type FormationRow } from './formationTable';
import { STRUCT, isStructure } from './structures';
import type { Faction, Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import { onTrenchCell } from './navWorks';
import { Ground } from './terrain';
import type { World } from './world';
import { MOVE_CONTRACT_AB } from './goalTable';
import { standSlot } from './standPoint';

/**
 * 5.1 formation dispersal (owner: "units are always very crowded").
 *
 * Causes found: front slots were laid at OPS.minSpacing × 0.62 = 16 m at army scale > 20 (fronts.ts
 * planFront, "tighter in 4.0"), the massed block (frontslots.ts massSlot) at 16 m with rows 21 m
 * apart and up to 32 abreast, the armour block at 22 m (armour.ts ARMOUR.spacing), and the slot
 * snapping to the nearest passable 8 m cell (nearestPassable) could put two slots on one cell centre.
 * Separation (movement.ts) only keeps 7 m: every slot closer than the formation spacing became a pile.
 *
 * Fix: one pass over the finished slot map of a front, per-kind spacing from FORMATION. Each unit (in
 * the caller's order: the front's depth rank, then id) keeps its slot if no placed slot is within the
 * larger of the two units' minGapM; else it tries lateralM steps to each side along the line, then
 * the same one echelon (echelonDepthM) further back, and so on; the last echelon is the reserve.
 * Manning posts (building rooms, trench bays) are kept as they are. Deterministic, O(n × tries),
 * pure: returns a new map.
 */
export interface DisperseEnv {
  /** Can `u` stand at `p` (its own ground, no house, reachable from its original slot `from`)? */
  free(p: V2, u: Unit, from: V2): boolean;
  /** Is `p` a manning post of a work for `u` (kept as is)? */
  isPost(p: V2, u: Unit): boolean;
  /** May `u` keep its original slot `p` (default yes)? 5.1: a vehicle never parks on a trench band. */
  keep?(p: V2, u: Unit): boolean;
  /**
   * The unit's slot from the previous pass: kept (when the new slot itself is taken) while it is clear
   * and within the lateral search reach, so a death elsewhere in the line does not re-seat everyone.
   */
  prev?(u: Unit): V2 | undefined;
  /** Gap factor at p (default 1): DISPERSE.townGapShare in a town. */
  gapMul?(p: V2): number;
  /** 5.1 crowding round 4: spots already held by other fronts' slots of the faction (kept clear like manning posts). */
  occupied?: readonly { x: number; z: number; gap: number }[];
}

interface Placed { readonly x: number; readonly z: number; readonly gap: number }

/** Spatial hash of placed slots (cell = the largest gap, so a conflict is in the 3×3 cells round). */
class PlacedGrid {
  private readonly cells = new Map<number, Placed[]>();
  constructor(private readonly size: number) {}
  private key(x: number, z: number): number {
    return Math.floor(x / this.size) * 65536 + Math.floor(z / this.size);
  }
  add(p: Placed): void {
    const k = this.key(p.x, p.z);
    const arr = this.cells.get(k);
    if (arr) arr.push(p);
    else this.cells.set(k, [p]);
  }
  clear(x: number, z: number, gap: number): boolean {
    const ci = Math.floor(x / this.size);
    const cj = Math.floor(z / this.size);
    for (let di = -1; di <= 1; di++) {
      for (let dj = -1; dj <= 1; dj++) {
        const arr = this.cells.get((ci + di) * 65536 + cj + dj);
        if (!arr) continue;
        for (const q of arr) {
          const need = Math.max(gap, q.gap);
          if ((q.x - x) ** 2 + (q.z - z) ** 2 < need * need - 1e-9) return false;
        }
      }
    }
    return true;
  }
}

/**
 * Candidate offsets (lateral, back) in search order: the slot itself, then half-gap steps to each
 * side out to DISPERSE.lateralTries × lateralM, then the same one echelon further back, and so on.
 * Half-gap steps find the nearest free spot in an irregular line (terrain-snapped slots, a block
 * that only needs to open up a little) instead of jumping a whole interval or an echelon.
 */
function* candidates(row: FormationRow): Generator<{ lat: number; back: number }> {
  const step = row.minGapM / 2;
  const steps = Math.ceil((DISPERSE.lateralTries * row.lateralM) / step);
  for (let e = 0; e < DISPERSE.echelons + RESERVE_EXTRA_ECHELONS; e++) {
    const back = e * row.echelonDepthM;
    yield { lat: 0, back };
    for (let t = 1; t <= steps; t++) {
      yield { lat: t * step, back };
      yield { lat: -t * step, back };
    }
  }
}

/** Echelons the reserve may extend beyond DISPERSE.echelons before a unit keeps a crowded slot. */
const RESERVE_EXTRA_ECHELONS = 1;

/**
 * Slots of `units` (keys = unit ids) spread to the FORMATION spacing on a line facing `facing` (rad):
 * the line runs across `facing`, echelons stand behind it. Units without a slot are skipped.
 */
export function disperseSlots(env: DisperseEnv, units: readonly Unit[], slots: Readonly<Record<number, V2>>, facing: number): Record<number, V2> {
  const out: Record<number, V2> = { ...slots };
  const fx = Math.cos(facing);
  const fz = Math.sin(facing);
  let maxGap = 1;
  for (const u of units) maxGap = Math.max(maxGap, formationOf(u).minGapM);
  const grid = new PlacedGrid(maxGap);
  for (const q of env.occupied ?? []) grid.add({ x: q.x, z: q.z, gap: Math.min(q.gap, maxGap) });
  const loose: Unit[] = [];
  // Manning posts first: they stay, and the rest keep their distance from them.
  for (const u of units) {
    const p = slots[u.id];
    if (!p) continue;
    if (env.isPost(p, u)) grid.add({ x: p.x, z: p.z, gap: formationOf(u).minGapM * (env.gapMul?.(p) ?? 1) });
    else loose.push(u);
  }
  for (const u of loose) {
    const p = slots[u.id];
    const row0 = formationOf(u);
    const g = env.gapMul?.(p) ?? 1;
    const row = g === 1 ? row0 : { ...row0, minGapM: row0.minGapM * g, lateralM: row0.lateralM * g, echelonDepthM: row0.echelonDepthM * g };
    // The gap is the one of the ground each spot stands on (5.1 fix: it was taken at the original slot,
    // so a slot in a town moved out onto open ground kept the town floor, 11 m instead of 22).
    const gapAt = (q: V2): number => (q === p ? row.minGapM : row0.minGapM * (env.gapMul?.(q) ?? 1));
    let placed: V2 | null = null;
    // The slot itself when clear; else last pass's spot when still clear and within the search reach.
    const old = env.prev?.(u);
    if (grid.clear(p.x, p.z, row.minGapM) && (env.keep?.(p, u) ?? true)) placed = p;
    else if (old && dist(old, p) <= DISPERSE.lateralTries * row.lateralM && grid.clear(old.x, old.z, gapAt(old)) && env.free(old, u, p)) placed = old;
    for (const c of placed ? [] : candidates(row)) {
      const q = c.lat === 0 && c.back === 0 ? p : { x: p.x - fx * c.back - fz * c.lat, z: p.z - fz * c.back + fx * c.lat };
      if (grid.clear(q.x, q.z, gapAt(q)) && (q === p ? env.keep?.(q, u) ?? true : env.free(q, u, p))) {
        placed = q;
        break;
      }
    }
    // Nowhere free within the reserve: keep the original slot (crowded, but on ground the caller chose).
    const at = placed ?? p;
    out[u.id] = at;
    grid.add({ x: at.x, z: at.z, gap: gapAt(at) });
  }
  return out;
}

/** Finished own works near the slots (one pass over the forts; bounding box of the slots + margin). */
function worksNear(world: World, owner: number, slots: Readonly<Record<number, V2>>): Fort[] {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const k in slots) {
    const p = slots[k];
    if (p.x < x0) x0 = p.x;
    if (p.x > x1) x1 = p.x;
    if (p.z < z0) z0 = p.z;
    if (p.z > z1) z1 = p.z;
  }
  const m = WORKS_MARGIN_M;
  // Perf: one scratch array (the result is only read during the caller's disperse pass, never kept).
  worksScratch.length = 0;
  for (const w of world.forts) {
    if (w.owner === owner && w.hp > 0 && w.progress >= 1 && w.pos.x > x0 - m && w.pos.x < x1 + m && w.pos.z > z0 - m && w.pos.z < z1 + m) worksScratch.push(w);
  }
  return worksScratch;
}
const worksScratch: Fort[] = [];

/** Works farther than this outside the slots' bounding box cannot hold a post among them (m). */
const WORKS_MARGIN_M = 80;
/** A building's manning points lie within this of its centre (m). */
const STRUCTURE_POST_M = 14;

/** Distance from p to segment a-b. */
function segDist(p: V2, a: V2, b: V2): number {
  const dx = b.x - a.x;
  const dz = b.z - a.z;
  const l2 = dx * dx + dz * dz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0;
  return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t);
}

/**
 * Is p a manning post for u: inside a house, at an own building's manning points, or in a trench bay?
 * Vehicles man no works: a tank slot beside a pillbox is an ordinary slot.
 */
function postTest(world: World, works: readonly Fort[]): (p: V2, u: Unit) => boolean {
  const ter = world.terrain;
  const postM = DISPERSE.postM;
  return (p: V2, u: Unit): boolean => {
    if (u.def.kind === 'vehicle') return false;
    if (ter.buildingH(p.x, p.z) > 0) return true;
    for (const w of works) {
      if (isStructure(w.kind)) {
        if (dist(p, w.pos) <= STRUCTURE_POST_M) return true;
      } else if (w.kind === 'trench' && w.start && w.end) {
        if (segDist(p, w.start, w.end) <= STRUCT.trenchSlotBackM + postM) return true;
      } else if (dist(p, w.pos) <= postM) return true;
    }
    return false;
  };
}

/**
 * fronts.ts planFront: the finished slot map of a front spread to the FORMATION spacing (one call
 * after its own layout). `liners` in the front's order (depth rank, then id); `facing` = s.facing.
 */
export function disperseFront(world: World, f: Faction, liners: readonly Unit[], slots: Readonly<Record<number, V2>>, facing: number): Record<number, V2> {
  const last = lastSlotsOf(world);
  const isPost = postTest(world, worksNear(world, f.id, slots));
  const own = ownGround(world, liners, slots, isPost);
  const env: DisperseEnv = { free: standFree(world), isPost, keep: keepFree(world), prev: (u) => last.get(u.id), gapMul: townGap(world), occupied: otherFrontSlots(world, f, liners, own) };
  const out = disperseSlots(env, liners, own, facing);
  for (const u of liners) if (out[u.id]) last.set(u.id, out[u.id]);
  if (last.size > LAST_SLOTS_PRUNE * Math.max(1, world.aliveUnits.length)) pruneLast(world, last);
  return out;
}

/**
 * 5.2 every class's slot on ground its unit can reach (standPoint.standSlot); 5.1 did so for the vehicles of a front only
 * (reachSlots.ts), and squads and guns were sent to the far bank or a shelf and stood at the nearest rim.
 */
function ownGround(world: World, liners: readonly Unit[], slots: Readonly<Record<number, V2>>, isPost: DisperseEnv['isPost']): Readonly<Record<number, V2>> {
  if (!MOVE_CONTRACT_AB.slots) return slots;
  const moved = liners.flatMap((u): [number, V2][] => {
    const p = slots[u.id];
    const q = p && standSlot(world, u, p, () => isPost(p, u));
    return q && q !== p ? [[u.id, q]] : [];
  });
  return moved.length > 0 ? { ...slots, ...Object.fromEntries(moved) } : slots;
}

/**
 * 5.1 crowding round 4: the current slots of the faction's other fronts near these slots (bounding box
 * + OTHER_FRONTS_PAD_M), with each holder's gap on its ground. Fronts sharing a target were dispersed
 * each on its own, so their slots coincided (seed 7, 1209 s: 175 of 264 within 5 m of another front's).
 */
function otherFrontSlots(world: World, f: Faction, liners: readonly Unit[], slots: Readonly<Record<number, V2>>): { x: number; z: number; gap: number }[] {
  let x0 = Infinity, x1 = -Infinity, z0 = Infinity, z1 = -Infinity;
  for (const k in slots) {
    const p = slots[k];
    x0 = Math.min(x0, p.x); x1 = Math.max(x1, p.x); z0 = Math.min(z0, p.z); z1 = Math.max(z1, p.z);
  }
  if (x0 > x1) return [];
  const pad = OTHER_FRONTS_PAD_M;
  // Perf: scratch set / array / pooled entries (read only during this disperse pass, never kept).
  const mine = mineScratch;
  mine.clear();
  for (const u of liners) mine.add(u.id);
  const out = occupiedScratch;
  out.length = 0;
  for (const o of f.fronts) {
    for (const k in o.slots) {
      const id = Number(k);
      const p = o.slots[id];
      if (mine.has(id) || p.x < x0 - pad || p.x > x1 + pad || p.z < z0 - pad || p.z > z1 + pad) continue;
      const u = world.units.get(id);
      if (!u || u.hp <= 0 || u.owner !== f.id) continue;
      const e = occupiedPool[out.length] ?? (occupiedPool[out.length] = { x: 0, z: 0, gap: 0 });
      e.x = p.x;
      e.z = p.z;
      e.gap = formationOf(u).minGapM * (world.terrain.groundAt(p.x, p.z) === Ground.Town ? DISPERSE.townGapShare : 1);
      out.push(e);
    }
  }
  return out;
}
const mineScratch = new Set<number>();
const occupiedScratch: { x: number; z: number; gap: number }[] = [];
const occupiedPool: { x: number; z: number; gap: number }[] = [];

/** Other fronts' slots farther than this outside this front's slot box cannot touch it (m). */
const OTHER_FRONTS_PAD_M = 60;

/** Each unit's last dispersed front slot (slot stickiness between front thinks), per world. */
const lastSlots = new WeakMap<World, Map<number, V2>>();
/** Entries per living unit beyond which the dead are dropped. */
const LAST_SLOTS_PRUNE = 2;

function lastSlotsOf(world: World): Map<number, V2> {
  let m = lastSlots.get(world);
  if (!m) {
    m = new Map();
    lastSlots.set(world, m);
  }
  return m;
}

function pruneLast(world: World, last: Map<number, V2>): void {
  for (const id of [...last.keys()]) if (!world.units.has(id)) last.delete(id);
}

/** Open ground of the unit's own class, no house, same connected ground as `from`; vehicles off trench bands. */
function standFree(world: World): DisperseEnv['free'] {
  const keep = keepFree(world);
  return (p, u, from) => {
    const nav = world.navFor(u);
    return nav.passableXZ(p.x, p.z) && world.terrain.buildingH(p.x, p.z) === 0 && nav.regionAt(p) === nav.regionAt(from) && keep(p, u);
  };
}

/** Town ground: the gaps shrink to DISPERSE.townGapShare (the floor for units fighting in a town). */
function townGap(world: World): NonNullable<DisperseEnv['gapMul']> {
  return (p) => (world.terrain.groundAt(p.x, p.z) === Ground.Town ? DISPERSE.townGapShare : 1);
}

/** A vehicle does not stand on a finished trench's band (navWorks.ts). */
function keepFree(world: World): NonNullable<DisperseEnv['keep']> {
  return (p, u) => u.def.kind !== 'vehicle' || !onTrenchCell(world.terrain, p);
}

/** What spreadPoint needs of a unit (a unit not yet spawned can pass id -1). */
export type SpreadWho = Pick<Unit, 'id' | 'owner' | 'def'>;

/** Where a friendly unit will stand: its destination while it walks a route, else where it is. */
const standPoint = (o: Unit): V2 => (o.dest && o.path.length > 0 && o.pathIdx < o.path.length ? o.dest : o.pos);

/** Neighbour scan reach of spreadPoint beyond the farthest candidate offset (m): the largest gap. */
const SPREAD_SCAN_PAD_M = 30;
const spreadScratch: Unit[] = [];

/**
 * One unit's post `p` spread from the friendly units standing (or heading) near it, with the same
 * search and table as disperseSlots (`facing` = the way the post faces; echelons behind it). For
 * callers that choose posts one unit at a time (home guard posts, production roll-out). A manning
 * post (house, work) is returned as is. Deterministic; cost: one spatial query of the search reach.
 */
export function spreadPoint(world: World, u: SpreadWho, p: V2, facing: number): V2 {
  const env: DisperseEnv = { free: standFree(world), isPost: postTest(world, worksNear(world, u.owner, { 0: p })), keep: keepFree(world), gapMul: townGap(world) };
  if (env.isPost(p, u as Unit)) return p;
  const row = formationOf(u as Unit);
  const reach = DISPERSE.lateralTries * row.lateralM + (DISPERSE.echelons + RESERVE_EXTRA_ECHELONS) * row.echelonDepthM + SPREAD_SCAN_PAD_M;
  const near = world.spatial.queryOwners(p.x, p.z, reach, 1 << u.owner, spreadScratch);
  const others: Unit[] = [];
  const slots: Record<number, V2> = {};
  for (const o of near) {
    if (o.id === u.id || o.hp <= 0 || o.owner !== u.owner) continue;
    others.push(o);
    slots[o.id] = standPoint(o);
  }
  if (others.length === 0 && (env.keep?.(p, u as Unit) ?? true)) return p;
  // The others are fixed obstacles (posts first, kept as they are); then this unit is placed.
  const mine = { x: p.x, z: p.z };
  const pinned: DisperseEnv = { free: env.free, isPost: (q) => q !== mine, keep: env.keep, gapMul: env.gapMul };
  const me = u as Unit;
  return disperseSlots(pinned, [...others, me], { ...slots, [me.id]: mine }, facing)[me.id];
}
