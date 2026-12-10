import { describe, expect, it } from 'vitest';
import * as v8 from 'node:v8';
import { TerrainView } from '../src/render/terrainView';
import { Ground, Terrain } from '../src/sim/terrain';

/**
 * TerrainView.surfaceInto: the rendered ground height without allocating, bit-for-bit equal to
 * surfaceAt (and to the 4.x/5.0 algorithm frozen below) on edges, river banks, bridges and craters.
 */

const NX = 81, NZ = 61, CELL = 5;

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => ((s = (Math.imul(s ^ (s >>> 15), 0x2c1b3c6d) + 0x9e3779b9) >>> 0) / 4294967296);
}

/** A small terrain: rolling ground, a river along column 40 with a road bridge, eased banks, two craters. */
function world() {
  const r = rng(7);
  const sim = new Float32Array(NX * NZ);
  const heights = new Float32Array(NX * NZ);
  const ground = new Uint8Array(NX * NZ);
  const waterSurface = new Float32Array(NX * NZ).fill(NaN);
  const shore = new Float32Array(NX * NZ).fill(NaN);
  for (let j = 0; j < NZ; j++) {
    for (let i = 0; i < NX; i++) {
      const k = j * NX + i;
      sim[k] = 20 + 6 * Math.sin(i * 0.21) * Math.cos(j * 0.17) + r() * 0.3;
      // Craters: render heights dug in (the eased / cratered mesh differs from the sim grid).
      const c1 = Math.hypot(i - 20, j - 20), c2 = Math.hypot(i - 60, j - 45);
      heights[k] = sim[k] - (c1 < 3 ? 3 - c1 : 0) - (c2 < 2 ? (2 - c2) * 1.5 : 0) + (r() - 0.5) * 0.05;
      const d = Math.abs(i - 40);
      if (d <= 2) {
        waterSurface[k] = 16;
        heights[k] = 12 + d;
        ground[k] = j === 30 ? Ground.Road : Ground.Water;
      } else if (d <= 4) {
        shore[k] = 16; // eased banks: drawn shoreline on cells the sim calls dry
        heights[k] = 15.5 + (d - 3) * 0.6;
      }
    }
  }
  // heightAt: the sim's own method (sim/terrain.ts) on this grid, so the inlined copy is checked against it.
  const terrain = {
    nx: NX, nz: NZ, cell: CELL, ground, waterSurface, heights: sim,
    heightAt(x: number, z: number): number { return Terrain.prototype.heightAt.call(this as unknown as Terrain, x, z); },
  };
  // The real methods on a bare instance (the constructor needs WebGL assets).
  const view = Object.create(TerrainView.prototype) as TerrainView;
  Object.assign(view, { terrain, heights, shore, surfBuf: new Float64Array(3) });
  return { view, terrain, heights, shore };
}

/** surfaceAt as it was before surfaceInto (frozen copy: the reference for bit equality). */
function reference(w: ReturnType<typeof world>, x: number, z: number): number {
  const t = w.terrain, nx = t.nx;
  const fx = Math.min(Math.max(x / t.cell, 0), nx - 1.0001);
  const fz = Math.min(Math.max(z / t.cell, 0), t.nz - 1.0001);
  const i = Math.floor(fx), j = Math.floor(fz), k = j * nx + i;
  const kn = Math.round(fz) * nx + Math.round(fx);
  if (t.ground[kn] === Ground.Road && !Number.isNaN(t.waterSurface[kn])) return t.heightAt(x, z);
  const tx = fx - i, tz = fz - j, h = w.heights;
  let y: number;
  if (tx + tz <= 1) y = h[k] + (h[k + 1] - h[k]) * tx + (h[k + nx] - h[k]) * tz;
  else {
    const d = h[k + nx + 1];
    y = d + (h[k + nx] - d) * (1 - tx) + (h[k + 1] - d) * (1 - tz);
  }
  const sh = w.shore[kn];
  if (!Number.isNaN(sh) && y < sh + 0.15) y = Math.min(t.heightAt(x, z), sh + 0.15);
  return y;
}

function points(n: number): Float64Array {
  const r = rng(12345);
  const W = (NX - 1) * CELL, D = (NZ - 1) * CELL;
  const p = new Float64Array(n * 2);
  const special = [[0, 0], [W, D], [-5, 40], [W + 9, 100], [100, -3], [100, D + 7], [200, 150], [190, 150], [210, 150], [100, 100], [300, 225], [W, 0], [0, D]];
  special.forEach(([x, z], k) => { p[k * 2] = x; p[k * 2 + 1] = z; });
  for (let k = special.length; k < n; k++) {
    const band = k % 4;
    // A quarter each: anywhere (incl. just outside), the river and banks, the craters, cell edges.
    if (band === 0) { p[k * 2] = -10 + r() * (W + 20); p[k * 2 + 1] = -10 + r() * (D + 20); }
    else if (band === 1) { p[k * 2] = 175 + r() * 50; p[k * 2 + 1] = r() * D; }
    else if (band === 2) { const c = r() < 0.5 ? [100, 100] : [300, 225]; p[k * 2] = c[0] + (r() - 0.5) * 30; p[k * 2 + 1] = c[1] + (r() - 0.5) * 30; }
    else { p[k * 2] = Math.floor(r() * NX) * CELL; p[k * 2 + 1] = Math.floor(r() * NZ) * CELL + (r() < 0.5 ? 0 : CELL * 0.5); }
  }
  return p;
}

describe('surfaceInto', () => {
  it('equals surfaceAt and the frozen algorithm bit for bit on 10,000 points', () => {
    const w = world();
    const p = points(10000);
    const buf = new Float64Array(3);
    let bridge = 0, bank = 0;
    for (let k = 0; k < 10000; k++) {
      const x = p[k * 2], z = p[k * 2 + 1];
      const ref = reference(w, x, z);
      buf[0] = x; buf[1] = z; buf[2] = -1;
      w.view.surfaceInto(buf, 0);
      expect(Object.is(buf[2], ref)).toBe(true);
      expect(Object.is(w.view.surfaceAt(x, z), ref)).toBe(true);
      const i = Math.round(Math.min(Math.max(x / CELL, 0), NX - 1.0001)), j = Math.round(Math.min(Math.max(z / CELL, 0), NZ - 1.0001));
      if (w.terrain.ground[j * NX + i] === Ground.Road && !Number.isNaN(w.terrain.waterSurface[j * NX + i])) bridge++;
      if (!Number.isNaN(w.shore[j * NX + i])) bank++;
    }
    // The special branches were exercised.
    expect(bridge).toBeGreaterThan(10);
    expect(bank).toBeGreaterThan(500);
  });

  it('works at any offset of a shared buffer and leaves the rest of it alone', () => {
    const w = world();
    const buf = new Float64Array(12).fill(7);
    buf[6] = 123.4; buf[7] = 99.9;
    w.view.surfaceInto(buf, 6);
    expect(Object.is(buf[8], reference(w, 123.4, 99.9))).toBe(true);
    expect([...buf.slice(0, 6), ...buf.slice(9)]).toEqual(new Array(9).fill(7));
  });

  it('allocates 0 B per call: 300,000 calls through a closure (as the units caller), measured in the V8 new space', () => {
    const w = world();
    const p = points(1000);
    const buf = new Float64Array(3);
    const call = (b: Float64Array, o: number): void => w.view.surfaceInto(b, o);
    const surfaceRun = (): number => {
      let s = 0;
      for (let n = 0; n < 100000; n++) {
        const k = n % 1000;
        buf[0] = p[k * 2]; buf[1] = p[k * 2 + 1];
        call(buf, 0);
        s += buf[2];
      }
      return s;
    };
    // Control: the same loop storing one boxed double per call (the meter must see ~1.6 MB per run).
    const boxes: unknown[] = ['tagged elements'];
    const boxRun = (): number => {
      for (let n = 0; n < 100000; n++) boxes[1 + (n % 1000)] = p[n % 1000] + 0.5;
      return boxes.length;
    };
    const surface = newSpaceBytes(surfaceRun);
    // Harness baseline: the same loop with a callee that only writes the slot (the meter's constant).
    const noop = (b: Float64Array, o: number): void => { b[o + 2] = b[o]; };
    const baseRun = (): number => {
      let s = 0;
      for (let n = 0; n < 100000; n++) {
        const k = n % 1000;
        buf[0] = p[k * 2]; buf[1] = p[k * 2 + 1];
        noop(buf, 0);
        s += buf[2];
      }
      return s;
    };
    const base = newSpaceBytes(baseRun);
    const control = newSpaceBytes(boxRun);
    // eslint-disable-next-line no-console
    console.info(`new-space growth per 100,000 calls: surfaceInto ${surface} B, harness baseline ${base} B; control (one boxed double per call) ${control} B`);
    expect(control).toBeGreaterThan(1e6);
    // Bridges and banks included (points() puts a quarter of them on the river): < 0.01 B a call.
    expect(surface - base).toBeLessThan(1024);
  });
});

/**
 * Bytes `fn` allocates (median over runs, after 5 warm-up calls): the growth of V8's new space
 * across one call, with no GC forced. A run during which a scavenge emptied the new space is
 * skipped. (A forced full GC before each run was tried: the heap then mostly grows from the code
 * re-optimised after it, not from the calls. The sampling heap profiler of this Node drops
 * short-lived objects, so it misses boxed doubles.)
 */
function newSpaceBytes(fn: () => unknown): number {
  const used = (): number => v8.getHeapSpaceStatistics().find((x) => x.space_name === 'new_space')?.space_used_size ?? NaN;
  for (let r = 0; r < 5; r++) fn();
  const d: number[] = [];
  for (let r = 0; r < 15 && d.length < 7; r++) {
    const a = used();
    fn();
    const b = used();
    if (b >= a) d.push(b - a);
  }
  expect(d.length).toBeGreaterThanOrEqual(3);
  return d.sort((x, y) => x - y)[Math.floor(d.length / 2)];
}
