import { describe, expect, it } from 'vitest';
import {
  RS_DEFAULT_SHARPEN, RS_MAX, RS_MIN, casLobe, catmullRomWeights, renderScaleFromSearch, scaledSize, sharpenFromSearch,
} from '../src/render/perceptual/renderScale';

describe('renderScaleFromSearch', () => {
  it('is exactly 1 without the flag (default output unchanged)', () => {
    expect(renderScaleFromSearch('')).toBe(1);
    expect(renderScaleFromSearch('?quick&seed=7')).toBe(1);
  });
  it('reads ?rs inside its range', () => {
    expect(renderScaleFromSearch('?rs=0.75')).toBe(0.75);
    expect(renderScaleFromSearch('?quick&rs=0.67&x=1')).toBe(0.67);
  });
  it('clamps to [RS_MIN, RS_MAX]', () => {
    expect(renderScaleFromSearch('?rs=0.1')).toBe(RS_MIN);
    expect(renderScaleFromSearch('?rs=3')).toBe(RS_MAX);
    expect(RS_MIN).toBe(0.5);
    expect(RS_MAX).toBe(1);
  });
  it('falls back to 1 on junk', () => {
    for (const s of ['?rs=', '?rs=abc', '?rs=NaN', '?rs=Infinity', '?rs=-Infinity']) expect(renderScaleFromSearch(s)).toBe(1);
  });
});

describe('sharpenFromSearch', () => {
  it('defaults and clamps', () => {
    expect(sharpenFromSearch('')).toBe(RS_DEFAULT_SHARPEN);
    expect(sharpenFromSearch('?rssharp=0')).toBe(0);
    expect(sharpenFromSearch('?rssharp=2')).toBe(1);
    expect(sharpenFromSearch('?rssharp=-1')).toBe(0);
    expect(sharpenFromSearch('?rssharp=x')).toBe(RS_DEFAULT_SHARPEN);
  });
});

describe('scaledSize', () => {
  it('is the identity at scale 1', () => {
    expect(scaledSize(2560, 1440, 1)).toEqual({ w: 2560, h: 1440 });
    expect(scaledSize(1, 1, 1)).toEqual({ w: 1, h: 1 });
  });
  it('rounds and never returns 0', () => {
    expect(scaledSize(2560, 1440, 0.75)).toEqual({ w: 1920, h: 1080 });
    expect(scaledSize(2560, 1440, 0.67)).toEqual({ w: 1715, h: 965 });
    expect(scaledSize(1, 1, 0.5)).toEqual({ w: 1, h: 1 });
  });
});

describe('catmullRomWeights', () => {
  it('sums to 1 for every fraction', () => {
    for (let t = 0; t <= 1.0001; t += 0.05) {
      const w = catmullRomWeights(t);
      expect(w[0] + w[1] + w[2] + w[3]).toBeCloseTo(1, 12);
    }
  });
  it('interpolates: t = 0 picks sample 1, t = 1 picks sample 2', () => {
    const a = catmullRomWeights(0);
    expect(a[0]).toBeCloseTo(0, 12); expect(a[1]).toBeCloseTo(1, 12); expect(a[2]).toBeCloseTo(0, 12); expect(a[3]).toBeCloseTo(0, 12);
    const b = catmullRomWeights(1);
    expect(b[0]).toBeCloseTo(0, 12); expect(b[1]).toBeCloseTo(0, 12); expect(b[2]).toBeCloseTo(1, 12); expect(b[3]).toBeCloseTo(0, 12);
  });
  it('reproduces a linear ramp exactly', () => {
    const t = 0.3;
    const w = catmullRomWeights(t);
    const v = w[0] * -1 + w[1] * 0 + w[2] * 1 + w[3] * 2;
    expect(v).toBeCloseTo(t, 12);
  });
  it('has negative outer lobes inside (0, 1) (sharper than bilinear)', () => {
    const w = catmullRomWeights(0.5);
    expect(w[0]).toBeLessThan(0);
    expect(w[3]).toBeLessThan(0);
    expect(w[1]).toBeCloseTo(w[2], 12);
  });
});

describe('casLobe', () => {
  it('is 0 with sharpening off', () => {
    expect(casLobe(0.2, 0.8, 0)).toBe(0);
  });
  it('is negative and bounded for mid-tone neighbourhoods', () => {
    const w = casLobe(0.4, 0.6, 1);
    expect(w).toBeLessThan(0);
    expect(w).toBeGreaterThanOrEqual(-0.2);
  });
  it('backs off near black and white (no clipping halos)', () => {
    expect(Math.abs(casLobe(0.0, 0.5, 1))).toBeCloseTo(0, 12);
    expect(Math.abs(casLobe(0.5, 1.0, 1))).toBeCloseTo(0, 12);
    expect(Math.abs(casLobe(0.45, 0.55, 1))).toBeGreaterThan(Math.abs(casLobe(0.05, 0.95, 1)));
  });
  it('grows with the sharpen setting', () => {
    expect(Math.abs(casLobe(0.4, 0.6, 1))).toBeGreaterThan(Math.abs(casLobe(0.4, 0.6, 0.3)));
  });
});
