import type { CommandBus } from './commands';
import { commandWaits } from './groups/command6';
import { step, type Match } from './sim';

/**
 * Debug fast-forward (QA scripts): run `match` until its tick reaches `target` (an absolute tick),
 * the match ends, or `budgetMs` of wall time is spent. Queued commands are applied each tick, as
 * in normal play; effects are dropped (nothing renders them). No-op when already at or past
 * `target`. Returns the ticks run. The tick reached does not depend on how many ticks had run
 * before, so two loads fast-forwarded to the same target hold the same state. It stops early where a tick waits for the
 * staff's thread (command6.commandWaits: only in the worker, which waits and goes on).
 */
export function runToTick(match: Match, bus: CommandBus, target: number, budgetMs: number): number {
  const w = match.world;
  const t0 = performance.now();
  let n = 0;
  while (w.tick < target && !w.result && !commandWaits(w) && performance.now() - t0 < budgetMs) {
    bus.flush(match);
    step(match);
    if (w.fx.length > 3000) w.fx.length = 0;
    n++;
  }
  w.fx.length = 0;
  return n;
}
