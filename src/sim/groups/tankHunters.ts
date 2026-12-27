import { housedIn, leaveHouse } from '../shelter';
import { hunts, huntStep } from '../tankHunt';
import type { Ctx, Proposer } from './unitContext';

/** Squads with a launcher go after a tank that is alone in a town or wood (tankHunt.ts). */

/** Does this squad go after the tank it knows of? It has a place to fire from, and no order to leave. */
export const mayHunt = (c: Ctx): boolean =>
  c.u.def.kind === 'infantry' && !c.u.fixed && !c.housed && !c.crossing && c.task?.purpose !== 'withdraw' && hunts(c.world, c.u, c.sn.tank) && huntStep(c.world, c.u, c.sn.tank) !== null;

export const hunt: Proposer = {
  by: 'fight.hunt', kind: 'fight', live: true,
  propose: (c) => {
    if (!mayHunt(c)) return null;
    const to = huntStep(c.world, c.u, c.sn.tank!);
    if (to === 'here' || to === null) return { to: null, status: 'status.engaging', worth: 2, endsOn: ['broken', 'taskChanged'] };
    if (housedIn(c.world, c.u) >= 0) leaveHouse(c.world, c.u);
    return { to, status: 'status.huntsTank', worth: 2, endsOn: ['broken', 'taskChanged'] };
  },
};
