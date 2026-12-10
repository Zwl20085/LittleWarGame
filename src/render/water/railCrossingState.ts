import { railGapRange, type BridgePlan } from './bridgeLayout';
import type { BridgeLook } from './bridgeStates';

/**
 * Rail crossing state for railField (water stage 3): railField draws the track over each of its
 * river crossings and needs to know when the bridge under it has fallen or is being repaired.
 * The control is injected (`RailCrossingSync`), so wiring railField's API is one line in
 * waterArt.ts; until it exists the sync is a no-op.
 */
export type CrossingState = 'intact' | 'broken' | 'repairing';

/** The fallen span within a crossing: fractions from its first end (railField's CrossingGap). */
export interface CrossingGapRange {
  readonly from: number;
  readonly to: number;
}

/** railField's per-crossing control: crossing index (railCrossings() order), state, repair 0..1, gap. */
export type SetCrossingState = (index: number, state: CrossingState, progress: number, gap?: CrossingGapRange) => void;

export interface CrossingStateOut {
  readonly state: CrossingState;
  readonly progress: number;
  readonly gap?: CrossingGapRange;
}

/**
 * `plan` (the intact rail plan): broken and repairing carry the fallen span's range, so railField
 * keeps the track on both intact spans; progress is the plain repair across the gap, the same
 * front as the timber span.
 */
export function crossingStateFor(l: BridgeLook, plan?: BridgePlan): CrossingStateOut {
  if (l.state !== 2) return { state: 'intact', progress: 0 };
  const gap = plan ? railGapRange(plan) ?? undefined : undefined;
  if (l.repair <= 0) return gap ? { state: 'broken', progress: 0, gap } : { state: 'broken', progress: 0 };
  return gap ? { state: 'repairing', progress: l.repair, gap } : { state: 'repairing', progress: l.repair };
}

/** For each railField crossing, the index of the rail plan centred within 15 m of it (-1: none). */
export function matchCrossings(
  crossings: readonly { readonly x0: number; readonly z0: number; readonly x1: number; readonly z1: number }[],
  plans: readonly { readonly type: string; readonly x: number; readonly z: number }[],
): number[] {
  return crossings.map((c) => {
    const x = (c.x0 + c.x1) / 2;
    const z = (c.z0 + c.z1) / 2;
    let best = -1;
    let bd = 15;
    plans.forEach((p, k) => {
      if (p.type !== 'rail') return;
      const d = Math.hypot(p.x - x, p.z - z);
      if (d <= bd) { bd = d; best = k; }
    });
    return best;
  });
}

/** Sends railField the state of each crossing, only when it changed. */
export class RailCrossingSync {
  private sent: string[] = [];

  constructor(private readonly set: SetCrossingState | null) {}

  /** `planOf[i]`: plan index of crossing i (-1: none, drawn intact); `looks`, `plans` (intact): by plan index. */
  apply(planOf: readonly number[], looks: readonly BridgeLook[], plans: readonly BridgePlan[] = []): void {
    if (!this.set) return;
    planOf.forEach((k, i) => {
      const s: CrossingStateOut = k >= 0 && looks[k] ? crossingStateFor(looks[k], plans[k]) : { state: 'intact', progress: 0 };
      const key = `${s.state}:${s.progress}:${s.gap ? `${s.gap.from.toFixed(3)}-${s.gap.to.toFixed(3)}` : ''}`;
      if (this.sent[i] === key) return;
      // An index never sent is intact in railField: no call.
      if (this.sent[i] === undefined && s.state === 'intact') { this.sent[i] = key; return; }
      this.sent[i] = key;
      if (s.gap) this.set?.(i, s.state, s.progress, s.gap);
      else this.set?.(i, s.state, s.progress);
    });
  }

  /**
   * railField rebuilt its crossing list. It keeps each index's last state across the rebuild, so
   * `sent` stays as railField's own view: an index whose crossing is now intact is sent intact.
   */
  reset(): void {
    // Nothing to forget: railField does not clear its per-index states.
  }
}
