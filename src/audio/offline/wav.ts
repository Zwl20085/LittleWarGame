/**
 * 16-bit PCM WAV encoding (pure) and the delivery master: loudness-normalise to a target
 * with a cap on limiter gain reduction, then the look-ahead limiter and TPDF dither.
 */
import { rng } from '../dsp';
import { limit } from '../limiter';
import { integratedLufs, peakDb } from './loudness';

export interface MasterReport {
  readonly lufsIn: number;
  readonly lufs: number;
  readonly peakDb: number;
  readonly gainDb: number;
  readonly limiterDb: number;
}

/** Deepest limiter gain reduction accepted to reach the loudness target (dB). */
const MAX_LIMIT_DB = 4;
/** Limiter threshold: -1 dBFS. */
const THRESHOLD = 0.891;

/**
 * Normalise stereo channels (in place) towards `target` LUFS, never limiting deeper than
 * MAX_LIMIT_DB. `fixedGainDb` applies a given gain instead (files that must keep a shared balance).
 */
export function masterTo(chs: Float32Array[], sr: number, target = -16, fixedGainDb: number | null = null): MasterReport {
  const lufsIn = integratedLufs(chs, sr);
  let gainDb = fixedGainDb ?? (Number.isFinite(lufsIn) ? target - lufsIn : 0);
  const src = chs.map((c) => c.slice());
  let stats = { minGainDb: 0, peakIn: 0, peakOut: 0 };
  for (let pass = 0; pass < 4; pass++) {
    const g = Math.pow(10, gainDb / 20);
    for (let c = 0; c < chs.length; c++) for (let i = 0; i < chs[c].length; i++) chs[c][i] = src[c][i] * g;
    stats = limit(chs, sr, THRESHOLD);
    if (stats.minGainDb >= -MAX_LIMIT_DB - 0.05) break;
    gainDb -= -stats.minGainDb - MAX_LIMIT_DB;
  }
  return { lufsIn, lufs: integratedLufs(chs, sr), peakDb: peakDb(chs), gainDb, limiterDb: stats.minGainDb };
}

/** Interleaved 16-bit PCM WAV with TPDF dither; samples are clamped to the 16-bit range. */
export function encodeWav16(chs: readonly Float32Array[], sr: number, seed = 1): Uint8Array {
  const n = chs[0].length;
  const nc = chs.length;
  const data = n * nc * 2;
  const buf = new ArrayBuffer(44 + data);
  const v = new DataView(buf);
  const str = (o: number, s: string): void => { for (let i = 0; i < s.length; i++) v.setUint8(o + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + data, true); str(8, 'WAVE');
  str(12, 'fmt '); v.setUint32(16, 16, true); v.setUint16(20, 1, true); v.setUint16(22, nc, true);
  v.setUint32(24, sr, true); v.setUint32(28, sr * nc * 2, true); v.setUint16(32, nc * 2, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, data, true);
  const r = rng(seed);
  let o = 44;
  for (let i = 0; i < n; i++) {
    for (let c = 0; c < nc; c++) {
      const d = (r() - r()) / 32768;
      const s = Math.max(-32768, Math.min(32767, Math.round((chs[c][i] + d) * 32767)));
      v.setInt16(o, s, true);
      o += 2;
    }
  }
  return new Uint8Array(buf);
}
