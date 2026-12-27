/**
 * Foreign-content detectors for old effects reels (pure): announcer slates (voiced speech:
 * a 80–320 Hz fundamental below 1 kHz, syllable-rate level modulation, moving pitch),
 * steady tones (beeps, music, line-up tones) and gliding tones (tape wow, whistles), and
 * silence gaps that join two events in one take.
 */
import { Biquad } from '../../biquad';
import { quantile, stft } from './spectral';

export const FOREIGN = {
  /** Speech analysis runs on a 1 kHz low-passed copy decimated to this rate (Hz). */
  speechRate: 8000,
  f0Lo: 80,
  f0Hi: 320,
  /** Normalised autocorrelation at the pitch lag for a voiced frame. */
  voicedR: 0.6,
  /** Active frame: low-band level above the low-band floor by this (dB). */
  activeDb: 10,
  /** Speech window (s) and hop (s). */
  win: 1,
  winHop: 0.25,
  /** Voiced share of active frames, voiced runs per second, syllabic modulation share. */
  voicedFrac: [0.25, 1] as const,
  runsPerS: [1.5, 9] as const,
  sylShare: 0.3,
  /** Intonation: spread (10th–90th percentile, semitones) of the voiced pitch, octave errors dropped. */
  pitchMoveSt: 1,
  /** Voiced runs are syllables: median run length (frames of 10 ms) and smooth pitch inside a run (st). */
  minRunFrames: 6,
  maxStepSt: 0.8,
  /** Tonal peaks: prominence over the local median (dB), band (Hz), steady length (s), drift. */
  toneDb: 18,
  toneLo: 300,
  toneHi: 8000,
  toneMinS: 0.3,
  steadyDrift: 0.03,
  /** Gap inside a take: quiet run (s) at floor + 3 dB followed by a level 15 dB over the floor. */
  gapS: 0.25,
} as const;

export interface Region {
  readonly t0: number;
  readonly t1: number;
}

interface Frame {
  readonly active: boolean;
  readonly voiced: boolean;
  readonly f0: number;
  readonly db: number;
}

/** Low-pass at 1 kHz (two biquads) and decimate to FOREIGN.speechRate. */
function lowBand(x: Float32Array, sr: number): Float32Array {
  const y = x.slice();
  new Biquad('lp', sr, 1000, 0.707).run(y);
  new Biquad('lp', sr, 1000, 0.707).run(y);
  const k = Math.max(1, Math.round(sr / FOREIGN.speechRate));
  const out = new Float32Array(Math.floor(y.length / k));
  for (let i = 0; i < out.length; i++) out[i] = y[i * k];
  return out;
}

/** 40 ms frames, 10 ms hop: activity, voicing and f0 by normalised autocorrelation. */
function speechFrames(x: Float32Array, sr: number): Frame[] {
  const y = lowBand(x, sr);
  const fs = FOREIGN.speechRate;
  const w = Math.round(0.04 * fs), hop = Math.round(0.01 * fs);
  const lagLo = Math.floor(fs / FOREIGN.f0Hi), lagHi = Math.ceil(fs / FOREIGN.f0Lo);
  const raw: { db: number; r: number; f0: number }[] = [];
  for (let s = 0; s + w + lagHi < y.length; s += hop) {
    let e0 = 0;
    for (let i = 0; i < w; i++) e0 += y[s + i] * y[s + i];
    const rs = new Float64Array(lagHi + 2);
    let best = 0, lag = 0;
    for (let L = 2; L <= lagHi + 1; L++) {
      let num = 0, e1 = 0;
      for (let i = 0; i < w; i++) {
        num += y[s + i] * y[s + i + L];
        e1 += y[s + i + L] * y[s + i + L];
      }
      rs[L] = num / Math.sqrt(Math.max(1e-20, e0 * e1));
      if (L >= lagLo && L <= lagHi && rs[L] > best) { best = rs[L]; lag = L; }
    }
    // A high tone (whistle, bird) also correlates at multiples of its short period: the true
    // period is the shortest strong peak; above f0Hi the frame is not voice.
    const period = shortestPeak(rs, lagHi, best);
    const voiceLag = period >= lagLo ? lag : 0;
    raw.push({ db: 10 * Math.log10(Math.max(1e-18, e0 / w)), r: voiceLag ? best : 0, f0: voiceLag ? fs / refineLag(rs, voiceLag) : 0 });
  }
  const floor = quantile(raw.map((f) => f.db), 0.1);
  return raw.map((f) => {
    const active = f.db > floor + FOREIGN.activeDb;
    return { active, voiced: active && f.r >= FOREIGN.voicedR, f0: f.f0, db: f.db };
  });
}

/** Shortest lag that is a local maximum within 15 % of `best` (the fundamental period). */
function shortestPeak(r: Float64Array, hi: number, best: number): number {
  for (let L = 3; L <= hi; L++) if (r[L] >= 0.85 * best && r[L] >= r[L - 1] && r[L] >= r[L + 1]) return L;
  return hi;
}

/** Parabolic interpolation of an autocorrelation peak (fractional lag). */
function refineLag(r: Float64Array, L: number): number {
  const a = r[L - 1], b = r[L], c = r[L + 1];
  const d = a - 2 * b + c;
  return d < 0 ? L + Math.max(-0.5, Math.min(0.5, (0.5 * (a - c)) / d)) : L;
}

/** Share of the level series' variance in the 3–8 Hz band (frame rate 100 Hz). */
function syllabicShare(db: readonly number[]): number {
  const n = db.length;
  const mean = db.reduce((a, c) => a + c, 0) / n;
  let tot = 0, band = 0;
  for (let k = 1; k < n / 2; k++) {
    let re = 0, im = 0;
    for (let i = 0; i < n; i++) {
      const a = (2 * Math.PI * k * i) / n;
      re += (db[i] - mean) * Math.cos(a);
      im -= (db[i] - mean) * Math.sin(a);
    }
    const p = re * re + im * im;
    tot += p;
    const hz = (k * 100) / n;
    if (hz >= 3 && hz <= 8) band += p;
  }
  return tot > 0 ? band / tot : 0;
}

/** Pitch spread (semitones, 10th to 90th percentile) of the voiced frames; octave errors dropped. */
function pitchMove(fr: readonly Frame[]): number {
  const st = fr.filter((f) => f.voiced && f.f0 > 0).map((f) => 12 * Math.log2(f.f0));
  if (st.length < 5) return 0;
  const med = quantile(st, 0.5);
  const kept = st.filter((v) => Math.abs(v - med) <= 6);
  return quantile(kept, 0.9) - quantile(kept, 0.1);
}

/** Median voiced-run length (frames) and median |pitch step| (st) inside runs. */
function runShape(fr: readonly Frame[]): { runLen: number; step: number } {
  const lens: number[] = [];
  const steps: number[] = [];
  let len = 0;
  for (let i = 0; i < fr.length; i++) {
    if (fr[i].voiced) {
      len++;
      if (i > 0 && fr[i - 1].voiced) steps.push(Math.abs(12 * Math.log2(fr[i].f0 / fr[i - 1].f0)));
    } else if (len) { lens.push(len); len = 0; }
  }
  if (len) lens.push(len);
  return { runLen: lens.length ? quantile(lens, 0.5) : 0, step: steps.length ? quantile(steps, 0.5) : 99 };
}

export interface SpeechWindow {
  readonly t: number;
  readonly voicedFrac: number;
  readonly runsPerS: number;
  readonly syllabic: number;
  readonly pitchMove: number;
  readonly speech: boolean;
}

function judgeWindow(fr: readonly Frame[], t: number): SpeechWindow {
  const act = fr.filter((f) => f.active);
  const vf = act.length ? fr.filter((f) => f.voiced).length / act.length : 0;
  let runs = 0;
  for (let i = 0; i < fr.length; i++) if (fr[i].voiced && (i === 0 || !fr[i - 1].voiced)) runs++;
  const rps = runs / FOREIGN.win;
  const syl = syllabicShare(fr.map((f) => f.db));
  const pm = pitchMove(fr);
  const rs = runShape(fr);
  const syllables = rs.runLen >= FOREIGN.minRunFrames && rs.step <= FOREIGN.maxStepSt;
  const speech = syllables && act.length >= fr.length * 0.3 && vf >= FOREIGN.voicedFrac[0] && vf <= FOREIGN.voicedFrac[1] && rps >= FOREIGN.runsPerS[0] && rps <= FOREIGN.runsPerS[1] && syl >= FOREIGN.sylShare && pm >= FOREIGN.pitchMoveSt;
  return { t, voicedFrac: vf, runsPerS: rps, syllabic: syl, pitchMove: pm, speech };
}

/** Speech-like windows of `x`, merged into regions (s). */
export function detectSpeech(x: Float32Array, sr: number): { regions: Region[]; windows: SpeechWindow[] } {
  const fr = speechFrames(x, sr);
  const per = Math.round(FOREIGN.win * 100), hop = Math.round(FOREIGN.winHop * 100);
  const windows: SpeechWindow[] = [];
  for (let s = 0; s + per <= fr.length; s += hop) windows.push(judgeWindow(fr.slice(s, s + per), s / 100));
  if (!windows.length && fr.length >= 30) windows.push(judgeWindow(fr, 0));
  const regions: Region[] = [];
  for (const w of windows) {
    if (!w.speech) continue;
    const last = regions[regions.length - 1];
    if (last && w.t <= last.t1) regions[regions.length - 1] = { t0: last.t0, t1: w.t + FOREIGN.win };
    else regions.push({ t0: w.t, t1: w.t + FOREIGN.win });
  }
  return { regions, windows };
}

export interface ToneTrack {
  readonly t0: number;
  readonly t1: number;
  readonly hz: number;
  /** Relative frequency drift over the track. */
  readonly drift: number;
  readonly steady: boolean;
}

/** Prominent narrow spectral peaks per frame (bin indices). */
function peaksOf(m: Float32Array, lo: number, hi: number): number[] {
  const out: number[] = [];
  const thr = Math.pow(10, FOREIGN.toneDb / 20);
  for (let i = Math.max(25, lo); i < Math.min(m.length - 25, hi); i++) {
    if (m[i] <= m[i - 1] || m[i] < m[i + 1]) continue;
    const nb = Array.from(m.subarray(i - 24, i + 25)).sort((a, b) => a - b);
    if (m[i] > nb[24] * thr && m[i] > 1e-5) out.push(i);
  }
  return out;
}

/** Tracks of prominent tones (300 Hz – 8 kHz) at least FOREIGN.toneMinS long. */
export function detectTones(x: Float32Array, sr: number): ToneTrack[] {
  const s = stft(x, sr, 2048, 0.01);
  const hz = sr / s.n;
  const lo = Math.floor(FOREIGN.toneLo / hz), hi = Math.ceil(FOREIGN.toneHi / hz);
  let open: { bins: number[]; f0: number }[] = [];
  const done: ToneTrack[] = [];
  const close = (tr: { bins: number[]; f0: number }): void => {
    const len = tr.bins.length * 0.01;
    if (len < FOREIGN.toneMinS) return;
    const fmin = Math.min(...tr.bins), fmax = Math.max(...tr.bins);
    const drift = (fmax - fmin) / Math.max(1, fmin);
    done.push({ t0: tr.f0 * 0.01, t1: tr.f0 * 0.01 + len, hz: quantile(tr.bins, 0.5) * hz, drift, steady: drift <= FOREIGN.steadyDrift });
  };
  s.frames.forEach((m, f) => {
    const pk = peaksOf(m, lo, hi);
    const next: { bins: number[]; f0: number }[] = [];
    for (const p of pk) {
      const tr = open.find((o) => Math.abs(o.bins[o.bins.length - 1] - p) <= 2 && !next.includes(o));
      if (tr) { tr.bins.push(p); next.push(tr); } else next.push({ bins: [p], f0: f });
    }
    for (const o of open) if (!next.includes(o)) close(o);
    open = next;
  });
  for (const o of open) close(o);
  return done;
}

/** Quiet gaps (s) after the first loud part that are followed by another loud part. */
export function detectGaps(x: Float32Array, sr: number, floorDb: number): Region[] {
  const hop = 0.01;
  const w = Math.round(0.03 * sr), h = Math.round(hop * sr);
  const L: number[] = [];
  for (let s = 0; s + w <= x.length; s += h) {
    let e = 0;
    for (let i = s; i < s + w; i++) e += x[i] * x[i];
    L.push(10 * Math.log10(Math.max(1e-18, e / w)));
  }
  const out: Region[] = [];
  let quiet = -1;
  let seenLoud = false;
  for (let f = 0; f < L.length; f++) {
    if (L[f] >= floorDb + 15) {
      if (seenLoud && quiet >= 0 && (f - quiet) * hop >= FOREIGN.gapS) out.push({ t0: quiet * hop, t1: f * hop });
      seenLoud = true;
      quiet = -1;
    } else if (L[f] <= floorDb + 3) {
      if (quiet < 0) quiet = f;
    }
  }
  return out;
}
