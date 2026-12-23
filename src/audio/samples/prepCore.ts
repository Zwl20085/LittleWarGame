/**
 * Pure signal helpers for the recorded-audio asset tool (tested): quality checks (clipping,
 * noise floor), onset detection to cut multi-shot recordings into single takes, take
 * extraction with fades, loop sealing with an equal-power crossfade, normalisation.
 */

export interface ClipStats {
  readonly peakDb: number;
  /** Samples at or above full scale (|x| >= 0.999), in runs of 3+ (real clipping, not one peak). */
  readonly clipped: number;
  /** 10th-percentile 10 ms RMS (dBFS): the recording's noise floor. */
  readonly floorDb: number;
  /** 95th-percentile 10 ms RMS (dBFS): the loud part. */
  readonly loudDb: number;
}

const db = (x: number): number => 20 * Math.log10(Math.max(1e-9, x));

/** RMS envelope in frames of `win` seconds. */
export function envelope(x: Float32Array, sr: number, win = 0.01): Float32Array {
  const n = Math.max(1, Math.round(win * sr));
  const out = new Float32Array(Math.floor(x.length / n));
  for (let f = 0; f < out.length; f++) {
    let s = 0;
    for (let i = f * n; i < (f + 1) * n; i++) s += x[i] * x[i];
    out[f] = Math.sqrt(s / n);
  }
  return out;
}

export function clipStats(x: Float32Array, sr: number): ClipStats {
  let peak = 0;
  let clipped = 0;
  let run = 0;
  for (let i = 0; i < x.length; i++) {
    const a = Math.abs(x[i]);
    peak = Math.max(peak, a);
    if (a >= 0.999) {
      run++;
      if (run === 3) clipped += 3;
      else if (run > 3) clipped++;
    } else run = 0;
  }
  const env = Array.from(envelope(x, sr)).sort((a, b) => a - b);
  const q = (p: number): number => env.length ? env[Math.min(env.length - 1, Math.floor(p * env.length))] : 0;
  return { peakDb: db(peak), clipped, floorDb: db(q(0.1)), loudDb: db(q(0.95)) };
}

/**
 * Onsets (seconds): 10 ms frames whose level jumps `riseDb` above the quietest of the last
 * 80 ms and stands `aboveFloorDb` over the noise floor, at least `minGap` s apart.
 */
export function onsets(x: Float32Array, sr: number, riseDb = 14, aboveFloorDb = 18, minGap = 0.35): number[] {
  const env = envelope(x, sr);
  const st = clipStats(x, sr);
  const floor = st.floorDb;
  const out: number[] = [];
  let last = -Infinity;
  for (let f = 8; f < env.length; f++) {
    let lo = Infinity;
    for (let k = f - 8; k < f; k++) lo = Math.min(lo, env[k]);
    const now = db(env[f]);
    const t = f * 0.01;
    if (now - db(lo) >= riseDb && now - floor >= aboveFloorDb && t - last >= minGap) {
      out.push(t);
      last = t;
    }
  }
  return out;
}

/**
 * Cut one take starting just before `at`: it ends at `until` (next onset), after `maxLen`, or
 * where the level stays `tailDb` below the take's peak, whichever is first; faded in and out.
 */
export function cutTake(x: Float32Array, sr: number, at: number, until: number, maxLen: number, tailDb = -45): Float32Array {
  const s0 = Math.max(0, Math.floor((at - 0.012) * sr));
  const hard = Math.min(x.length, Math.floor(until * sr), s0 + Math.floor(maxLen * sr));
  let peak = 0;
  for (let i = s0; i < Math.min(hard, s0 + Math.floor(0.3 * sr)); i++) peak = Math.max(peak, Math.abs(x[i]));
  const thr = peak * Math.pow(10, tailDb / 20);
  const win = Math.floor(0.05 * sr);
  let end = hard;
  for (let i = s0 + Math.floor(0.2 * sr); i + win < hard; i += win) {
    let m = 0;
    for (let k = i; k < i + win; k++) m = Math.max(m, Math.abs(x[k]));
    if (m < thr) {
      end = i + win;
      break;
    }
  }
  const out = x.slice(s0, Math.max(s0 + 1, end));
  const fin = Math.min(out.length, Math.floor(0.004 * sr));
  for (let i = 0; i < fin; i++) out[i] *= i / fin;
  const fout = Math.min(out.length, Math.floor(0.08 * sr));
  for (let i = 0; i < fout; i++) out[out.length - 1 - i] *= i / fout;
  return out;
}

/** A seamless loop of `len` s from `start` s: the tail is crossfaded (equal power) into the head. */
export function sealLoop(x: Float32Array, sr: number, start: number, len: number, fade = 0.4): Float32Array {
  const s0 = Math.floor(start * sr);
  const n = Math.floor(len * sr);
  const f = Math.min(Math.floor(fade * sr), Math.floor(n / 3));
  if (s0 + n + f > x.length) throw new Error('sealLoop: region past the end');
  const out = x.slice(s0, s0 + n);
  for (let i = 0; i < f; i++) {
    const a = (i / f) * (Math.PI / 2);
    out[i] = x[s0 + i] * Math.sin(a) + x[s0 + n + i] * Math.cos(a);
  }
  return out;
}

/** Scale so the peak sits at `peakDb` dBFS. */
export function normalizePeak(x: Float32Array, peakDb = -1): Float32Array {
  let p = 0;
  for (let i = 0; i < x.length; i++) p = Math.max(p, Math.abs(x[i]));
  if (p <= 0) return x;
  const g = Math.pow(10, peakDb / 20) / p;
  for (let i = 0; i < x.length; i++) x[i] *= g;
  return x;
}

/** Mono mixdown of one or more channels. */
export function mono(chs: readonly Float32Array[]): Float32Array {
  if (chs.length === 1) return chs[0].slice();
  const out = new Float32Array(chs[0].length);
  for (const c of chs) for (let i = 0; i < out.length; i++) out[i] += c[i] / chs.length;
  return out;
}

/** Slow levelling of orchestral music (dB): quiet pages come up, climaxes down, half of the way to the mean. */
export const RIDE = { windowS: 6, ratio: 0.55, up: 12, down: 8 } as const;

/**
 * Ride the gain of a piece (stereo-linked, in place on fresh copies): the level over RIDE.windowS is
 * pulled towards the piece's mean level, so soft openings stay audible under a quiet battlefield
 * and climaxes do not jump out. Changes are slower than a phrase; the playing is not pumped.
 */
export function rideGain(chs: readonly Float32Array[], sr: number): Float32Array[] {
  const hop = Math.round(sr / 4);
  const n = Math.ceil(chs[0].length / hop);
  const pow = new Float64Array(n);
  for (const c of chs) for (let i = 0; i < c.length; i++) pow[Math.floor(i / hop)] += (c[i] * c[i]) / hop / chs.length;
  const mean = pow.reduce((a, b) => a + b, 0) / n;
  const half = Math.round(RIDE.windowS * 2);
  const smooth = (x: ArrayLike<number>): number[] => Array.from({ length: n }, (_, k) => {
    let sum = 0, w = 0;
    for (let j = Math.max(0, k - half); j <= Math.min(n - 1, k + half); j++) {
      const g = 0.5 + 0.5 * Math.cos((Math.PI * (j - k)) / (half + 1));
      sum += x[j] * g;
      w += g;
    }
    return sum / w;
  });
  const want = smooth(pow).map((p) => Math.max(-RIDE.down, Math.min(RIDE.up, -10 * Math.log10(Math.max(1e-12, p / mean)) * RIDE.ratio)));
  const db = smooth(want);
  return chs.map((c) => c.map((v, i) => {
    const x = i / hop - 0.5;
    const k = Math.max(0, Math.min(n - 1, Math.floor(x)));
    const f = Math.max(0, Math.min(1, x - k));
    return v * Math.pow(10, (db[k] + (db[Math.min(n - 1, k + 1)] - db[k]) * f) / 20);
  }));
}
