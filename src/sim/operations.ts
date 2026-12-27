import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Query scratch for crowding() (called per blast victim). */
const SC_CROWD: Unit[] = [];

/** Counter-battery (a gun that fires shows roughly where it stands) and crowding (many squads on one spot suffer more from shells). */

export const OPS = {
  batteryRevealSeconds: 20,
  batteryRevealError: 60,
  crowdRadius: 30,
  crowdThreshold: 5,
} as const;

/** Sound-ranging: a gun that fires is located roughly by its enemies for a while. */
export interface BatteryReveal {
  readonly pos: V2;
  readonly until: number;
  readonly by: number; // faction that fired
}

export function revealBattery(world: World, u: Unit, reveals: BatteryReveal[]): void {
  const e = OPS.batteryRevealError;
  const jitter = { x: u.pos.x + world.rngAi.range(-e, e), z: u.pos.z + world.rngAi.range(-e, e) };
  const existing = reveals.findIndex((r) => r.by === u.owner && dist(r.pos, jitter) < 80);
  const entry = { pos: jitter, until: world.time + OPS.batteryRevealSeconds, by: u.owner };
  if (existing >= 0) reveals[existing] = entry;
  else reveals.push(entry);
}

/** Count friendly units crowded around p (for spacing doctrine and the crowding penalty). */
export function crowding(world: World, u: Unit): number {
  let n = 0;
  for (const o of world.spatial.query(u.pos.x, u.pos.z, OPS.crowdRadius, SC_CROWD)) if (o.owner === u.owner && o.hp > 0 && o.id !== u.id) n++;
  return n;
}
