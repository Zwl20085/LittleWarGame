/** Small deterministic signal helpers. */

/** Deterministic PRNG (mulberry32). */
export function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export const TAU = Math.PI * 2;

/** Stereo impulse response of the effects reverb: decaying noise under a one-pole lowpass at `damp` Hz. */
export function impulse(sr: number, seconds: number, seed: number, damp: number): [Float32Array, Float32Array] {
  const n = Math.max(1, Math.ceil(sr * seconds));
  const k = 1 - Math.exp((-TAU * damp) / sr);
  // Exponential decay reaching -60 dB at the end; short fade-in avoids a click.
  const decay = Math.exp(-6.9 / n);
  const fade = sr * 0.008;
  const channel = (c: number): Float32Array => {
    const r = rng(seed + c * 977);
    const ch = new Float32Array(n);
    let e = 1;
    let y = 0;
    for (let i = 0; i < n; i++) {
      y += k * ((r() * 2 - 1) * e * (i < fade ? i / fade : 1) - y);
      ch[i] = y;
      e *= decay;
    }
    return ch;
  };
  return [channel(0), channel(1)];
}
