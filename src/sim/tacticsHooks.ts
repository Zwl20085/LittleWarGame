import { TACTICS, TACTICS_AB } from './tacticsTable';
import type { Unit } from './types';
import type { World } from './world';

import { targetBias as bias } from './tacticsTarget';

export { VETO } from './tacticsTarget';

/**
 * 5.1 tactics hooks read by combat.ts (kept in a light module: combat imports nothing heavier
 * than the tactics table and the target bias).
 */

/** Is `u` gone to ground now (set by tacticsFire.goToGround; not while moving; foot and crews only). */
export const grounded = (world: World, u: Unit): boolean => TACTICS_AB.on && (u.groundUntil ?? -1) > world.time && !u.moving && u.def.kind !== 'vehicle';

/** Incoming direct-fire hit multiplier on target `t`. */
export const groundHitMul = (world: World, t: Unit): number => (grounded(world, t) ? TACTICS.groundHitMul : 1);

/** Fire interval multiplier of shooter `u`. */
export const groundIntervalMul = (world: World, u: Unit): number => (grounded(world, u) ? TACTICS.groundIntervalMul : 1);

/** Target-score bias (tacticsTarget.targetBias), 0 with tactics off. */
export const targetBias: typeof bias = (world, u, w, t) => (TACTICS_AB.on ? bias(world, u, w, t) : 0);
