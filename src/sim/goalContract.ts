import { countGoal, goalRole } from './goalCounters';
import { goalFresh, openGoal, type GoalRecord } from './goalState';
import { MOVE_CONTRACT_AB } from './goalTable';
import { standPoint, type StandOpts, type StandPoint } from './standPoint';
import type { Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/** The capture circle a goal of the occupy role is judged by (goalCounters.ts), or null. */
function captureOf(world: World, u: Unit): GoalRecord['capture'] {
  if (u.opRole !== 'occupy' || u.opObjective === null) return null;
  const o = world.objectives.find((x) => x.id === u.opObjective);
  return o ? { x: o.pos.x, z: o.pos.z, r: o.radius } : null;
}

/**
 * moveTo's order `wanted` (5.2): its stand point, looked up once and kept while the order stands, and its goal record
 * opened or resumed. `byRail`: a train takes the unit part of the way, so where it stands now says nothing about the goal's ground.
 */
export function contractFor(world: World, u: Unit, wanted: V2, opts: StandOpts | undefined, byRail: boolean): StandPoint {
  const g = u.goal;
  if (g && g.walking && !byRail && goalFresh(world, g, wanted, opts?.withinM)) return { point: g.point, verdict: g.verdict, movedM: g.movedM };
  const sp: StandPoint = byRail ? { point: { x: wanted.x, z: wanted.z }, verdict: 'ok', movedM: 0 } : standPoint(world, u, wanted, opts);
  if (!MOVE_CONTRACT_AB.goal) return sp;
  const role = goalRole(u);
  if (openGoal(world, u, wanted, sp, opts?.withinM, captureOf(world, u), role)) countGoal(world, u, g, role);
  return sp;
}
