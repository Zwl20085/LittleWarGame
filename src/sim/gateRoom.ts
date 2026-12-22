import { dist, type V2 } from './vec';

/**
 * 5.1 where the overflow of a full crossing gate waits (crossingGate.ts; .probe/5.1/crowd). With every staging slot
 * taken a unit stood where it was: one block at the gate's reach (seed 11, bridge (2513, 317), 2360-2580 s: 50-86 squads
 * within 40 m); let past instead, it jammed the bank (bridge (2704, 1246), 2280 s: 40 of the 69 squads at the mouth).
 * Now it takes the nearest free ground round it: a slot spacing from every waiting unit, off the road, never nearer the deck.
 */
export const GATE_ROOM = {
  /** Free ground is looked for this far from the unit (m). */
  maxM: 260,
} as const;

/** A/B switch (scripts and tests): off = it stands where it is. */
export const GATE_ROOM_AB = { on: true };

/** Places round `from`: itself, then rings `stepM` apart with places about `stepM` apart on each, the nearest first. Pure. */
export function roomPlaces(from: V2, stepM: number, maxM: number = GATE_ROOM.maxM): V2[] {
  const rings = Array.from({ length: Math.floor(maxM / stepM) }, (_, k) => (k + 1) * stepM);
  return [{ ...from }, ...rings.flatMap((r) => {
    const n = Math.floor((2 * Math.PI * r) / stepM);
    return Array.from({ length: n }, (_, k) => ({ x: from.x + Math.cos((2 * Math.PI * k) / n) * r, z: from.z + Math.sin((2 * Math.PI * k) / n) * r }));
  })];
}

/** The nearest place round `from` at least `stepM` from all of `taken`, not nearer `deckEnd` than `from`, where `open` holds; or null. Pure. */
export function waitPlace(from: V2, deckEnd: V2, taken: readonly V2[], stepM: number, open: (p: V2) => boolean): V2 | null {
  if (!GATE_ROOM_AB.on) return null;
  const d0 = dist(from, deckEnd) - 1e-6;
  return roomPlaces(from, stepM).find((p) => dist(p, deckEnd) >= d0 && taken.every((q) => dist(p, q) >= stepM) && open(p)) ?? null;
}
