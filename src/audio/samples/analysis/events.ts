/**
 * Event detection for cutting old effects reels (pure): onsets with their peak level, the
 * count of main onsets in a take, sample-accurate start, the tail's decay to the noise floor
 * and the event spans of a whole multi-event recording.
 */
import { levelDb, quantile } from './spectral';

export const EVENT = {
  /** Level frame (s) and hop (s) of the onset detector. */
  frame: 0.01,
  hop: 0.005,
  /** A frame is an onset when it rises this much (dB) above the quietest of the last `lookback` s. */
  riseDb: 12,
  lookback: 0.08,
  /** ...and stands this far (dB) above the noise floor. */
  aboveFloorDb: 15,
  /** Onsets closer than this (s) are one. */
  minGap: 0.12,
  /** Peak of an onset: max level over this window (s) after it. */
  peakWin: 0.05,
  /** Second onset counts as a separate main event at or above (dB, relative to the loudest). */
  mainRelDb: -15,
  /** Between mainRelDb and this it is doubtful (flagged, not counted). */
  doubtRelDb: -24,
  /** Tail: smoothing window (s); ends this far (dB) above the floor and stays there `hold` s. */
  tailWin: 0.05,
  tailAboveDb: 3,
  tailHold: 0.2,
  /** Start: lead time kept before the first sample over threshold (s). */
  preRoll: 0.008,
  /** Tail flattening: the decay is over when the level changes less than this (dB) over `flatS` s, ... */
  flatDb: 1.5,
  flatS: 0.3,
  /** ...once at least this far (dB) below the peak (the take has reached its own noise or room tone). */
  flatBelowPeakDb: 25,
  /** Reel events: an onset group must peak within this (dB) of the reel's loud level (98th pct). */
  eventRelDb: -30,
} as const;

export interface Onset {
  /** Time (s). */
  readonly t: number;
  /** Peak level (dBFS RMS, 10 ms) in the window after the onset. */
  readonly peakDb: number;
  /** Rise (dB) over the preceding quiet. */
  readonly riseDb: number;
}

/** Noise floor (dBFS): 10th percentile of 10 ms frames. */
export function noiseFloorDb(x: Float32Array, sr: number): number {
  return quantile(levelDb(x, sr, 0.01), 0.1);
}

/** Onsets of `x`; `floorDb` defaults to the signal's own floor. */
export function detectOnsets(x: Float32Array, sr: number, floorDb = noiseFloorDb(x, sr), minGap: number = EVENT.minGap): Onset[] {
  const L = levelDb(x, sr, EVENT.frame, EVENT.hop);
  const back = Math.round(EVENT.lookback / EVENT.hop);
  const pk = Math.round(EVENT.peakWin / EVENT.hop);
  const out: Onset[] = [];
  let last = -Infinity;
  for (let f = 0; f < L.length; f++) {
    // Before the first frame the signal is taken to sit at the floor (a take starting on its onset).
    let lo = f - back < 0 ? floorDb : Infinity;
    for (let k = Math.max(0, f - back); k < f; k++) lo = Math.min(lo, L[k]);
    const rise = L[f] - lo;
    const t = f * EVENT.hop;
    if (rise < EVENT.riseDb || L[f] < floorDb + EVENT.aboveFloorDb || t - last < minGap) continue;
    let peak = -Infinity;
    for (let k = f; k < Math.min(L.length, f + pk); k++) peak = Math.max(peak, L[k]);
    out.push({ t, peakDb: peak, riseDb: rise });
    last = t;
  }
  return out;
}

export interface OnsetCount {
  /** Onsets within EVENT.mainRelDb of the loudest. */
  readonly main: number;
  /** Onsets between mainRelDb and doubtRelDb below the loudest. */
  readonly doubtful: number;
  readonly onsets: readonly Onset[];
  /** Time (s) of the first main onset. */
  readonly first: number;
  /** Level (dB) of the strongest extra onset relative to the loudest (-Infinity if none). */
  readonly secondRelDb: number;
}

/** Main and doubtful onsets of one take. */
export function countOnsets(x: Float32Array, sr: number, floorDb?: number, minGap: number = EVENT.minGap): OnsetCount {
  const on = detectOnsets(x, sr, floorDb, minGap);
  if (!on.length) return { main: 0, doubtful: 0, onsets: on, first: 0, secondRelDb: -Infinity };
  const top = Math.max(...on.map((o) => o.peakDb));
  const main = on.filter((o) => o.peakDb >= top + EVENT.mainRelDb);
  const doubt = on.filter((o) => o.peakDb < top + EVENT.mainRelDb && o.peakDb >= top + EVENT.doubtRelDb);
  const firstMain = main[0];
  const others = on.filter((o) => o !== on.find((p) => p.peakDb === top));
  const second = others.length ? Math.max(...others.map((o) => o.peakDb)) - top : -Infinity;
  return { main: main.length, doubtful: doubt.length, onsets: on, first: firstMain.t, secondRelDb: second };
}

/** Sample index of the true start of the event near `t` s (first sample over the local threshold). */
export function refineStart(x: Float32Array, sr: number, t: number): number {
  const a = Math.max(0, Math.floor((t - 0.03) * sr));
  const b = Math.min(x.length, Math.floor((t + 0.06) * sr));
  const pre0 = Math.max(0, a - Math.floor(0.05 * sr));
  let noise = 0;
  for (let i = pre0; i < a; i++) noise += x[i] * x[i];
  noise = a > pre0 ? Math.sqrt(noise / (a - pre0)) : 0;
  let peak = 0;
  for (let i = a; i < b; i++) peak = Math.max(peak, Math.abs(x[i]));
  const thr = Math.max(4 * noise, 0.08 * peak);
  for (let i = a; i < b; i++) if (Math.abs(x[i]) > thr) return i;
  return Math.floor(t * sr);
}

export interface Tail {
  /** End sample (exclusive). */
  readonly end: number;
  /** Why it ends: decayed to the floor, a hard limit (next event / cap). */
  readonly reason: 'floor' | 'limit';
  /** Level at the end relative to the take's peak (dB). */
  readonly endRelDb: number;
}

/** Where the event that starts at sample `s0` has decayed to `floorDb` (+ tailAboveDb), at most `limit`. */
export function tailEnd(x: Float32Array, sr: number, s0: number, limit: number, floorDb: number): Tail {
  const seg = x.subarray(s0, Math.min(x.length, limit));
  const hop = 0.01;
  const S = levelDb(seg, sr, EVENT.tailWin, hop);
  if (!S.length) return { end: Math.min(x.length, limit), reason: 'limit', endRelDb: 0 };
  let pk = 0;
  for (let f = 0; f < Math.min(S.length, 60); f++) if (S[f] > S[pk]) pk = f;
  const thr = floorDb + EVENT.tailAboveDb;
  const hold = Math.round(EVENT.tailHold / hop);
  const flat = Math.round(EVENT.flatS / hop);
  for (let f = pk + 1; f < S.length; f++) {
    if (f + flat < S.length && S[f] <= S[pk] - EVENT.flatBelowPeakDb) {
      let hi = -Infinity, lo = Infinity;
      for (let k = f; k <= f + flat; k++) { hi = Math.max(hi, S[k]); lo = Math.min(lo, S[k]); }
      if (hi - lo <= EVENT.flatDb && S[f] <= lo + EVENT.flatDb) return { end: s0 + Math.round((f * hop + EVENT.tailWin) * sr), reason: 'floor', endRelDb: S[f] - S[pk] };
    }
    if (S[f] > thr) continue;
    let ok = true;
    for (let k = f; k < Math.min(S.length, f + hold); k++) if (S[k] > thr + 2) { ok = false; break; }
    if (ok) return { end: s0 + Math.round((f * hop + EVENT.tailWin) * sr), reason: 'floor', endRelDb: S[f] - S[pk] };
  }
  return { end: s0 + seg.length, reason: 'limit', endRelDb: S[S.length - 1] - S[pk] };
}

export interface Span {
  readonly start: number;
  readonly end: number;
  readonly peakDb: number;
  readonly onsets: number;
  readonly reason: 'floor' | 'limit';
}

/**
 * Events of a multi-event recording: onsets closer than `merge` s form one event; each runs
 * until its tail reaches the floor, the next event, or `maxLen` s. Times in seconds.
 */
export function eventSpans(x: Float32Array, sr: number, merge: number, maxLen: number, floorDb = noiseFloorDb(x, sr)): Span[] {
  const loud = quantile(levelDb(x, sr, EVENT.frame, EVENT.hop), 0.98);
  const on = detectOnsets(x, sr, floorDb).filter((o) => o.peakDb >= loud + EVENT.eventRelDb);
  const groups: Onset[][] = [];
  for (const o of on) {
    const g = groups[groups.length - 1];
    if (g && o.t - g[g.length - 1].t < merge) g.push(o);
    else groups.push([o]);
  }
  return groups.map((g, i) => {
    const s0 = refineStart(x, sr, g[0].t);
    const next = i + 1 < groups.length ? Math.floor((groups[i + 1][0].t - 0.03) * sr) : x.length;
    const lim = Math.min(next, s0 + Math.floor(maxLen * sr));
    const tail = tailEnd(x, sr, s0, lim, floorDb);
    return { start: s0 / sr, end: tail.end / sr, peakDb: Math.max(...g.map((o) => o.peakDb)), onsets: g.length, reason: tail.reason };
  });
}
