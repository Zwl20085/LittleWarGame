import type { Unit } from '../types';
import type { V2 } from '../vec';

/**
 * 6.0 unit actions (unitAction.ts): asks a piece of proved fighting knowledge where it WOULD send the unit. While it is
 * asked, `moveTo` and `stop` for that unit are only written down here; the unit does not move, and its status and target
 * stay as they were. So the old judgement serves as a proposer without being the one that moves the unit.
 */
export interface Answer { readonly to: V2 | null; readonly status: string; readonly targetId: number | null }

let asking: { readonly u: Unit; to: V2 | null } | null = null;

/** movement.moveTo / stop: is `u` only being asked? Then the answer is noted and nothing else happens. */
export function noted(u: Unit, to: V2 | null): boolean {
  if (asking === null || asking.u !== u) return false;
  asking.to = to ? { x: to.x, z: to.z } : null;
  return true;
}

/** What `fn` wants of `u`; null: it does not take it (it returned false). */
export function asked(u: Unit, fn: () => boolean): Answer | null {
  const status = u.status;
  const target = u.targetId;
  const outer = asking;
  const mine = { u, to: null as V2 | null };
  asking = mine;
  try {
    return fn() ? { to: mine.to, status: u.status, targetId: u.targetId } : null;
  } finally {
    asking = outer;
    u.status = status;
    u.targetId = target;
  }
}
