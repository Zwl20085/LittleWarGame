import { describe, expect, it } from 'vitest';
import { SHORE_BAND, bankWeightsOff, shoreField } from '../src/render/water/shoreField';
import { NO_SHORE } from '../src/render/water/waterField';

/**
 * A river along x in rows 10..14 (surface 5), with a bank profile across z: `bank(d)` gives the
 * ground height d cells from the water's edge.
 */
function grid(bank: (d: number) => number, nx = 30, nz = 40) {
  const surf = new Float32Array(nx * nz).fill(NaN);
  const heights = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (j >= 10 && j <= 14) {
        surf[k] = 5;
        heights[k] = 2;
      } else {
        const d = j < 10 ? 10 - j : j - 14;
        heights[k] = 5 + bank(d);
        // The sim keeps a water surface under the eased bank (two cells), like Terrain.carveRivers.
        if (d <= 2) surf[k] = 5;
      }
    }
  }
  return { nx, nz, cell: 4, waterSurface: surf, heights };
}

const at = (g: { nx: number }, i: number, j: number) => j * g.nx + i;

describe('shore field', () => {
  it('measures the distance from the waterline: negative in the water, positive on the bank', () => {
    const g = grid((d) => d * 0.5);
    const f = shoreField(g);
    expect(f.dist[at(g, 5, 12)]).toBeLessThan(0);
    const d1 = f.dist[at(g, 5, 16)];
    const d3 = f.dist[at(g, 5, 18)];
    expect(d1).toBeGreaterThan(0);
    expect(d3).toBeGreaterThan(d1);
    // Symmetric on both banks.
    expect(f.dist[at(g, 5, 8)]).toBeCloseTo(d1, 5);
  });

  it('keeps the band narrow on a gentle bank and lets it climb a steep one', () => {
    const gentle = shoreField(grid((d) => d * 0.15));
    const steep = shoreField(grid((d) => Math.min(4, d * 1.6)));
    const k = at({ nx: 30 }, 5, 15);
    expect(gentle.width[k]).toBeLessThanOrEqual(SHORE_BAND.maxWidth);
    expect(gentle.width[k]).toBeGreaterThanOrEqual(Math.fround(SHORE_BAND.minWidth));
    // A steep bank: the band covers its face, wider than a gentle bank's strand, still capped.
    expect(steep.width[k]).toBeLessThanOrEqual(SHORE_BAND.maxWidth);
    expect(steep.width[k]).toBeGreaterThan(gentle.width[k]);
  });

  it('never reaches past its cap into the fields', () => {
    const g = grid((d) => d * 0.05);
    const f = shoreField(g);
    for (let j = 0; j < g.nz; j++) {
      const k = at(g, 7, j);
      if (f.dist[k] > SHORE_BAND.maxWidth + g.cell) expect(f.width[k] === 0 || f.dist[k] > f.width[k]).toBe(true);
    }
    expect(f.level[at(g, 7, 1)]).toBe(NO_SHORE);
  });

  it('switches the plan bank weight off without touching the other channels', () => {
    const b = new Float32Array([0.3, 1, 0.5, 0, 0.1, 0, 1, 0]);
    const out = bankWeightsOff(b);
    expect(Array.from(out)).toEqual([0.3, 0, 0.5, 0, 0.1, 0, 1, 0].map((v) => Math.fround(v)));
    expect(b[1]).toBe(1);
  });

  it('fades the slope rock out on river banks only', () => {
    const g = grid((d) => Math.min(6, d * 1.5));
    const f = shoreField(g);
    const b = new Float32Array(g.nx * g.nz * 4);
    for (let k = 0; k < g.nx * g.nz; k++) b[k * 4] = 0.8;
    const out = bankWeightsOff(b, f);
    expect(out[at(g, 5, 15) * 4]).toBeLessThan(0.05);
    expect(out[at(g, 5, 1) * 4]).toBeCloseTo(0.8, 6);
  });
});
