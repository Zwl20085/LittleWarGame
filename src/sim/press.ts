import type { Faction } from './types';
import { dist } from './vec';
import { duelLeader, soleEnemy } from './warFocus';
import type { World } from './world';

/**
 * 5.1 press (.probe/5.1/duel, iteration 3): whom does the stronger side press? One answer shared by the
 * hunt (roamHunt.ts), the blocks (exitBlock.ts) and the capital storm (duelStorm.ts).
 *
 * - Duel: the duel leader presses the trailer (warFocus.duelLeader).
 * - 3+ sides: a finisher at `dominantRatio` x the population of EVERY living enemy presses its finish target,
 *   and keeps that target (`keepsTarget`). off_s5: f0 at 1.3-2.0 x both others re-chose its finish target
 *   f2 -> f3 -> f2 -> f3 between 1800 and 3000 s; each change threw away a siege and marched the army across
 *   the map, so the second enemy never fell.
 */
export const PRESS = {
  /** 3+ sides: population over every living enemy's at which a finisher presses its target. */
  dominantRatio: 1.25,
  /** Not pressing: a side at this x a neighbour's population hunts its small parties. */
  neighbourRatio: 1.3,
  /**
   * Fronts storming the pressed capital (ENCIRCLE.maxAssaultFronts otherwise: 4 of 8 fronts, 28 of ~100 squads of
   * each in the wave, stopped 800 m out on on3_s7; on2_s3's one wave of 29 k value walked from 1120 to 450 m).
   */
  assaultFronts: 6,
  /**
   * Release of the massed storm (`massFormed`): enough is there against the known defence, whatever is still on the
   * way; or most of the body is there and worth a fair part of it; or half of it is after maxWaitS. (A bare
   * share of 0.65 never released on on4_s5: 380 squads stood 550 s before half their strength, because new
   * squads kept rolling in from behind.)
   */
  enoughRatio: 1,
  /** ... but never less than this share of the body (the defence may be unknown). */
  leastShare: 0.25,
  presentShare: 0.65,
  fairRatio: 0.5,
  waitedShare: 0.5,
  maxWaitS: 300,
  /** A squad of a storming front rides to its assembly slot from this far on (m; liftRide.MOVE_LIFT.minTripM otherwise). */
  rideMinTripM: 600,
  /**
   * The pressing side buys lift trucks beyond the ordinary fleet (liftRide.LIFT, 48) at the price of a supply truck
   * while every truck is out: up to this many more, out of a stock of at least this much (P, M). Its replacements
   * walk 2-3 km from the capital at 1.6 m/s where the defender's roll out on the spot.
   */
  extraTrucks: 96,
  truckStockP: 3000,
  truckStockM: 2000,
  /**
   * All-in (duelStorm.overruns): from this much of the known defence within commitR of the capital on, every storming
   * squad goes in and no wave is spent, until it is below commitKeep. long_s7: 53 k against 46 k there from 2280 s on,
   * but 16 k of it in the waves; at 3600 s 60 k against 23 k, 170 of 720 line squads in the waves.
   */
  commitRatio: 1.15,
  commitKeep: 0.85,
  commitR: 1500,
  /** From this local superiority on the encircling fronts storm too (encircle.assaultFronts). From the start the land they take is missed (k2_s7 / s11); at 1.8 it came minutes later than at 1.3 (n1 / n2, y0 / y1). */
  everybodyRatio: 1.3,
  commitEveryS: 5,
  /**
   * No wave released for this long (s, walking time) at this much of the enemy's population: the encircling fronts
   * come to the assembly line too. g3_s11: six fronts, 30 k of a 72 k army, faced 36-50 k at home from 1840 to 3000 s.
   */
  stalledS: 600,
  stalledRatio: 1.5,
  /** ... and they stay with it, waves or not, down to this. */
  stalledKeep: 1.2,
  /**
   * With everybody in, the storm's slots close on the capital all round it at this interval (storm.stormRing). On the
   * ordinary rings (+-80 degrees, 30 x 45 m, one thin sub-arc per front) 13-19 fronts stacked 600-1000 m deep: y1_s11 at
   * 3540 s had 960 units standing at their slots round a last 4 k of defenders, p10 260 m from the HQ.
   */
  closeGapM: 18,
  closeHalfArc: Math.PI,
} as const;

/**
 * A/B switches (scripts and tests): a dominant finisher presses with 3+ sides alive; it keeps its finish target;
 * `mass`: the storm of the pressed capital is massed (assaultFronts, presentShare, no spearheads out of its fronts:
 * on wave_s7 63 tanks and squads left the waves on spearheads, one party a minute);
 * `trucks`: the pressing side buys more lift trucks (liftRide.buyTrucks);
 * `close`: with everybody in, the storm closes on the capital (closeGapM) and its riflemen do not wait for enemy tanks;
 * `stalled`: after a long gathering without a wave every front comes (stalledS);
 * `commit`: all-in at a local superiority (duelStorm.overruns), and no side jobs for squads of a storm wave (stormBound).
 */
export const PRESS_AB = { dominant: true, keepTarget: true, mass: true, trucks: true, commit: true, close: true, stalled: true };

function dominates(world: World, f: Faction): boolean {
  for (const e of world.factions) {
    if (e.alive && e.id !== f.id && world.isHostile(f.id, e.id) && f.popPresent < PRESS.dominantRatio * e.popPresent) return false;
  }
  return true;
}

/** The faction `f` presses (its id), or -1. */
export function pressTarget(world: World, f: Faction): number {
  const e = soleEnemy(world, f);
  if (e) return duelLeader(world, f) ? e.id : -1;
  const fin = f.command.finishTarget;
  if (!PRESS_AB.dominant || !f.command.finisher || fin < 0 || !world.factions[fin]?.alive || !world.isHostile(f.id, fin)) return -1;
  return dominates(world, f) ? fin : -1;
}

/** A dominant side with 3+ sides alive does not re-choose its finish target (command.chooseFinishTarget). */
export const keepsTarget = (world: World, f: Faction): boolean => PRESS_AB.keepTarget && !soleEnemy(world, f) && pressTarget(world, f) >= 0;

/** Does `f` mass its storm on the capital of `city`, the side it presses? */
export const massesOn = (world: World, f: Faction, city: number | null): boolean => PRESS_AB.mass && city !== null && pressTarget(world, f) === city;

/** Release rule of the massed storm: value `present` of `total` at the line, `defence` known, `waited` s since gathering began. */
export function massFormed(present: number, total: number, defence: number, waited: number): boolean {
  if (total <= 0) return false;
  const share = present / total;
  if (share < PRESS.leastShare) return false;
  return present >= defence * PRESS.enoughRatio || (share >= PRESS.presentShare && present >= defence * PRESS.fairRatio) || (waited >= PRESS.maxWaitS && share >= PRESS.waitedShare);
}

/** The nearest hostile side `f` clearly outnumbers (neighbourRatio), or -1. */
export function weakNeighbour(world: World, f: Faction): number {
  let best = -1;
  let bd = Infinity;
  for (const e of world.factions) {
    if (!e.alive || e.id === f.id || !world.isHostile(f.id, e.id) || f.popPresent < PRESS.neighbourRatio * Math.max(1, e.popPresent)) continue;
    const d = dist(world.hqPos(f.id), world.hqPos(e.id));
    if (d < bd) { bd = d; best = e.id; }
  }
  return best;
}
