import { repairDuty } from '../bridgeRepair';
import { engineerDuty } from '../engineerJobs';
import { transportDuty } from '../transportjobs';
import { asked } from './ask';
import type { Proposer } from './unitContext';

/** Works: each does its job step by step, so it is asked at every think (`live`). */

const engineer: Proposer = {
  by: 'work.engineer', kind: 'work', live: true,
  propose: ({ world, u }) => {
    if (u.def.id !== 'engineer') return null;
    const a = asked(u, () => transportDuty(world, u) || repairDuty(world, u) || engineerDuty(world, u));
    return a && { to: a.to, status: a.status, worth: 1, endsOn: ['broken'] };
  },
};

export const WORK: readonly Proposer[] = [engineer];
