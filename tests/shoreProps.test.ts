import { describe, expect, it } from 'vitest';
import { SHORE_PROPS, placeShoreProps } from '../src/render/water/shoreProps';
import { shoreField } from '../src/render/water/shoreField';

/** River in rows 20..24 (surface 5, bed 3.5), gentle banks rising 0.25 m per 4 m cell. */
function world(nx = 80, nz = 45) {
  const surf = new Float32Array(nx * nz).fill(NaN);
  const heights = new Float32Array(nx * nz);
  const ground = new Uint8Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      if (j >= 20 && j <= 24) {
        surf[k] = 5;
        heights[k] = j === 20 || j === 24 ? 4.6 : 3.5;
        ground[k] = 5;
      } else {
        const d = j < 20 ? 20 - j : j - 24;
        heights[k] = 5 + d * 0.25;
      }
    }
  }
  const g = { nx, nz, cell: 4, waterSurface: surf, heights };
  return { g, ground, shore: shoreField(g) };
}

const heightAt = (h: Float32Array, nx: number) => (x: number, z: number) => h[Math.round(z / 4) * nx + Math.round(x / 4)];

describe('reeds and bank stones', () => {
  it('puts reeds only along the waterline and stones only on the shore band', () => {
    const { g, ground, shore } = world();
    const p = placeShoreProps({ ...g, ground, shore, roadDist: null, avoid: [], heightAt: heightAt(g.heights, g.nx), seed: 3 });
    expect(p.reeds.length).toBeGreaterThan(10);
    expect(p.stones.length).toBeGreaterThan(5);
    for (const r of p.reeds) {
      // Rows 20..24 are water: reeds stand within ~1.5 cells of its edges, not mid-channel.
      const row = r.z / 4;
      expect(row > 17.5 && row < 26.5).toBe(true);
      expect(row > 21.2 && row < 22.8).toBe(false);
      expect(r.y).toBeGreaterThan(5 - SHORE_PROPS.reedMaxDepth - 0.01);
    }
    for (const s of p.stones) {
      const row = s.z / 4;
      expect(row > 16 && row < 28).toBe(true);
    }
  });

  it('keeps clear of roads and bridges and is deterministic', () => {
    const { g, ground, shore } = world();
    const roadDist = new Float32Array(g.nx * g.nz).fill(100);
    for (let j = 0; j < g.nz; j++) for (let i = 18; i <= 22; i++) roadDist[j * g.nx + i] = 0;
    const avoid = [{ x: 240, z: 88, r: 14 }];
    const a = placeShoreProps({ ...g, ground, shore, roadDist, avoid, heightAt: heightAt(g.heights, g.nx), seed: 3 });
    const b = placeShoreProps({ ...g, ground, shore, roadDist, avoid, heightAt: heightAt(g.heights, g.nx), seed: 3 });
    expect(a).toEqual(b);
    for (const r of [...a.reeds, ...a.stones]) {
      const i = r.x / 4;
      // Vertices 18..22 are road; a neighbour's jitter may reach half a cell in.
      expect(i > 17.55 && i < 22.45).toBe(false);
      expect(Math.hypot(r.x - 240, r.z - 88)).toBeGreaterThan(14);
    }
  });

  it('keeps the density within a budget per 100 m of bank', () => {
    const { g, ground, shore } = world();
    const p = placeShoreProps({ ...g, ground, shore, roadDist: null, avoid: [], heightAt: heightAt(g.heights, g.nx), seed: 9 });
    const bankM = 2 * g.nx * g.cell;
    expect((p.reeds.length / bankM) * 100).toBeLessThanOrEqual(SHORE_PROPS.maxReedsPer100m);
  });
});
