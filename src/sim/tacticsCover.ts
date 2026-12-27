import { findCover } from './behaviorUtil';
import { housedIn } from './shelter';
import { garrisonCover } from './structures';
import { DISPERSE, formationOf } from './formationTable';
import { Ground } from './terrain';
import { TACTICS } from './tacticsTable';
import { nearestTrenchSlot, slotOf } from './trenchSlots';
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

