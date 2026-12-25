import { CROSSING } from './crossingTable';
import type { Unit } from './types';
import type { World } from './world';

/**
 * 5.1 the storm on a capital at a crossing (.probe/5.1/crowd); 6.0 stage E: this file only says WHO is under the storm's
 * rule, the door itself is the one arbiter's (crossingArbiter.ts, row `cap.storm`). The waves of up to fourteen fronts
 * meet at the one deck before an enemy capital: seed 11, 2640-3000 s, bridge (2575, 2460): 45-74 squads within 40 m on
 * the bank under shell fire, half of them standing, for six minutes. Under the rule they wait spread over the staging
 * slots of the bank, off the road, and go over at the deck's flow.
 *
 * The last of 36 squads is across in 119 s (no door 115 s), of 60 in 162 s (175 s). A larger slot table (11 rows,
 * 6 a side) thinned the crowd at the deck further but took 140 s for the 36; at a cap of 34 the crowd at the deck was
 * as large as with no door (28 squads, 26 without). Fords count as decks (fordDecks.ts).
 */
export const STORM_GATE = {
  /** Squads on their way over the deck at once (crossingArbiter.ts ARBITER.cap.storm reads the same table row). */
  approachCap: CROSSING.squad.stormApproachCap,
} as const;

/**
 * Who storms a capital: `of` names it, null = nobody. The fronts that named it went with the front structure and no
 * battle group's attack does yet (docs/CUTOVER_6.md, the list of behaviours without a counterpart).
 */
export const STORM: { of: ((world: World, u: Unit) => boolean) | null } = { of: null };

/** Is `u` under the storm's rule at a crossing? */
export const gated = (world: World, u: Unit): boolean => STORM.of?.(world, u) ?? false;
