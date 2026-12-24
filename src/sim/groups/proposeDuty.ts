import { runManual } from '../behavior';
import { repairDuty } from '../bridgeRepair';
import { engineerDuty } from '../engineerJobs';
import { isCommander } from '../formulas';
import { moveTo, stop } from '../movement';
import { musterDuty } from '../muster';
import { rearmDuty } from '../settlements';
import { transportDuty } from '../transportjobs';
import { asked, type Answer } from './ask';
import type { Ctx, Proposer, Want } from './unitContext';

/** The player's direct order, refit and works: each does its work step by step, so it is asked at every think. */

const as = (a: Answer | null, worth: number): Want | null => a && { to: a.to, status: a.status, worth, endsOn: ['broken'] };

const orders: Proposer = {
  by: 'orders.player', kind: 'orders', live: true,
  propose: ({ world, u }) => {
    if (!u.manual) return null;
    const a = asked(u, () => runManual(world, u));
    return a && { to: a.to, status: a.status, worth: 1, endsOn: [], targetId: a.targetId };
  },
};

const refit: Proposer = {
  by: 'refit.supply', kind: 'refit', live: true,
  propose: ({ world, u, target }: Ctx) => (u.fixed || target ? null : as(asked(u, () => musterDuty(world, u, moveTo, stop) || rearmDuty(world, u, moveTo, stop, isCommander(u.def))), 1)),
};

const work: Proposer = {
  by: 'work.engineer', kind: 'work', live: true,
  propose: ({ world, u }: Ctx) => (u.def.id !== 'engineer' ? null : as(asked(u, () => transportDuty(world, u) || repairDuty(world, u) || engineerDuty(world, u)), 1)),
};

export const DUTY: readonly Proposer[] = [orders, refit, work];
export const REFIT_WORK: readonly Proposer[] = [refit, work];
