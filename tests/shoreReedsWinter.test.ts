import { describe, expect, it } from 'vitest';
import { reedClumpGeometry } from '../src/render/water/shorePropsView';
import { seasonFromSearch } from '../src/render/water/waterSurface';

function colours(winter: boolean): number[][] {
  const c = reedClumpGeometry(12, 7, winter).getAttribute('color');
  return Array.from({ length: c.count }, (_, i) => [c.getX(i), c.getY(i), c.getZ(i)]);
}

function bladeWidth(winter: boolean): number {
  // Width of the first blade at its base (vertices 0 and 1).
  const p = reedClumpGeometry(12, 7, winter).getAttribute('position');
  return Math.hypot(p.getX(1) - p.getX(0), p.getZ(1) - p.getZ(0));
}

describe('winter reeds', () => {
  it('reads the season from the same ?season= source as the water sheet', () => {
    expect(seasonFromSearch('?quick&season=winter')).toBe('winter');
    expect(seasonFromSearch('?quick')).toBe('summer');
  });

  it('are dead straw: no vertex is greener than it is red', () => {
    for (const [r, g] of colours(true)) expect(g).toBeLessThanOrEqual(r + 1e-6);
    // Summer keeps its green blades.
    expect(colours(false).some(([r, g]) => g > r + 0.02)).toBe(true);
  });

  it('are thinner and lean or bend further than summer reeds', () => {
    expect(bladeWidth(true)).toBeLessThan(bladeWidth(false) * 0.75);
    const top = (winter: boolean) => {
      const p = reedClumpGeometry(12, 7, winter).getAttribute('position');
      let y = 0;
      for (let i = 0; i < p.count; i++) y = Math.max(y, p.getY(i));
      return y;
    };
    expect(top(true)).toBeLessThan(top(false));
  });

  it('leaves the summer clump unchanged by default', () => {
    const a = reedClumpGeometry().getAttribute('position').array;
    const b = reedClumpGeometry(12, 7, false).getAttribute('position').array;
    expect(Array.from(a)).toEqual(Array.from(b));
  });
});
