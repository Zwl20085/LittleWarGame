import { describe, expect, it } from 'vitest';
import { hedgePoints, tuftPoints, type PlanBytes } from '../src/render/ground/cover/coverPlace';
import { encodeDist, encodePair, BASE_ID } from '../src/render/ground/planLayout';

/** 5.0 ground cover: deterministic placement from the baked plan and from crater marks (no WebGL). */

function plan(w: number, h: number, dist: (i: number, j: number) => number, pair = encodePair(BASE_ID, BASE_ID)): PlanBytes {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const o = (j * w + i) * 4;
      data[o] = pair;
      data[o + 2] = encodeDist(dist(i, j));
      data[o + 3] = 255;
    }
  }
  return { data, w, h, texel: 1.4 };
}

describe('hedge points', () => {
  it('puts bushes only on hedge texels, inside the map, and the same ones every time', () => {
    // A hedge line along column 10 (distance 0 there, growing away from it).
    const p = plan(40, 40, (i) => Math.abs(i - 10) * 1.4 - 0.7);
    const a = hedgePoints(p, 7);
    expect(a.length).toBeGreaterThan(20);
    for (const b of a) {
      expect(Math.abs(b.x / 1.4 - 10.5)).toBeLessThan(1.6);
      expect(b.z).toBeGreaterThanOrEqual(0);
      expect(b.z).toBeLessThanOrEqual(40 * 1.4);
      expect(b.scale).toBeGreaterThan(0.5);
    }
    expect(hedgePoints(p, 7)).toEqual(a);
    expect(hedgePoints(p, 8)).not.toEqual(a);
  });

  it('varies bush size 0.6x-1.6x, uses three bush shapes, leaves gateways and adds a few hedge trees', () => {
    // A long hedge (1 km) along row 10.
    const p = plan(720, 30, (_i, j) => Math.abs(j - 10) * 1.4 - 0.7);
    const a = hedgePoints(p, 3);
    const bushes = a.filter((b) => b.kind < 3);
    const trees = a.filter((b) => b.kind === 3);
    expect(Math.min(...bushes.map((b) => b.scale))).toBeGreaterThanOrEqual(0.6);
    expect(Math.max(...bushes.map((b) => b.scale))).toBeLessThanOrEqual(1.6);
    expect(new Set(bushes.map((b) => b.kind)).size).toBe(3);
    // Trees every 30-80 m on average: 1 km of hedge holds roughly 12-35.
    expect(trees.length).toBeGreaterThanOrEqual(8);
    expect(trees.length).toBeLessThanOrEqual(40);
    // Gateways: some gaps longer than 4 m along the hedge.
    const xs = bushes.map((b) => b.x).sort((x, y) => x - y);
    let gaps = 0;
    for (let k = 1; k < xs.length; k++) if (xs[k] - xs[k - 1] > 4) gaps++;
    expect(gaps).toBeGreaterThanOrEqual(5);
  });

  it('places nothing where there is no hedge', () => {
    expect(hedgePoints(plan(20, 20, () => 5), 1)).toHaveLength(0);
  });
});

describe('tufts', () => {
  it('fills a cell deterministically with density in [0, 1] and stays inside the cell', () => {
    const a = tuftPoints(3, 4, 16, 0.5, 99);
    expect(a.length).toBeGreaterThan(10);
    for (const t of a) {
      expect(t.x).toBeGreaterThanOrEqual(48);
      expect(t.x).toBeLessThan(64);
      expect(t.z).toBeGreaterThanOrEqual(64);
      expect(t.z).toBeLessThan(80);
    }
    expect(tuftPoints(3, 4, 16, 0.5, 99)).toEqual(a);
    expect(tuftPoints(3, 4, 16, 0, 99)).toHaveLength(0);
    expect(tuftPoints(3, 4, 16, 1, 99).length).toBeGreaterThan(a.length);
  });
});
