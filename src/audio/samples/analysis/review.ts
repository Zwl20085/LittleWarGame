/**
 * Measured review of one finished take (pure): what the contact sheet shows and what decides
 * whether a take ships. One-shots: one main onset (bursts excepted), short pre-roll, tail
 * decayed at the end, no speech, no steady tones (unless the sound is tonal by nature), no
 * gaps joining two events, not an outlier among its siblings. Loops: steady, clean seam,
 * no short periodicity (ambience).
 */
import { countOnsets, noiseFloorDb, refineStart } from './events';
import { detectGaps, detectSpeech, detectTones } from './foreign';
import { isSteady, periodicity, seamMetric, steadiness, LOOP } from './loops';
import { bandProfile, levelDb, logBands, quantile, stft } from './spectral';
import { monoOf } from './edit';

/** How a sound behaves, which decides the checks that apply. */
export interface Nature {
  readonly loop: boolean;
  /** Many onsets by nature (MG bursts, debris, volleys). */
  readonly burst?: boolean;
  /** Long continuous sound (collapse, demolition, brew-up): cut at the cap or the next event with a slow fade. */
  readonly sustained?: boolean;
  /** Tonal by nature (whistles, shell whine). */
  readonly tonal?: boolean;
  /** Ambience bed (periodicity check; steadiness on 5 s levels: gusts and birdsong are the content). */
  readonly ambience?: boolean;
  /** Intermittent loop by nature (digging, marching): steadiness on 5 s levels, no periodicity check. */
  readonly sparse?: boolean;
}

export const REVIEW = {
  /** One-shot pre-roll window (ms) before the onset. */
  preRollMin: 2,
  preRollMax: 20,
  /** Chopped tail: before the fade-out the level is within this of the peak (dB) and still falling... */
  choppedTailDb: -30,
  /** ...faster than this (dB per 100 ms over the last 300 ms). */
  choppedSlope: -1.5,
  /** Cut while loud: before the fade-out the level is still within this of the peak (dB), falling or not. */
  loudEndDb: -15,
  /** Low SNR: the loudest 100 ms stands less than this (dB) over the source recording's noise floor. */
  minSnrDb: 25,
  /** Outlier score above which a take is flagged (robust distance to its siblings). */
  outlier: 2.5,
} as const;

export interface TakeReview {
  readonly seconds: number;
  readonly onsets: number;
  readonly doubtfulOnsets: number;
  readonly secondRelDb: number;
  readonly preRollMs: number;
  /** Level of the last 100 ms before the fade-out relative to the loudest 100 ms (dB). */
  readonly tailDb: number;
  /** The same level relative to the source recording's noise floor at take gain (dB). */
  readonly tailAboveFloorDb: number;
  /** Decay rate over the 300 ms before the fade-out (dB per 100 ms; negative = still falling). */
  readonly tailSlope: number;
  /** Loudest 100 ms over the source recording's noise floor (dB). */
  readonly snrDb: number;
  /** Quietest 300 ms of the second half relative to the loudest 100 ms (dB): how far the take decays. */
  readonly decayDb: number;
  /** Quietest-decile 10 ms level of the take (dBFS, after normalisation). */
  readonly floorDb: number;
  readonly speechS: number;
  readonly steadyTones: number;
  readonly gaps: number;
  readonly flags: string[];
  /** Loops only. */
  readonly loop?: { rangeDb: number; levelTrend: number; centroidTrend: number; seamJump: number; seamStepDb: number; seamTypicalDb: number; period: number; periodLag: number };
}

/** Fade-out (s) given to a one-shot of `seconds` (cutTake uses the same rule). */
export const tailFade = (seconds: number): number => Math.min(0.25, 0.2 * seconds);

/** Tail measures: [level before the fade-out, loudest 100 ms, slope dB/100 ms, quietest 300 ms of the 2nd half]. */
function tailLevels(x: Float32Array, sr: number, fadeOutS: number): [number, number, number, number] {
  const L = levelDb(x, sr, 0.1, 0.02);
  if (L.length < 3) return [0, 0, 0, 0];
  const endFrame = Math.min(L.length - 1, Math.max(0, Math.floor((x.length / sr - fadeOutS - 0.1) / 0.02)));
  const back = Math.min(endFrame, 15);
  const slope = back > 0 ? ((L[endFrame] - L[endFrame - back]) / (back * 0.02)) * 0.1 : 0;
  const L3 = levelDb(x.subarray(Math.floor(x.length / 2)), sr, 0.3, 0.05);
  const quiet = L3.length ? Math.min(...L3) : L[endFrame];
  return [L[endFrame], Math.max(...L), slope, quiet];
}

/** Fade-out (s) for a sustained sound cut at its cap or at the next event: a slow fade stands in for the tail. */
export const longFade = (seconds: number): number => Math.min(1.2, 0.3 * seconds);

function oneShotFlags(r: Omit<TakeReview, 'flags' | 'loop'>, n: Nature, fadeOutS: number): string[] {
  const f: string[] = [];
  if (!n.burst && r.onsets > 1) f.push(`extra-onsets:${r.onsets - 1}`);
  if (!n.burst && !n.tonal && r.doubtfulOnsets > 0) f.push('doubtful-onset');
  if (r.onsets === 0) f.push('no-onset');
  if (!n.tonal && r.preRollMs > REVIEW.preRollMax) f.push('pre-roll');
  const chopped = !n.tonal && ((r.tailDb > REVIEW.choppedTailDb && r.tailSlope < REVIEW.choppedSlope) || r.tailDb > REVIEW.loudEndDb);
  // Sustained sounds (debris, collapse) cut at the cap get a slow fade instead: noted, not a defect.
  if (chopped) f.push(n.sustained && fadeOutS > tailFade(r.seconds) + 0.01 ? 'long-fade' : 'chopped-tail');
  if (r.snrDb < REVIEW.minSnrDb) f.push('low-snr');
  if (!n.burst && r.gaps > 0) f.push('gap');
  return f;
}

function loopFields(chs: readonly Float32Array[], m: Float32Array, sr: number, n: Nature): { loop: NonNullable<TakeReview['loop']>; flags: string[] } {
  const wide = n.ambience || n.sparse;
  const st = steadiness(m, sr, wide ? LOOP.ambienceWin : LOOP.levelWin);
  const seam = seamMetric(chs, sr);
  const per = periodicity(m, sr);
  const flags: string[] = [];
  if (!isSteady(st, wide ? LOOP.ambienceRangeDb : LOOP.rangeDb)) flags.push('unsteady');
  if (seam.click) flags.push('seam');
  if (n.ambience && per.peak > LOOP.periodPeak) flags.push('periodic');
  return { loop: { rangeDb: st.rangeDb, levelTrend: st.levelTrend, centroidTrend: st.centroidTrend, seamJump: seam.jump, seamStepDb: seam.stepDb, seamTypicalDb: seam.typicalStepDb, period: per.peak, periodLag: per.lag }, flags };
}

/** Review a finished take (channels at `sr`). `floorDb` is the source recording's floor at take gain. */
export function reviewTake(chs: readonly Float32Array[], sr: number, n: Nature, floorDb?: number, fadeOutS?: number): TakeReview {
  const m = monoOf(chs);
  const fl = floorDb ?? noiseFloorDb(m, sr);
  const oc = countOnsets(m, sr, fl);
  const fo = fadeOutS ?? tailFade(m.length / sr);
  const [tailL, topL, tailSlope, quietL] = tailLevels(m, sr, fo);
  const speech = detectSpeech(m, sr).regions.reduce((a, r) => a + (r.t1 - r.t0), 0);
  const tones = detectTones(m, sr).filter((t) => t.steady).length;
  const base = {
    seconds: m.length / sr,
    onsets: oc.main,
    doubtfulOnsets: oc.doubtful,
    secondRelDb: oc.secondRelDb,
    preRollMs: oc.onsets.length ? (refineStart(m, sr, oc.first) / sr) * 1000 : 0,
    tailDb: tailL - topL,
    tailAboveFloorDb: tailL - fl,
    tailSlope,
    snrDb: topL - fl,
    decayDb: quietL - topL,
    floorDb: quantile(levelDb(m, sr, 0.01), 0.1),
    speechS: speech,
    steadyTones: tones,
    gaps: n.loop ? 0 : detectGaps(m, sr, fl).length,
  };
  const flags: string[] = [];
  if (speech > 0) flags.push('speech');
  if (!n.tonal && tones > 0) flags.push('tone');
  if (n.loop) {
    const lf = loopFields(chs, m, sr, n);
    return { ...base, flags: [...flags, ...lf.flags], loop: lf.loop };
  }
  return { ...base, flags: [...flags, ...oneShotFlags(base, n, fo)] };
}

/** Spectral-envelope + duration feature of a take (for sibling outlier scores). */
export function features(x: Float32Array, sr: number): number[] {
  const s = stft(x, sr, 1024, 0.02);
  const prof = bandProfile(s, 0, s.frames.length, logBands(16));
  const mean = prof.reduce((a, c) => a + c, 0) / prof.length;
  return [...prof.map((v) => (v - mean) / 6), 1.5 * Math.log2(Math.max(0.05, x.length / sr))];
}

/** Robust outlier score per item: distance to the per-dimension median over the median distance. */
export function outlierScores(feats: readonly number[][]): number[] {
  if (feats.length < 3) return feats.map(() => 0);
  const dims = feats[0].length;
  const med = Array.from({ length: dims }, (_, d) => quantile(feats.map((f) => f[d]), 0.5));
  const dist = feats.map((f) => Math.sqrt(f.reduce((a, v, d) => a + (v - med[d]) ** 2, 0) / dims));
  const md = Math.max(1e-6, quantile(dist, 0.5));
  return dist.map((d) => d / md);
}
