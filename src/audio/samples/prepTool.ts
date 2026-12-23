/**
 * Recorded-audio asset tool, browser side (driven by assets-src/audio/tools/prep.mjs in
 * Playwright's Chromium). Decoding uses the browser's own decoders (WAV / FLAC / MP3 / Ogg),
 * resampling uses an OfflineAudioContext and encoding uses WebCodecs' Opus encoder; ogg.ts
 * wraps the packets. No external tools are needed.
 */
import { integratedLufs } from '../offline/loudness';
import { muxOggOpus } from './ogg';
import { clipStats, cutTake, envelope, mono, normalizePeak, onsets, rideGain, sealLoop, type ClipStats } from './prepCore';

const OUT_RATE = 48000;

/** Minimal WebCodecs typings (the repo's TS lib predates them). */
interface EncodedChunk {
  readonly byteLength: number;
  readonly duration: number | null;
  copyTo(dst: Uint8Array): void;
}
interface Encoder {
  configure(c: { codec: string; sampleRate: number; numberOfChannels: number; bitrate: number }): void;
  encode(d: unknown): void;
  flush(): Promise<void>;
  close(): void;
}
interface Codecs {
  AudioEncoder: new (init: { output: (c: EncodedChunk) => void; error: (e: unknown) => void }) => Encoder;
  AudioData: new (init: { format: 'f32-planar'; sampleRate: number; numberOfFrames: number; numberOfChannels: number; timestamp: number; data: Float32Array }) => unknown;
}
const codecs = globalThis as unknown as Codecs;

export interface Analysis {
  readonly seconds: number;
  readonly rate: number;
  readonly channels: number;
  readonly stats: ClipStats;
  readonly onsets: readonly number[];
}

/** What to make from one raw file. */
export interface PrepOp {
  readonly url: string;
  /** 'take': cut from `at` to `until` (or the decay); 'loop': seal `len` s from `at`; 'track': the whole file (music). */
  readonly mode: 'take' | 'loop' | 'track';
  readonly at?: number;
  readonly until?: number;
  readonly len?: number;
  readonly maxLen?: number;
  readonly stereo?: boolean;
  readonly peakDb?: number;
  readonly bitrate?: number;
  /** Highpass (Hz) to take rumble out of old recordings. */
  readonly highpass?: number;
  /** Notch filters (Hz) for mains hum on the film-era recordings (e.g. [60, 120, 180]). */
  readonly notch?: readonly number[];
  /** Even out the loudness of a piece of music ('track' only). */
  readonly ride?: boolean;
  readonly tags?: readonly string[];
}

export interface PrepResult {
  readonly oggB64: string;
  readonly seconds: number;
  readonly stats: ClipStats;
  /** Integrated loudness after peak normalisation (LUFS). */
  readonly lufs: number;
  /** Loudness of the loudest 10 s ('track' only). */
  readonly loudest?: number;
}

async function decode(url: string): Promise<AudioBuffer> {
  const bytes = await (await fetch(url)).arrayBuffer();
  const ctx = new OfflineAudioContext(1, 1, 44100);
  return ctx.decodeAudioData(bytes);
}

async function analyze(url: string): Promise<Analysis> {
  const b = await decode(url);
  const chs = Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i));
  const m = mono(chs);
  return { seconds: b.duration, rate: b.sampleRate, channels: b.numberOfChannels, stats: clipStats(m, b.sampleRate), onsets: onsets(m, b.sampleRate) };
}

/** Resample (and optionally highpass) to 48 kHz through an offline graph. */
async function resample(b: AudioBuffer, channels: number, highpass: number, notch: readonly number[]): Promise<Float32Array[]> {
  const ctx = new OfflineAudioContext(channels, Math.ceil(b.duration * OUT_RATE), OUT_RATE);
  const src = ctx.createBufferSource();
  src.buffer = b;
  let head: AudioNode = src;
  if (highpass > 0) {
    const f = ctx.createBiquadFilter();
    f.type = 'highpass';
    f.frequency.value = highpass;
    f.Q.value = 0.6;
    head = head.connect(f);
  }
  for (const hz of notch) {
    const n = ctx.createBiquadFilter();
    n.type = 'notch';
    n.frequency.value = hz;
    n.Q.value = 12;
    head = head.connect(n);
  }
  head.connect(ctx.destination);
  src.start();
  const r = await ctx.startRendering();
  return Array.from({ length: channels }, (_, i) => r.getChannelData(i).slice());
}

async function encodeOpus(chs: readonly Float32Array[], bitrate: number, tags: readonly string[]): Promise<Uint8Array> {
  const packets: Uint8Array[] = [];
  const frames: number[] = [];
  let failure: unknown = null;
  const enc = new codecs.AudioEncoder({
    output: (chunk) => {
      const p = new Uint8Array(chunk.byteLength);
      chunk.copyTo(p);
      packets.push(p);
      frames.push(Math.round(((chunk.duration ?? 20000) * OUT_RATE) / 1e6));
    },
    error: (e) => { failure = e; },
  });
  enc.configure({ codec: 'opus', sampleRate: OUT_RATE, numberOfChannels: chs.length, bitrate });
  const n = chs[0].length;
  const block = OUT_RATE;
  for (let s = 0; s < n; s += block) {
    const len = Math.min(block, n - s);
    const planar = new Float32Array(len * chs.length);
    chs.forEach((c, k) => planar.set(c.subarray(s, s + len), k * len));
    enc.encode(new codecs.AudioData({ format: 'f32-planar', sampleRate: OUT_RATE, numberOfFrames: len, numberOfChannels: chs.length, timestamp: Math.round((s / OUT_RATE) * 1e6), data: planar }));
  }
  await enc.flush();
  enc.close();
  if (failure) throw failure instanceof Error ? failure : new Error(String(failure));
  return muxOggOpus(packets, frames, { channels: chs.length, inputRate: OUT_RATE, totalSamples: n, tags });
}

function b64(bytes: Uint8Array): string {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

async function prep(op: PrepOp): Promise<PrepResult> {
  const b = await decode(op.url);
  const stereo = !!op.stereo && b.numberOfChannels > 1;
  let chs = await resample(b, stereo ? 2 : 1, op.highpass ?? 0, op.notch ?? []);
  if (!stereo) chs = [mono(chs)];
  const sr = OUT_RATE;
  if (op.mode === 'take') chs = chs.map((c) => cutTake(c, sr, op.at ?? 0, op.until ?? c.length / sr, op.maxLen ?? 6));
  else if (op.mode === 'loop') chs = chs.map((c) => sealLoop(c, sr, op.at ?? 0, op.len ?? 4));
  else if (op.ride) chs = rideGain(chs, sr);
  // Peak-normalise (stereo-linked).
  let peak = 0;
  for (const c of chs) for (let i = 0; i < c.length; i++) peak = Math.max(peak, Math.abs(c[i]));
  const g = peak > 0 ? Math.pow(10, (op.peakDb ?? -1) / 20) / peak : 1;
  for (const c of chs) for (let i = 0; i < c.length; i++) c[i] *= g;
  if (chs.length === 1) normalizePeak(chs[0], op.peakDb ?? -1);
  const ogg = await encodeOpus(chs, op.bitrate ?? 64000, op.tags ?? []);
  return { oggB64: b64(ogg), seconds: chs[0].length / sr, stats: clipStats(mono(chs), sr), lufs: integratedLufs(chs, sr), ...(op.mode === 'track' ? { loudest: loudest(chs, sr) } : {}) };
}

/** Loudness (LUFS) of the loudest 10 s of a piece. */
function loudest(chs: readonly Float32Array[], sr: number): number {
  const w = sr * 10;
  let max = -Infinity;
  for (let s = 0; s + w <= chs[0].length; s += w / 2) max = Math.max(max, integratedLufs(chs.map((c) => c.subarray(s, s + w)), sr));
  return max;
}

/**
 * Start (s) of the steadiest loud `len`-second window between `from` and `to`: highest mean
 * level minus twice its spread (dB), so a loop sits on the even part of a pass-by.
 */
async function bestLoop(url: string, len: number, from = 0, to = Infinity): Promise<number> {
  const b = await decode(url);
  const env = envelope(mono(Array.from({ length: b.numberOfChannels }, (_, i) => b.getChannelData(i))), b.sampleRate, 0.1);
  const dbs = Array.from(env, (x) => 20 * Math.log10(Math.max(1e-9, x)));
  const w = Math.round(len * 10);
  let best = from;
  let score = -Infinity;
  for (let f = Math.round(from * 10); f + w + 5 < Math.min(dbs.length, to * 10); f += 5) {
    const seg = dbs.slice(f, f + w);
    const mean = seg.reduce((a, c) => a + c, 0) / w;
    const sd = Math.sqrt(seg.reduce((a, c) => a + (c - mean) ** 2, 0) / w);
    if (mean - 2 * sd > score) {
      score = mean - 2 * sd;
      best = f / 10;
    }
  }
  return best;
}

/** Decode a raw file and resample it to 48 kHz (all channels): base64 float32 per channel. */
async function decodePcm(url: string): Promise<{ rate: number; channels: string[] }> {
  const b = await decode(url);
  const chs = await resample(b, Math.min(2, b.numberOfChannels), 0, []);
  return { rate: OUT_RATE, channels: chs.map((c) => b64(new Uint8Array(c.buffer, c.byteOffset, c.byteLength))) };
}

/** Like decodePcm, for file bytes sent by the tool (base64): names with ';' or '&' need no URL. */
async function decodeBytes(data: string): Promise<{ rate: number; channels: string[] }> {
  const bin = atob(data);
  const u = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
  const b = await new OfflineAudioContext(1, 1, 44100).decodeAudioData(u.buffer);
  const chs = await resample(b, Math.min(2, b.numberOfChannels), 0, []);
  return { rate: OUT_RATE, channels: chs.map((c) => b64(new Uint8Array(c.buffer, c.byteOffset, c.byteLength))) };
}

/** Encode already-processed 48 kHz PCM (base64 float32 per channel) to Ogg Opus. */
async function encodePcm(channels: readonly string[], bitrate: number, tags: readonly string[]): Promise<{ oggB64: string; lufs: number }> {
  const chs = channels.map((s) => {
    const bin = atob(s);
    const u = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) u[i] = bin.charCodeAt(i);
    return new Float32Array(u.buffer);
  });
  const ogg = await encodeOpus(chs, bitrate, tags);
  return { oggB64: b64(ogg), lufs: integratedLufs(chs, OUT_RATE) };
}

(window as unknown as { audioPrep: unknown }).audioPrep = { analyze, prep, bestLoop, decodePcm, decodeBytes, encodePcm };
document.title = 'audio-prep-ready';
