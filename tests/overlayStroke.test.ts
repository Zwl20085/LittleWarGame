import { describe, expect, it } from 'vitest';
import { dashCoverage, strokePxScale, taperFactor, zoomWidthK } from '../src/render/overlay/strokeMath';
import { edgeHex, hexToHsl, inkHex, rimHex } from '../src/render/overlay/inkPalette';

describe('stroke width vs zoom', () => {
  it('is 1 at the reference 1440p height and the reference overview zoom', () => {
    expect(strokePxScale(1440, 0.6)).toBeCloseTo(1, 5);
  });
  it('scales with the viewport height (pixels stay the same share of the screen)', () => {
    expect(strokePxScale(720, 0.6)).toBeCloseTo(0.75, 5); // clamped: never thinner than 0.75
    expect(strokePxScale(2160, 0.6)).toBeCloseTo(1.5, 5);
    expect(strokePxScale(900, 0.6)).toBeCloseTo(0.75, 5); // 0.625 -> clamped to 0.75
  });
  it('grows gently and monotonically with zoom, bounded both ways', () => {
    const ks = [0.1, 0.3, 0.6, 1.2, 2.4, 5, 10, 40].map(zoomWidthK);
    for (let i = 1; i < ks.length; i++) expect(ks[i]).toBeGreaterThanOrEqual(ks[i - 1]);
    expect(Math.min(...ks)).toBeGreaterThanOrEqual(0.85);
    expect(Math.max(...ks)).toBeLessThanOrEqual(1.5);
    // gentle: doubling the zoom never adds more than 20 %
    for (const z of [0.1, 0.3, 0.6, 1.2, 2.4, 5, 10]) expect(zoomWidthK(2 * z) / zoomWidthK(z)).toBeLessThanOrEqual(1.2);
  });
  it('survives junk input', () => {
    expect(Number.isFinite(strokePxScale(0, 0))).toBe(true);
    expect(Number.isFinite(zoomWidthK(Number.NaN))).toBe(true);
  });
});

describe('taper', () => {
  it('starts at the minimum and reaches full width after the taper length', () => {
    expect(taperFactor(0, 12, 0.3)).toBeCloseTo(0.3, 5);
    expect(taperFactor(12, 12, 0.3)).toBeCloseTo(1, 5);
    expect(taperFactor(500, 12, 0.3)).toBe(1);
  });
  it('is smooth and monotone in between', () => {
    let prev = 0;
    for (let d = 0; d <= 12; d += 0.5) {
      const k = taperFactor(d, 12, 0.3);
      expect(k).toBeGreaterThanOrEqual(prev);
      prev = k;
    }
  });
  it('no taper length means full width everywhere', () => {
    expect(taperFactor(0, 0, 0.3)).toBe(1);
  });
});

describe('dash phase', () => {
  it('solid when the period is 0', () => {
    expect(dashCoverage(3.3, 0, 0.6)).toBe(1);
  });
  it('dash on for the first `duty` share of each period, off after, with 1 px anti-aliased ends', () => {
    expect(dashCoverage(5, 20, 0.6)).toBe(1);
    expect(dashCoverage(16, 20, 0.6)).toBe(0);
    expect(dashCoverage(25, 20, 0.6)).toBe(1); // next period
    const edge = dashCoverage(12, 20, 0.6);
    expect(edge).toBeGreaterThan(0);
    expect(edge).toBeLessThan(1);
  });
  it('keeps the same on-screen pattern whatever the zoom (period in pixels)', () => {
    // u in metres x pixels-per-metre: the same pixel position gives the same coverage.
    expect(dashCoverage(40 * 0.5, 14, 0.55)).toBeCloseTo(dashCoverage(4 * 5, 14, 0.55), 9);
  });
});

describe('ink palette', () => {
  it('keeps the hue of the faction colour', () => {
    for (const c of ['#3b6fd1', '#e0662e', '#7b4bc4', '#2aa198', '#d9a640']) {
      const h0 = hexToHsl(c)[0];
      for (const out of [inkHex(c), rimHex(c), edgeHex(c)]) {
        const h1 = hexToHsl(out)[0];
        const dh = Math.min(Math.abs(h1 - h0), 1 - Math.abs(h1 - h0));
        expect(dh).toBeLessThan(0.02);
      }
    }
  });
  it('desaturates and keeps lightness in a band that reads on snow and on grass', () => {
    for (const c of ['#3b6fd1', '#ff6a00', '#f1e6c8', '#2aa198', '#ffffff', '#000000']) {
      const [, s0] = hexToHsl(c);
      const [, s, l] = hexToHsl(inkHex(c));
      expect(s).toBeLessThanOrEqual(s0 + 1e-6);
      expect(s).toBeLessThanOrEqual(0.62 + 1e-6);
      expect(l).toBeGreaterThanOrEqual(0.3 - 0.01);
      expect(l).toBeLessThanOrEqual(0.82 + 0.01);
    }
  });
  it('the rim is darker than the ink', () => {
    for (const c of ['#3b6fd1', '#e0662e', '#f1e6c8']) expect(hexToHsl(rimHex(c))[2]).toBeLessThan(hexToHsl(inkHex(c))[2]);
  });
  it('rejects malformed colours', () => {
    expect(() => inkHex('blue')).toThrow();
  });
});
