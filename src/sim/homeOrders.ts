import type { Front } from './types';
import type { V2 } from './vec';

/**
 * Saved orders of fronts recalled to the capital (fronts.ts), moved out of homeguard.ts (size limit;
 * homeguard re-exports them).
 */

/** Recalled to the capital (new graded rule or the old all-or-nothing one). */
export const defendingHome = (s: Front): boolean => s.reason === 'reason.defendCity' || s.reason === 'reason.homeDefence';

interface SavedOrders { targetPos: V2; targetObjective: string | null; targetCity: number | null; rally: V2; lastRetarget: number }
const saved = new WeakMap<Front, SavedOrders>();

/** Remember a group's orders before it is recalled (first recall only). */
export function saveOrders(s: Front): void {
  if (saved.has(s) || defendingHome(s)) return;
  saved.set(s, { targetPos: { ...s.targetPos }, targetObjective: s.targetObjective, targetCity: s.targetCity, rally: { ...s.rally }, lastRetarget: s.lastRetarget });
}

/** Give a released group its old orders back (returns false if it had none saved). */
export function restoreOrders(s: Front): boolean {
  const o = saved.get(s);
  if (!o) return false;
  saved.delete(s);
  s.targetPos = { ...o.targetPos };
  s.targetObjective = o.targetObjective;
  s.targetCity = o.targetCity;
  s.rally = { ...o.rally };
  s.lastRetarget = o.lastRetarget;
  return true;
}

/** Drop a front's saved orders (a new order for it voids them). */
export function forgetOrders(s: Front): void {
  saved.delete(s);
}
