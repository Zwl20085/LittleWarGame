import { describe, expect, it } from 'vitest';
import { FAR_PPM, farGround, farTiles, type FarTile } from '../src/render/ground/groundFar';

/** Far mesh of the ground: no cracks, no lost ground, full detail where the ground bends. */
describe('far ground mesh', () => {
  const nx = 301, nz = 141;
  const grid = (h: (i: number, j: number) => number): Float32Array => Float32Array.from({ length: nx * nz }, (_, k) => h(k % nx, Math.floor(k / nx)));
  const mesh = (h: Float32Array): FarTile[] => farTiles([{ data: h, size: 1, tol: 0.15 }], nx, nz);
  const tris = (ts: readonly FarTile[]): number[][] => ts.flatMap((t) => Array.from({ length: t.index.length / 3 }, (_, n) => [0, 1, 2].map((c) => t.verts[t.index[n * 3 + c]])));

  const bumpy = grid((i, j) => (Math.hypot(i - 90, j - 60) < 23 ? 3 * Math.sin(i * 0.9) * Math.cos(j * 0.7) : i * 0.02) + (Math.abs(i - 256) < 3 ? 1.5 : 0));

  it('covers the map once, all triangles facing up', () => {
    let area = 0;
    for (const [a, b, c] of tris(mesh(bumpy))) {
      const x = (k: number): number => k % nx, z = (k: number): number => Math.floor(k / nx);
      const up = (z(b) - z(a)) * (x(c) - x(a)) - (x(b) - x(a)) * (z(c) - z(a));
      expect(up).toBeGreaterThan(0);
      area += up / 2;
    }
    expect(area).toBe((nx - 1) * (nz - 1));
  });

  it('has no crack: each inner edge belongs to two triangles, over mesh borders as well', () => {
    const edges = new Map<string, number>();
    for (const t of tris(mesh(bumpy))) for (let n = 0; n < 3; n++) {
      const a = t[n], b = t[(n + 1) % 3];
      const key = a < b ? `${a},${b}` : `${b},${a}`;
      edges.set(key, (edges.get(key) ?? 0) + 1);
    }
    const rim = (k: number): boolean => k % nx === 0 || k % nx === nx - 1 || k < nx || k >= nx * (nz - 1);
    let open = 0;
    for (const [key, n] of edges) {
      expect(n).toBeLessThanOrEqual(2);
      if (n === 1) { open++; expect(key.split(',').every((k) => rim(Number(k)))).toBe(true); }
    }
    expect(open).toBeGreaterThan(0);
  });

  it('merges straight ground and keeps the cells of bent ground', () => {
    expect(tris(mesh(grid((i) => i * 0.02))).length).toBeLessThan((2 * 300 * 140) / 50);
    const rough = grid((i, j) => ((i + j) % 2) * 2);
    expect(tris(mesh(rough)).length).toBe(2 * 300 * 140);
  });

  it('does not flicker between the levels at the edge', () => {
    expect(farGround(FAR_PPM * 0.9, false)).toBe(true);
    expect(farGround(FAR_PPM * 1.05, true)).toBe(true);
    expect(farGround(FAR_PPM * 1.05, false)).toBe(false);
    expect(farGround(FAR_PPM * 1.3, true)).toBe(false);
  });
});
