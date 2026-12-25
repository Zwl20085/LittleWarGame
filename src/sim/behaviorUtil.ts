import { rearOf } from './supplyState';
import { goalState } from './goalState';
import { MOVE_CONTRACT_AB } from './goalTable';
import { standPoint } from './standPoint';
import { coverSpot, threatCentre } from './terrainai';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Helpers shared by the unit executor (behavior.ts) and the tactics modules. Split out of behavior.ts unchanged.
 */

/** Deterministic per-unit spread offset so a squad group doesn't stack on one point. */
export function spread(u: Unit, radius: number): V2 {
  const a = ((u.vseed % 360) * Math.PI) / 180;
  const r = radius * (0.35 + ((u.vseed >>> 9) % 100) / 154);
  return { x: Math.cos(a) * r, z: Math.sin(a) * r };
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

