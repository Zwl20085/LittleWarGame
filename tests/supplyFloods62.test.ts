import { describe, expect, it } from 'vitest';
import { truckFlood, windowBest, type StaticGrid } from '../src/sim/supplyField';
import { SUPPLY_NET } from '../src/sim/supplyTable';

/** The two passes of the supply field that go over the whole map, against the plainest way to say what they answer. */
function dice(seed: number): () => number {
  let s = seed;
  return () => { s = (Math.imul(s, 1103515245) + 12345) & 0x7fffffff; return s / 0x7fffffff; };
}
const DIRS = [[1, 0], [-1, 0], [0, 1], [0, -1], [1, 1], [-1, -1], [-1, 1], [1, -1]] as const;

describe('supply field passes over the whole map', () => {
  it('the best of a window is the same as looking at every cell of it, the first of equals included', () => {
    const r = dice(5);
    for (const [nx, nz, look] of [[13, 9, 2], [7, 20, 5], [4, 4, 6], [16, 1, 3]]) for (const sign of [1, -1] as const) {
      const floor = sign === 1 ? -1 : -1e9;
      const src = Float32Array.from({ length: nx * nz }, () => (r() < 0.2 ? (sign === 1 ? -1 : 1e9) : Math.floor(r() * 6)));
      const out = new Float32Array(nx * nz);
      const idx = new Int32Array(nx * nz);
      windowBest({ nx, nz }, src, look, sign, floor, out, idx);
      for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) {
        let best = floor;
        let at = -1;
        for (let jj = Math.max(0, j - look); jj <= Math.min(nz - 1, j + look); jj++) for (let ii = Math.max(0, i - look); ii <= Math.min(nx - 1, i + look); ii++) {
          const v = src[jj * nx + ii] * sign;
          if (v > best) { best = v; at = jj * nx + ii; }
        }
        expect([out[j * nx + i], idx[j * nx + i]]).toEqual([best * sign, at]);
      }
    }
  });

  it('the truck flood finds the least cost, fire and shut ground included', () => {
    const r = dice(11);
    const nx = 14;
    const nz = 11;
    const n = nx * nz;
    const truck = Uint8Array.from({ length: n }, () => (r() < 0.85 ? 1 : 0));
    const road = Uint8Array.from({ length: n }, () => (r() < 0.4 ? 1 : 0));
    const deny = Uint8Array.from({ length: n }, () => (r() < 0.1 ? 2 : r() < 0.3 ? 1 : 0));
    const truckOpen = Uint8Array.from({ length: n }, (_, k) => DIRS.reduce((m, [di, dj], d) => {
      const i = (k % nx) + di;
      const j = Math.floor(k / nx) + dj;
      return i >= 0 && j >= 0 && i < nx && j < nz ? m | (1 << d) : m;
    }, 0));
    truck[0] = 1;
    deny[0] = 0;
    const g = { nx, nz, cell: 32, truck, road, truckOpen } as unknown as StaticGrid;
    const penalty = Float32Array.from({ length: n }, () => (r() < 0.3 ? 4 : 1));
    const shipped = SUPPLY_NET.offRoadCost;
    // (the last: a lab that makes the open country cheaper than the road)
    for (const [pen, off] of [[null, shipped], [penalty, shipped], [null, 0.5]] as const) {
      Object.assign(SUPPLY_NET, { offRoadCost: off });
      const cost = new Float32Array(n).fill(Infinity);
      cost[0] = 0;
      for (let changed = true; changed;) {
        changed = false;
        for (let k = 0; k < n; k++) if (cost[k] < Infinity) DIRS.forEach(([di, dj], d) => {
          if (!((truckOpen[k] >> d) & 1)) return;
          const q = k + dj * nx + di;
          if (!truck[q] || deny[q] === 2 || (d >= 4 && (deny[k + di] === 2 || deny[k + dj * nx] === 2))) return;
          const v = Math.fround(cost[k] + (d < 4 ? 32 : 32 * Math.SQRT2) * (road[k] && road[q] ? 1 : SUPPLY_NET.offRoadCost) * (deny[q] === 1 ? SUPPLY_NET.fireCost : 1) * (pen ? pen[q] : 1));
          if (v < cost[q]) { cost[q] = v; changed = true; }
        });
      }
      const got = truckFlood(g, deny, [0], null, pen).cost;
      Object.assign(SUPPLY_NET, { offRoadCost: shipped });
      expect(cost.filter((c) => c < Infinity).length).toBeGreaterThan(40);
      for (let k = 0; k < n; k++) { if (cost[k] === Infinity) expect(got[k]).toBe(Infinity); else expect(got[k]).toBeCloseTo(cost[k], 1); }
    }
  });
});
