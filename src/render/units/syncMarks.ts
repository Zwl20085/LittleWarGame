/**
 * Sub-marks inside UnitViews.sync (units stage 12), behind the existing `?perf` flag: per-frame
 * time per part, accumulated with performance.now() (no per-unit performance.measure entries,
 * which would allocate thousands of objects a frame). With the flag off every call site is a
 * branch on a constant and costs nothing measurable. Read by the timing scripts through
 * `window.__unitMarks` (totals since the last reset, plus the frame count).
 */
export const MARKS_ON = typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf');

/** The parts of a sync, in the order they run. */
export const MARK_NAMES = ['begin', 'interp', 'cull', 'skip', 'ground', 'hardware', 'convoy', 'squadPlace', 'squadArt', 'squadOther', 'rings', 'stamp', 'forget', 'corpses4x', 'artEnd', 'batchEnd'] as const;
export type MarkName = (typeof MARK_NAMES)[number];

export interface UnitMarks {
  frames: number;
  readonly ms: Record<MarkName, number>;
}

function fresh(): UnitMarks {
  return { frames: 0, ms: Object.fromEntries(MARK_NAMES.map((n) => [n, 0])) as Record<MarkName, number> };
}

export const marks: UnitMarks = fresh();
if (MARKS_ON) Object.assign(globalThis, { __unitMarks: marks, __unitMarksReset: (): void => resetMarks() });

/**
 * Per-unit parts are timed for one unit in SAMPLE (by id) and counted SAMPLE times: two
 * performance.now() per part per unit for every unit distorted what they measured (lead, 04:1x).
 * Per-frame parts (outside the unit loop) are timed every frame with weight 1.
 */
export const SAMPLE = 16;
let on = true;
let weight = 1;

/** Inside the unit loop: time this unit (sampled) or not. */
export function sampleUnit(id: number): void {
  on = (id & (SAMPLE - 1)) === 0;
  weight = SAMPLE;
}

/** Outside the unit loop: time everything, weight 1. */
export function sampleAll(): void {
  on = true;
  weight = 1;
}

/** Is the current unit timed (marks on and sampled)? */
export function marking(): boolean {
  return MARKS_ON && on;
}

/** Weight of the current samples (SAMPLE inside the unit loop, else 1). */
export function markWeight(): number {
  return weight;
}

/** Start of a timed part (0 when marks are off or this unit is not sampled). */
export function markStart(): number {
  return MARKS_ON && on ? performance.now() : 0;
}

/** Add the time since `t0` to part `name`; returns now (the start of the next part). */
export function markEnd(name: MarkName, t0: number): number {
  if (!MARKS_ON || !on) return 0;
  const t = performance.now();
  marks.ms[name] += (t - t0) * weight;
  return t;
}

/** Zero the totals (scripts call it at a segment start). */
export function resetMarks(): void {
  marks.frames = 0;
  for (const n of MARK_NAMES) marks.ms[n] = 0;
}
