import { describe, expect, it } from 'vitest';
import { BASE_ID, decodeDist, decodeFieldInfo, decodePair, encodeDist, encodeFieldInfo, encodePair, PLAN, planSize, quantizeAngle } from '../src/render/ground/planLayout';

/** 5.0 ground round 4: the static ground plan texture layout (no WebGL). */

describe('plan texel size', () => {
  it('uses 1.4 m texels up to the size cap, coarser beyond, never above the memory budget', () => {
    const s = planSize(3640, 3640);
    expect(s.texel).toBeCloseTo(1.4, 5);
    expect(s.w).toBe(2600);
    expect(s.w * s.h * 4).toBeLessThanOrEqual(27 * 1048576);
    const big = planSize(4732, 4732);
    expect(big.w).toBe(PLAN.maxSize);
    expect(big.texel).toBeCloseTo(4732 / PLAN.maxSize, 5);
    const small = planSize(2400, 1600);
    expect(small.texel).toBeCloseTo(1.4, 5);
    expect(small.h).toBe(Math.ceil(1600 / 1.4));
  });
});

describe('layer pair packing', () => {
  it('round-trips two 4-bit layer ids (the base id included)', () => {
    for (const [a, b] of [[0, 0], [4, 15], [15, 7], [8, 3]]) expect(decodePair(encodePair(a, b))).toEqual([a, b]);
    expect(BASE_ID).toBe(15);
    expect(encodePair(4, 15)).toBeLessThanOrEqual(255);
  });
});

describe('field info packing', () => {
  it('round-trips colour index, row direction and the quantised block angle', () => {
    for (const ci of [0, 3, 5]) {
      for (const across of [false, true]) {
        for (const q of [0, 7, 15]) expect(decodeFieldInfo(encodeFieldInfo(ci, across, q))).toEqual({ ci, across, q });
      }
    }
  });

  it('quantises block angles in [-0.8, 0.8] rad to 16 steps and back', () => {
    expect(quantizeAngle(-0.8).q).toBe(0);
    expect(quantizeAngle(0.8).q).toBe(15);
    const { q, angle } = quantizeAngle(0.1);
    expect(q).toBeGreaterThanOrEqual(0);
    expect(Math.abs(angle - 0.1)).toBeLessThanOrEqual(0.8 / 15 + 1e-9);
  });
});

describe('distance encoding', () => {
  it('stores signed metres in a byte with centimetre steps and clamps beyond the range', () => {
    expect(decodeDist(encodeDist(0))).toBeCloseTo(0, 1);
    expect(Math.abs(decodeDist(encodeDist(1.234)) - 1.234)).toBeLessThan(PLAN.distRange / 255 + 1e-9);
    expect(decodeDist(encodeDist(-99))).toBeCloseTo(-PLAN.distRange / 2, 5);
    expect(decodeDist(encodeDist(99))).toBeCloseTo(PLAN.distRange / 2, 5);
  });
});
