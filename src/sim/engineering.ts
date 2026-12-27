import type { Fort } from './types';
import type { World } from './world';
import { layDeck } from './pontoonDeck';
import { completeRepair } from './bridgeRepair';


/**
 * Field engineering (user request): engineers bridge rivers where a group's direct route is
 * blocked and no bridge/ford is reasonably close. A pontoon is a work site on the river; when
 * finished it becomes a real crossing (terrain + navigation updated for everyone).
 */
export const PONTOON = {
  costM: 15, // × army scale
  workSeconds: 70,
  /** 6.0 stage C: a pontoon is fragile (it was 900 and, once finished, could not be destroyed at all; pontoon.ts sinks it now). */
  hp: 320,
  width: 9,
  maxSpan: 70,
} as const;

/** Finished pontoon: terrain becomes a deck-height road across the water; paths refresh. */
export function completeBridge(world: World, fort: Fort): void {
  if (fort.repairOf !== undefined) {
    completeRepair(world, fort);
    return;
  }
  if (!fort.start || !fort.end) return;
  // 6.0: laid through pontoonDeck.ts, which keeps the river's cells so a destroyed pontoon gives them back (pontoon.ts).
  layDeck(world, fort.id, fort.start, fort.end, PONTOON.width);
  world.note(fort.owner, 'log.bridgeBuilt', {}, 'info');
}
