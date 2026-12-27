import { createHomeThreat, type HomeThreat } from './capitalState';
import type { SectorBoard } from './sectors';
import type { DefenceBoard } from './defenceTable';
import type { FireBoard } from './fireTable';
import { createTaskBoard, type TaskBoard } from './tasks';

/** What a side's HQ knows and keeps beside its force plan (Faction.forcePlan) and its battle groups. Plain data: it travels in the snapshot. */
export interface HighCommand {
  /** Command priority (orderPriority.ts): levels the player set on engineer jobs (key `job:<kind>:<id>`: a pontoon, a demolition, a repair, works). */
  levels?: Record<string, import('./orderPriority').Level>;
  /** Army fullness pop / popCap (0 … 1), refreshed with the doctrine's stance (groups/doctrineInput.ts). */
  fullness: number;
  /** Decisive offensive: enemy faction whose capital the plan goes for (-1 = none; groups/forcePlanInput.ts). */
  finishTarget: number;
  /** The threat to the capital (capitalState.ts). */
  homeThreat: HomeThreat;
  /** The player's arrows (tasks.ts). */
  tasks: TaskBoard;
  /** 6.0: the sectors of the front (sectors.ts; created on first use). */
  sectors?: SectorBoard;
  /** 6.0: the threat records (defence.ts; created on first use). */
  defence?: DefenceBoard;
  /** 6.0 stage E: the artillery groups' batteries and fire missions (fireMission.ts; created on first use). */
  fire?: FireBoard;
}

export function createHighCommand(): HighCommand {
  return { fullness: 0, finishTarget: -1, homeThreat: createHomeThreat(), tasks: createTaskBoard() };
}


