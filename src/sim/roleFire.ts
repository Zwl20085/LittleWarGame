import { selectTarget } from './combat';
import { fireStance, HALT_FIRE_AB, haltsToFire } from './fireHalt';
import { fireCover } from './tacticsCover';
import { underFire } from './tacticsSense';
import type { Unit } from './types';
import type { World } from './world';

/**
 * 5.1 engagement round: squads on an errand (spearhead, manoeuvre, infiltration, raid, garrison, occupation,
 * rear guard) walked straight on while they fired, in every kind of contact. While it is their turn to fire
 * (fireHalt.ts) they stand, or go to cover close by when shot at in the open; the errand goes on with the next
 * bound. Behaviour hook before the errands (behavior.decide); true = handled.
 */
export function roleFire(world: World, u: Unit): boolean {
  if (!HALT_FIRE_AB.on || u.manual || (u.opRole === 'line' && !u.spearhead) || !haltsToFire(u) || u.targetId === null) return false;
  if (fireStance(world, u) !== 'fire') return false;
  selectTarget(world, u, u.opTarget);
  if (fireStance(world, u) !== 'fire') return false;
  if (underFire(world, u) && fireCover(world, u)) return true;
  u.status = 'status.engaging';
  return true;
}
