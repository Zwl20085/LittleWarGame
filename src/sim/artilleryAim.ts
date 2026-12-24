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
  /**
   * 6.0 mass aim: enemies within this share of the burst radius of a standing target pull the aim point to their middle,
   * by at most massShiftM. A lone or spread squad pulls nothing: spreading out is the counter.
   */
  massR: 1,
  massShiftM: 12,
  /**
   * 6.0 a broken unit is running: a shell at it is worth this share (combat.shellWorth). Guns finished off squads the
   * rifles had already broken (21 of the 25 mortar kills of the first 5 minutes); now their rounds go to troops that stand.
   */
  brokenWorth: 0,
  /**
   * 6.0 … and one at a unit on the move this share: a lone squad or crew on the march is not worth a shell, a column or a
   * crowd on the move is (ARTY.minWorth, combat.clusterBonus). Spreading out and moving is the answer to artillery.
   */
  movingWorth: 0.5,
  /** 6.0 … for a mortar, whose bomb is cheap: it does fire at a lone squad on the move while it has ammunition. */
  movingWorthMortar: 0.7,
  /**
   * 6.0 a gun crew (MG, AT gun, mortar, howitzer) has half the men of a rifle squad, so a burst finds half as many of
   * them: share of a shell's blast it takes. It took the whole of it (a rifle squad deployed on its frontage takes about
   * a third, squadFrontage.ts), and howitzers killed next to nothing but MG and AT crews.
   */
  crewBlast: 0.4,
  /**
   * 6.0 a howitzer keeps its rapid fire for a concentration: at a target with none of its own within 25 m
   * (combat.clusterBonus) its interval is this many times as long, except in the storm of a capital. 38 of 52 squads the
   * howitzers killed in the mid-war lab stood alone. 1: off.
   */
  soloInterval: 4,
  /**
   * 6.0 a gun with a target sets up where it stands instead of walking on to its height post (tacticsCrew.walkToHeight,
   * toLocalHeight) when that is farther than walkM; and it moves on after `salvos` rounds from one place. A mortar crew
   * walks at 1 m/s: on hilly ground it spent 55 % of the time with an enemy in range on its way to a height, target
   * chosen, and a hop of up to 80 m after every 27 s of fire took longer than the fire. Howitzers: as before.
   */
  stay: { mortar: { walkM: 15, salvos: 16 }, howitzer: { walkM: Infinity, salvos: 6 } } as Readonly<Record<string, { readonly walkM: number; readonly salvos: number }>>,
  /** Flight time used while choosing (s): mortar and howitzer shells take 8-14 s. */
  flightS: 10,
} as const;

/**
 * A/B switches (scripts and tests): `route` leads along the route, `pick` prefers standing targets. 6.0: `memory` lays
 * the guns on the place where a target out of sight was last seen, not on where it really is; `mass` lays them on the
 * middle of the enemies round the target (massAim); `stay` = ARTY_AIM.stay.
 */
export const ARTY_AIM_AB = { route: true, pick: true, memory: true, mass: true, stay: true };

/** ARTY_AIM.stay for this gun (the howitzer's row, as every gun before 6.0, with the switch off). */
export const gunStay = (u: Unit): { readonly walkM: number; readonly salvos: number } => (ARTY_AIM_AB.stay && ARTY_AIM.stay[u.def.id]) || ARTY_AIM.stay.howitzer;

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

const SC_MASS: Unit[] = [];

/** 6.0: aim point on the middle of the standing enemies the burst can reach round the standing target `t` (`owner`: the gun's side). */
export function massAim(world: World, owner: number, t: Unit, blastM: number): V2 {
  if (!ARTY_AIM_AB.mass || t.moving) return t.pos;
  const r = blastM * ARTY_AIM.massR;
  let x = 0;
  let z = 0;
  let n = 0;
  for (const o of world.spatial.query(t.pos.x, t.pos.z, r, SC_MASS)) {
    if (o.hp <= 0 || o.moving || o.def.kind === 'vehicle' || !world.isHostile(owner, o.owner) || !world.knows(owner, o)) continue;
    x += o.pos.x;
    z += o.pos.z;
    n++;
  }
  if (n < 2) return t.pos;
  const dx = x / n - t.pos.x;
  const dz = z / n - t.pos.z;
  const d = Math.hypot(dx, dz);
  const k = d > ARTY_AIM.massShiftM ? ARTY_AIM.massShiftM / d : 1;
  return { x: t.pos.x + dx * k, z: t.pos.z + dz * k };
}

/** 6.0: factor on what a shell at `t` is worth (brokenWorth, movingWorth). */
export const steadyWorth = (t: Unit, mortar = false): number => (t.routing || t.behavior === 'retreat' ? ARTY_AIM.brokenWorth : !t.moving ? 1 : mortar ? ARTY_AIM.movingWorthMortar : ARTY_AIM.movingWorth);

/** 6.0: factor on a shell's blast at `u` (crewBlast). */
export const crewBlastMul = (u: Unit): number => (u.def.kind === 'crew' && !u.fixed ? ARTY_AIM.crewBlast : 1);

/** Score of `t` as an indirect-fire target for how predictable it is (combat.selectTarget). 0 at movement scale 1. */
export function standScore(world: World, t: Unit): number {
  if (!ARTY_AIM_AB.pick || moveScale(world) === 1) return 0;
  if (!t.moving) return ARTY_AIM.standBonus;
  const way = t.speedNow * ARTY_AIM.flightS;
  const left = routeLeft(t, way);
  if (!t.pathPartial && left < way * 0.5) return ARTY_AIM.standBonus;
  return -Math.min(ARTY_AIM.maxMovePenalty, (left / 100) * ARTY_AIM.movePenaltyPer100M);
}
