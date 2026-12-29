import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { DiffBatch } from '../src/render/diffBatch';
import { InstanceLayer } from '../src/render/units/instanceLayer';
import type { Slot } from '../src/render/units/slotRegion';
import { DeadField } from '../src/render/units/deadField';
import { newLodView, setLodView } from '../src/render/units/lod';
import { ContactShadows } from '../src/render/contactShadows';

/**
 * Units stage 12: what reaches the GPU. A mirror of each buffer is updated the way three r169
 * does at render (a new or regrown attribute: the whole array; else each update range, then the
 * ranges are cleared). After every frame the mirror must equal the CPU array over the drawn count,
 * whatever was kept, released or appended; and a frame that frees a few kept slots among many
 * must upload a few slots, not everything above the lowest hole (the blobs uploaded 1.5 MB on
 * snapshot frames).
 */

interface Mirror { attr: THREE.BufferAttribute | null; gpu: Float32Array; uploaded: number; version?: number }

function sync(m: Mirror, attr: THREE.BufferAttribute): void {
  const src = attr.array as Float32Array;
  if (m.attr !== attr) {
    m.attr = attr;
    m.gpu = src.slice();
    m.uploaded += src.length;
  } else if (m.version !== attr.version) {
    // (no range on a changed attribute: three sends all of it)
    for (const r of attr.updateRanges.length > 0 ? attr.updateRanges : [{ start: 0, count: src.length }]) {
      m.gpu.set(src.subarray(r.start, r.start + r.count), r.start);
      m.uploaded += r.count;
    }
  }
  m.version = attr.version;
  attr.clearUpdateRanges();
}

function rng(seed: number): () => number {
  let s = seed >>> 0;
  return () => {
    s = (s * 1664525 + 1013904223) >>> 0;
    return s / 4294967296;
  };
}

describe('a DiffBatch refilled several times before one picture', () => {
  it('sends the changes of every refill', () => {
    const b = new DiffBatch(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), 8);
    const mm: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const c = new THREE.Color(1, 1, 1);
    const fill = (xs: readonly number[]): void => {
      b.begin();
      for (const x of xs) b.push(new THREE.Matrix4().makeTranslation(x, 0, 0), c);
      b.end();
    };
    fill([1, 2, 3, 4]);
    sync(mm, b.mesh.instanceMatrix);
    fill([9, 2, 3, 4]);
    fill([9, 2, 3, 8]);
    sync(mm, b.mesh.instanceMatrix);
    expect([0, 1, 2, 3].map((i) => mm.gpu[i * 16 + 12])).toEqual([9, 2, 3, 8]);
  });
});

describe('instance uploads (units stage 12)', () => {
  const make = () => new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 3 }], 16);
  const attrOf = (l: InstanceLayer) => l.geometry.getAttribute('iA') as THREE.BufferAttribute;

  // Drawn every frame; or once in five: a hidden layer, houses put up over several refills before one picture
  // (roofs were missing from the start-screen film).
  it.each([1, 5])('the GPU copy equals the CPU data after random keeps, releases and appends, drawn every %i. refill', (every) => {
    const layer = make();
    const mm: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const ma: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const kept: Slot[] = [];
    const r = rng(7);
    let id = 1;
    for (let f = 0; f < 400; f++) {
      layer.begin();
      for (let k = kept.length - 1; k >= 0; k--) {
        if (r() < 0.04) { layer.release(kept[k]); kept.splice(k, 1); }
      }
      const add = Math.floor(r() * 12);
      for (let k = 0; k < add; k++) {
        const i = layer.add();
        layer.matrices.fill(id, i * 16, i * 16 + 16);
        layer.arrays[0].fill(id, i * 3, i * 3 + 3);
        id++;
        if (r() < 0.5) kept.push(layer.keep(i));
      }
      layer.end();
      if (f % every !== every - 1) continue;
      sync(mm, layer.mesh.instanceMatrix);
      sync(ma, attrOf(layer));
      const n = layer.mesh.count;
      expect(Array.from(mm.gpu.subarray(0, n * 16))).toEqual(Array.from(layer.matrices.subarray(0, n * 16)));
      expect(Array.from(ma.gpu.subarray(0, n * 3))).toEqual(Array.from(layer.arrays[0].subarray(0, n * 3)));
    }
    expect(layer.kept).toBe(kept.length);
  });

  it('freeing a few kept slots among thousands uploads a few slots', () => {
    const layer = make();
    const ma: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const kept: Slot[] = [];
    layer.begin();
    for (let k = 0; k < 4000; k++) {
      const i = layer.add();
      layer.arrays[0].fill(k, i * 3, i * 3 + 3);
      kept.push(layer.keep(i));
    }
    layer.end();
    sync(ma, attrOf(layer));
    ma.uploaded = 0;
    layer.begin();
    // Five units change on a snapshot: their blobs (low and high slots) are released.
    for (const k of [3, 900, 1800, 2700, 3600]) layer.release(kept[k]);
    layer.end();
    sync(ma, attrOf(layer));
    // Each hole is filled by the last kept slot: at most 2 slots rewritten per release.
    expect(ma.uploaded).toBeLessThanOrEqual(5 * 2 * 3);
    expect(Array.from(ma.gpu.subarray(0, layer.count * 3))).toEqual(Array.from(layer.arrays[0].subarray(0, layer.count * 3)));
  });

  it('several bodies falling in one frame all reach the GPU (one end() per field per frame)', () => {
    const layer = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 3 }], 64).persistent();
    const all = new THREE.Frustum(...Array.from({ length: 6 }, () => new THREE.Plane(new THREE.Vector3(0, 1, 0), 1e6)));
    const f = new DeadField([layer], [], { life: Infinity, cap: 100, fadeS: 2, radius: 4 });
    const v = setLodView(newLodView(), 0, 100, 0, 400, 100, true);
    const ma: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    f.update(0, v, all);
    sync(ma, attrOf(layer));
    for (let frame = 1; frame <= 3; frame++) {
      // Three bodies in one frame, then the frame's update, then the render.
      for (let k = 0; k < 3; k++) {
        const x = frame * 10 + k;
        f.add({ x, y: 0, z: 0, born: frame, fadeAt: Infinity, lod: -1, write: (l, i) => { l.arrays[0].fill(x, i * 3, i * 3 + 3); } }, frame, v, all);
      }
      f.update(frame, v, all);
      sync(ma, attrOf(layer));
      expect(layer.count).toBe(frame * 3);
      expect(Array.from(ma.gpu.subarray(0, layer.count * 3))).toEqual(Array.from(layer.arrays[0].subarray(0, layer.count * 3)));
    }
  });

  it('tailDiff: random frames of re-appended, changed, kept and freed instances; GPU equals CPU every frame', () => {
    const layer = new InstanceLayer(new THREE.Group(), new THREE.PlaneGeometry(), new THREE.MeshBasicMaterial(), null, [], 16, false, { tailDiff: true });
    const mm: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const r = rng(11);
    let units = Array.from({ length: 40 }, (_, i) => i + 1);
    const pos = new Map<number, number>(units.map((u) => [u, u * 10]));
    const kept = new Map<number, Slot>();
    for (let f = 0; f < 300; f++) {
      layer.begin();
      // Some units move, some die, some appear; some are kept, some freed.
      if (r() < 0.2) units = units.filter(() => r() > 0.05);
      if (r() < 0.2) { const u = 1000 + f; units.push(u); pos.set(u, u); }
      for (const u of units) {
        if (kept.has(u)) { if (r() < 0.03) { layer.release(kept.get(u)!); kept.delete(u); } continue; }
        if (r() < 0.3) pos.set(u, pos.get(u)! + 1);
        const i = layer.add();
        const m = new Float32Array(16).fill(pos.get(u)!);
        let same = i < layer.uploaded;
        for (let e = 0; e < 16 && same; e++) same = layer.matrices[i * 16 + e] === m[e];
        if (!same) { layer.matrices.set(m, i * 16); layer.changedAt(i); }
        if (r() < 0.02) kept.set(u, layer.keep(i));
      }
      for (const [u, s] of kept) if (!units.includes(u)) { layer.release(s); kept.delete(u); }
      layer.end();
      sync(mm, layer.mesh.instanceMatrix);
      const n = layer.mesh.count;
      expect(Array.from(mm.gpu.subarray(0, n * 16))).toEqual(Array.from(layer.matrices.subarray(0, n * 16)));
    }
  });

  it('contact blobs: a frame where nothing moved uploads nothing; one moved blob uploads one', () => {
    const cs = new ContactShadows(new THREE.Group());
    const layer = (cs as unknown as { layer: InstanceLayer }).layer;
    const ma: Mirror = { attr: null, gpu: new Float32Array(0), uploaded: 0 };
    const frame = (moved: number) => {
      cs.begin();
      for (let k = 0; k < 500; k++) cs.push(k + (k === moved ? 0.5 : 0), 0, k * 2, 0, 1, 0, 1, 0, 0.6, 0.6);
      cs.end();
      sync(ma, layer.mesh.instanceMatrix);
    };
    frame(-1);
    ma.uploaded = 0;
    frame(-1);
    expect(ma.uploaded).toBe(0);
    frame(250);
    expect(ma.uploaded).toBe(16);
    expect(Array.from(ma.gpu.subarray(0, 500 * 16))).toEqual(Array.from(layer.matrices.subarray(0, 500 * 16)));
  });
});
