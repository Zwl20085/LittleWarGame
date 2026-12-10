import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { Clods } from '../src/render/ground/cover/clods';
import { Hedgerows } from '../src/render/ground/cover/hedgerows';
import type { CoverPoint } from '../src/render/ground/cover/coverPlace';
import { craterDebris, type DebrisPoint, type DebrisSurface } from '../src/render/ground/cover/craterDebris';
import { markRange, MAX_RANGES } from '../src/render/ground/cover/uploadRange';

const flat = (): number => 0;

/** Every float that changed between `before` and the attribute lies inside one of its update ranges. */
function changesCovered(attr: THREE.BufferAttribute, before: Float32Array): boolean {
  const a = attr.array as Float32Array;
  for (let i = 0; i < a.length; i++) {
    if (a[i] === before[i]) continue;
    if (!attr.updateRanges.some((r) => i >= r.start && i < r.start + r.count)) return false;
  }
  return true;
}

/** What three does after an upload (WebGLAttributes.updateBuffer). */
const uploaded = (attr: THREE.BufferAttribute): void => attr.clearUpdateRanges();

describe('markRange', () => {
  it('adds ranges and collapses to their union past MAX_RANGES', () => {
    const attr = new THREE.InstancedBufferAttribute(new Float32Array(16 * 1000), 16);
    const v0 = attr.version;
    markRange(attr, 32, 16);
    expect(attr.version).toBe(v0 + 1);
    expect(attr.updateRanges).toEqual([{ start: 32, count: 16 }]);
    const marked = [32];
    for (let i = 0; i < MAX_RANGES * 2 + 5; i++) {
      markRange(attr, 160 + i * 64, 16);
      marked.push(160 + i * 64);
      expect(attr.updateRanges.length).toBeLessThanOrEqual(MAX_RANGES);
    }
    // Every marked element is still inside some range.
    for (const s of marked) expect(attr.updateRanges.some((r) => s >= r.start && s + 16 <= r.start + r.count)).toBe(true);
  });
});

/** `n` chunk-shaped earth pieces (all in the first shape ring), deterministic. */
function chunks(n: number, x0: number): DebrisPoint[] {
  return Array.from({ length: n }, (_, k) => ({ x: x0 + k * 0.7, z: 50 + (k % 5), size: 0.15, shape: 0 as const, stuff: 'earth' as const, onPaving: false, yaw: k, tilt: 0.03, tiltDir: k, sx: 1, sy: 1, sz: 1, v: (k * 0.37) % 1 }));
}
const earth = (): DebrisSurface => 'earth';

describe('clods upload', () => {
  it('N updates with no new crater bump no attribute version', () => {
    const c = new Clods(200);
    c.add(craterDebris(100, 50, 4, 7, earth), flat);
    c.update(10, true);
    for (const m of c.meshes) { uploaded(m.instanceMatrix); if (m.instanceColor) uploaded(m.instanceColor); }
    const v = c.meshes.map((m) => [m.instanceMatrix.version, m.instanceColor?.version]);
    for (let i = 0; i < 50; i++) c.update(i % 2 ? 10 : 2, true);
    expect(c.meshes.map((m) => [m.instanceMatrix.version, m.instanceColor?.version])).toEqual(v);
  });

  it('a crater uploads only its new pieces, also across the ring wrap', () => {
    const c = new Clods(64);
    const m = c.meshes[0];
    const cap = m.instanceMatrix.count;
    expect(cap).toBe(Math.ceil(64 * 0.28));
    c.add(chunks(cap - 7, 100), flat);
    c.update(10, true);
    uploaded(m.instanceMatrix);
    if (m.instanceColor) uploaded(m.instanceColor);
    const m0 = (m.instanceMatrix.array as Float32Array).slice();
    const c0 = (m.instanceColor?.array as Float32Array).slice();
    const vm = m.instanceMatrix.version;
    // 10 more: the last 7 slots, then 0..2 (wrap).
    c.add(chunks(10, 300), flat);
    c.update(10, true);
    // Two ranges (wrap) = two bumps; three uploads both in one bufferSubData pass.
    expect(m.instanceMatrix.version).toBeGreaterThan(vm);
    const ranges = [...m.instanceMatrix.updateRanges].sort((a, b) => a.start - b.start);
    expect(ranges).toEqual([{ start: 0, count: 3 * 16 }, { start: (cap - 7) * 16, count: 7 * 16 }]);
    expect(changesCovered(m.instanceMatrix, m0)).toBe(true);
    expect(changesCovered(m.instanceColor as THREE.InstancedBufferAttribute, c0)).toBe(true);
  });

  it('adds while hidden are marked when the clods are next drawn, all of them, as one span', () => {
    const c = new Clods(1000);
    const m = c.meshes[0];
    const m0 = (m.instanceMatrix.array as Float32Array).slice();
    const v0 = m.instanceMatrix.version;
    for (let k = 0; k < 30; k++) {
      c.add(chunks(5, 100 + k * 40), flat);
      c.update(2, true); // overview: hidden
    }
    expect(m.instanceMatrix.version).toBe(v0);
    c.update(10, true); // zoomed in: drawn
    expect(m.instanceMatrix.version).toBeGreaterThan(v0);
    expect(changesCovered(m.instanceMatrix, m0)).toBe(true);
    const span = m.instanceMatrix.updateRanges.reduce((s, x) => s + x.count, 0);
    expect(span).toBeLessThan(m.instanceMatrix.array.length);
  });
});

/**
 * Bytes three would upload per frame, counted like the perceptual probe: an attribute whose version
 * moved costs its update ranges (or the whole array without ranges); a drawn mesh's ranges are then
 * cleared (three's upload). Hidden meshes are not uploaded.
 */
function uploadMeter(meshes: () => THREE.InstancedMesh[]): () => number {
  const seen = new Map<THREE.BufferAttribute, number>();
  for (const m of meshes()) for (const a of [m.instanceMatrix, m.instanceColor]) if (a) seen.set(a, a.version);
  return () => {
    let bytes = 0;
    for (const m of meshes()) {
      for (const a of [m.instanceMatrix, m.instanceColor]) {
        if (!a) continue;
        if (a.version !== seen.get(a)) {
          const ranged = a.updateRanges.reduce((s, r) => s + r.count * 4, 0);
          bytes += ranged > 0 ? ranged : a.array.byteLength;
          seen.set(a, a.version);
        }
        if (m.visible && m.parent?.visible !== false) a.clearUpdateRanges();
      }
    }
    return bytes;
  };
}

describe('uploaded bytes per frame (the perceptual probe count)', () => {
  it('clods: 100 idle frames upload 0 B at any zoom; a crater uploads only its pieces (<= 140 B each: matrix + colour + blob matrix)', () => {
    for (const ppm of [0.5, 3, 12]) {
      const c = new Clods(12000);
      c.add(craterDebris(50, 50, 5, 1, earth), flat);
      c.update(ppm, true);
      const meter = uploadMeter(() => [...c.meshes, ...c.blobMeshes]);
      meter();
      let idle = 0;
      for (let f = 0; f < 100; f++) {
        c.update(ppm, true);
        idle += meter();
      }
      expect(idle).toBe(0);
      // Craters on most frames (fx spreads snapshot events): only the drawn zoom uploads, a few KB.
      let total = 0;
      let clods = 0;
      for (let f = 0; f < 100; f++) {
        const pts = craterDebris(100 + f * 20, 60, 4, f, earth);
        clods += pts.length;
        c.add(pts, flat);
        c.update(ppm, true);
        const b = meter();
        expect(b).toBeLessThanOrEqual(pts.length * 140);
        total += b;
      }
      // Hidden below the fade band (CLODS.fromPpm x fadeFrom = 6.75 ppm).
      if (ppm < 6.75) expect(total).toBe(0);
      else expect(total).toBe(clods * 140);
    }
  });

  it('hedgerows: hidden by zoom, a crater uploads nothing until they are drawn, then only its bushes', () => {
    const pts: CoverPoint[] = [];
    for (let i = 0; i < 400; i++) pts.push({ x: 10 + i * 0.7, z: 40, rot: i, scale: 1, v: ((i * 0.618) % 1), kind: i % 3 });
    const h = new Hedgerows(pts, flat, () => true);
    h.update(1, true); // overview: hidden
    const meshes = (): THREE.InstancedMesh[] => h.group.children as THREE.InstancedMesh[];
    const meter = uploadMeter(meshes);
    meter();
    let idle = 0;
    for (let f = 0; f < 100; f++) {
      h.update(1, true);
      idle += meter();
    }
    expect(idle).toBe(0);
    h.clearNear(150, 40, 4, flat);
    h.update(1, true);
    expect(meter()).toBe(0);
    h.update(5, true); // zoomed in: drawn
    const b = meter();
    expect(b).toBeGreaterThan(0);
    expect(b).toBeLessThanOrEqual(20 * 76); // ~12 bushes within 4 m
    for (let f = 0; f < 100; f++) h.update(5, true);
    expect(meter()).toBe(0);
  });
});

describe('hedgerow upload', () => {
  const line = (): CoverPoint[] => {
    const pts: CoverPoint[] = [];
    for (let i = 0; i < 400; i++) pts.push({ x: 10 + i * 0.7, z: 40, rot: i, scale: 1, v: ((i * 0.618) % 1), kind: i % 3 } as CoverPoint);
    return pts;
  };

  it('a crater away from the hedges bumps nothing; one on them bumps only the hit instances', () => {
    const h = new Hedgerows(line(), flat, () => true);
    h.update(5, true); // drawn (hidden hedges defer their marks: see the uploaded-bytes tests)
    const meshes = h.group.children as THREE.InstancedMesh[];
    expect(meshes.length).toBeGreaterThan(0);
    for (const m of meshes) {
      uploaded(m.instanceMatrix);
      if (m.instanceColor) uploaded(m.instanceColor);
    }
    const v = meshes.map((m) => m.instanceMatrix.version);
    for (let i = 0; i < 20; i++) h.clearNear(150, 200, 4, flat);
    expect(meshes.map((m) => m.instanceMatrix.version)).toEqual(v);

    const before = meshes.map((m) => (m.instanceMatrix.array as Float32Array).slice());
    const beforeC = meshes.map((m) => (m.instanceColor?.array as Float32Array).slice());
    h.clearNear(150, 40, 4, flat);
    let touched = 0;
    meshes.forEach((m, k) => {
      expect(changesCovered(m.instanceMatrix, before[k])).toBe(true);
      if (m.instanceColor) expect(changesCovered(m.instanceColor, beforeC[k])).toBe(true);
      const span = m.instanceMatrix.updateRanges.reduce((s, r) => s + r.count, 0);
      if (m.instanceMatrix.version !== v[k]) {
        touched++;
        // ~12 bushes within 4 m out of ~400: far less than the whole tile.
        expect(span).toBeLessThanOrEqual(16 * 20);
      } else expect(span).toBe(0);
    });
    expect(touched).toBeGreaterThan(0);
  });
});
