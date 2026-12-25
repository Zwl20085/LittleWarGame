/**
 * 6.0 stage C: the one table of what a slope does to a mover (docs/COMBAT_MOVEMENT.md axiom 4). The limit of each unit
 * type is `max_slope_deg` in units.csv; the nav grids (nav.ts cellCost, and through them the reachability service
 * and every stand point) close a cell steeper than the limit and price the rest by `slopeSpeedMul`; movement.ts
 * speedOf slows a unit by the same function of the grade it is climbing. No imports.
 *
 * Before 6.0 the limits of the tanks were 22 / 18 / 15 degrees (light / medium / heavy) and the speed only fell by
 * 2 % a degree, so a tank drove at 0.6-0.7 of its speed up to a wall it refused: "the tanks cannot climb hills".
 * Now the limits are 34 / 31 / 27 and a vehicle slows hard above `kneeShare` of its limit, down to `atLimit` of its
 * speed at the limit: a hill is slow ground for a tank, and a route round it is preferred when there is one.
 */
export const SLOPE = {
  /** Every mover: speed falls by this share per degree of slope, not below `floor`. */
  perDeg: 0.02,
  floor: 0.45,
  /** Vehicles: from `kneeShare` x the limit on, speed eases (quadratically) to `atLimit` x full speed at the limit. */
  vehicle: { kneeShare: 0.55, atLimit: 0.2, /** Only types whose limit is at least this (not the train's 6 degrees). */ minLimitDeg: 12 },
} as const;

/** Speed multiplier of a mover on a slope of `deg` degrees (uphill grade in movement, cell slope in nav); `maxDeg`: its type's limit. */
export function slopeSpeedMul(vehicle: boolean, deg: number, maxDeg: number): number {
  if (!(deg > 0)) return 1;
  const base = Math.max(SLOPE.floor, 1 - SLOPE.perDeg * deg);
  if (!vehicle || maxDeg < SLOPE.vehicle.minLimitDeg) return base;
  const knee = maxDeg * SLOPE.vehicle.kneeShare;
  if (deg <= knee || maxDeg <= knee) return base;
  const p = Math.min(1, (deg - knee) / (maxDeg - knee));
  return base + (Math.min(base, SLOPE.vehicle.atLimit) - base) * p * p;
}
