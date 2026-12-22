import type { World } from './world';

/**
 * 5.1 movement-speed scale in the sim (data/moveScale.ts scales `def.speed` itself). Tables written for
 * scale 1 stay as they are; code that waits for walkers reads its clock through `marchClock`, so a wait
 * that means "time for them to walk here" shrinks by the scale, and speeds kept in tables are multiplied.
 * Times that are not walking (digging, boarding, setting up, fighting, alarms) are left alone on purpose.
 */
export const moveScale = (world: World): number => world.data.moveScale ?? 1;

/** `elapsed` seconds in march time: how long a scale-1 walker would have needed for the same way. */
export const marchClock = (world: World, elapsed: number): number => elapsed * moveScale(world);

/**
 * How far to lay ahead of a target that will have moved `travel` m when the round arrives: `lead1` is the
 * lead rule at scale 1 as a function of the travel at scale 1. What is not led stays what it was at scale
 * 1 (the same miss in metres), so faster targets are neither harder nor easier to hit than before.
 */
export function scaledLead(travel: number, scale: number, lead1: (travel1: number) => number): number {
  const t1 = travel / scale;
  return travel - t1 + lead1(t1);
}
