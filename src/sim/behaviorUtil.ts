import { rearOf } from './supplyState';
import { lerpV } from './fronts';
import { goalState } from './goalState';
import { MOVE_CONTRACT_AB } from './goalTable';
import { standPoint } from './standPoint';
import { moveTo, stop } from './movement';
import { dig, openWork } from './works';
import { coverSpot, threatCentre } from './terrainai';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Helpers shared by the unit executor (behavior.ts), the op-role thinkers (behaviorOps.ts) and
 * the 5.1 tactics modules. Split out of behavior.ts unchanged.
 */

/** Deterministic per-unit spread offset so a squad group doesn't stack on one point. */
export function spread(u: Unit, radius: number): V2 {
  const a = ((u.vseed % 360) * Math.PI) / 180;
  const r = radius * (0.35 + ((u.vseed >>> 9) % 100) / 154);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
}

/** Point `back` metres from `front` toward home along the front axis. */
export function behind(world: World, u: Unit, front: V2, back: V2, metres: number): V2 {
  const d = dist(front, back);
  if (d < 1) return front;
  const t = Math.min(1, metres / d);
  const p = lerpV(front, back, t);
  return placeFor(world, u, p, 40);
}

/** Where `u` can stand for a goal at `p` (5.2 standPoint: ground of its own); 5.1: the nearest passable cell within snapM. */
export function placeFor(world: World, u: Unit, p: V2, snapM: number): V2 {
  return MOVE_CONTRACT_AB.stand ? standPoint(world, u, p).point : world.navFor(u).nearestPassable(p, snapM) ?? p;
}

/** The order to go to `p` cannot be carried out: no ground there, no route, or stuck on the way (a wait at a gate or in a column is not lost). */
export function goalLost(u: Unit, p: V2, nearM = 25): boolean {
  const g = goalState(u);
  if (!g.wanted || dist(g.wanted, p) > nearM) return false;
  return g.state === 'unreachable' || (g.state === 'blocked' && (g.reason === 'route' || g.reason === 'stuck'));
}

/** Look for a nearby covered cell (town/forest/free fort) within r metres. */
export function findCover(world: World, u: Unit, around: V2, r: number, faceFrom: V2): V2 | null {
  for (const f of world.forts) {
    if (f.progress < 1 || f.hp <= 0 || f.kind !== 'field_cover') continue;
    if (f.occupant !== null && f.occupant !== u.id) continue;
    if (world.isHostile(u.owner, f.owner)) continue;
    if (dist(f.pos, around) < r) return f.pos;
  }
  // Holding a point (faceFrom = the point itself): face the known threat instead.
  const from = dist(faceFrom, around) < 5 ? threatCentre(world, u.owner, around, 400) ?? faceFrom : faceFrom;
  // Buildings (lee wall = garrison), crests, town/forest ground: terrainai.coverSpot (§7.1).
  return coverSpot(world, u, around, r, from);
}

export function homeFor(world: World, u: Unit): V2 {
  return rearOf(world, u) ?? world.cityOf(u.owner).exit; // 6.0 stage D (B2): a cut-off unit's rear is its pocket, not the capital
}

/** The unit's place on its group's battle line (falls back to a spread around the target). */
export function objectivePoint(u: Unit, s: Front): V2 {
  const slot = s.slots[u.id];
  if (slot) return slot;
  const off = spread(u, s.targetCity !== null ? 18 : 22);
  return { x: s.front.x + off.x, z: s.front.z + off.z };
}

const slotCovers = new WeakMap<Unit, { slot: V2; at: V2 }>();

/** Cover spot within r (default 25 m) of a line slot (buildings, forest, crests), cached until the slot moves > 8 m. */
export function slotCover(world: World, u: Unit, slot: V2, faceFrom: V2, r = 25): V2 {
  const c = slotCovers.get(u);
  if (c && dist(c.slot, slot) < 8) return c.at;
  const at = findCover(world, u, slot, r, faceFrom) ?? slot;
  slotCovers.set(u, { slot: { ...slot }, at });
  return at;
}

/** Siege: riflemen and engineers dig the trench line at their ring position unless the enemy is close. */
export function siegeDig(world: World, u: Unit, s: Front, t: Unit | null): boolean {
  if (s.op !== 'siege' || s.opPhase !== 'dig' || u.def.kind !== 'infantry' || u.moraleState !== 'normal') return false;
  if (t && dist(t.pos, u.pos) < 150) return false;
  const work = openWork(world, u.owner, objectivePoint(u, s), 90);
  return !!work && dig(u, work, (p) => moveTo(world, u, p), () => stop(u));
}
