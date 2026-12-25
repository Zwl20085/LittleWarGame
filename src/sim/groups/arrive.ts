import { dist, type V2 } from '../vec';

/**
 * WHEN IS A GROUP THERE (seconds from now): the one reckoning of arrival. Pure: straight from where it stands to the
 * first point of its way, then along the way's points, at the pace of its slowest member. No way finding, no waiting
 * at the legs, no fighting: who has the real way scales by its length.
 *   ride   it has trucks: getting on and off (`loadS`), by road to the last `clearM` before the end (there it gets down,
 *          the enemy may see it), the rest on foot. Only for a way of at least `minTripM` (liftRide.liftOffer).
 */
/**
 * THE PACE A GROUP MARCHES AT over the ground (m/s), from the table speed of its slowest member and the tempo of the
 * game (rules tempo_move_multiplier: movement.ts multiplies every speed by it, `def.speed` alone is too slow for foot).
 * Measured: foot alone on open ground does table x tempo (2 km in 234 s); as a body in a war, waiting at its legs,
 * 3.6 - 5.3 m/s whatever its slowest member; armour 8.2 - 14 m/s of 20 on paper (columns, off road, waits).
 */
export const PACE = { footTop: 4.5, armourShare: 0.5 } as const;
export const paceOf = (kind: string, slowest: number, tempo: number): number => Math.max(0.5, kind === 'armour' ? slowest * tempo * PACE.armourShare : Math.min(PACE.footTop, slowest * tempo));

export interface Ride { mps: number; loadS: number; minTripM: number; clearM: number }
export interface Mover { at: V2; mps: number; ride?: Ride | null }

export const wayM = (at: V2, points: readonly V2[]): number => points.reduce((n, p, i) => n + dist(i === 0 ? at : points[i - 1], p), 0);

/** Seconds for `m` metres: on foot (or tracks), or by truck when that is sooner. */
export function marchS(m: number, mps: number, ride?: Ride | null): number {
  const walk = m / Math.max(0.5, mps);
  if (!ride || m < ride.minTripM) return walk;
  const foot = Math.min(m, ride.clearM);
  return Math.min(walk, ride.loadS + (m - foot) / Math.max(0.5, ride.mps) + foot / Math.max(0.5, mps));
}

export const arriveS = (g: Mover, points: readonly V2[]): number => marchS(wayM(g.at, points), g.mps, g.ride);

/**
 * WHO RIDES: the trucks there are go to the groups with the longest way first, each whole or not at all.
 * `squads`: trucks the group needs (0: it does not ride); `m`: its way.
 */
export function whoRides(groups: readonly { id: number; squads: number; m: number }[], trucks: number, minTripM: number): number[] {
  const out: number[] = [];
  let left = trucks;
  for (const g of [...groups].sort((p, q) => q.m - p.m || p.id - q.id)) {
    if (g.squads <= 0 || g.m < minTripM || g.squads > left) continue;
    left -= g.squads;
    out.push(g.id);
  }
  return out;
}
