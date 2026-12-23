import { FIELDWORKS_TABLE, type TrenchProtection, type TrenchTier } from './fieldworksTable';
import { BELT_AB } from './beltTable';
import type { Fort, Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

export type { TrenchTier } from './fieldworksTable';

/**
 * 5.1 trench slots (contract: .probe/5.1/fieldworks/INTERFACE.md). Every trench bay is one slot:
 * the middle of the bay on the trench axis. A stopped foot squad within `inTrenchM` of a bay's axis
 * is in the trench, and only then does the trench protect it (FIELDWORKS_TABLE.protection): small
 * arms and shell splash reduced, direct hits by guns not. A trench taken by another side works for
 * it too, facing the other way, with `capturedShare` of the protection. Communication trenches
 * (axis along the facing) give no fire slot and splash cover only.
 */

export interface TrenchSlot {
  readonly pos: V2;
  readonly facing: number;
  readonly fortId: number;
  readonly tier: TrenchTier;
  readonly taken: boolean;
}

const T = FIELDWORKS_TABLE;

/** Trench pieces that shelter (dug at least to a scrape), recomputed once per tick (or when works are added). */
const pieceCache = new WeakMap<World, { tick: number; n: number; list: Fort[] }>();
export function trenchPieces(world: World): readonly Fort[] {
  let c = pieceCache.get(world);
  if (!c || c.tick !== world.tick || c.n !== world.forts.length) {
    c = { tick: world.tick, n: world.forts.length, list: world.forts.filter((f) => f.kind === 'trench' && f.hp > 0 && f.progress >= T.scrapeFrom && !!f.start && !!f.end) };
    pieceCache.set(world, c);
  }
  return c.list;
}

export function trenchTier(f: Fort): TrenchTier {
  if (f.progress < 1) return 'scrape';
  return (f.tier ?? 0) >= 1 ? 'system' : 'fire';
}

/** A communication trench: its axis runs toward the enemy rather than across. */
export function isCommTrench(f: Fort): boolean {
  if (!f.start || !f.end) return false;
  const l = Math.hypot(f.end.x - f.start.x, f.end.z - f.start.z) || 1;
  const c = ((f.end.x - f.start.x) * Math.cos(f.facing) + (f.end.z - f.start.z) * Math.sin(f.facing)) / l;
  return Math.abs(c) > T.commAxisCos;
}

const pieceLen = (f: Fort): number => Math.hypot(f.end!.x - f.start!.x, f.end!.z - f.start!.z);
const baysOf = (f: Fort): number => Math.max(1, Math.round(pieceLen(f) / T.bayM));

function slotPoint(f: Fort, i: number): V2 {
  const t = (i + 0.5) / baysOf(f);
  return { x: f.start!.x + (f.end!.x - f.start!.x) * t, z: f.start!.z + (f.end!.z - f.start!.z) * t };
}

/** Fire slot points of a trench piece (none for a communication trench). */
export function bayPoints(f: Fort): V2[] {
  if (!f.start || !f.end || isCommTrench(f)) return [];
  return Array.from({ length: baysOf(f) }, (_, i) => slotPoint(f, i));
}

const facingFor = (f: Fort, side: number): number => (f.owner === side ? f.facing : f.facing + Math.PI);

/** Distance from p to the piece's axis and the position along it (0..1). */
function axisDist(f: Fort, x: number, z: number): { d: number; t: number } {
  const vx = f.end!.x - f.start!.x;
  const vz = f.end!.z - f.start!.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((x - f.start!.x) * vx + (z - f.start!.z) * vz) / l2)) : 0;
  return { d: Math.hypot(x - (f.start!.x + vx * t), z - (f.start!.z + vz * t)), t };
}

const SC: Unit[] = [];
/** A stopped foot squad already stands in bay `i` of piece f. */
function bayTaken(world: World, f: Fort, i: number, except: number): boolean {
  const p = slotPoint(f, i);
  const half = pieceLen(f) / baysOf(f) / 2;
  for (const u of world.spatial.query(p.x, p.z, half + T.inTrenchM, SC)) {
    if (u.id === except || u.hp <= 0 || u.moving || u.def.kind === 'vehicle') continue;
    const a = axisDist(f, u.pos.x, u.pos.z);
    if (a.d <= T.inTrenchM && Math.min(baysOf(f) - 1, Math.floor(a.t * baysOf(f))) === i) return true;
  }
  return false;
}

function slotAt(world: World, f: Fort, i: number, side: number, except = -1): TrenchSlot {
  return { pos: slotPoint(f, i), facing: facingFor(f, side), fortId: f.id, tier: trenchTier(f), taken: bayTaken(world, f, i, except) };
}

/** Fire slots of every piece within r of p (bounding test), free or not. */
function slotsNear(world: World, x: number, z: number, r: number, side: number): TrenchSlot[] {
  const out: TrenchSlot[] = [];
  for (const f of trenchPieces(world)) {
    if (isCommTrench(f) || axisDist(f, x, z).d > r + T.bayM) continue;
    for (let i = 0; i < baysOf(f); i++) {
      const p = slotPoint(f, i);
      if (Math.hypot(p.x - x, p.z - z) <= r) out.push(slotAt(world, f, i, side));
    }
  }
  return out;
}

/** Nearest free slot within `radius` of (x, z) that faction `side` can fight from. */
export function nearestTrenchSlot(world: World, x: number, z: number, side: number, radius: number): TrenchSlot | null {
  let best: TrenchSlot | null = null;
  let bd = Infinity;
  for (const s of slotsNear(world, x, z, radius, side)) {
    if (s.taken) continue;
    const d = Math.hypot(s.pos.x - x, s.pos.z - z);
    if (d < bd - 1e-9 || (Math.abs(d - bd) <= 1e-9 && best !== null && s.fortId < best.fortId)) {
      bd = d;
      best = s;
    }
  }
  return best;
}

/** Slots within this of a defended line belong to it (m). */
const LINE_REACH_M = 40;

/**
 * Up to n free slots along the defended line a–b for `side`, at least `spacingM` apart along the
 * line (a bay's tolerance), filled from the line's centre outward; returned in order along a→b.
 * `includeTaken`: also bays a squad already stands in (a front re-deals its own squads every think).
 */
export function trenchSlotsForLine(world: World, side: number, a: V2, b: V2, n: number, spacingM: number = T.slotSpacingM, includeTaken = false): TrenchSlot[] {
  if (n <= 0) return [];
  const len = Math.hypot(b.x - a.x, b.z - a.z) || 1;
  const ux = (b.x - a.x) / len;
  const uz = (b.z - a.z) / len;
  const c = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
  const cands = slotsNear(world, c.x, c.z, len / 2 + LINE_REACH_M, side)
    .filter((s) => includeTaken || !s.taken)
    .map((s) => ({ s, t: (s.pos.x - a.x) * ux + (s.pos.z - a.z) * uz, off: Math.abs(-(s.pos.x - a.x) * uz + (s.pos.z - a.z) * ux) }))
    .filter((x) => x.off <= LINE_REACH_M && x.t >= -LINE_REACH_M && x.t <= len + LINE_REACH_M)
    .sort((p, q) => Math.abs(p.t - len / 2) - Math.abs(q.t - len / 2) || p.s.fortId - q.s.fortId || p.t - q.t);
  const tol = T.bayM * 0.25;
  const picked: { s: TrenchSlot; t: number }[] = [];
  for (const x of cands) {
    if (picked.length >= n) break;
    if (picked.every((p) => Math.abs(p.t - x.t) >= spacingM - tol)) picked.push(x);
  }
  return picked.sort((p, q) => p.t - q.t).map((p) => p.s);
}

// ---------------------------------------------------------------- occupancy and protection

/**
 * 5.2 fix: movement.updateGarrison gives the first squad in a bay `fortId` = the bay, and 5.1 took any `fortId` for
 * "inside a building": the squad manning a trench got NO trench protection (small arms, splash, suppression), only the
 * squad crowded in beside it did. On: a trench's own fortId counts as standing in the trench.
 */
export const TRENCH_BAY_AB = { on: true };

interface InTrench {
  readonly fort: Fort;
  /** The unit's fortId when this was read (null, or a trench: TRENCH_BAY_AB). */
  readonly fortId: number | null;
  readonly bay: number;
  readonly captured: boolean;
}

/** Unit -> the trench bay it stands in (refreshed on the works-cover cadence). */
const occupancy = new WeakMap<Unit, InTrench>();

/** Re-read which trench bay (if any) shelters `u` (works.updateWorksCover cadence). */
export function refreshTrenchSlot(world: World, u: Unit): void {
  occupancy.delete(u);
  if (u.def.kind === 'vehicle' || u.moving) return;
  if (u.fortId !== null && !(TRENCH_BAY_AB.on && world.fortById(u.fortId)?.kind === 'trench')) return;
  for (const f of trenchPieces(world)) {
    if (Math.abs(f.pos.x - u.pos.x) > 40 || Math.abs(f.pos.z - u.pos.z) > 40) continue;
    const a = axisDist(f, u.pos.x, u.pos.z);
    if (a.d > T.inTrenchM) continue;
    occupancy.set(u, { fort: f, fortId: u.fortId, bay: Math.min(baysOf(f) - 1, Math.floor(a.t * baysOf(f))), captured: f.owner !== u.owner });
    return;
  }
}

/** The slot `u` stands in (protection applies), or null. */
export function slotOf(world: World, u: Unit): TrenchSlot | null {
  const o = occupancy.get(u);
  if (!o || o.fort.hp <= 0 || u.moving) return null;
  return slotAt(world, o.fort, o.bay, u.owner, u.id);
}

/** Protection of a bay by its state and (5.2) level. */
function bayProtection(f: Fort): TrenchProtection {
  const deep = BELT_AB.on && f.progress >= 1 ? T.levelProtection[Math.min((f.tier ?? 0) - 2, T.levelProtection.length - 1)] : undefined;
  return deep ?? T.protection[trenchTier(f)];
}

function scaled(p: TrenchProtection, share: number): TrenchProtection {
  const k = (m: number): number => 1 - (1 - m) * share;
  return { smallArms: k(p.smallArms), splash: k(p.splash), directHit: k(p.directHit), suppression: k(p.suppression) };
}

/** Suppression multiplier for `u` (1 unless it stands in a trench slot); damage.addSuppression. */
export const trenchSuppressionMul = (u: Unit): number => trenchProtection(u)?.suppression ?? 1;

/** Protection of `u` in its trench (null: not in one). Communication trenches: splash only. */
export function trenchProtection(u: Unit): TrenchProtection | null {
  const o = occupancy.get(u);
  if (!o || o.fort.hp <= 0 || u.moving || (u.fortId !== null && u.fortId !== o.fortId)) return null;
  const p = bayProtection(o.fort);
  const base = isCommTrench(o.fort) ? { ...p, smallArms: 1 } : p;
  return o.captured ? scaled(base, T.capturedShare) : base;
}
