import { CORRIDOR } from './corridor';
import { dryLine } from './goalLattice';
import { Ground } from './terrain';
import type { Front, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 two caps on how many squads one order sends over the same ground (.probe/5.1/crowd), besides the
 * shared trench bays (trenchPosts.ts):
 *
 * - Garrison: every squad of a town's garrison walked onto the nearest enemy inside it. Seed 13, 720 s: 38
 *   garrison squads of five fronts and 6 raid hunters on one enemy squad, 48 units within 40 m. Now the
 *   `chargeN` nearest go in; the rest keep their posts and fire from there.
 * - Storm: the lanes of the fronts on one target (corridor.ts) ended 900 m short of it. The waves of eight
 *   to twelve fronts then took the same road through the last village before the capital (seed 11, 1980-2100 s:
 *   79-89 units at 660 m from the HQ, half of them scattering from shells). Now the lanes of a storm on
 *   a capital reach in to `stormLaneM`, unless a river lies between the squad and its goal: the crossing
 *   decides the way there, and the via point, sliding with the squad's distance, jumped from bank to bank
 *   (seed 11, 2280-2640 s, near bridge down: 50-86 squads walked back and forth for minutes).
 */
export const CROWD_LIMITS = {
  chargeN: 10,
  stormLaneM: 350,
} as const;

/** A/B switches (scripts only). */
export const CROWD_LIMITS_AB = { charge: true, stormLane: true, dryLane: true };

/** Is garrison squad `u` one of the chargeN of `mates` (its garrison, `u` included or not) nearest to `foe`? Ties: the lower id. */
export function chargesFoe(u: Unit, mates: Iterable<Unit>, foe: V2, chargeN: number = CROWD_LIMITS.chargeN): boolean {
  const d = dist(u.pos, foe);
  let nearer = 0;
  for (const m of mates) {
    if (m.id === u.id || m.hp <= 0 || m.opRole !== 'garrison' || m.opObjective !== u.opObjective) continue;
    const dm = dist(m.pos, foe);
    if ((dm < d || (dm === d && m.id < u.id)) && ++nearer >= chargeN) return false;
  }
  return true;
}

/** chargesFoe over the unit's side, behind its switch. */
export const garrisonCharges = (world: World, u: Unit, foe: V2): boolean => !CROWD_LIMITS_AB.charge || chargesFoe(u, world.unitsOf(u.owner), foe);

/** Units nearer than this to the shared target of front `s` leave the lane (m). */
export const laneEndM = (s: Pick<Front, 'targetCity' | 'op'>): number =>
  CROWD_LIMITS_AB.stormLane && s.targetCity !== null && s.op === 'siege' ? CROWD_LIMITS.stormLaneM : CORRIDOR.minRouteM;

/** Is a lane inside CORRIDOR.minRouteM of no use to a squad at `from` with goal `dest` (deep water between them)? */
export const laneAcrossRiver = (world: World, from: V2, dest: V2): boolean =>
  CROWD_LIMITS_AB.dryLane && !dryLine(from, dest, (x, z) => world.terrain.groundAt(x, z) === Ground.Water);
