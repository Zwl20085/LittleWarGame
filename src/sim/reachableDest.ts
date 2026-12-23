import { BRIDGE_REQUEUE_AB } from './corridor';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** 5.1's goal check, in use with MOVE_CONTRACT_AB.stand off; 5.2: standPoint.ts. */

/** A goal off the unit's own connected ground snaps to the nearest reachable cell within this (m). */
const DEST_SNAP_M = 96;
/** Regions smaller than this (8 m cells) are islands, not the unit's ground. */
const MIN_REGION_CELLS = 400;

/**
 * Every order's destination, checked against the unit's own nav class: a point on ground it cannot
 * stand on (a 30° bank for a 25° gun, a ford bank, water) or in a pocket cut off from where it is
 * (behind a steep strip, a closed yard) becomes the nearest cell it can actually reach. Many
 * 2.2 callers (rearm trips, shelter spots, raid targets, reserve blocks, guard posts) pick plain
 * geometric points; validating here covers all of them. Far goals in another region (across a
 * river with no crossing yet) are left alone: the route gets as close as it can (best effort).
 */
export function reachableDest(world: World, u: Unit, dest: V2): V2 {
  const nav = world.navFor(u);
  const region = nav.regionFrom(u.pos);
  // A unit in a small island (it squeezed in through a corner) keeps its goal: the route's
  // corner-squeeze fallback gets it out, snapping would pin it inside.
  if (region === 0 || nav.regionCells(region) < MIN_REGION_CELLS) return dest;
  return nav.reachableNear(dest, region, DEST_SNAP_M) ?? walkBack(nav, u.pos, dest, region) ?? dest;
}

/**
 * 5.1: a goal on ground the unit cannot stand on with nothing of its own ground within DEST_SNAP_M (a
 * vehicle sent into the built-up core of a capital: seed 3, 375-600 s, a light tank 'unreachable' for
 * minutes, re-planning every few seconds) becomes the first point of its own ground on the way back
 * from the goal toward the unit, up to DEST_WALKBACK_M. A goal across a river (its own connected ground,
 * another region) is left to the best-effort route as before.
 */
function walkBack(nav: ReturnType<World['navFor']>, from: V2, dest: V2, region: number): V2 | null {
  if (!BRIDGE_REQUEUE_AB.on || nav.regionAt(dest) !== 0) return null;
  const d = dist(from, dest);
  const n = Math.min(d, DEST_WALKBACK_M) / DEST_WALKBACK_STEP_M;
  for (let k = 1; k <= n; k++) {
    const t = (k * DEST_WALKBACK_STEP_M) / d;
    const p = { x: dest.x + (from.x - dest.x) * t, z: dest.z + (from.z - dest.z) * t };
    if (nav.regionAt(p) === region) return p;
  }
  return null;
}
/** How far back from an unstandable goal toward the unit the walk-back looks (m), and its step (m). */
const DEST_WALKBACK_M = 600;
const DEST_WALKBACK_STEP_M = 8;
