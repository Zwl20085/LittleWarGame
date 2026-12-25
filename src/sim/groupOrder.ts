import { standPoint } from './standPoint';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage A (docs/V6_DESIGN.md 3.3): the goal slots of one group order. Before, an order naming more than 64 units was
 * refused whole (commands/shared.ts `MAX_ORDER_UNITS`): a box selection of a large army could not be moved. A group of
 * any size gets one slot each: the block grows ring by ring, it never runs out. Every slot is a goal contract
 * (docs/COMBAT_MOVEMENT.md axiom 2): asked once of the reachability service (standPoint.ts) when the order is issued; a unit
 * with no ground near its slot takes the order's own point, and one that cannot get near that either is left out and reported.
 */
export const GROUP_ORDER = {
  /** Slot i lies `ringM * sqrt(i)` from the order's point (about 21 m between neighbours). */
  ringM: 12,
  /** Slots keep this far inside the map edge (m). */
  edgeM: 8,
} as const;

const GOLDEN_ANGLE = 2.399963;

/** `n` slot offsets round the order's point, slot 0 on it; each further slot a little farther out, at about even density. Pure. */
export function groupOffsets(n: number): V2[] {
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    if (n <= 1) { out.push({ x: 0, z: 0 }); continue; }
    const r = GROUP_ORDER.ringM * Math.sqrt(i) + Math.floor(Math.sqrt(i));
    out.push({ x: Math.cos(i * GOLDEN_ANGLE) * r, z: Math.sin(i * GOLDEN_ANGLE) * r });
  }
  return out;
}

/**
 * Which slot each unit takes (index into `offsets`, by position in `at`): the group keeps its shape, scaled to the
 * block, so units on the left end up on the left and paths cross little. Outermost units choose first. Pure; O(n^2).
 */
export function assignSlots(at: readonly V2[], offsets: readonly V2[]): number[] {
  const n = at.length;
  if (n === 0) return [];
  let cx = 0;
  let cz = 0;
  for (const p of at) { cx += p.x / n; cz += p.z / n; }
  const rel = at.map((p) => ({ x: p.x - cx, z: p.z - cz }));
  const groupR = Math.max(...rel.map((p) => Math.hypot(p.x, p.z)));
  const blockR = Math.max(...offsets.map((p) => Math.hypot(p.x, p.z)));
  const k = groupR > 1e-6 ? blockR / groupR : 0;
  const order = rel.map((_, i) => i).sort((a, b) => Math.hypot(rel[b].x, rel[b].z) - Math.hypot(rel[a].x, rel[a].z) || a - b);
  const taken = new Uint8Array(offsets.length);
  const slotOf = new Array<number>(n).fill(0);
  for (const i of order) {
    const wx = rel[i].x * k;
    const wz = rel[i].z * k;
    let best = -1;
    let bd = Infinity;
    for (let s = 0; s < offsets.length; s++) {
      if (taken[s]) continue;
      const d = (offsets[s].x - wx) ** 2 + (offsets[s].z - wz) ** 2;
      if (d < bd) { bd = d; best = s; }
    }
    taken[best] = 1;
    slotOf[i] = best;
  }
  return slotOf;
}

export interface GroupGoals {
  /** Goal by unit id, for every unit that can obey. */
  readonly goals: Map<number, V2>;
  /** Units with no ground they can reach near their slot or near the order's point. */
  readonly unreachable: Unit[];
}

/**
 * One goal each for `units` ordered to `centre` (see the file comment). Deterministic; cost: O(n^2) slot matching plus
 * one standPoint lookup per unit (a few cell reads when the slot is good ground).
 */
export function groupGoals(world: World, units: readonly Unit[], centre: V2): GroupGoals {
  const offsets = groupOffsets(units.length);
  const slotOf = assignSlots(units.map((u) => u.pos), offsets);
  const t = world.terrain;
  const e = GROUP_ORDER.edgeM;
  const clampX = (x: number): number => Math.max(e, Math.min(t.width - e, x));
  const clampZ = (z: number): number => Math.max(e, Math.min(t.depth - e, z));
  const goals = new Map<number, V2>();
  const unreachable: Unit[] = [];
  units.forEach((u, i) => {
    const o = offsets[slotOf[i]];
    const slot = { x: clampX(centre.x + o.x), z: clampZ(centre.z + o.z) };
    // A unit on a train: where it stands now says nothing about the goal's ground (goalContract.contractFor).
    if (u.rail) { goals.set(u.id, slot); return; }
    let sp = standPoint(world, u, slot);
    if (sp.verdict === 'unreachable') sp = standPoint(world, u, centre);
    if (sp.verdict === 'unreachable') unreachable.push(u);
    else goals.set(u.id, sp.point);
  });
  return { goals, unreachable };
}
