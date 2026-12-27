import type { NavGrid } from './nav';
import { type V2 } from './vec';

/**
 * 5.1 a vehicle's front slot lies on ground it can get to (fronts.planFront; .probe/5.1/crowd). The layouts (line, block,
 * siege ring, assembly, pickets) snapped a slot to the nearest cell a vehicle can stand on, not to one it can reach: a
 * yard in a town, a shelf behind a steep strip, the other bank. Over a game 5-21 % of the tanks held such a slot
 * (seeds 3, 5, 7, 11, 13), in single samples up to 90 %. They drove to the point of the rim nearest it and stood there:
 * seed 13, (2770, 1475), 2200-2500 s, 40-53 tanks, together with those sent there by a bad route goal (sameGround) and by
 * slots dealt afresh (heldPoints). Such a slot moves to the nearest ground of the vehicle's own before the
 * front's slots are spread (formation.disperseFront keeps a slot on the connected ground it is given).
 */
export const REACH_SLOTS = {
  /** A vehicle on less connected ground than this (8 m cells) squeezed in there and keeps its slot: that gets it out. */
  minCells: 400,
} as const;

/** A/B switches (scripts and tests): `on` off = slots as laid out; `goal` off = a long route's shared goal on any ground; `hold` off = assembly slots dealt afresh every plan. */
export const REACH_SLOTS_AB = { on: true, goal: true, hold: true };

/** The part of a nav grid used here. */
export type Reach = Pick<NavGrid, 'regionAt' | 'regionFrom' | 'regionCells' | 'reachableNear'>;

/**
 * The same fault in a long route's shared goal (nav.fieldGoal): goals snap to the passable cell nearest a 128 m lattice
 * node, which may lie in a closed pocket. Seed 13, 2100-2220 s: goals at (2760, 1080) were searched for from (2840, 1024),
 * 39 cells of closed ground, so tanks with a good goal drove into the dead end at (2768, 1440), against the ones that
 * were on their way out of it. `cellOf` limited to the connected ground of the goal's own cell `own` (a goal in a
 * pocket itself keeps any node: its route ends as near as it can).
 */
export function sameGround(nav: Pick<Reach, 'regionAt' | 'regionCells'>, own: V2, cellOf: (node: V2) => V2 | null): (node: V2) => V2 | null {
  if (!REACH_SLOTS_AB.goal) return cellOf;
  const ground = nav.regionAt(own);
  if (ground === 0 || nav.regionCells(ground) < REACH_SLOTS.minCells) return cellOf;
  return (node) => {
    const c = cellOf(node);
    return c && nav.regionAt(c) === ground ? c : null;
  };
}

