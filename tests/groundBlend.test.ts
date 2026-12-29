import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { groundWeights, rockWeight, type GroundGrid } from '../src/render/ground/groundBlend';
import { GROUND_LAYERS, layerIndex, fieldLayer, metaMismatch } from '../src/render/ground/groundLayers';

/** 5.0 ground rewrite: per-vertex material weights and the layer table (no WebGL). */

const OPEN = 0, ROAD = 1, FOREST = 2, TOWN = 3, MUD = 4, WATER = 5, FORD = 6;

function grid(rows: number[][], heights?: number[][], water?: (number | null)[][]): { g: GroundGrid; surface: Float32Array } {
  const nz = rows.length;
  const nx = rows[0].length;
  const ground = new Uint8Array(nx * nz);
  const ws = new Float32Array(nx * nz).fill(NaN);
  const surface = new Float32Array(nx * nz);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      ground[j * nx + i] = rows[j][i];
      surface[j * nx + i] = heights ? heights[j][i] : 10;
      const w = water?.[j][i];
      if (w !== undefined && w !== null) ws[j * nx + i] = w;
    }
  }
  return { g: { nx, nz, cell: 4, ground, waterSurface: ws, maxHeight: 50 }, surface };
}

describe('layer table', () => {
  it('has the nine layers in the order the texture stack is baked', () => {
    expect(GROUND_LAYERS.map((l) => l.name)).toEqual(['grass', 'stubble', 'plough', 'road', 'forest', 'gravel', 'mud', 'rock', 'churn']);
    expect(layerIndex('churn')).toBe(8);
    for (const l of GROUND_LAYERS) expect(l.tile).toBeGreaterThan(0);
  });

  it('matches the shipped bake (names, order, tile sizes, mean colours)', () => {
    const meta: unknown = JSON.parse(readFileSync('public/assets/ground/ground_meta.json', 'utf8'));
    expect(metaMismatch(meta)).toBeNull();
    expect(metaMismatch({ size: 1024, layers: [] })).toMatch(/expected 9 layers/);
    expect(metaMismatch(null)).toMatch(/not a ground meta/);
  });

  it('maps the six field colours to crop, grass or ploughed soil', () => {
    expect([0, 1, 2, 3, 4, 5].map(fieldLayer)).toEqual([layerIndex('stubble'), layerIndex('grass'), layerIndex('plough'), layerIndex('grass'), layerIndex('stubble'), layerIndex('stubble')]);
  });
});

describe('ground weights', () => {
  it('gives open flat ground no special weights', () => {
    const { g, surface } = grid([[OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN]]);
    const w = groundWeights(g, surface);
    expect(Array.from(w.a)).toEqual(new Array(36).fill(0));
    expect(Array.from(w.b)).toEqual(new Array(36).fill(0));
  });

  it('thins the town ground out over the last steps of a settlement', () => {
    const n = 41;
    const { g, surface } = grid(Array.from({ length: n }, (_, j) => Array.from({ length: n }, (_, i) => (Math.hypot(i - 20, j - 20) <= 14 ? TOWN : OPEN))));
    const w = groundWeights(g, surface);
    const at = (i: number): number => w.a[(20 * n + 20 + i) * 4 + 1];
    expect(at(0)).toBeCloseTo(1, 5);
    for (let i = 1; i < 20; i++) expect(at(i)).toBeLessThanOrEqual(at(i - 1) + 1e-6);
    expect(at(12)).toBeGreaterThan(0);
    expect(at(12)).toBeLessThan(1);
    expect(at(15)).toBe(0);
  });

  it('weights forest, mud and fords by their share of the 3x3 neighbourhood', () => {
    const { g, surface } = grid([[FOREST, FOREST, OPEN], [FOREST, TOWN, MUD], [FORD, OPEN, OPEN]]);
    const w = groundWeights(g, surface);
    const c = 4; // centre vertex
    expect(w.a[c * 4]).toBeCloseTo(3 / 9, 5);
    expect(w.a[c * 4 + 2]).toBeCloseTo(1 / 9, 5);
    expect(w.a[c * 4 + 3]).toBeCloseTo(1 / 9, 5);
    // Corner (0,0): clamped neighbourhood, mostly forest.
    expect(w.a[0]).toBeGreaterThan(0.5);
  });

  it('marks dry shore cells as bank and water cells as river bed', () => {
    const { g, surface } = grid([[OPEN, OPEN, WATER], [OPEN, OPEN, WATER], [OPEN, OPEN, WATER]], undefined, [[null, 9, 9], [null, 9, 9], [null, 9, 9]]);
    const w = groundWeights(g, surface);
    const bank = (i: number, j: number): number => w.b[(j * 3 + i) * 4 + 1];
    const bed = (i: number, j: number): number => w.b[(j * 3 + i) * 4 + 2];
    expect(bank(1, 1)).toBe(1);
    expect(bank(0, 1)).toBe(0);
    expect(bed(2, 1)).toBeCloseTo(6 / 9, 5);
    expect(bed(0, 1)).toBe(0);
  });

  it('puts rock on steep faces and high crests, never above 0.88', () => {
    expect(rockWeight(5, 0.2)).toBe(0);
    expect(rockWeight(22, 0.2)).toBe(0); // (a grassy hill side)
    expect(rockWeight(33.5, 0.2)).toBeCloseTo(0.5, 5);
    expect(rockWeight(60, 0.95)).toBe(0.88);
    expect(rockWeight(0, 0.9)).toBeCloseTo(0.072, 5);
    const h = [[0, 0, 0], [0, 12, 24], [0, 24, 48]];
    const { g, surface } = grid([[OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN]], h);
    const w = groundWeights(g, surface);
    expect(w.b[4 * 4]).toBeGreaterThan(0.5);
    expect(w.b[0]).toBeLessThan(w.b[4 * 4]);
  });

  it('lets the forest floor win over rock on moderate slopes inside woods (cliffs stay rock)', () => {
    // Open ground: rock from 24 degrees.
    expect(rockWeight(33.5, 0.2, 0)).toBeCloseTo(0.5, 5);
    // Full canopy: 25-44 degree slopes are (nearly) all forest floor; very steep faces still rock.
    expect(rockWeight(30, 0.2, 1)).toBe(0);
    expect(rockWeight(44, 0.2, 1)).toBeLessThan(0.3);
    expect(rockWeight(70, 0.2, 1)).toBeGreaterThan(0.8);
    // Partial canopy (a forest edge) is in between, and the rule is monotonic in the share.
    expect(rockWeight(34, 0.2, 0.5)).toBeLessThan(rockWeight(34, 0.2, 0));
    expect(rockWeight(34, 0.2, 0.5)).toBeGreaterThan(rockWeight(34, 0.2, 1));
    // A 35-degree face at the centre node.
    const h = [[0, 0, 0], [0, 2, 4], [0, 4, 8]];
    const open = grid([[OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN], [OPEN, OPEN, OPEN]], h);
    const wood = grid([[FOREST, FOREST, FOREST], [FOREST, FOREST, FOREST], [FOREST, FOREST, FOREST]], h);
    expect(groundWeights(wood.g, wood.surface).b[4 * 4]).toBeLessThan(groundWeights(open.g, open.surface).b[4 * 4] - 0.3);
  });

  it('ignores road cells (roads are drawn from the road distance field)', () => {
    const { g, surface } = grid([[ROAD, ROAD, ROAD], [ROAD, ROAD, ROAD], [ROAD, ROAD, ROAD]]);
    const w = groundWeights(g, surface);
    expect(Math.max(...w.a)).toBe(0);
  });
});

describe('ground tiers', () => {
  it('shrinks the scar map and stacks on lower tiers and drops the fine level and trampling on low', async () => {
    const { GROUND_TIERS, groundTier } = await import('../src/render/ground/groundTiers');
    expect(GROUND_TIERS.map((t) => t.scar.coarseSize)).toEqual([4096, 4096, 2048]); // (6.3: medium as high, so that a tank's two ruts stay two lines from afar)
    expect(GROUND_TIERS.map((t) => t.scar.fineN)).toEqual([4, 2, 0]);
    expect(GROUND_TIERS.map((t) => t.textureScale)).toEqual([1, 0.5, 0.5]);
    expect(groundTier(2)).toMatchObject({ fine: false, trample: false });
    expect(groundTier(7)).toBe(GROUND_TIERS[2]);
    expect(groundTier(-1)).toBe(GROUND_TIERS[0]);
  });
});

describe('ground texture sets', () => {
  it('prefers the photographic set and falls back to the procedural one; ?groundtex=proc forces it', async () => {
    const { groundTexFromSearch, textureSetOrder, GROUND_SETS } = await import('../src/render/ground/groundLayers');
    expect(groundTexFromSearch('')).toBe('photo');
    expect(groundTexFromSearch('?quick&groundtex=proc')).toBe('proc');
    expect(textureSetOrder('photo')).toEqual([GROUND_SETS.photo, GROUND_SETS.proc]);
    expect(textureSetOrder('proc')).toEqual([GROUND_SETS.proc]);
  });

  it('validates a photographic manifest: own tile sizes allowed, sources required, names and order fixed', async () => {
    const { metaMismatch, GROUND_LAYERS } = await import('../src/render/ground/groundLayers');
    const layers = GROUND_LAYERS.map((l) => ({ name: l.name, tile: 3.2, amp: 0.05, mean: [0.1, 0.1, 0.1], source: 'polyhaven:x' }));
    expect(metaMismatch({ size: 1024, set: 'photo', layers })).toBeNull();
    expect(metaMismatch({ size: 1024, set: 'photo', layers: layers.map((l, i) => (i === 2 ? { ...l, source: undefined } : l)) })).toMatch(/source/);
    expect(metaMismatch({ size: 1024, layers })).toMatch(/tile/);
    expect(metaMismatch({ size: 1024, set: 'photo', layers: layers.map((l) => ({ ...l, tile: 0 })) })).toMatch(/tile/);
  });
});
