import { runManual } from '../behavior';
import { isCommander } from '../formulas';
import { moveTo, stop } from '../movement';
import { musterDuty } from '../muster';
import { logisticsRules, rearmDuty } from '../settlements';
import { asked, type Answer } from './ask';
import { aims, type Ctx, type Proposer, type Want } from './unitContext';

/** The player's direct order and refit: each does its work step by step, so it is asked at every think. */

const as = (a: Answer | null, worth: number): Want | null => a && { to: a.to, status: a.status, worth, endsOn: ['broken'] };

const orders: Proposer = {
  by: 'orders.player', kind: 'orders', live: true,
  propose: ({ world, u }) => {
    if (!u.manual) return null;
    const a = asked(u, () => runManual(world, u));
    return a && { to: a.to, status: a.status, worth: 1, endsOn: [], ...aims(a.targetId) };
  },
};

const refit: Proposer = {
  by: 'refit.supply', kind: 'refit', live: true,
  propose: ({ world, u, target, task, act }: Ctx) => {
    if (u.fixed || target) return null;
    const muster = asked(u, () => musterDuty(world, u, moveTo, stop));
    if (muster) return as(muster, 1);
    // On the march of its group it stops for ammunition only when it is empty, never to top up.
    if (task?.purpose === 'move' && act?.p.by !== 'refit.supply' && u.ammo >= logisticsRules(world).rearm_below) return null;
    return as(asked(u, () => rearmDuty(world, u, moveTo, stop, isCommander(u.def))), 1);
  },
};

export const DUTY: readonly Proposer[] = [orders, refit];
