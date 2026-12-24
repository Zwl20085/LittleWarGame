import { sweepRide } from './duelSweep';
import { blockRide } from './exitBlock';
import { frontById } from './frontref';
import { massesOn, PRESS, PRESS_AB, pressTarget } from './press';
import { huntRide } from './roamHunt';
import { rearRide } from './tasks';
import type { Faction, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * Who rides under the command structure of the FRONTS (COMMAND6_AB off): the questions liftRide.ts asks, answered from
 * fronts, slots and the parties of the duel. The battle groups answer them from Unit.order6 and the plan (liftRide.ts);
 * this file goes with the fronts (docs/CUTOVER_6.md).
 */

/** Where a unit fresh from the muster field is bound for. */
export const frontGoal = (world: World, u: Unit): V2 | undefined => frontById(world.factions[u.owner], u.frontId)?.front;

/** Is the trip of `u`, on its route, long enough for a truck? `farM`: an ordinary move. */
export function frontTrip(world: World, u: Unit, farM: number): boolean {
  // 5.1 duel sweep, hunters and exit blocks: detachments with a long way ride too (duelSweep.ts, roamHunt.ts, exitBlock.ts).
  if (sweepRide(world, u) || huntRide(u) || blockRide(u) || rearRide(world.factions[u.owner], u)) return true;
  if (u.opRole !== 'line' || !u.dest) return false;
  // The trip is to the squad's front slot when it has one: its route may lead to a nearer corridor lane via first
  // (.probe/5.1/close d2_s7: dest 600-700 m off, ring slot 1.0-1.5 km).
  const front = frontById(world.factions[u.owner], u.frontId);
  const slot = front?.slots[u.id];
  // 5.1: the storm of a pressed capital gathers on trucks (press.ts).
  const minTrip = front && massesOn(world, world.factions[u.owner], front.targetCity) ? PRESS.rideMinTripM : farM;
  return dist(u.pos, slot ?? u.dest) >= minTrip;
}

/** Does `f` press an enemy, so that it buys trucks beyond its fleet? */
export const frontPresses = (world: World, f: Faction): boolean => PRESS_AB.trucks && pressTarget(world, f) >= 0;
