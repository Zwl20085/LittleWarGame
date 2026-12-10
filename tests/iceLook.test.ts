import { describe, expect, it } from 'vitest';
import { ICE, bankSnowFrom, iceWeights } from '../src/render/water/iceLook';
import { FLOW } from '../src/render/water/waterField';

const bank = FLOW.bankK; // speed fraction at a river bank and everywhere on a lake

const lum = (c: readonly number[]) => 0.2126 * c[0] + 0.7152 * c[1] + 0.0722 * c[2];

describe('winter ice weights', () => {
  it('keeps the ice body blue-grey and 25-35 % darker than the snow beside it', () => {
    for (const c of [ICE.ice, ICE.iceLight]) {
      const k = 1 - lum(c) / lum(ICE.snow);
      expect(k).toBeGreaterThanOrEqual(0.25);
      expect(k).toBeLessThanOrEqual(0.35);
      expect(c[2]).toBeGreaterThan(c[0]);
    }
    expect(ICE.driftCover).toBeLessThanOrEqual(0.34);
  });

  it('lays a snow lip over the ice at the bank that is gone a few metres out', () => {
    expect(iceWeights(0, bank, 0.9).lip).toBeCloseTo(1, 6);
    expect(iceWeights(ICE.lip[1] + 0.01, bank, 0.9).lip).toBe(0);
    expect(iceWeights(1.2, bank, 0.9).lip).toBeGreaterThan(0);
    expect(iceWeights(1.2, bank, 0.9).lip).toBeLessThan(1);
  });

  it('dusts the ice near the bank in proportion to the snow on the bank', () => {
    const lo = iceWeights(1.5, 0.6, 0.2).dust;
    const hi = iceWeights(1.5, 0.6, 0.9).dust;
    expect(hi).toBeGreaterThan(lo);
    expect(iceWeights(1.5, 0.6, 0).dust).toBe(0);
    // Only a 1-3 m margin.
    expect(ICE.dustReach[1]).toBeLessThanOrEqual(3);
    expect(iceWeights(ICE.dustReach[1] + 1, 0.6, 0.9).dust).toBe(0);
  });

  it('keeps dark clear ice in the fast middle of a wide river only', () => {
    expect(iceWeights(ICE.clearShore[1] + 2, 1, 0.9).clear).toBeCloseTo(1, 6);
    // Narrow river: the middle is close to the bank.
    expect(iceWeights(3, 1, 0.9).clear).toBe(0);
    // Slow water (a lake, the bank) never shows it.
    expect(iceWeights(ICE.clearShore[1] + 2, bank, 0.9).clear).toBe(0);
  });

  it('snows over lakes (slow water away from the bank), not river middles', () => {
    expect(iceWeights(12, bank, 0.9).lake).toBeCloseTo(1, 6);
    expect(iceWeights(12, 0.9, 0.9).lake).toBe(0);
    expect(iceWeights(1, bank, 0.9).lake).toBe(0);
  });

  it('averages the bank snow over the sheet\'s dry edge vertices, with the open-meadow fallback', () => {
    // depth < 0 are dry bank vertices.
    const depths = [1, -0.4, 2, -0.4, -0.4];
    const xs = [0, 1, 2, 3, 4];
    const v = bankSnowFrom(depths, (i) => xs[i], () => 0, (x) => (x < 2 ? 0.2 : 0.8));
    expect(v).toBeCloseTo((0.2 + 0.8 + 0.8) / 3, 6);
    expect(bankSnowFrom([1, 2], () => 0, () => 0, () => 1)).toBe(ICE.fallbackBankSnow);
  });
});

describe('winter ice pass 4 helpers', () => {
  it('drifts hug the lee bank: the bank the wind blows off, into the channel', async () => {
    const { ICE: I, leeWeight } = await import('../src/render/water/iceLook');
    const [wx, wz] = I.wind;
    // Bank gradient pointing into the river along the wind: the wind blows off that bank.
    expect(leeWeight(wx, wz)).toBeCloseTo(1, 6);
    expect(leeWeight(-wx, -wz)).toBe(0);
    expect(leeWeight(-wz, wx)).toBeLessThan(0.2);
  });

  it('turns drift streaks at most 25 degrees off the wind', async () => {
    const { ICE: I, driftAngle } = await import('../src/render/water/iceLook');
    const base = Math.atan2(I.wind[1], I.wind[0]);
    for (const n of [0, 0.25, 0.5, 0.75, 1]) expect(Math.abs(driftAngle(n) - base)).toBeLessThanOrEqual((25 * Math.PI) / 180 + 1e-9);
    expect(driftAngle(0)).not.toBeCloseTo(driftAngle(1), 3);
  });
});

describe('winter ice pass 5 helpers', () => {
  it('keeps the wind-scoured patches low in contrast (4-7 % luminance)', async () => {
    const { ICE: I } = await import('../src/render/water/iceLook');
    expect(I.scourContrast).toBeGreaterThanOrEqual(0.04);
    expect(I.scourContrast).toBeLessThanOrEqual(0.07);
  });

  it('fades the fine grain out with distance so it does not shimmer', async () => {
    const { grainFade } = await import('../src/render/water/iceLook');
    expect(grainFade(0.04)).toBe(1);
    expect(grainFade(0.5)).toBe(0);
    let last = 2;
    for (let m = 0.02; m < 0.6; m += 0.02) { const g = grainFade(m); expect(g).toBeLessThanOrEqual(last); last = g; }
  });

  it('gives leads a crisp edge and a narrow thin-ice rim', async () => {
    const { ICE: I } = await import('../src/render/water/iceLook');
    expect(I.leadEdgeM[0]).toBeGreaterThanOrEqual(0.3);
    expect(I.leadEdgeM[1]).toBeLessThanOrEqual(0.6);
    expect(I.leadRimM[0]).toBeGreaterThanOrEqual(1);
    expect(I.leadRimM[1]).toBeLessThanOrEqual(2);
  });
});

describe('winter ice pass 6', () => {
  it('shows the wind streaks at close and bank zoom only, not at river-mid (about 4 px/m)', async () => {
    const { streakFade } = await import('../src/render/water/iceLook');
    expect(streakFade(1 / 45)).toBe(1); // close
    expect(streakFade(1 / 14)).toBeGreaterThan(0.3); // bank mid
    expect(streakFade(1 / 4)).toBe(0); // river-mid
  });

  it('lays the lead rim at half the pass-5 contrast and the scour at the top of its band', async () => {
    const { ICE: I } = await import('../src/render/water/iceLook');
    expect(I.leadRimK).toBeCloseTo(0.4, 6);
    expect(I.scourContrast).toBeCloseTo(0.07, 6);
  });
});
