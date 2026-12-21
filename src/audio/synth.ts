/**
 * Synthesis building blocks for the 5.1 battle sound set (recipesGuns / recipesBlasts /
 * recipesLoops / recipesAmbient). Everything renders into plain Float32Arrays (mono, sample
 * rate `sr`), deterministic for a seed, so the bank builds identically in the worker, on the
 * main thread and in the offline renderer. Buffers passed in are documented scratch: the
 * helpers add into them in place.
 */
import { TAU } from './dsp';

export type Rng = () => number;

/** RBJ-cookbook biquad (transposed direct form II), processed in place. */
export class Biquad {
  private b0 = 1;
  private b1 = 0;
  private b2 = 0;
  private a1 = 0;
  private a2 = 0;
  private z1 = 0;
  private z2 = 0;

  constructor(type: 'lp' | 'hp' | 'bp' | 'peak' | 'hs' | 'ls', sr: number, f: number, q = 0.707, gainDb = 0) {
    this.set(type, sr, f, q, gainDb);
  }

  set(type: 'lp' | 'hp' | 'bp' | 'peak' | 'hs' | 'ls', sr: number, f: number, q = 0.707, gainDb = 0): void {
    const w = (TAU * Math.min(f, sr * 0.45)) / sr;
    const cw = Math.cos(w);
    const sw = Math.sin(w);
    const alpha = sw / (2 * Math.max(0.05, q));
    const A = Math.pow(10, gainDb / 40);
    let b0: number, b1: number, b2: number, a0: number, a1: number, a2: number;
    if (type === 'lp') [b0, b1, b2, a0, a1, a2] = [(1 - cw) / 2, 1 - cw, (1 - cw) / 2, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'hp') [b0, b1, b2, a0, a1, a2] = [(1 + cw) / 2, -(1 + cw), (1 + cw) / 2, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'bp') [b0, b1, b2, a0, a1, a2] = [alpha, 0, -alpha, 1 + alpha, -2 * cw, 1 - alpha];
    else if (type === 'peak') [b0, b1, b2, a0, a1, a2] = [1 + alpha * A, -2 * cw, 1 - alpha * A, 1 + alpha / A, -2 * cw, 1 - alpha / A];
    else {
      const s = 2 * Math.sqrt(A) * alpha;
      const sh = type === 'hs' ? 1 : -1;
      b0 = A * ((A + 1) + sh * (A - 1) * cw + s);
      b1 = -2 * sh * A * ((A - 1) + sh * (A + 1) * cw);
      b2 = A * ((A + 1) + sh * (A - 1) * cw - s);
      a0 = (A + 1) - sh * (A - 1) * cw + s;
      a1 = 2 * sh * ((A - 1) - sh * (A + 1) * cw);
      a2 = (A + 1) - sh * (A - 1) * cw - s;
    }
    this.b0 = b0 / a0;
    this.b1 = b1 / a0;
    this.b2 = b2 / a0;
    this.a1 = a1 / a0;
    this.a2 = a2 / a0;
  }

  tick(x: number): number {
    const y = this.b0 * x + this.z1;
    this.z1 = this.b1 * x - this.a1 * y + this.z2;
    this.z2 = this.b2 * x - this.a2 * y;
    return y;
  }

  run(buf: Float32Array, from = 0, to = buf.length): Float32Array {
    for (let i = from; i < to; i++) buf[i] = this.tick(buf[i]);
    return buf;
  }
}

/** Filter a whole buffer with a fresh biquad (convenience). */
export function filt(buf: Float32Array, type: 'lp' | 'hp' | 'bp' | 'peak' | 'hs' | 'ls', sr: number, f: number, q = 0.707, gainDb = 0): Float32Array {
  return new Biquad(type, sr, f, q, gainDb).run(buf);
}

/** Paul Kellet's pink-noise filter state, one sample per call. */
export function pinkSource(r: Rng): () => number {
  let b0 = 0, b1 = 0, b2 = 0, b3 = 0, b4 = 0, b5 = 0, b6 = 0;
  return () => {
    const w = r() * 2 - 1;
    b0 = 0.99886 * b0 + w * 0.0555179;
    b1 = 0.99332 * b1 + w * 0.0750759;
    b2 = 0.969 * b2 + w * 0.153852;
    b3 = 0.8665 * b3 + w * 0.3104856;
    b4 = 0.55 * b4 + w * 0.5329522;
    b5 = -0.7616 * b5 - w * 0.016898;
    const out = b0 + b1 + b2 + b3 + b4 + b5 + b6 + w * 0.5362;
    b6 = w * 0.115926;
    return out * 0.11;
  };
}

/**
 * Muzzle-blast pressure pulse: a sharp positive peak and a longer negative lobe (an
 * N-shaped shock), `width` seconds long. This is what makes a report "crack" instead of hiss.
 */
export function nwave(buf: Float32Array, sr: number, t: number, amp: number, width: number): void {
  const s0 = Math.floor(t * sr);
  const n = Math.max(2, Math.round(width * sr));
  for (let i = 0; i < n && s0 + i < buf.length; i++) {
    const x = i / n;
    // Rise in ~8 % of the width, linear fall through zero, recovery: an asymmetric N.
    const v = x < 0.08 ? x / 0.08 : 1 - 2.1 * ((x - 0.08) / 0.92);
    buf[s0 + i] += amp * v * (x > 0.85 ? (1 - x) / 0.15 : 1);
  }
}

/** Filtered noise burst: attack, exponential decay, biquad colour. Adds into `buf`. */
export function burst(buf: Float32Array, sr: number, r: Rng, t: number, amp: number, decay: number, type: 'lp' | 'hp' | 'bp', f: number, q = 0.707, attack = 0.0005): void {
  const s0 = Math.floor(t * sr);
  const len = Math.min(buf.length - s0, Math.ceil(decay * 7 * sr));
  if (len <= 0) return;
  const bq = new Biquad(type, sr, f, q);
  const atk = Math.max(1, attack * sr);
  const k = Math.exp(-1 / (decay * sr));
  let e = amp;
  for (let i = 0; i < len; i++) {
    buf[s0 + i] += bq.tick(r() * 2 - 1) * e * (i < atk ? i / atk : 1);
    e *= k;
  }
}

/**
 * Outdoor reverberant tail after an impulsive event: lowpassed noise that blooms in
 * `attack` and dies in `decay`, getting darker as it goes (air absorption).
 */
export function tail(buf: Float32Array, sr: number, r: Rng, t: number, amp: number, decay: number, lpStart: number, lpEnd: number, attack = 0.012): void {
  const s0 = Math.floor(t * sr);
  const len = Math.min(buf.length - s0, Math.ceil(decay * 6 * sr));
  if (len <= 0) return;
  const bq = new Biquad('lp', sr, lpStart, 0.6);
  const k = Math.exp(-1 / (decay * sr));
  const atk = Math.max(1, attack * sr);
  let e = amp;
  for (let i = 0; i < len; i++) {
    if ((i & 63) === 0) bq.set('lp', sr, lpStart * Math.pow(lpEnd / lpStart, Math.min(1, i / len)), 0.6);
    const a = i < atk ? i / atk : 1;
    buf[s0 + i] += bq.tick(r() * 2 - 1) * e * a * a;
    e *= k;
  }
}

/** Sine with an exponential pitch glide, attack and decay (thumps, body). */
export function thump(buf: Float32Array, sr: number, t: number, f0: number, f1: number, glide: number, amp: number, decay: number, attack = 0.002): void {
  const s0 = Math.floor(t * sr);
  const len = Math.min(buf.length - s0, Math.ceil(decay * 7 * sr));
  if (len <= 0) return;
  const k = Math.exp(-1 / (decay * sr));
  const atk = Math.max(1, attack * sr);
  const gl = Math.max(1, glide * sr);
  let e = amp;
  let ph = 0;
  for (let i = 0; i < len; i++) {
    const f = f1 + (f0 - f1) * Math.exp(-i / gl);
    ph += (TAU * f) / sr;
    buf[s0 + i] += Math.sin(ph) * e * (i < atk ? i / atk : 1);
    e *= k;
  }
}

/** Decaying resonant ping (metal, wood, stone): a few inharmonic partials. */
export function ping(buf: Float32Array, sr: number, t: number, f: number, ratios: readonly number[], amp: number, decay: number, r: Rng): void {
  const s0 = Math.floor(t * sr);
  for (let p = 0; p < ratios.length; p++) {
    const fr = Math.min(sr * 0.45, f * ratios[p] * (1 + (r() - 0.5) * 0.01));
    const d = decay / (1 + p * 0.5);
    const len = Math.min(buf.length - s0, Math.ceil(d * 6 * sr));
    const w = (TAU * fr) / sr;
    const k = Math.exp(-1 / (d * sr));
    let e = amp / (1 + p * 0.7);
    let ph = r() * TAU;
    for (let i = 0; i < len; i++) {
      ph += w;
      buf[s0 + i] += Math.sin(ph) * e * Math.min(1, i / (sr * 0.0008));
      e *= k;
    }
  }
}

/**
 * Debris / gravel: `count` short grains between t0 and t0 + span, denser early
 * (density falls as a power of time), each a filtered click at a random pitch band.
 */
export function debris(buf: Float32Array, sr: number, r: Rng, t0: number, span: number, count: number, amp: number, lo: number, hi: number): void {
  for (let i = 0; i < count; i++) {
    const u = Math.pow(r(), 1.8);
    const t = t0 + u * span;
    const f = lo * Math.pow(hi / lo, r());
    const a = amp * (0.25 + r() * 0.75) * (1 - 0.7 * u);
    burst(buf, sr, r, t, a, 0.002 + r() * 0.012, 'bp', f, 1.2 + r() * 2);
  }
}

/** Mix `src` into `dst` at `t` seconds with a gain (dst is scratch). */
export function mixIn(dst: Float32Array, src: Float32Array, sr: number, t: number, gain: number): void {
  const s0 = Math.floor(t * sr);
  const n = Math.min(src.length, dst.length - s0);
  for (let i = 0; i < n; i++) dst[s0 + i] += src[i] * gain;
}

/**
 * Discrete reflections of the dry signal (treeline / buildings / hillside), each later,
 * quieter and darker: the "outdoors" of a gunshot. `dry` is copied, not changed.
 */
export function reflections(buf: Float32Array, dry: Float32Array, sr: number, r: Rng, n: number, first: number, spread: number, gain: number, lp: number): void {
  for (let k = 0; k < n; k++) {
    const t = first + Math.pow(r(), 0.8) * spread;
    const c = dry.slice();
    filt(c, 'lp', sr, lp / (1 + k * 0.4), 0.6);
    filt(c, 'hp', sr, 90, 0.6);
    mixIn(buf, c, sr, t, gain * (0.5 + r() * 0.5) / (1 + k * 0.6));
  }
}

/** Level (linear) below which a one-shot's tail is cut off (about -64 dBFS after normalising). */
const TRIM_FLOOR = 0.0006;

/**
 * Gentle saturation + normalise to `peak`, with a click-free end. One-shots (`trim`) are cut
 * where the tail falls below TRIM_FLOOR (saves bank memory); loops must pass trim = false.
 */
export function master(buf: Float32Array, peak = 0.9, drive = 1, trim = true): Float32Array {
  let m = 0;
  for (let i = 0; i < buf.length; i++) {
    const x = drive === 1 ? buf[i] : Math.tanh(buf[i] * drive) / Math.tanh(drive);
    buf[i] = x;
    m = Math.max(m, Math.abs(x));
  }
  if (m > 0) for (let i = 0; i < buf.length; i++) buf[i] *= peak / m;
  let out = buf;
  if (trim) {
    let last = buf.length - 1;
    while (last > 0 && Math.abs(buf[last]) < TRIM_FLOOR) last--;
    out = buf.slice(0, Math.min(buf.length, last + 1 + 384));
  }
  const fade = Math.min(out.length, 384);
  for (let i = 0; i < fade; i++) out[out.length - 1 - i] *= i / fade;
  return out;
}

/** Remove DC and sub-sonic drift (one-pole highpass). */
export function dc(buf: Float32Array, sr: number, f = 20): Float32Array {
  return filt(buf, 'hp', sr, f, 0.5);
}
