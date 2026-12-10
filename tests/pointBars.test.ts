import { describe, expect, it } from 'vitest';
import { BARS, pointBars } from '../src/render/water/pointBars';

/**
 * A river bending 90 degrees: along +x to (200, 200), then along +z. Water 24 m wide (surface 5,
 * bed 2) on a 4 m grid; ground 6 elsewhere.
 */
function bend(nx = 110, nz = 110) {
  const pts = [{ x: 0, z: 200 }, { x: 200, z: 200 }, { x: 200, z: 440 }];
  const surf = new Float32Array(nx * nz).fill(NaN);
  const heights = new Float32Array(nx * nz).fill(6);
  const segD = (x: number, z: number) => {
    let best = Infinity;
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s];
      const b = pts[s + 1];
      const ex = b.x - a.x;
      const ez = b.z - a.z;
      const t = Math.max(0, Math.min(1, ((x - a.x) * ex + (z - a.z) * ez) / (ex * ex + ez * ez)));
      best = Math.min(best, Math.hypot(a.x + ex * t - x, a.z + ez * t - z));
    }
    return best;
  };
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
    const d = segD(i * 4, j * 4);
    if (d <= 12) { surf[j * nx + i] = 5; heights[j * nx + i] = 2; }
  }
  return { grid: { nx, nz, cell: 4, waterSurface: surf }, heights, rivers: [{ points: pts, width: 24 }] };
}

const at = (h: Float32Array, nx: number, x: number, z: number) => h[Math.round(z / 4) * nx + Math.round(x / 4)];

describe('point bars on the inside of bends', () => {
  it('raises the bed toward the surface on the inner side of a bend, not the outer', () => {
    const w = bend();
    const out = pointBars(w.grid, w.heights, w.rivers);
    // Inner corner of the bend is (188, 212) side (toward -x, +z); outer is (212, 188).
    const inner = at(out, 110, 192, 208);
    const outer = at(out, 110, 208, 192);
    expect(inner).toBeGreaterThan(2.5);
    expect(inner).toBeLessThanOrEqual(5 + BARS.maxAbove + 1e-6);
    expect(outer).toBeCloseTo(2, 6);
  });

  it('leaves straight reaches and dry ground alone, and the input untouched', () => {
    const w = bend();
    const out = pointBars(w.grid, w.heights, w.rivers);
    expect(at(out, 110, 60, 200)).toBeCloseTo(2, 6);
    expect(at(out, 110, 60, 100)).toBe(6);
    expect(at(w.heights, 110, 192, 208)).toBe(2);
  });
});
