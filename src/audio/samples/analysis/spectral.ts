/**
 * Spectral helpers for the recorded-audio review (pure): FFT, short-time spectra, level
 * envelopes in dB, log-spaced band energies and the spectral centroid.
 */

export const dbOf = (x: number): number => 20 * Math.log10(Math.max(1e-9, x));

/** In-place iterative radix-2 complex FFT (length must be a power of two). */
export function fft(re: Float64Array, im: Float64Array): void {
  const n = re.length;
  for (let i = 1, j = 0; i < n; i++) {
    let bit = n >> 1;
    for (; j & bit; bit >>= 1) j ^= bit;
    j ^= bit;
    if (i < j) {
      [re[i], re[j]] = [re[j], re[i]];
      [im[i], im[j]] = [im[j], im[i]];
    }
  }
  for (let len = 2; len <= n; len <<= 1) {
    const ang = (-2 * Math.PI) / len;
    const wr = Math.cos(ang);
    const wi = Math.sin(ang);
    for (let i = 0; i < n; i += len) {
      let cr = 1, ci = 0;
      for (let k = 0; k < len / 2; k++) {
        const a = i + k, b = a + len / 2;
        const tr = re[b] * cr - im[b] * ci;
        const ti = re[b] * ci + im[b] * cr;
        re[b] = re[a] - tr; im[b] = im[a] - ti;
        re[a] += tr; im[a] += ti;
        const nr = cr * wr - ci * wi;
        ci = cr * wi + ci * wr;
        cr = nr;
      }
    }
  }
}

export interface Stft {
  /** Magnitude spectra, one per frame (n/2 + 1 bins). */
  readonly frames: Float32Array[];
  readonly n: number;
  readonly hop: number;
  readonly sr: number;
}

/** Hann-windowed magnitude spectra; frame k is centred at k * hop samples. */
export function stft(x: Float32Array, sr: number, n = 1024, hopS = 0.01): Stft {
  const hop = Math.round(hopS * sr);
  const win = new Float64Array(n);
  for (let i = 0; i < n; i++) win[i] = 0.5 - 0.5 * Math.cos((2 * Math.PI * i) / n);
  const re = new Float64Array(n);
  const im = new Float64Array(n);
  const frames: Float32Array[] = [];
  for (let c = 0; c < x.length; c += hop) {
    for (let i = 0; i < n; i++) {
      const k = c - n / 2 + i;
      re[i] = k >= 0 && k < x.length ? x[k] * win[i] : 0;
      im[i] = 0;
    }
    fft(re, im);
    const m = new Float32Array(n / 2 + 1);
    for (let i = 0; i <= n / 2; i++) m[i] = Math.hypot(re[i], im[i]) / (n / 4);
    frames.push(m);
  }
  return { frames, n, hop, sr };
}

/** RMS level (dBFS) in frames of `win` s, hop `hop` s. */
export function levelDb(x: Float32Array, sr: number, win = 0.01, hop = win): Float32Array {
  const w = Math.max(1, Math.round(win * sr));
  const h = Math.max(1, Math.round(hop * sr));
  const n = Math.max(0, Math.floor((x.length - w) / h) + 1);
  const pre = new Float64Array(x.length + 1);
  for (let i = 0; i < x.length; i++) pre[i + 1] = pre[i] + x[i] * x[i];
  const out = new Float32Array(n);
  for (let f = 0; f < n; f++) out[f] = 10 * Math.log10(Math.max(1e-18, (pre[f * h + w] - pre[f * h]) / w));
  return out;
}

/** Value at quantile q (0–1) of an array (copy sorted). */
export function quantile(a: ArrayLike<number>, q: number): number {
  if (!a.length) return NaN;
  const s = Array.from(a).sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.max(0, Math.floor(q * (s.length - 1))))];
}

/** Log-spaced band edges (Hz) from `lo` to `hi`. */
export function logBands(count: number, lo = 60, hi = 16000): number[] {
  return Array.from({ length: count + 1 }, (_, i) => lo * Math.pow(hi / lo, i / count));
}

/** Mean energy (dB) per band over frames [f0, f1) of a STFT. */
export function bandProfile(s: Stft, f0: number, f1: number, edges: readonly number[]): number[] {
  const out = new Array<number>(edges.length - 1).fill(0);
  const hz = s.sr / s.n;
  const a = Math.max(0, f0), b = Math.min(s.frames.length, Math.max(a + 1, f1));
  for (let f = a; f < b; f++) {
    const m = s.frames[f];
    for (let k = 0; k < out.length; k++) {
      const lo = Math.max(1, Math.floor(edges[k] / hz)), hi = Math.min(m.length - 1, Math.max(lo + 1, Math.ceil(edges[k + 1] / hz)));
      let e = 0;
      for (let i = lo; i < hi; i++) e += m[i] * m[i];
      out[k] += e / (hi - lo);
    }
  }
  return out.map((e) => 10 * Math.log10(Math.max(1e-20, e / (b - a))));
}

/** Spectral centroid (Hz) of one magnitude frame. */
export function centroid(m: Float32Array, sr: number, n: number): number {
  let num = 0, den = 0;
  for (let i = 1; i < m.length; i++) {
    const p = m[i] * m[i];
    num += p * ((i * sr) / n);
    den += p;
  }
  return den > 0 ? num / den : 0;
}

/** Least-squares slope of y against its index (units of y per step). */
export function slope(y: ArrayLike<number>): number {
  const n = y.length;
  if (n < 2) return 0;
  const mx = (n - 1) / 2;
  let my = 0;
  for (let i = 0; i < n; i++) my += y[i];
  my /= n;
  let num = 0, den = 0;
  for (let i = 0; i < n; i++) {
    num += (i - mx) * (y[i] - my);
    den += (i - mx) * (i - mx);
  }
  return num / den;
}
