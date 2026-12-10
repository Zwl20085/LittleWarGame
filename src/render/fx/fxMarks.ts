/**
 * Effects time per frame behind the existing `?perf` flag (as units/syncMarks.ts): handleAll +
 * syncProjectiles + update of FxRouter, split into frames on which simulation effect events arrived
 * (the first frame after a snapshot) and the others. Read by scripts through `window.__fxMarks`;
 * with the flag off every call site is a branch on a constant.
 */
export const FX_MARKS_ON = typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf');

export interface FxMarks {
  snapFrames: number;
  snapMs: number;
  otherFrames: number;
  otherMs: number;
  /** Off-screen transient events dropped (tracers, muzzles, ricochets). */
  dropped: number;
  /** Most events waiting in the spawn queue at a frame end. */
  maxQueued: number;
}

export const fxMarks: FxMarks = { snapFrames: 0, snapMs: 0, otherFrames: 0, otherMs: 0, dropped: 0, maxQueued: 0 };

export function resetFxMarks(): void {
  fxMarks.snapFrames = 0; fxMarks.snapMs = 0; fxMarks.otherFrames = 0; fxMarks.otherMs = 0; fxMarks.dropped = 0; fxMarks.maxQueued = 0;
}

if (FX_MARKS_ON) Object.assign(globalThis, { __fxMarks: fxMarks, __fxMarksReset: resetFxMarks });
