import { describe, expect, it } from 'vitest';
import { RECIPES } from '../src/render/fx/recipes';
import { WATER_HIT, waterHitAt } from '../src/render/fx/waterHit';

/** 10 x 10 cells of 4 m; water (surface 5) in columns 4..6; the drawn ground 3 m under it, 6 m elsewhere. */
const nx = 10;
const surf = new Float32Array(nx * nx).fill(NaN);
for (let j = 0; j < nx; j++) for (let i = 3; i <= 7; i++) surf[j * nx + i] = 5;
const grid = { nx, nz: nx, cell: 4, waterSurface: surf };
// Columns 3 and 7 are eased dry banks: they carry the surface in the grid but the ground is above it.
const groundAt = (x: number): number => (x >= 14 && x <= 26 ? 2 : 6);

describe('water hits (5.0 water fx route)', () => {
  it('finds open water and returns its surface', () => {
    expect(waterHitAt(grid, groundAt, 20, 20)).toBe(5);
    expect(waterHitAt(grid, groundAt, 20, 20, 5.2)).toBe(5);
  });

  it('leaves dry ground, eased banks and bursts high above the water alone', () => {
    expect(waterHitAt(grid, groundAt, 4, 20)).toBeNaN();
    expect(waterHitAt(grid, groundAt, 12, 20)).toBeNaN();
    expect(waterHitAt(grid, groundAt, 20, 20, 5 + WATER_HIT.above + 0.5)).toBeNaN();
  });

  it('treats a bridge deck over the river (ground above the surface) as ground', () => {
    const deck = (x: number, z: number): number => (z > 18 && z < 26 ? 7.9 : groundAt(x));
    expect(waterHitAt(grid, deck, 20, 22)).toBeNaN();
    expect(waterHitAt(grid, deck, 20, 30)).toBe(5);
  });

  it('has a small-arms splash recipe beside the shell splash', () => {
    expect(RECIPES.has('impact.splash')).toBe(true);
    expect(RECIPES.has('impact.water')).toBe(true);
    const s = RECIPES.get('impact.splash')!;
    expect(s.stages.length).toBeGreaterThan(0);
  });
});
