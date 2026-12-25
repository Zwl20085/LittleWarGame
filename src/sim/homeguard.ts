import { angleDiff, dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/** What the force plan says of the threat to the capital (groups/forcePlanInput.ts writes it; works, research and the economy read it). */
export interface HomeThreat {
  /** Bearing from the capital toward the threat (rad); of use while `active`. */
  bearing: number;
  active: boolean;
  /** The known enemy value on it. */
  enemy: number;
  /** An attack is coming: no research, no new buildings, no raids. */
  alert: boolean;
}

export const createHomeThreat = (): HomeThreat => ({ bearing: 0, active: false, enemy: 0, alert: false });

export const ARRIVAL = {
  /** Fewer known units than this on their way are scouts, not an army (as FORCE_IN.homeBodyUnits). */
  body: 4,
  /** Known units farther from the capital than this are not looked at (m; the home alarm's forecast distance). */
  reachM: 2000,
  /** A unit is on its way to the capital when it moves and its course is within this of the direction to it (rad). */
  courseRad: 0.6,
  /** The town: who is this near has arrived (m). */
  townM: 220,
  /** The way on the ground over the straight line. */
  detour: 1.25,
} as const;

/** An enemy army on its way to a capital, from what is known of it: seconds until a body of it is there, how many units, and their middle. */
export interface HomeArrival { readonly etaS: number; readonly units: number; readonly at: { readonly x: number; readonly z: number } }

/**
 * WHEN IS IT HERE? The known hostile fighting units that have come through to `f`'s own ground (`ours`) and march on its capital; the time is that of the unit
 * that makes them a body (ARRIVAL.body), at the pace each has now. Null: none known on its way (or fewer than a body).
 * An estimate at this moment: who stops to fight is not in it until he goes on. Reads only; the HUD asks it of the mirror.
 */
export function homeArrival(world: World, f: number, ours: (p: V2) => boolean): HomeArrival | null {
  const c = world.hqPos(f);
  const on: { s: number; x: number; z: number }[] = [];
  for (const u of world.aliveUnits) {
    if (u.hp <= 0 || u.fixed || !u.moving || u.routing || u.primary === null || u.speedNow < 0.2 || !world.isHostile(f, u.owner)) continue;
    const d = dist(u.pos, c);
    if (d <= ARRIVAL.townM || d > ARRIVAL.reachM || !world.knows(f, u) || !ours(u.pos)) continue;
    const off = Math.abs(angleDiff(u.heading, headingTo(u.pos, c)));
    if (off > ARRIVAL.courseRad) continue;
    on.push({ s: ((d - ARRIVAL.townM) * ARRIVAL.detour) / u.speedNow, x: u.pos.x, z: u.pos.z });
  }
  if (on.length < ARRIVAL.body) return null;
  on.sort((a, b) => a.s - b.s);
  return { etaS: on[ARRIVAL.body - 1].s, units: on.length, at: { x: on.reduce((n, p) => n + p.x, 0) / on.length, z: on.reduce((n, p) => n + p.z, 0) / on.length } };
}
