/**
 * 6.0 THE LEVEL OF A COMMAND: low, normal, high, urgent (default normal). The player sets it (command `setPriority`).
 * This module imports nothing of the sim.
 */
export type Level = 'low' | 'normal' | 'high' | 'urgent';
export const LEVELS: readonly Level[] = ['low', 'normal', 'high', 'urgent'];

export const ORDER_PRIORITY = {
  level: { low: 0, normal: 1, high: 2, urgent: 3 } as Record<Level, number>,
  /** Scarce supply: a party's score for the next truck is multiplied by this for its command's level (convoy.pickMission). */
  supplyShare: { low: 0.7, normal: 1, high: 1.3, urgent: 1.7 } as Record<Level, number>,
};

export const levelNum = (l: Level | undefined): number => ORDER_PRIORITY.level[l ?? 'normal'];
export const isLevel = (x: unknown): x is Level => typeof x === 'string' && (LEVELS as readonly string[]).includes(x);
export const nextLevel = (l: Level | undefined): Level => LEVELS[(LEVELS.indexOf(l ?? 'normal') + 1) % LEVELS.length];
