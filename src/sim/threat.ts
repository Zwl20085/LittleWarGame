import { isSupplyTruck } from './formulas';
import type { Unit } from './types';
import type { World } from './world';

/** Is this unit a threat to `side`? An enemy's, alive, and not on his way home under the side's own safe conduct (pacts.ts). */
export const isThreat = (world: World, side: number, u: Unit): boolean => u.hp > 0 && u.passOf !== side && world.isHostile(side, u.owner);

/** …and one that can shoot (no truck). */
export const isArmedThreat = (world: World, side: number, u: Unit): boolean => isThreat(world, side, u) && u.primary !== null && !isSupplyTruck(u.def);
