import type { HitSlots } from './hitSlots';

/** Burn level change per second (a full level in 2 s). */
const RATE = 0.5;

/**
 * Burn levels of buildings (fx town fires) eased toward their targets, so a house goes from
 * scorched to burnt through, or back to cold, over about 2 s instead of switching (5.0 Phase 5).
 * The current value lives in the hit table header (HitSlots.setBurn), uploaded as it changes.
 */
export class BurnFades {
  private readonly targets = new Map<number, number>();

  constructor(private readonly hits: HitSlots) {}

  set(k: number, level: number): void {
    this.targets.set(k, Math.max(0, Math.min(2, level)));
  }

  /** Buildings still fading. */
  get active(): number {
    return this.targets.size;
  }

  /** Advance by dt seconds. */
  step(dt: number): void {
    if (this.targets.size === 0 || !(dt > 0)) return;
    for (const [k, t] of this.targets) {
      const cur = this.hits.burnOf(k);
      const d = t - cur;
      const v = Math.abs(d) <= RATE * dt ? t : cur + Math.sign(d) * RATE * dt;
      this.hits.setBurn(k, v);
      if (v === t) this.targets.delete(k);
    }
  }
}

/**
 * Clock of the fire glow and burn fades: real time (ms from `now`), or a pinned time in seconds
 * for frozen frames (captures). While pinned, and on the first tick after unpinning, dt is 0, so
 * no fade advances between two captures of one frame.
 */
export class FireClock {
  private pinned: number | null = null;
  private last = -1;

  constructor(private readonly now: () => number = () => performance.now()) {}

  pin(t: number | null): void {
    this.pinned = t;
    this.last = -1;
  }

  /** Current time (s) and the step since the last tick (s, capped at 0.1). */
  tick(): { t: number; dt: number } {
    if (this.pinned !== null) return { t: this.pinned, dt: 0 };
    const ms = this.now();
    const dt = this.last >= 0 ? Math.min(0.1, (ms - this.last) / 1000) : 0;
    this.last = ms;
    return { t: ms / 1000, dt };
  }
}
