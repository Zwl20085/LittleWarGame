import type { Faction, Objective, Unit } from './types';
import { dist } from './vec';
import { duelLeader, soleEnemy } from './warFocus';
import type { World } from './world';

/**
 * 5.1 duel sweep (.probe/5.1/duel off_s7, 1680-2520 s): in the duel both sides sat at their population cap
 * with 17-24 k in stock, so every loss was replaced within a minute and no exchange of kills could decide
 * the war; the only thing that sets the two armies apart is the cap, which follows the settlements held
 * (production.populationCap). The trailer had contracted onto its capital and left its land empty, yet its
 * cap ROSE from 1264 to 1431 (44 -> 56 settlements) while the leader stayed at 1370: a finisher sends no
 * occupation detachments at all (command.assignOccupations, Round 7), so nobody took the land.
 *
 * Now the duel leader sweeps it: up to `maxDetachments` of the ordinary occupation detachments (2-4 foot
 * squads, thinkOccupy) take every place of the trailer's, towns and cities included, that has no known
 * enemy near it and lies `minHqM` or more from its capital. The existing rules do the rest: less land is a
 * lower cap and income for the trailer, a higher one for the leader. A detachment going far rides one of
 * the capital's lift trucks (liftRide.ts).
 */
export const SWEEP = {
  /** Detachments out at once (the ordinary cap is EAGER.occupyCap 10; a finisher: none). */
  maxDetachments: 16,
  /** No detachment to a place this near the trailer's capital (m): that ground is the siege's. */
  minHqM: 800,
  /**
   * The trailer's places come before neutral ones by this factor: one taken both raises our cap and lowers its
   * (on1_s7: the leader gained 30 neutral places in 13 min while the trailer kept its 40 villages).
   */
  trailerWeight: 4,
  /** A detachment squad with at least this far to go takes a lift truck (m). */
  rideMinTripM: 500,
} as const;

/** A/B switch (scripts and tests): off = the duel leader, a finisher, sends no detachments. */
export const SWEEP_AB = { on: true };

/** Does `f` sweep the trailer's land (it leads the duel)? */
export const sweeping = (world: World, f: Faction): boolean => SWEEP_AB.on && duelLeader(world, f);

/** `o` is ground the sweeping `f` may take with a detachment: neutral, or the trailer's and clear of its capital. */
export function sweepTarget(world: World, f: Faction, o: Objective): boolean {
  if (o.owner === f.id) return false;
  const e = soleEnemy(world, f);
  return !!e && dist(o.pos, world.hqPos(e.id)) >= SWEEP.minHqM;
}

/** Occupation priority multiplier of place `o` for a sweeping side: a living enemy's ground first. */
export const sweepWeight = (world: World, o: Objective): number => (o.owner >= 0 && world.factions[o.owner]?.alive ? SWEEP.trailerWeight : 1);

/** Detachment squad `u` of a sweeping faction has a trip worth a truck (liftRide.offerMoveLift). */
export function sweepRide(world: World, u: Unit): boolean {
  return u.opRole === 'occupy' && u.opTarget !== null && dist(u.pos, u.opTarget) >= SWEEP.rideMinTripM && sweeping(world, world.factions[u.owner]);
}
