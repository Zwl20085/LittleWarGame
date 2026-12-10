/** Camera shake amplitude lost per second. */
export const SHAKE_DECAY = 1.5;

/**
 * Next camera shake amplitude. It decays with the sim clock while the war runs; when the war is
 * paused (sim dt 0) it decays on real time, so a paused frame does not keep the camera shaking
 * (which made every view-dependent system rebuild each paused frame). Non-finite or negative
 * clock steps count as none.
 */
export function decayShake(shake: number, simDt: number, realDt: number): number {
  const sim = Number.isFinite(simDt) && simDt > 0 ? simDt : 0;
  const real = Number.isFinite(realDt) && realDt > 0 ? realDt : 0;
  const step = sim > 0 ? sim : real;
  return Math.max(0, shake - step * SHAKE_DECAY);
}
