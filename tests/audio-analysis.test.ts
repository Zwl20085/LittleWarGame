import { describe, expect, it } from 'vitest';
import { applyGain, expanderGain, fade } from '../src/audio/samples/analysis/edit';
import { countOnsets, eventSpans, refineStart, tailEnd } from '../src/audio/samples/analysis/events';
import { detectGaps, detectSpeech, detectTones } from '../src/audio/samples/analysis/foreign';
import { findSteady, matchEnd, periodicity, sealAt, seamMetric } from '../src/audio/samples/analysis/loops';
import { features, outlierScores, reviewTake } from '../src/audio/samples/analysis/review';
import { fft, levelDb } from '../src/audio/samples/analysis/spectral';

const SR = 16000;

/** Deterministic LCG noise in [-1, 1). */
function noise(n: number, amp: number, seed = 1): Float32Array {
  let s = seed;
  const out = new Float32Array(n);
  for (let i = 0; i < n; i++) {
    s = (s * 1664525 + 1013904223) >>> 0;
    out[i] = ((s / 4294967296) * 2 - 1) * amp;
  }
  return out;
}

/** A gunshot-like burst: noise with a fast attack and exponential decay. */
function shot(x: Float32Array, at: number, amp: number, decay = 0.12, seed = 7): void {
  const n = noise(Math.round(1.5 * SR), 1, seed);
  const s0 = Math.round(at * SR);
  for (let i = 0; i < n.length && s0 + i < x.length; i++) x[s0 + i] += n[i] * amp * Math.exp(-i / (decay * SR));
}

/** Two-formant vowel with intonation (110–150 Hz) in syllables of 150 ms on / 90 ms off. */
function vowels(seconds: number): Float32Array {
  const n = Math.round(seconds * SR);
  const src = new Float32Array(n);
  let ph = 0;
  for (let i = 0; i < n; i++) {
    const t = i / SR;
    const f0 = 130 + 20 * Math.sin(2 * Math.PI * 0.7 * t) + 8 * Math.sin(2 * Math.PI * 3.1 * t);
    ph += f0 / SR;
    if (ph >= 1) { ph -= 1; src[i] = 1; }
  }
  const out = new Float32Array(n);
  for (const [fc, bw, g] of [[700, 110, 1], [1150, 120, 0.6]] as const) {
    const r = Math.exp((-Math.PI * bw) / SR);
    const a1 = 2 * r * Math.cos((2 * Math.PI * fc) / SR), a2 = -r * r;
    let y1 = 0, y2 = 0;
    for (let i = 0; i < n; i++) {
      const y = src[i] + a1 * y1 + a2 * y2;
      y2 = y1; y1 = y;
      out[i] += y * g * 0.02;
    }
  }
  for (let i = 0; i < n; i++) {
    const p = (i / SR) % 0.24;
    out[i] *= p < 0.15 ? Math.sin((Math.PI * p) / 0.15) : 0;
  }
  const bg = noise(n, 0.0005, 3);
  return out.map((v, i) => v + bg[i]);
}

describe('spectral helpers', () => {
  it('fft finds a pure tone in its bin', () => {
    const n = 256, re = new Float64Array(n), im = new Float64Array(n);
    for (let i = 0; i < n; i++) re[i] = Math.cos((2 * Math.PI * 10 * i) / n);
    fft(re, im);
    expect(Math.hypot(re[10], im[10])).toBeCloseTo(n / 2, 3);
    expect(Math.hypot(re[11], im[11])).toBeLessThan(1e-6);
  });
});

describe('onset count', () => {
  const floor = (): Float32Array => noise(Math.round(3 * SR), 0.001, 11);

  it('counts one shot as one main onset', () => {
    const x = floor();
    shot(x, 0.5, 0.8);
    const c = countOnsets(x, SR);
    expect(c.main).toBe(1);
    expect(c.first).toBeGreaterThan(0.47);
    expect(c.first).toBeLessThan(0.52);
  });

  it('counts a second equal shot as a second main onset', () => {
    const x = floor();
    shot(x, 0.5, 0.8);
    shot(x, 1.4, 0.7, 0.12, 9);
    expect(countOnsets(x, SR).main).toBe(2);
  });

  it('does not count a much quieter later event as main, but reports it', () => {
    const x = floor();
    shot(x, 0.5, 0.8);
    shot(x, 1.8, 0.8 * Math.pow(10, -20 / 20), 0.12, 9);
    const c = countOnsets(x, SR);
    expect(c.main).toBe(1);
    expect(c.doubtful).toBe(1);
    expect(c.secondRelDb).toBeLessThan(-15);
  });

  it('finds the sample-accurate start and the decay to the floor', () => {
    const x = floor();
    shot(x, 0.5, 0.8);
    const s = refineStart(x, SR, 0.49);
    expect(Math.abs(s - 0.5 * SR)).toBeLessThan(0.002 * SR);
    const t = tailEnd(x, SR, s, x.length, -60);
    expect(t.reason).toBe('floor');
    expect(t.end / SR).toBeGreaterThan(0.9);
    expect(t.end / SR).toBeLessThan(2.2);
  });

  it('splits a reel into its events', () => {
    const x = noise(Math.round(6 * SR), 0.001, 5);
    shot(x, 0.5, 0.8);
    shot(x, 3.0, 0.6, 0.12, 4);
    const sp = eventSpans(x, SR, 0.5, 4);
    expect(sp.length).toBe(2);
    expect(sp[0].end).toBeLessThanOrEqual(sp[1].start);
  });
});

describe('voiced-segment (speech) detector', () => {
  it('detects a synthetic vowel sequence as speech', () => {
    const r = detectSpeech(vowels(3), SR);
    expect(r.regions.length).toBeGreaterThan(0);
    expect(r.regions.reduce((a, g) => a + g.t1 - g.t0, 0)).toBeGreaterThan(1.5);
  });

  it('does not take a noise burst for speech', () => {
    const x = noise(Math.round(3 * SR), 0.0005, 2);
    shot(x, 0.3, 0.8, 0.4);
    expect(detectSpeech(x, SR).regions).toEqual([]);
  });

  it('does not take a steady engine hum for speech', () => {
    const n = Math.round(3 * SR);
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) for (let h = 1; h < 8; h++) x[i] += Math.sin((2 * Math.PI * 105 * h * i) / SR) * 0.1 / h;
    expect(detectSpeech(x, SR).regions).toEqual([]);
  });
});

describe('tones and gaps', () => {
  it('finds a steady beep in noise and nothing in plain noise', () => {
    const x = noise(Math.round(2 * SR), 0.01, 8);
    for (let i = Math.round(0.5 * SR); i < Math.round(1.3 * SR); i++) x[i] += 0.2 * Math.sin((2 * Math.PI * 1000 * i) / SR);
    const t = detectTones(x, SR).filter((k) => k.steady);
    expect(t.length).toBeGreaterThan(0);
    expect(Math.abs(t[0].hz - 1000)).toBeLessThan(30);
    expect(detectTones(noise(Math.round(2 * SR), 0.01, 8), SR).filter((k) => k.steady)).toEqual([]);
  });

  it('finds the silence that joins two events', () => {
    const x = noise(Math.round(4 * SR), 0.001, 12);
    shot(x, 0.2, 0.8, 0.05);
    shot(x, 2.5, 0.8, 0.05, 3);
    expect(detectGaps(x, SR, -60).length).toBe(1);
  });
});

describe('loop seam and periodicity', () => {
  it('flags a raw cut of a tone as a click and passes the phase-matched seal', () => {
    const n = 4 * SR;
    const x = new Float32Array(n);
    for (let i = 0; i < n; i++) x[i] = 0.5 * Math.sin((2 * Math.PI * 441.3 * i) / SR) + noise(1, 0.001, i + 1)[0];
    const raw = x.slice(Math.round(0.1 * SR), Math.round(0.1 * SR) + Math.round(1.2345 * SR));
    expect(seamMetric([raw], SR).click).toBe(true);
    const m = matchEnd(x, SR, 0.1, 1.2345);
    expect(m.corr).toBeGreaterThan(0.95);
    const sealed = sealAt(x, Math.round(0.1 * SR), m.end, Math.round(0.2 * SR), m.corr);
    expect(seamMetric([sealed], SR).click).toBe(false);
  });

  it('seals a noise bed without a seam and finds a steady window in a pass-by', () => {
    const n = 20 * SR;
    const x = noise(n, 0.1, 21);
    for (let i = 0; i < 8 * SR; i++) x[i] *= 0.1 + (0.9 * i) / (8 * SR);
    const pick = findSteady(x, SR, 6);
    expect(pick.start).toBeGreaterThanOrEqual(7.5);
    expect(pick.steady).toBe(true);
    const s0 = Math.round(pick.start * SR);
    const y = sealAt(x, s0, s0 + 6 * SR, Math.round(0.5 * SR), 0);
    expect(seamMetric([y], SR).click).toBe(false);
  });

  it('does not call slow random gusts periodic', () => {
    const n = 12 * SR;
    const x = noise(n, 0.1, 61);
    const g = noise(n, 1, 62);
    let e = 0;
    const k = 1 / (0.8 * SR);
    for (let i = 0; i < n; i++) { e += (g[i] * 40 - e) * k; x[i] *= Math.max(0.05, 1 + e); }
    expect(periodicity(x, SR).peak).toBeLessThan(0.5);
  });

  it('detects a 1 s pulse in a bed and not in steady noise', () => {
    const x = noise(10 * SR, 0.1, 31);
    expect(periodicity(x, SR).peak).toBeLessThan(0.3);
    const y = x.map((v, i) => v * (1 + 0.8 * Math.sin((2 * Math.PI * i) / SR)));
    const p = periodicity(y, SR);
    expect(p.peak).toBeGreaterThan(0.5);
    expect(Math.abs(p.lag - 1)).toBeLessThan(0.05);
  });
});

describe('editing and review', () => {
  it('the expander lowers hiss between shots and leaves the shot', () => {
    const x = noise(Math.round(3 * SR), 0.003, 41);
    shot(x, 1, 0.8);
    const y = applyGain(x, expanderGain([x], SR, -50));
    const L0 = levelDb(x.subarray(0, Math.round(0.8 * SR)), SR, 0.8)[0];
    const L1 = levelDb(y.subarray(0, Math.round(0.8 * SR)), SR, 0.8)[0];
    expect(L0 - L1).toBeGreaterThan(4);
    expect(L0 - L1).toBeLessThanOrEqual(10.5);
    const pk = (a: Float32Array): number => Math.max(...Array.from(a.subarray(SR, SR + 800), Math.abs));
    expect(pk(y) / pk(x)).toBeGreaterThan(0.97);
  });

  it('a clean one-shot passes review and a double shot is flagged', () => {
    const a = noise(Math.round(2 * SR), 0.0003, 51);
    shot(a, 0.008, 0.8);
    const clean = fade(a, SR, 0.003, 0.1);
    expect(reviewTake([clean], SR, { loop: false }, -70).flags).toEqual([]);
    const b = noise(Math.round(2 * SR), 0.0003, 52);
    shot(b, 0.008, 0.8);
    shot(b, 0.9, 0.7, 0.1, 5);
    expect(reviewTake([b], SR, { loop: false }, -70).flags).toContain('extra-onsets:1');
  });

  it('scores the odd one out among siblings', () => {
    const takes = [1, 2, 3, 4].map((s) => { const x = noise(SR, 0.0003, s); shot(x, 0.01, 0.8, 0.12, s); return x; });
    const odd = new Float32Array(SR);
    for (let i = 0; i < SR; i++) odd[i] = 0.5 * Math.sin((2 * Math.PI * 3000 * i) / SR);
    const sc = outlierScores([...takes, odd].map((x) => features(x, SR)));
    expect(sc[4]).toBeGreaterThan(2.5);
    expect(Math.max(...sc.slice(0, 4))).toBeLessThan(2.5);
  });
});
