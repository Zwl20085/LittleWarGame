import type { NavGrid } from './nav';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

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
  /** The nearest own ground is looked for this far from the slot (m) … */
  nearM: 200,
  /** … then in these steps on the straight line back to the vehicle (m). */
  backStepM: 16,
  /** A vehicle on less connected ground than this (8 m cells) squeezed in there and keeps its slot: that gets it out. */
  minCells: 400,
  /** An assembly slot is kept while a point of the new layout lies within this of it (m). */
  holdM: 60,
} as const;

/** A/B switches (scripts and tests): `on` off = slots as laid out; `goal` off = a long route's shared goal on any ground; `hold` off = assembly slots dealt afresh every plan. */
export const REACH_SLOTS_AB = { on: true, goal: true, hold: true };

/** The part of a nav grid used here. */
export type Reach = Pick<NavGrid, 'regionAt' | 'regionFrom' | 'regionCells' | 'reachableNear'>;

/** The nearest point to `slot` on the connected ground of a unit standing at `from` (`slot` itself when it is there). Pure. */
export function reachablePoint(nav: Reach, from: V2, slot: V2): V2 {
  const region = nav.regionFrom(from);
  if (region === 0 || nav.regionCells(region) < REACH_SLOTS.minCells || nav.regionAt(slot) === region) return slot;
  const near = nav.reachableNear(slot, region, REACH_SLOTS.nearM);
  if (near) return near;
  const d = dist(from, slot);
  for (let k = REACH_SLOTS.backStepM; k < d; k += REACH_SLOTS.backStepM) {
    const p = { x: slot.x + ((from.x - slot.x) * k) / d, z: slot.z + ((from.z - slot.z) * k) / d };
    if (nav.regionAt(p) === region) return p;
  }
  return { x: from.x, z: from.z };
}

/** `slots` with every vehicle's slot on its own connected ground (a new map when one moved). */
export function reachSlots(world: World, liners: readonly Unit[], slots: Readonly<Record<number, V2>>): Readonly<Record<number, V2>> {
  if (!REACH_SLOTS_AB.on) return slots;
  const moved = liners.filter((u) => u.def.kind === 'vehicle' && slots[u.id]).flatMap((u): [number, V2][] => {
    const p = reachablePoint(world.navFor(u), u.pos, slots[u.id]);
    return p === slots[u.id] ? [] : [[u.id, p]];
  });
  return moved.length > 0 ? { ...slots, ...Object.fromEntries(moved) } : slots;
}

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

/**
 * Assembly slots (frontAssembly.assemblySlots) were dealt afresh every plan, each point to the unit nearest it. Seed 13,
 * 2100-2500 s: 32-44 % of the jammed tanks' slots moved over 150 m within 20 s, some to the other side of the arc, so
 * the column turned round and met itself in the lane. Here a unit keeps the free point nearest its last one (`last`,
 * within holdM); the other points are left, in order, for the units without one. Returns the kept points by unit id.
 */
export function heldPoints(units: readonly Pick<Unit, 'id'>[], pts: readonly V2[], last: ReadonlyMap<number, V2>): ReadonlyMap<number, number> {
  const kept = new Map<number, number>();
  if (!REACH_SLOTS_AB.hold) return kept;
  const taken = new Set<number>();
  for (const u of units) {
    const was = last.get(u.id);
    if (!was) continue;
    let best = -1;
    let bd: number = REACH_SLOTS.holdM;
    for (let i = 0; i < pts.length; i++) {
      const d = dist(pts[i], was);
      if (d <= bd && !taken.has(i)) { bd = d; best = i; }
    }
    if (best < 0) continue;
    taken.add(best);
    kept.set(u.id, best);
  }
  return kept;
}
