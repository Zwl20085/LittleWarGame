import type { BattleGroup, GroupTask } from '../../src/sim/groups/contracts';
import { planForce, type ForcePlan, type PlanInput, type PlanMemory } from '../../src/sim/groups/forcePlan';
import { execGroup, type ExecView } from '../../src/sim/groups/groupExec';
import { tellPlan } from '../../src/sim/groups/handOver';
import type { World } from '../../src/sim/world';

/**
 * 6.0: THE REAL HAND-OVER for tests with hand-made groups and no World: plan -> handOver.tellPlan -> battleGroups.setTask -> (when a
 * view is given) groupExec.execGroup. A test that writes a plan's tasks into the groups itself does
 * not see what the way down leaves out: a sector that slid, a relief, a task told twice.
 *
 * `HandWorld` is what setTask reads of a world: the clock, and each side's register (task numbers).
 */
export type HandWorld = Pick<World, 'factions' | 'time'>;
export const handWorld = (sides = 4): HandWorld => ({ time: 0, factions: Array.from({ length: sides }, () => ({})) }) as unknown as HandWorld;

/**
 * One look of the plan, told the real way. `states` 'hand' (default): the states of the groups are the test's own business, so that
 * a new task does not set them back to `gathering`; 'real': as in the game.
 */
export function planAndTell(w: HandWorld, inp: PlanInput, m: PlanMemory, states: 'hand' | 'real' = 'hand'): ForcePlan {
  (w as { time: number }).time = inp.now;
  const plan = planForce({ ...inp, taskIds: (m.regIds ??= {}) }, m);
  tell(w, inp.groups, plan, m, states);
  return plan;
}

/** A table (planned or written by hand) into the groups. Returns how many of them have another task now (number or revision; `go` alone is none). */
export function tell(w: HandWorld, groups: readonly BattleGroup[], plan: Pick<ForcePlan, 'tasks' | 'refill'> | Map<number, GroupTask>, m: PlanMemory, states: 'hand' | 'real' = 'hand'): number {
  const was = new Map(groups.map((g) => [g.id, { state: g.state, reason: g.reason, stateAt: g.stateAt }]));
  const had = new Map(groups.map((g) => [g.id, g.task && `${g.task.id}:${g.task.revision}`]));
  tellPlan(w, groups, plan instanceof Map ? { tasks: plan, refill: new Map() } : plan, m);
  if (states === 'hand') for (const g of groups) Object.assign(g, was.get(g.id));
  return groups.filter((g) => had.get(g.id) !== (g.task && `${g.task.id}:${g.task.revision}`)).length;
}

/** … and the executor's look at each group on what it was told. */
export const execute = (view: (g: BattleGroup) => ExecView, groups: readonly BattleGroup[]): void => { for (const g of groups) execGroup(view(g), g); };
