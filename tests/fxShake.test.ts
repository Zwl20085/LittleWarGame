import { describe, expect, it } from 'vitest';
import { decayShake } from '../src/render/fx/shake';

describe('camera shake decay', () => {
  it('decays with the sim clock while the war runs', () => {
    expect(decayShake(0.6, 0.2, 0.05)).toBeCloseTo(0.3, 6);
  });

  it('keeps decaying on real time while the war is paused (no frozen shake)', () => {
    let s = 0.8;
    for (let i = 0; i < 60; i++) s = decayShake(s, 0, 1 / 60);
    expect(s).toBe(0);
  });

  it('never goes negative and ignores bad clocks', () => {
    expect(decayShake(0.1, 1, 1)).toBe(0);
    expect(decayShake(0.5, Number.NaN, -1)).toBe(0.5);
  });
});
