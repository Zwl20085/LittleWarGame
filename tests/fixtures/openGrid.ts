import type { StaticGrid } from '../../src/sim/supplyField';

/** A supply grid without a world: nx x nz cells, `wall(x, z)` (of a cell's middle) impassable; steps E W S N SE NW SW NE. */
export function unfoldForTest(nx: number, nz: number, cell: number, wall: (x: number, z: number) => boolean): StaticGrid {
  const n = nx * nz;
  const pass = new Uint8Array(n);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) pass[j * nx + i] = wall((i + 0.5) * cell, (j + 0.5) * cell) ? 0 : 1;
  const DI = [1, -1, 0, 0, 1, -1, -1, 1];
  const DJ = [0, 0, 1, -1, 1, -1, 1, -1];
  const open = new Uint8Array(n);
  const ok = (i: number, j: number): boolean => i >= 0 && j >= 0 && i < nx && j < nz && pass[j * nx + i] === 1;
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) for (let d = 0; d < 8; d++) if (ok(i, j) && ok(i + DI[d], j + DJ[d]) && ok(i + DI[d], j) && ok(i, j + DJ[d])) open[j * nx + i] |= 1 << d;
  const none = new Uint8Array(n);
  const mid = (f: (k: number) => number): Float32Array => Float32Array.from({ length: n }, (_, k) => f(k));
  return { sig: 'test', nx, nz, cell, foot: pass, truck: pass, footEdge: none, truckEdge: none, footOpen: open, truckOpen: open, road: none, wallM: new Float32Array(n), tx: mid((k) => ((k % nx) + 0.5) * cell), tz: mid((k) => (Math.floor(k / nx) + 0.5) * cell) };
}
