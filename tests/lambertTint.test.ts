import { describe, expect, it } from 'vitest';
import { LAMBERT_TINT_KNOTS, lambertTintAt } from '../src/render/ground/groundMaterial';

/** The Lambert parity tint over the day (ground-only PBR / Lambert luminance, measured 2026-12-09). */
describe('lambertTintAt', () => {
  for (const season of ['summer', 'winter'] as const) {
    const knots = LAMBERT_TINT_KNOTS[season];
    it(`${season}: reproduces every measured point, is monotone between knots, clamps outside`, () => {
      for (const [p, v] of knots) expect(Math.abs(lambertTintAt(season, p) - v)).toBeLessThan(0.005);
      for (let i = 1; i < knots.length; i++) {
        const [p0, v0] = knots[i - 1];
        const [p1, v1] = knots[i];
        let prev = lambertTintAt(season, p0);
        for (let s = 1; s <= 20; s++) {
          const v = lambertTintAt(season, p0 + ((p1 - p0) * s) / 20);
          // Between two knots the value moves one way only, and stays inside their range.
          if (v1 >= v0) expect(v).toBeGreaterThanOrEqual(prev - 1e-12); else expect(v).toBeLessThanOrEqual(prev + 1e-12);
          expect(v).toBeGreaterThanOrEqual(Math.min(v0, v1) - 1e-12);
          expect(v).toBeLessThanOrEqual(Math.max(v0, v1) + 1e-12);
          prev = v;
        }
      }
      expect(lambertTintAt(season, -0.5)).toBe(knots[0][1]);
      expect(lambertTintAt(season, 3)).toBe(knots[knots.length - 1][1]);
      expect(lambertTintAt(season, Number.NaN)).toBe(lambertTintAt(season, 0.5));
    });
  }

  it('the measured knots: dusk needs more than noon, summer more than winter', () => {
    expect(lambertTintAt('summer', 1)).toBeGreaterThan(lambertTintAt('summer', 0.5) + 0.02);
    expect(lambertTintAt('winter', 1)).toBeGreaterThan(lambertTintAt('winter', 0.5) + 0.03);
    expect(lambertTintAt('summer', 0.5)).toBeGreaterThan(lambertTintAt('winter', 0.5));
  });
});
