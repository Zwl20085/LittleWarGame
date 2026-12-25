import { isCommander } from './formulas';
import type { Unit } from './types';

/**
 * 5.1 engagement round, halt to fire (owner: "once infantry are in contact they should stand and shoot at
 * range, not walk and shoot at the same time"). A foot squad with a target it can hit stops and fires from
 * where it is (or from cover close by: tacticsCover); on the move it does not fire. Its order and route are
 * kept, so it walks on without a new route. A squad that has to go forward does it by bounds: every squad has
 * its own turn in a cycle of fireS + moveS, one group in `groups` moves while the others fire. That needs no
 * agreement between squads and cannot freeze: the turn always comes round again.
 */
export const HALT_FIRE_AB = { on: true };


/** Squads under the rule: every foot squad with a weapon but the commander's staff (crews never fire on the move). */
export const haltsToFire = (u: Unit): boolean => u.def.kind === 'infantry' && !isCommander(u.def) && u.primary !== null && !u.fixed && !u.mounted && u.ridingTankId == null;

/** Weapons: a foot squad on the move holds its fire unless `fireMove` allows it. */
export const holdsFireMoving = (u: Unit): boolean => u.moving && HALT_FIRE_AB.on && u.fireMove !== true && haltsToFire(u);
