import type { SoundId } from './recipes';

/**
 * Impact ducking: a heavy report or burst close to the listener briefly pushes the other
 * effects and the music down (a few dB for about 300 ms), the way the ear and a broadcast
 * mix both react to a big blast. Pure table + curve; the Mixer schedules it.
 */
export const IMPACT_DUCK = {
  /** Depth (dB) per sound that triggers a duck. */
  depthDb: {
    howReport: -3.5,
    expHeavy: -4,
    bridgeBlow: -4,
    brewUp: -3,
    cannonH: -3,
    expMedium: -3,
  } as Partial<Record<SoundId, number>>,
  /** Only near-bus plays at or above this request gain duck (a close, loud event). */
  minGain: 0.45,
  /** Full depth at this request gain; linear in between. */
  fullGain: 0.8,
  attackS: 0.015,
  holdS: 0.08,
  releaseS: 0.22,
} as const;

/** Duck gain (linear, 1 = none) for a play of `id` at request gain `gain` on `bus` (pure). */
export function impactDuckGain(id: SoundId, gain: number, bus: string): number {
  const d = IMPACT_DUCK.depthDb[id];
  if (d === undefined || bus !== 'near' || gain < IMPACT_DUCK.minGain) return 1;
  const k = Math.min(1, (gain - IMPACT_DUCK.minGain) / (IMPACT_DUCK.fullGain - IMPACT_DUCK.minGain));
  return Math.pow(10, (d * (0.5 + 0.5 * k)) / 20);
}

/** Schedule one dip on `p` starting at `at` (deeper dips win over a dip already running). */
export function scheduleDuck(p: AudioParam, at: number, g: number): void {
  if (g >= 0.999) return;
  const now = Math.max(at, 0);
  const cur = Math.min(1, p.value);
  const depth = Math.min(g, cur);
  p.cancelScheduledValues(now);
  p.setValueAtTime(cur, now);
  p.linearRampToValueAtTime(depth, now + IMPACT_DUCK.attackS);
  p.setValueAtTime(depth, now + IMPACT_DUCK.attackS + IMPACT_DUCK.holdS);
  p.linearRampToValueAtTime(1, now + IMPACT_DUCK.attackS + IMPACT_DUCK.holdS + IMPACT_DUCK.releaseS);
}
