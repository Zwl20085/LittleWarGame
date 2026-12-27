import { createHomeThreat, type HomeThreat } from './capitalState';
import type { SectorBoard } from './sectors';
import type { DefenceBoard } from './defenceTable';
import type { FireBoard } from './fireTable';
import { createTaskBoard, type TaskBoard } from './tasks';

/** What a side's HQ knows and keeps beside its force plan (Faction.forcePlan) and its battle groups. Plain data: it travels in the snapshot. */
export interface HighCommand {
  /** Command priority (orderPriority.ts): levels the player set on engineer jobs (key `job:<kind>:<id>`: a pontoon, a demolition, a repair, works). */
  levels?: Record<string, import('./orderPriority').Level>;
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
  return { homeThreat: createHomeThreat(), tasks: createTaskBoard() };
}


