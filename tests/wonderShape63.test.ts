import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import type { MapFeature } from '../src/sim/mapdef';
import { clearanceM, stampWonder, wonderSandM, type WonderLook } from '../src/sim/wonder';
import { buildWonder } from '../src/render/wonder/wonder';

/** 6.3: what one sees of a wonder is what stands in the way: its model against the cells it takes on the building raster. */
const R: Record<WonderLook, number> = { dragon: 178, ring: 122, temple: 150, gate: 118, hall: 146, obelisk: 80 };
const CELL = 2;
const N = 200;
const MID = (N * CELL) / 2;

describe.each(Object.keys(R) as WonderLook[])('the wonder "%s"', (look) => {
  const f: MapFeature = { kind: 'wonder', name: { zh: '', en: '' }, pos: { x: MID, z: MID }, radius: R[look], wonder: { look, turn: 0 } };
  const sand = (x: number, z: number): number => (look === 'dragon' ? wonderSandM(x - MID, z - MID) : 0);
  const roof = new Uint8Array(N * N);
  stampWonder(f, roof, N, N, CELL);
  const group = buildWonder(f, sand, false)!;
  const pos = (group.children[0] as THREE.Mesh).geometry.getAttribute('position');
  /** Per cell: something of the model at a man's height; the highest thing over it. */
  const low = new Uint8Array(N * N);
  const top = new Float32Array(N * N);
  let peak = 0;
  const [a, b, c, p] = [0, 1, 2, 3].map(() => new THREE.Vector3());
  for (let t = 0; t < pos.count; t += 3) {
    for (const [k, v] of [a, b, c].entries()) v.fromBufferAttribute(pos, t + k);
    const n = Math.ceil(Math.max(a.distanceTo(b), b.distanceTo(c), c.distanceTo(a)));
    for (let i = 0; i <= n; i++) for (let j = 0; i + j <= n; j++) {
      p.set(0, 0, 0).addScaledVector(a, i / n).addScaledVector(b, j / n).addScaledVector(c, 1 - (i + j) / n);
      const k = Math.round((p.z + MID) / CELL) * N + Math.round((p.x + MID) / CELL);
      const y = p.y - sand(p.x + MID, p.z + MID);
      if (y > 0.8 && y < 2.2) low[k] = 1;
      top[k] = Math.max(top[k], y);
      peak = Math.max(peak, p.y);
    }
  }
  const near = (of: (k: number) => boolean, i: number, j: number, cells: number): boolean => {
    for (let dj = -cells; dj <= cells; dj++) for (let di = -cells; di <= cells; di++) if (of((j + dj) * N + i + di)) return true;
    return false;
  };
  const cells = (of: (k: number) => boolean, but: (i: number, j: number) => boolean): number => {
    let n = 0;
    for (let j = 6; j < N - 6; j++) for (let i = 6; i < N - 6; i++) if (of(j * N + i) && !but(i, j)) n++;
    return n;
  };

  it('has no wall where nothing stands', () => {
    const solid = cells((k) => roof[k] > 0, () => false);
    expect(solid).toBeGreaterThan(200);
    expect(cells((k) => roof[k] > 0, (i, j) => near((k) => top[k] > 1, i, j, 2)) / solid).toBeLessThan(0.02);
  });

  it('lets nobody through its big parts', () => {
    // The largest patch that stands at a man's height and is open to walk on: rubble, claws and finger bones are small ones (the largest: fallen ribs across each other).
    const open = (k: number): boolean => low[k] > 0 && !near((q) => roof[q] > 0, k % N, Math.floor(k / N), 1);
    const seen = new Set<number>();
    let largest = { cells: 0, x: 0, z: 0 };
    for (let k = 6 * N; k < N * (N - 6); k++) {
      if (seen.has(k) || !open(k)) continue;
      const patch = [k];
      seen.add(k);
      for (const q of patch) for (const o of [q - 1, q + 1, q - N, q + N]) if (!seen.has(o) && open(o)) { seen.add(o); patch.push(o); }
      if (patch.length > largest.cells) largest = { cells: patch.length, x: (k % N) * CELL - MID, z: Math.floor(k / N) * CELL - MID };
    }
    expect(largest.cells * CELL * CELL, `at ${largest.x}, ${largest.z}`).toBeLessThan(160);
  });

  it('stays under the aircraft that pass over it', () => {
    expect(clearanceM(f, MID, MID, 0.2)).toBeGreaterThan(peak + 5);
    expect(clearanceM(f, MID + R[look] + 5 * peak + 200, MID, 0.2)).toBeLessThan(0);
  });
});
