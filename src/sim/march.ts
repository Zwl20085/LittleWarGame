import { MARCH } from './formationTable';
import type { NavGrid } from './nav';
import { hostileMask } from './spatial';
import { wheeledNav } from './transport';
import type { Unit } from './types';
import type { World } from './world';
import { isMotorized } from './upgradestats';

/**
 * 5.1 march vs deployed (owner: "tanks always go through the non-road regions").
 *
 * Causes: path cost was travel time only. At the large army scales tracked vehicles move off road at
 * 0.78 of road speed (rules large_scale.off_road_tracked), so open ground cost 1.28 × a road cell: any
 * road longer than 1.28 × the straight line (a road at 45 degrees is 1.41) lost to the cross-country
 * line. String pulling (nav.ts lineClear) took the slower end of a segment as its reference, so a route
 * from an off-road start was pulled straight over open ground to a road point up to 24 cells on, and
 * road bends were cut across fields wherever the road itself had a grade (15 % slack).
 *
 * Fix: a march nav grid per vehicle route class (world.nav(..., march = true)) on which off-road cells
 * cost at least MARCH.offRoadCost × a road cell. Marching vehicles plan long routes on it; deployed
 * ones keep the speed-only grid (direct, cross-country), exactly as before. TACTICS sets the posture
 * (setMovePosture); unset, it is automatic: deployed when a known hostile is near.
 */
export type MovePosture = 'march' | 'deployed';

/** TACTICS: set (or with undefined, clear to automatic) the unit's move posture. */
export function setMovePosture(u: Unit, p: MovePosture | undefined): void {
  u.movePosture = p;
}

/** A/B switches (scripts and tests): `hold` off = the posture is judged afresh at every plan; `mounted` off = a squad on its trucks keeps the foot grid. */
export const MARCH_AB = { hold: true, mounted: true };

/** Units whose last automatic posture was deployed. */
const deployed = new WeakSet<Unit>();

/** Does the unit plan its next route as a march (roads) rather than deployed (direct)? */
export function isMarching(world: World, u: Unit): boolean {
  if (u.movePosture) return u.movePosture === 'march';
  const f = u.owner;
  // 5.2: once deployed, it marches again only when no known hostile is left within the wider leave radius.
  const r = MARCH_AB.hold && deployed.has(u) ? MARCH.contactLeaveM : MARCH.contactRadiusM;
  const near = world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, f), (o) => o.hp > 0 && world.isHostile(f, o.owner) && world.knows(f, o));
  if (near) deployed.add(u);
  else deployed.delete(u);
  return near === null;
}

/**
 * Slope limit of the shared long-route vehicle grid: the least any tracked class climbs (units.csv max_slope_deg), so
 * a route on it is legal for every one of them. Read from the class table (it was a fixed 15 deg from the time the
 * heavy tank climbed no more; the heavy tank climbs more now and the grid followed nobody).
 */
const trackedSlope = new WeakMap<object, number>();
export function longRouteSlopeDeg(world: World): number {
  let d = trackedSlope.get(world.data);
  if (d === undefined) {
    d = Infinity;
    for (const def of world.data.units.values()) if (def.kind === 'vehicle' && def.arm !== 'train' && !wheeledNav(world.data.rules, def) && def.maxSlopeDeg > 0) d = Math.min(d, def.maxSlopeDeg); // (rail stock runs on the rails, not on a grid)
    if (!Number.isFinite(d)) d = 15;
    trackedSlope.set(world.data, d);
  }
  return d;
}

/**
 * Grid for a long route (> 120 m, flow field). Tracked vehicles share the most conservative vehicle
 * grid (a route legal for a heavy tank is legal for all), its march version when marching. Trucks use
 * the march version of their own wheeled grid, and so does (5.2) a motorized squad on its trucks, or about to mount
 * them for this trip (`tripM`), while it marches; other foot units their own grid (a foot march grid would double the most used fields).
 */
export function longRouteNav(world: World, u: Unit, own: NavGrid, tripM = 0): NavGrid {
  if (u.def.kind !== 'vehicle') return MARCH_AB.mounted && ridesTrucks(u, tripM) && isMarching(world, u) ? world.nav(true, TRUCK_SLOPE_DEG, true, true) : own;
  // 5.1 soak: trucks too, on their own wheeled march grid (MARCH.wheeledOffRoadCost), always marching
  // unless explicitly deployed.
  if (wheeledNav(world.data.rules, u.def)) return u.movePosture === 'deployed' ? own : world.nav(true, u.def.maxSlopeDeg, true, true);
  return world.nav(true, longRouteSlopeDeg(world), false, isMarching(world, u));
}

/** Slope limit of the supply trucks (units.csv): a squad's own trucks share their grid and its flow fields. */
const TRUCK_SLOPE_DEG = 22;
const ridesTrucks = (u: Unit, tripM: number): boolean => u.mounted || (isMotorized(u) && tripM > MARCH.mountTripM);
