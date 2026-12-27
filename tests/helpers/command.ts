import { lookCommand, orderCommand } from '../../src/sim/groups/command6';
import type { ForcePlan } from '../../src/sim/groups/forcePlan';
import { orderForce, thinkForce as look } from '../../src/sim/groups/forcePlanInput';
import type { Faction } from '../../src/sim/types';
import type { World } from '../../src/sim/world';

/** A look of the force plan and its order at once (in the game the order is given COMMAND_TICKS later). */
export function thinkForce(world: World, f: Faction): ForcePlan | null {
  const plan = look(world, f);
  orderForce(world, f);
  return plan;
}

/** A whole second of a side's command at once. */
export function thinkCommand(world: World, f: Faction): void {
  lookCommand(world, f);
  orderCommand(world, f);
}
