import { describe, expect, it } from 'vitest';
import { FLOW, NO_SHORE, SHORE_CAP_M, downstreamSign, flowAt, flowIndex, pierFoamAt, shoreDistance, shoreLevels, smoothSurface, type WaterGrid } from '../src/render/water/waterField';
import { buildWaterArrays } from '../src/render/water/waterMesh';

/** A straight river along +x, 5 cells wide (rows 8..12 of 21), surface falling 0.01 m per metre. */
function riverGrid(nx = 40, nz = 21, ford = false): { g: WaterGrid; heights: Float32Array } {
  const surf = new Float32Array(nx * nz).fill(NaN);
  const ground = new Uint8Array(nx * nz);
  const heights = new Float32Array(nx * nz).fill(10);
  for (let j = 8; j <= 12; j++) {
    for (let i = 0; i < nx; i++) {
      const k = j * nx + i;
      surf[k] = 5 - i * 4 * 0.01;
      heights[k] = surf[k] - (j === 10 ? 3 : 1.5);
      ground[k] = ford && i > 15 && i < 20 ? 6 : 5;
    }
  }
  return { g: { nx, nz, cell: 4, ground, waterSurface: surf }, heights };
}

const line = (x0: number, x1: number, z = 40, width = 20) => ({ points: [{ x: x0, z }, { x: (x0 + x1) / 2, z }, { x: x1, z }], width });

describe('river flow direction', () => {
  it('runs downhill whichever way the centreline was drawn', () => {
    const { g } = riverGrid();
    const S = smoothSurface(g.waterSurface, g.nx, g.nz);
    expect(downstreamSign(g, S, line(0, 156))).toBe(1);
    expect(downstreamSign(g, S, line(156, 0))).toBe(-1);
    const f1 = flowAt([line(0, 156)], [1], 60, 38)!;
    const f2 = flowAt([line(156, 0)], [-1], 60, 38)!;
    expect(f1.dx).toBeCloseTo(1, 5);
    expect(f2.dx).toBeCloseTo(1, 5);
    expect(f1.d).toBeCloseTo(2, 5);
  });

  it('follows the nearest centreline segment around a bend', () => {
    const bend = { points: [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }], width: 20 };
    const a = flowAt([bend], [1], 40, 3)!;
    const b = flowAt([bend], [1], 97, 60)!;
    expect(a.dx).toBeCloseTo(1, 5);
    expect(b.dz).toBeCloseTo(1, 5);
  });

  it('gives every water vertex a downstream flow, faster mid-channel and over fords', () => {
    const { g, heights } = riverGrid(40, 21, true);
    const arr = buildWaterArrays(g, heights, [line(156, 0)], [])!;
    let mid = 0;
    let bank = Infinity;
    let fordMax = 0;
    for (let v = 0; v < arr.vertexCount; v++) {
      const fx = arr.flow[v * 2];
      const fz = arr.flow[v * 2 + 1];
      expect(fx).toBeGreaterThan(0);
      expect(Math.abs(fz)).toBeLessThan(1e-6);
      const z = arr.position[v * 3 + 2];
      const ford = arr.info[v * 4 + 1] > 0;
      if (ford) fordMax = Math.max(fordMax, fx);
      else if (z === 40) mid = Math.max(mid, fx);
      else if (z === 32) bank = Math.min(bank, fx);
    }
    expect(mid).toBeCloseTo(FLOW.speed, 3);
    expect(bank).toBeLessThan(mid);
    expect(fordMax).toBeGreaterThan(mid);
  });
});

describe('shore mask', () => {
  it('measures the distance to the bank inside the water, capped', () => {
    const nx = 30;
    const nz = 30;
    const wet = new Uint8Array(nx * nz);
    for (let j = 5; j < 25; j++) for (let i = 0; i < nx; i++) wet[j * nx + i] = 1;
    const D = shoreDistance(wet, nx, nz, 4);
    expect(D[2 * nx + 10]).toBe(0);
    expect(D[5 * nx + 10]).toBe(4);
    expect(D[7 * nx + 10]).toBe(12);
    expect(D[15 * nx + 10]).toBe(SHORE_CAP_M);
  });

  it('gives dry ground near the river its water level and leaves far ground alone', () => {
    const { g } = riverGrid();
    const S = smoothSurface(g.waterSurface, g.nx, g.nz);
    const L = shoreLevels(S, g.nx, g.nz, 4);
    const k = (i: number, j: number) => j * g.nx + i;
    // The nearest water's level (not the highest within reach: the river slopes).
    expect(L[k(10, 6)]).toBeCloseTo(S[k(10, 8)], 5);
    expect(L[k(10, 10)]).toBeGreaterThan(4);
    expect(L[k(10, 2)]).toBe(NO_SHORE);
    expect(L[k(10, 18)]).toBe(NO_SHORE);
  });

  it('marks the shallow edge with a small depth and the channel as deep', () => {
    const { g, heights } = riverGrid();
    const arr = buildWaterArrays(g, heights, [line(0, 156)], [])!;
    let centre = 0;
    let edge = -Infinity;
    for (let v = 0; v < arr.vertexCount; v++) {
      const z = arr.position[v * 3 + 2];
      const d = arr.info[v * 4];
      if (z === 40) centre = Math.max(centre, d);
      if (z === 28) edge = Math.max(edge, d);
    }
    expect(centre).toBeGreaterThan(2);
    // Dry vertices beside the river carry a negative depth (no water drawn there).
    expect(edge).toBeLessThan(0);
  });
});

describe('pier foam', () => {
  it('rings the pier and trails downstream, not upstream', () => {
    const piers = [{ x: 0, z: 0, r: 1.5 }];
    expect(pierFoamAt(piers, 1.5, 0, 1, 0)).toBeCloseTo(1, 5);
    expect(pierFoamAt(piers, 10, 0, 1, 0)).toBeGreaterThan(0.3);
    expect(pierFoamAt(piers, -10, 0, 1, 0)).toBe(0);
    expect(pierFoamAt(piers, 10, 12, 1, 0)).toBe(0);
    expect(pierFoamAt(piers, 40, 0, 1, 0)).toBe(0);
  });
});

describe('bucketed flow lookup', () => {
  it('matches the full search near and far from the rivers', () => {
    const rivers = [{ points: [{ x: 0, z: 0 }, { x: 300, z: 40 }, { x: 520, z: 400 }, { x: 900, z: 420 }], width: 24 }, { points: [{ x: 100, z: 600 }, { x: 700, z: 900 }], width: 20 }];
    const signs = [1, -1];
    const fast = flowIndex(rivers, signs);
    for (let k = 0; k < 400; k++) {
      const x = (k * 37) % 1000;
      const z = (k * 91) % 1000;
      const a = flowAt(rivers, signs, x, z)!;
      const b = fast(x, z)!;
      expect(b.d).toBeCloseTo(a.d, 9);
      expect(b.dx).toBeCloseTo(a.dx, 9);
      expect(b.dz).toBeCloseTo(a.dz, 9);
    }
  });
});
