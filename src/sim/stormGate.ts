import { CROSSING_GATE_AB, GATE } from './crossingGate';
import { frontById } from './frontref';
import type { Front, Unit } from './types';
import type { World } from './world';

/**
 * 5.1 the crossing gate (crossingGate.ts) for storms on a capital only (.probe/5.1/crowd). The waves of up to
 * fourteen fronts meet at the one deck before an enemy capital: seed 11, 2640-3000 s, bridge (2575, 2460): 45-74 squads
 * within 40 m on the bank under shell fire, half of them standing, for six minutes. With the gate they wait spread over its
 * staging slots, off the road, and go over at the deck's flow.
 *
 * More squads are let onto the way at once than by the gate of every front (GATE.approachCap 9): a storm wave is larger. The
 * last of 36 squads is across in 119 s (ungated 115 s), of 60 in 164-175 s (ungated 151-175 s). A larger slot table (11 rows,
 * 6 a side) thinned the crowd at the deck further but took 140 s for the 36.
 */
export const STORM_GATE = {
  /** Squads on their way over the deck at once (GATE.approachCap for the gate of every front). */
  approachCap: 18,
} as const;

/** A/B switch (scripts and tests). */
export const STORM_GATE_AB = { on: true };

/** Is front `s` storming / besieging an enemy capital? */
export const stormsCapital = (s: Pick<Front, 'targetCity' | 'op'> | undefined): boolean => !!s && s.targetCity !== null && s.op === 'siege';

/** Any gate in use at all (cheap test before the per-unit one)? */
export const gatesOn = (): boolean => CROSSING_GATE_AB.on || STORM_GATE_AB.on;

/** Does the crossing gate apply to `u`? */
export const gated = (world: World, u: Unit): boolean =>
  CROSSING_GATE_AB.on || (STORM_GATE_AB.on && stormsCapital(frontById(world.factions[u.owner], u.frontId)));

/** How many squads may be on their way over a gated deck. */
export const gateCap = (): number => (CROSSING_GATE_AB.on ? GATE.approachCap : STORM_GATE.approachCap);
