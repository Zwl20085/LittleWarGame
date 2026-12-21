/**
 * Loop selection and checks for recorded beds (pure): find the steadiest segment of a
 * recording (level range, level trend, spectral-centroid trend: no pass-by), place the loop
 * end at the best phase match, seal it with a crossfade, and measure the seam (sample jump,
 * level step) and any short periodicity (envelope autocorrelation).
 */
import { centroid, levelDb, slope, stft } from './spectral';

export const LOOP = {
  /** Level window (s) and hop (s) for steadiness. */
  levelWin: 1,
  hop: 0.25,
  /** Steady: 1 s levels within ±rangeDb/2 of each other. */
  rangeDb: 3,
  /** Ambience (gusts, birds, voices are the content): 5 s levels, wider range; trends still apply. */
  ambienceWin: 5,
  ambienceRangeDb: 6,
  /** A periodicity peak must stand this far above the dip before it (smooth envelopes are not periodic). */
  periodProminence: 0.25,
  /** Trend limits over the loop: level (dB per 10 s), centroid (fraction per 10 s). */
  levelTrendDb: 1.5,
  centroidTrend: 0.08,
  /** Phase search for the end point (s either side). */
  phaseSearchS: 0.03,
  /** Seam: sample jump over the RMS first difference; level step (dB) across the seam. */
  seamJump: 4,
  seamStepDb: 1.5,
  /** Periodicity: envelope autocorrelation peak above this at lags shorter than `periodS` (ambience). */
  periodPeak: 0.5,
  periodS: 4,
} as const;

export interface Steadiness {
  readonly rangeDb: number;
  /** dB per 10 s. */
  readonly levelTrend: number;
  /** Centroid change per 10 s, relative to its mean. */
  readonly centroidTrend: number;
  readonly meanDb: number;
}

function steadyOf(lv: Float32Array, cen: readonly number[]): Steadiness {
  let lo = Infinity, hi = -Infinity, sum = 0;
  for (const v of lv) { lo = Math.min(lo, v); hi = Math.max(hi, v); sum += v; }
  const cm = cen.reduce((a, c) => a + c, 0) / Math.max(1, cen.length);
  const per10 = 10 / LOOP.hop;
  return { rangeDb: hi - lo, levelTrend: slope(lv) * per10, centroidTrend: cm > 0 ? (slope(cen) * per10) / cm : 0, meanDb: sum / Math.max(1, lv.length) };
}

/** Steadiness of a whole signal (for checking a finished loop). */
export function steadiness(x: Float32Array, sr: number, win: number = LOOP.levelWin): Steadiness {
  const lv = levelDb(x, sr, win, LOOP.hop);
  const s = stft(x, sr, 2048, LOOP.hop);
  return steadyOf(lv, s.frames.map((m) => centroid(m, sr, s.n)));
}

export interface LoopPick extends Steadiness {
  readonly start: number;
  readonly score: number;
  readonly steady: boolean;
}

export const isSteady = (s: Steadiness, rangeDb: number = LOOP.rangeDb): boolean => s.rangeDb <= rangeDb && Math.abs(s.levelTrend) <= LOOP.levelTrendDb && Math.abs(s.centroidTrend) <= LOOP.centroidTrend;

/** Steadiest `len`-second window starting between `from` and `to` s (loud windows preferred on ties). */
export function findSteady(x: Float32Array, sr: number, len: number, from = 0, to = Infinity, fadeS = 0.5, ambience = false): LoopPick {
  const win = ambience ? LOOP.ambienceWin : LOOP.levelWin;
  const lv = levelDb(x, sr, win, LOOP.hop);
  const s = stft(x, sr, 2048, LOOP.hop);
  const cen = s.frames.map((m) => centroid(m, sr, s.n));
  const w = Math.round((len - win) / LOOP.hop);
  const lastStart = Math.min(to, x.length / sr - len - fadeS - 0.05);
  let best: LoopPick | null = null;
  for (let f = Math.round(from / LOOP.hop); f * LOOP.hop <= lastStart && f + w <= lv.length; f++) {
    const st = steadyOf(lv.subarray(f, f + w), cen.slice(f + 2, f + 2 + w));
    const score = st.rangeDb + 2 * Math.abs(st.levelTrend) + 20 * Math.abs(st.centroidTrend) - 0.05 * st.meanDb;
    if (!best || score < best.score) best = { ...st, start: f * LOOP.hop, score, steady: isSteady(st, ambience ? LOOP.ambienceRangeDb : LOOP.rangeDb) };
  }
  if (!best) throw new Error('findSteady: recording shorter than the loop');
  return best;
}

/** Normalised correlation of two equal-length windows of `x`. */
function corrAt(x: Float32Array, a: number, b: number, n: number): number {
  let num = 0, ea = 0, eb = 0;
  for (let i = 0; i < n; i++) {
    num += x[a + i] * x[b + i];
    ea += x[a + i] * x[a + i];
    eb += x[b + i] * x[b + i];
  }
  return num / Math.sqrt(Math.max(1e-20, ea * eb));
}

/** End sample near `start + len` whose following signal best matches the loop start (phase match). */
export function matchEnd(x: Float32Array, sr: number, start: number, len: number): { end: number; corr: number } {
  const s0 = Math.round(start * sr);
  const nominal = s0 + Math.round(len * sr);
  const span = Math.round(LOOP.phaseSearchS * sr);
  const win = Math.round(0.02 * sr);
  let end = nominal, corr = -2;
  for (let e = nominal - span; e <= nominal + span; e++) {
    if (e + win >= x.length) break;
    const c = corrAt(x, s0, e, win);
    if (c > corr) { corr = c; end = e; }
  }
  return { end, corr };
}

/**
 * Loop of x[s0, end): its head is crossfaded with x[end, end + fade) so the wrap from the last
 * sample back to the first is continuous. Equal-power law for uncorrelated material,
 * equal-gain when the two sides correlate (`corr` > 0.5). New array.
 */
export function sealAt(x: Float32Array, s0: number, end: number, fadeN: number, corr: number): Float32Array {
  if (end + fadeN > x.length) throw new Error('sealAt: crossfade runs past the end');
  const out = x.slice(s0, end);
  const f = Math.min(fadeN, Math.floor(out.length / 3));
  for (let i = 0; i < f; i++) {
    const t = i / f;
    const [gi, go] = corr > 0.5 ? [t, 1 - t] : [Math.sin((t * Math.PI) / 2), Math.cos((t * Math.PI) / 2)];
    out[i] = x[s0 + i] * gi + x[end + i] * go;
  }
  return out;
}

export interface Seam {
  /** |y[0] - y[n-1]| over the RMS first difference. */
  readonly jump: number;
  /** Level step across the seam (dB, 200 ms windows: first minus last). */
  readonly stepDb: number;
  /** 90th percentile of the level steps between neighbouring windows elsewhere in the loop (dB). */
  readonly typicalStepDb: number;
  readonly click: boolean;
}

/** Seam of a loop played end-to-start (worst channel): no sample jump, no level step beyond the loop's own. */
export function seamMetric(chs: readonly Float32Array[], sr: number): Seam {
  let jump = 0, stepDb = 0, typical = 0;
  for (const y of chs) {
    let d = 0;
    for (let i = 1; i < y.length; i++) d += (y[i] - y[i - 1]) ** 2;
    const rmsD = Math.sqrt(d / Math.max(1, y.length - 1));
    jump = Math.max(jump, Math.abs(y[0] - y[y.length - 1]) / Math.max(1e-9, rmsD));
    const L = levelDb(y, sr, 0.2);
    if (L.length < 3) continue;
    const steps = Array.from({ length: L.length - 1 }, (_, i) => Math.abs(L[i + 1] - L[i])).sort((a, b) => a - b);
    const tail = levelDb(y.subarray(y.length - Math.round(0.2 * sr)), sr, 0.2)[0];
    const st = L[0] - tail;
    if (Math.abs(st) > Math.abs(stepDb)) stepDb = st;
    typical = Math.max(typical, steps[Math.floor(0.9 * (steps.length - 1))]);
  }
  return { jump, stepDb, typicalStepDb: typical, click: jump > LOOP.seamJump || Math.abs(stepDb) > Math.max(LOOP.seamStepDb, 1.5 * typical) };
}

/** Strongest circular autocorrelation of the 20 ms level envelope at lags 0.3 s … maxLag s. */
export function periodicity(x: Float32Array, sr: number, maxLag: number = LOOP.periodS): { peak: number; lag: number } {
  const env = Array.from(levelDb(x, sr, 0.02));
  const n = env.length;
  const m = env.reduce((a, c) => a + c, 0) / Math.max(1, n);
  const e = env.map((v) => v - m);
  const e0 = e.reduce((a, c) => a + c * c, 0);
  const lo = Math.round(0.3 / 0.02), hi = Math.min(n - 1, Math.round(maxLag / 0.02));
  const r = new Float64Array(hi + 2);
  for (let L = lo - 1; L <= hi + 1 && L < n; L++) {
    let s = 0;
    for (let i = 0; i < n; i++) s += e[i] * e[(i + L) % n];
    r[L] = e0 > 0 ? s / e0 : 0;
  }
  let peak = 0;
  for (let L = lo; L <= hi; L++) peak = Math.max(peak, r[L]);
  // The fundamental period: the shortest local maximum within 10 % of the strongest.
  // A repetition: a local maximum standing periodProminence above the lowest value before it;
  // the fundamental is the shortest such peak within 10 % of the strongest one.
  const peaks: number[] = [];
  let dip = Infinity;
  for (let L = lo; L <= hi; L++) {
    dip = Math.min(dip, r[L]);
    if (r[L] >= r[L - 1] && r[L] >= r[L + 1] && r[L] - dip >= LOOP.periodProminence) peaks.push(L);
  }
  if (!peaks.length) return { peak: 0, lag: 0 };
  const top = Math.max(...peaks.map((L) => r[L]));
  const L0 = peaks.find((L) => r[L] >= 0.9 * top)!;
  return { peak: r[L0], lag: L0 * 0.02 };
}
