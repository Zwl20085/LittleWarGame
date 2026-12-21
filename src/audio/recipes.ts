import { alloc, bandpass, finish, loopSeal, lowpass, noiseBurst, partial, rng, rumble, sweep, TAU } from './dsp';
import { AMBIENT_RECIPES } from './recipesAmbient';
import { BLAST_RECIPES } from './recipesBlasts';
import { GUN_RECIPES } from './recipesGuns';
import { LOOP_RECIPES } from './recipesLoops';

/**
 * Sound recipes: each returns a mono Float32Array at sample rate `sr`.
 * `v` is the variant index (different deterministic seed / small timing changes).
 */
export type Recipe = (sr: number, v: number) => Float32Array;

const rumbleLoop: Recipe = (sr, v) => {
  const r = rng(1515 + v);
  const b = alloc(sr, 6.5);
  rumble(b, sr, r, 0, 3, 1e9, 0.0001);
  lowpass(b, sr, 160);
  return finish(loopSeal(b, sr, 1.0), 0.8);
};

const uiClick: Recipe = (sr, v) => {
  const r = rng(1616 + v);
  const b = alloc(sr, 0.06);
  noiseBurst(b, sr, r, 0, 0.6, 0.0015);
  partial(b, sr, 0.001, 1850 + v * 250, 0.35, 0.012);
  partial(b, sr, 0.001, 620, 0.25, 0.01);
  return finish(b, 0.5);
};

/** Brass hand-bell (inharmonic bell partials). */
function bell(sr: number, freq: number, dur: number, seed: number): Float32Array {
  const r = rng(seed);
  const b = alloc(sr, dur);
  const ratios = [0.5, 1, 1.19, 1.56, 2, 2.51, 2.66, 3.01, 4.1];
  ratios.forEach((k, i) => partial(b, sr, 0, freq * k * (1 + (r() - 0.5) * 0.003), (i === 1 ? 0.6 : 0.3) / (1 + i * 0.35), dur * 0.35 / (1 + i * 0.25)));
  noiseBurst(b, sr, r, 0, 0.15, 0.003);
  return finish(b, 0.7);
}
const bellChime: Recipe = (sr) => bell(sr, 784, 2.6, 1717);
const bellToll: Recipe = (sr) => bell(sr, 196, 5.0, 1818);

/** Field-telephone alarm: soft two-tone warble, three times. */
const alarm: Recipe = (sr) => {
  const b = alloc(sr, 1.6);
  for (let k = 0; k < 3; k++) {
    for (let h = 0; h < 2; h++) {
      const t0 = k * 0.5 + h * 0.22;
      const f = h === 0 ? 660 : 495;
      const s0 = Math.floor(t0 * sr);
      const len = Math.floor(0.2 * sr);
      for (let i = 0; i < len && s0 + i < b.length; i++) {
        const t = i / sr;
        const env = Math.min(1, t / 0.01) * Math.min(1, (0.2 - t) / 0.03);
        const ph = TAU * f * t;
        b[s0 + i] += (Math.sin(ph) + Math.sin(ph * 3) * 0.2 + Math.sin(ph * 2.01) * 0.15) * env * 0.5;
      }
    }
  }
  return finish(lowpass(b, sr, 2600), 0.6);
};

/** Teleprinter: a quick run of key strikes. */
const teleprinter: Recipe = (sr, v) => {
  const r = rng(1919 + v * 37);
  const b = alloc(sr, 0.7);
  const n = 8 + Math.floor(r() * 6);
  for (let i = 0; i < n; i++) {
    const t = 0.01 + i * 0.042 + r() * 0.01;
    noiseBurst(b, sr, r, t, 0.6, 0.002);
    partial(b, sr, t, 1300 + r() * 500, 0.25, 0.01);
    partial(b, sr, t, 380, 0.2, 0.012);
  }
  partial(b, sr, n * 0.042 + 0.03, 2093, 0.25, 0.08); // carriage bell
  return finish(b, 0.5);
};

/** Radio: squelch, a burst of syllable-like band-limited noise, squelch tail. */
const radio: Recipe = (sr, v) => {
  const r = rng(2020 + v * 41);
  const b = alloc(sr, 1.3);
  noiseBurst(b, sr, r, 0, 0.5, 0.05, 0.005);
  const s0 = Math.floor(0.08 * sr);
  const syl = 4.5 + r() * 2;
  for (let i = s0; i < Math.floor(1.0 * sr); i++) {
    const t = i / sr - 0.08;
    const am = Math.max(0, Math.sin(TAU * syl * t + Math.sin(TAU * 1.3 * t) * 2)) ** 1.5;
    b[i] += (r() * 2 - 1) * am * 0.6;
  }
  noiseBurst(b, sr, r, 1.0, 0.5, 0.06, 0.005);
  bandpass(b, sr, 1400, 1.6);
  return finish(b, 0.45);
};

const snareNoise: Recipe = (sr, v) => {
  const r = rng(2121 + v);
  const b = alloc(sr, 0.4);
  for (let i = 0; i < b.length; i++) b[i] = r() * 2 - 1;
  return b;
};

/** Heavy war-room rubber-stamp thud + crisp ink slap for Supreme HQ directives. */
const uiStamp: Recipe = (sr, v) => {
  const r = rng(2323 + v * 17);
  const b = alloc(sr, 0.22);
  sweep(b, sr, 0, 145, 48, 0.09, 0.65, 0.15);
  noiseBurst(b, sr, r, 0.002, 0.45, 0.032, 0.002);
  noiseBurst(b, sr, r, 0.038, 0.22, 0.06, 0.004);
  return finish(lowpass(b, sr, 3200), 0.8);
};

export const RECIPES = {
  ...GUN_RECIPES,
  ...BLAST_RECIPES,
  ...LOOP_RECIPES,
  ...AMBIENT_RECIPES,
  rumble: { make: rumbleLoop, variants: 1 },
  click: { make: uiClick, variants: 2 },
  stamp: { make: uiStamp, variants: 2 },
  chime: { make: bellChime, variants: 1 },
  toll: { make: bellToll, variants: 1 },
  alarm: { make: alarm, variants: 1 },
  teleprinter: { make: teleprinter, variants: 2 },
  radio: { make: radio, variants: 2 },
  noise: { make: snareNoise, variants: 1 },
} as const;

export type SoundId = keyof typeof RECIPES;
export const SOUND_IDS = Object.keys(RECIPES) as SoundId[];

/** Stereo impulse response for the reverb (deterministic decaying noise). */
export function impulse(sr: number, seconds: number, seed: number, damp: number): [Float32Array, Float32Array] {
  const out: [Float32Array, Float32Array] = [alloc(sr, seconds), alloc(sr, seconds)];
  out.forEach((ch, c) => {
    const r = rng(seed + c * 977);
    // Exponential decay reaching -60 dB at the end; short fade-in avoids a click.
    const k = Math.exp(-6.9 / ch.length);
    const fade = sr * 0.008;
    let e = 1;
    for (let i = 0; i < ch.length; i++) {
      ch[i] = (r() * 2 - 1) * e * (i < fade ? i / fade : 1);
      e *= k;
    }
    lowpass(ch, sr, damp);
  });
  return out;
}
