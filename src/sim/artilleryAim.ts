import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { moveScale } from './moveScale';

/**
 * 5.1 artillery aim at faster targets (moveScale.ts; .probe/5.1/duel, scale 1 / 2 / 3 to 1500 s, seeds 7 and 11).
 * With every unit twice as fast the lead rule kept its miss in metres on a straight course, yet shells within
 * splash of a moving target fell from 60-77 % to 46-52 % and the share of kills by guns from 18 % to 8 %: in the
 * same flight time a target now passes a bend, a bridge or the end of its march twice as often. So observers
 * lead along the target's ROUTE, ending where it ends, and guns prefer targets that stand (halted, assembling,
 * queued at a crossing) or stop before the shell arrives. Damage, splash, range and dispersion are unchanged.
 */
export const ARTY_AIM = {
  /** Score of a target that stands, or that a shell finds standing at the end of its route. */
  standBonus: 0.2,
  /** Score lost by a mover per 100 m it covers in the shell's flight, at most maxMovePenalty. */
  movePenaltyPer100M: 0.15,
  maxMovePenalty: 0.2,
  /** Flight time used while choosing (s): mortar and howitzer shells take 8-14 s. */
  flightS: 10,
} as const;

/** A/B switches (scripts and tests): `route` leads along the route, `pick` prefers standing targets. */
export const ARTY_AIM_AB = { route: true, pick: true };

/** Where `t` is after `way` m along its route from here (its end when that comes first). */
export function alongRoute(t: Unit, way: number): V2 {
  let left = way;
  let from: V2 = t.pos;
  for (let i = t.pathIdx; i < t.path.length; i++) {
    const to = t.path[i];
    const d = dist(from, to);
    if (d >= left) return d < 1e-6 ? { x: to.x, z: to.z } : { x: from.x + ((to.x - from.x) * left) / d, z: from.z + ((to.z - from.z) * left) / d };
    left -= d;
    from = to;
  }
  return { x: from.x, z: from.z };
}

/** Way left on the route of `t` (m), counted up to `cap`. */
function routeLeft(t: Unit, cap: number): number {
  let d = 0;
  let from: V2 = t.pos;
  for (let i = t.pathIdx; i < t.path.length && d < cap; i++) { d += dist(from, t.path[i]); from = t.path[i]; }
  return Math.min(d, cap);
}

/** Aim point `lead` m ahead of the moving target `t`: along its route, or straight on along its heading (switch off, no route). */
export function aimAhead(t: Unit, lead: number): V2 {
  if (ARTY_AIM_AB.route && t.pathIdx < t.path.length) return alongRoute(t, lead);
  return { x: t.pos.x + Math.cos(t.heading) * lead, z: t.pos.z + Math.sin(t.heading) * lead };
}

/** Score of `t` as an indirect-fire target for how predictable it is (combat.selectTarget). 0 at movement scale 1. */
export function standScore(world: World, t: Unit): number {
  if (!ARTY_AIM_AB.pick || moveScale(world) === 1) return 0;
  if (!t.moving) return ARTY_AIM.standBonus;
  const way = t.speedNow * ARTY_AIM.flightS;
  const left = routeLeft(t, way);
  if (!t.pathPartial && left < way * 0.5) return ARTY_AIM.standBonus;
  return -Math.min(ARTY_AIM.maxMovePenalty, (left / 100) * ARTY_AIM.movePenaltyPer100M);
}
