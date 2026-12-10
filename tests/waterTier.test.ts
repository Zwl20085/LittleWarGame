import { describe, expect, it } from 'vitest';
import { SCREEN_PPM, screenMode, waterTier } from '../src/render/water/waterTier';

describe('water quality tiers', () => {
  it('maps the render tiers to ripple detail, screen features and shore props', () => {
    expect(waterTier(0)).toEqual({ detail: 1, screen: 'refract', reeds: 1 });
    expect(waterTier(1)).toEqual({ detail: 0.7, screen: 'refract', reeds: 0.5 });
    expect(waterTier(2)).toEqual({ detail: 0.5, screen: 'off', reeds: 0 });
    expect(waterTier(7).screen).toBe('off');
  });

  it('switches the screen-space features off at the overview, without a copy, and in map mode', () => {
    expect(screenMode('full', SCREEN_PPM + 0.1, true, false)).toBe(2);
    expect(screenMode('refract', SCREEN_PPM + 0.1, true, false)).toBe(1);
    expect(screenMode('full', SCREEN_PPM - 0.1, true, false)).toBe(0);
    expect(screenMode('full', 5, false, false)).toBe(0);
    expect(screenMode('full', 5, true, true)).toBe(0);
    expect(screenMode('off', 5, true, false)).toBe(0);
  });
});
