import { findCover } from './behaviorUtil';
import { moveTo, stop } from './movement';
import { housedIn } from './shelter';
import { garrisonCover } from './structures';
import { DISPERSE, formationOf } from './formationTable';
import { Ground } from './terrain';
import { fireStance, type Stance } from './fireHalt';
import { TACTICS } from './tacticsTable';
import { nearestTrenchSlot, slotOf } from './trenchSlots';
import type { Sense } from './tacticsSense';
import type { Unit } from './types';
import { angleDiff, dist, headingTo, type V2 } from './vec';
import { WORKS } from './works';
import type { World } from './world';

/**
 * 5.1 item 1, use of ground: a foot squad in contact does not stand in the open. It takes the
 * nearest cover or concealment within reach (a finished friendly trench facing the threat, a
 * building's lee wall, a forest or town edge, a reverse slope: terrainai.coverSpot), stops there
 * and fires from it. Advancing under fire it bounds from cover to cover; with no cover ahead it
 * waits until the fire lifts, then moves. Cover is not immunity (5.1 roster cut the cover numbers):
 * tacticsFallback still pulls a squad out of cover when it is losing.
 */

interface CoverMemo { at: V2 | null; x: number; z: number; t: number }
const memos = new WeakMap<Unit, CoverMemo>();

/** No cover at all where it stands: open ground, no works, no strongpoint, not inside a building. */
export function inOpen(world: World, u: Unit): boolean {
  return u.cover === 0 && u.worksFacing === null && u.fortId === null && garrisonCover(u) === null && housedIn(world, u) < 0 && slotOf(world, u) === null;
}

/** Nearest free trench bay (FIELDWORKS trenchSlots, own or captured) within r of `around`, facing `threat`. */
export function trenchSpot(world: World, u: Unit, around: V2, r: number, threat: V2): V2 | null {
  const slot = nearestTrenchSlot(world, around.x, around.z, u.owner, r);
  if (!slot || Math.abs(angleDiff(slot.facing, headingTo(slot.pos, threat))) > WORKS.frontArc) return null;
  return slot.pos;
}

/** Best cover within r of `around` against `threat`: a trench (worth trenchBonusM) or terrain / building cover. */
export function coverNear(world: World, u: Unit, around: V2, r: number, threat: V2): V2 | null {
  const trench = trenchSpot(world, u, around, Math.max(r, TACTICS.trenchReachM), threat);
  const other = findCover(world, u, around, r, threat);
  if (!trench) return other;
  if (!other) return trench;
  return dist(trench, around) - TACTICS.trenchBonusM <= dist(other, around) ? trench : other;
}

/** Cached cover choice for `u` around `around` (re-searched every coverRecheckS or after coverMovedM). */
export function cachedCover(world: World, u: Unit, around: V2, r: number, threat: V2): V2 | null {
  let m = memos.get(u);
  if (!m) memos.set(u, (m = { at: null, x: 1e9, z: 1e9, t: -1e9 }));
  const fresh = world.time - m.t < TACTICS.coverRecheckS && Math.hypot(m.x - around.x, m.z - around.z) < TACTICS.coverMovedM;
  if (fresh) return m.at;
  const at = coverNear(world, u, around, r, threat);
  m.at = at && !spotTaken(world, u, at) ? at : null;
  if (m.at) claimSpot(world, u, m.at);
  m.x = around.x;
  m.z = around.z;
  m.t = world.time;
  return m.at;
}

/** Cover reach around a line slot: TACTICS.coverSlotLeashM capped at half the unit's formation gap. */
export const slotLeash = (u: Unit): number => Math.min(TACTICS.coverSlotLeashM, formationOf(u).minGapM / 2);

/** Cover spacing at p: the unit's formation min gap, DISPERSE.townGapShare of it on town ground. */
export function coverGap(world: World, u: Unit, p: V2): number {
  const g = formationOf(u).minGapM;
  return world.terrain.groundAt(p.x, p.z) === Ground.Town ? g * DISPERSE.townGapShare : g;
}

interface Claim { readonly id: number; owner: number; x: number; z: number; t: number; cell: number }
/** Claims by unit, and by CELL_M squares of the map (spotTaken asks tens of times in one search for a place). */
interface Claims { readonly of: Map<number, Claim>; readonly at: Map<number, Set<Claim>> }
const claims = new WeakMap<World, Claims>();
const CELL_M = 32;
const COLS = 4096;
const cellOf = (x: number, z: number): number => Math.floor(x / CELL_M) + Math.floor(z / CELL_M) * COLS;

function file(m: Claims, c: Claim): void {
  c.cell = cellOf(c.x, c.z);
  const set = m.at.get(c.cell);
  if (set) set.add(c);
  else m.at.set(c.cell, new Set([c]));
}
function unfile(m: Claims, c: Claim): void {
  const set = m.at.get(c.cell);
  set?.delete(c);
  if (set?.size === 0) m.at.delete(c.cell);
}

/** Record that `u` chose the cover spot p (friends choosing later keep their distance from it). */
export function claimSpot(world: World, u: Unit, p: V2): void {
  let m = claims.get(world);
  if (!m) claims.set(world, (m = { of: new Map(), at: new Map() }));
  if (m.of.size > 2048) for (const [id, c] of m.of) if (world.time - c.t > TACTICS.claimS) { unfile(m, c); m.of.delete(id); }
  let c = m.of.get(u.id);
  if (c) {
    unfile(m, c);
    c.x = p.x;
    c.z = p.z;
    c.t = world.time;
  } else m.of.set(u.id, (c = { id: u.id, owner: u.owner, x: p.x, z: p.z, t: world.time, cell: 0 }));
  file(m, c);
}

/**
 * A cover spot is taken when a friendly unit stands within the cover gap of it, or another friend
 * chose a spot within that gap in the last TACTICS.claimS (two squads, one wall).
 */
export function spotTaken(world: World, u: Unit, p: V2): boolean {
  const r = coverGap(world, u, p);
  if (world.spatial.findOwner(p.x, p.z, r, 1 << u.owner, (o) => o.id !== u.id && o.hp > 0) !== null) return true;
  const m = claims.get(world);
  if (!m) return false;
  const x1 = Math.floor((p.x + r) / CELL_M);
  const z1 = Math.floor((p.z + r) / CELL_M);
  for (let z = Math.floor((p.z - r) / CELL_M); z <= z1; z++) for (let x = Math.floor((p.x - r) / CELL_M); x <= x1; x++) {
    const set = m.at.get(x + z * COLS);
    if (!set) continue;
    for (const c of set) {
      if (c.id === u.id || c.owner !== u.owner || world.time - c.t > TACTICS.claimS) continue;
      if ((c.x - p.x) ** 2 + (c.z - p.z) ** 2 < r * r) return true;
    }
  }
  return false;
}

/** Next bound toward `slot`: a cover spot at most boundM away that gains boundGainM. */
export function boundSpot(world: World, u: Unit, slot: V2, threat: V2): V2 | null {
  const d = dist(u.pos, slot);
  if (d < TACTICS.boundGainM) return null;
  const k = Math.min(1, (TACTICS.boundM * 0.6) / d);
  const ahead = { x: u.pos.x + (slot.x - u.pos.x) * k, z: u.pos.z + (slot.z - u.pos.z) * k };
  const c = findCover(world, u, ahead, TACTICS.boundM * 0.5, threat);
  if (!c || dist(c, u.pos) > TACTICS.boundM || dist(c, slot) > d - TACTICS.boundGainM) return null;
  return c;
}

/** Per-think context (callers reuse one scratch object). */
export interface GroundCtx {
  sense: Sense;
  /** Where the fire comes from (threat centre, else the front's target). */
  threat: V2;
  /** The unit's line slot (null = none). */
  slot: V2 | null;
  /** Front posture is 'assault' (an assault with no bound ahead dashes on rather than waits). */
  assault: boolean;
}

/**
 * Behaviour hook (behavior.thinkAssault, foot squads): returns true when the use of ground
 * controlled the unit this think (moving to cover, holding in cover, bounding).
 */
export function useGround(world: World, u: Unit, c: GroundCtx): boolean {
  if (u.def.kind === 'vehicle' || !c.sense.contact) return false;
  // 5.1 engagement round (fireHalt.ts): its turn to go forward, from cover to cover when there is any ahead.
  const stance = fireStance(world, u);
  if (stance === 'bound') return boundOn(world, u, c);
  const leash = c.slot !== null && dist(u.pos, c.slot) < TACTICS.coverSlotLeashM + 25;
  const around = leash ? c.slot! : u.pos;
  // On its slot: stay within half the formation gap (MOVEMENT's spacing must not be undone).
  const r = leash ? slotLeash(u) : TACTICS.coverReachM;
  if (inOpen(world, u)) {
    const spot = cachedCover(world, u, around, r, c.threat);
    if (!spot || dist(spot, u.pos) <= TACTICS.coverHereM || !worthRun(world, u, spot, stance, c.sense.underFire)) return false;
    moveTo(world, u, spot);
    u.status = 'status.toCover';
    return true;
  }
  if (stance === 'fire') return fireHere(u);
  // In cover. Not shot at and far from the slot or assaulting: carry on (the advance takes it on).
  const far = c.slot !== null && dist(u.pos, c.slot) > TACTICS.coverSlotLeashM + 25;
  if (!c.sense.underFire) return far || c.assault ? false : holdHere(u);
  if (far || (c.assault && c.slot !== null && dist(u.pos, c.slot) > TACTICS.boundGainM)) {
    const next = c.slot ? boundSpot(world, u, c.slot, c.threat) : null;
    if (next) {
      moveTo(world, u, next);
      u.status = 'status.bounding';
      return true;
    }
    // No cover ahead: an assault goes on regardless (the old dash); otherwise wait for the fire to lift.
    if (c.assault) return false;
  }
  return holdHere(u);
}

/** In cover with a target: shoot from here; the route on is kept (fireHalt.ts holds the squad). */
function fireHere(u: Unit): boolean {
  u.status = 'status.engagingFromCover';
  return true;
}

/** One bound: on to the cover spot already chosen, else to the next one toward the slot, else straight on (false). */
function boundOn(world: World, u: Unit, c: GroundCtx): boolean {
  if (u.status === 'status.bounding' && u.path.length > 0) return true;
  const next = c.slot ? boundSpot(world, u, c.slot, c.threat) : null;
  if (!next || dist(next, u.pos) <= TACTICS.coverHereM) return false;
  moveTo(world, u, next);
  u.status = 'status.bounding';
  return true;
}

/**
 * A squad that can shoot from where it stands leaves its place only for cover from which it still reaches its
 * target, at most coverFireReachM away unless it is shot at (it does not fire while it runs).
 */
function worthRun(world: World, u: Unit, spot: V2, stance: Stance, shotAt: boolean): boolean {
  const t = stance === 'fire' ? world.unitAlive(u.targetId) : null;
  if (!t || !u.primary) return true;
  return dist(spot, t.pos) <= u.primary.range * TACTICS.coverKeepRangeK && (shotAt || dist(spot, u.pos) <= TACTICS.coverFireReachM);
}

/** A squad on an errand, shot at in the open with a target in hand (roleFire.ts): to cover close by that keeps the target in range. */
export function fireCover(world: World, u: Unit): boolean {
  const t = world.unitAlive(u.targetId);
  if (!t || !inOpen(world, u)) return false;
  const spot = cachedCover(world, u, u.pos, TACTICS.coverReachM, t.pos);
  if (!spot || dist(spot, u.pos) <= TACTICS.coverHereM || !worthRun(world, u, spot, 'fire', true)) return false;
  moveTo(world, u, spot);
  u.status = 'status.toCover';
  return true;
}

function holdHere(u: Unit): boolean {
  stop(u);
  u.status = 'status.engagingFromCover';
  return true;
}
