import { warStep, warWaits, type War } from '../../src/sim/war';
import { WarRecorder } from '../lab/record/recorder';
import { WarProbe, type WarResult } from './probe';

/**
 * A war without a screen and those who watch it. These functions are made into the Rust core along with src/sim/war.ts (core/compiler/main.ts):
 * a second of the war and all that is counted in it cross the border as one call. war.ts runs them in either core, and the war is the same.
 */
export interface Watched {
  readonly war: War;
  readonly probe: WarProbe;
  readonly rec: WarRecorder | null;
  /** The last whole second that was looked at. */
  last: number;
  /** One more who looks after every tick (the fires meter: in TypeScript only). */
  each: (() => void) | null;
}
/** What `watchSecond` came to: a second is over or the staff is asked something, the next tick waits for the staff, the war is over (or as long as it was to be). */
export const WATCH = { more: 0, waits: 1, over: 2 } as const;

/** Before the first tick. `binS`: of the recorder (0: as long as suits the war). */
export function watchWar(war: War, untilS: number, record: boolean, binS: number): Watched {
  const w = war.match.world;
  return { war, probe: new WarProbe(w), rec: record ? (binS > 0 ? new WarRecorder(w, untilS, binS) : new WarRecorder(w, untilS)) : null, last: -1, each: null };
}

export function watchSecond(x: Watched, untilS: number): number {
  const w = x.war.match.world;
  while (w.time < untilS && !w.result) {
    if (warWaits(x.war)) return WATCH.waits;
    const now = w.time;
    warStep(x.war);
    w.fx.length = 0;
    x.probe.tick(now);
    x.each?.();
    x.rec?.tick();
    const s = Math.floor(w.time);
    if (s !== x.last) { x.last = s; x.probe.second(s); return WATCH.more; }
    if (x.war.asks.length > 0) return WATCH.more;
  }
  return WATCH.over;
}

export function watchResult(x: Watched, seed: number): WarResult {
  const out = x.probe.result(seed);
  return x.rec ? { ...out, record: x.rec.result(seed) } : out;
}
