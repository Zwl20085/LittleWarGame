import { describe, expect, it } from 'vitest';
import { buildingTier, withLevel0Ppm } from '../src/render/buildings/tiers';

describe('module to shell hand-over threshold (perf A/B setter)', () => {
  it('null keeps the tier as it is (default unchanged)', () => {
    const t = buildingTier(0);
    expect(withLevel0Ppm(t, null)).toBe(t);
    expect(t.ppm).toEqual([6.0, 2.2]);
  });

  it('a value replaces only the level-0 threshold, in a new tier object', () => {
    const t = buildingTier(0);
    const u = withLevel0Ppm(t, 8);
    expect(u).not.toBe(t);
    expect(u.ppm).toEqual([8, 2.2]);
    expect(u.cap).toBe(t.cap);
    expect(t.ppm).toEqual([6.0, 2.2]);
  });

  it('refuses a threshold that is not finite or not above the shell threshold (levels must stay ordered)', () => {
    const t = buildingTier(0);
    expect(() => withLevel0Ppm(t, Number.NaN)).toThrow();
    expect(() => withLevel0Ppm(t, 2.2)).toThrow();
    expect(() => withLevel0Ppm(t, 1)).toThrow();
  });

  it('low tier (no modules) is left alone', () => {
    const low = buildingTier(2);
    expect(withLevel0Ppm(low, 8)).toBe(low);
  });
});

describe('ruin detail by scale (rubble and ruin corner low variants below 9 px/m)', () => {
  it('fine from 9 px/m, kept down to 0.92 x 9 once fine (no flip-flop at the threshold)', async () => {
    const { ruinFine, RUIN_LO } = await import('../src/render/buildings/levels');
    expect(ruinFine(9.0, false)).toBe(true);
    expect(ruinFine(8.9, false)).toBe(false);
    expect(ruinFine(8.5, true)).toBe(true);
    expect(ruinFine(8.2, true)).toBe(false);
    expect(RUIN_LO).toEqual({ rubble: 'rubble_lo', ruin_corner: 'ruin_corner_lo' });
  });
});
