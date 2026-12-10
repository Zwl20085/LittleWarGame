import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { InstanceLayer } from '../src/render/units/instanceLayer';

describe('kept instances in a layer (stage 6)', () => {
  const ranges = (l: InstanceLayer) => (l.mesh.instanceMatrix.updateRanges as { start: number; count: number }[]).map((r) => [r.start / 16, r.count / 16]);
  it('keeps instances across frames, uploads only what changed, frees densely', () => {
    const layer = new InstanceLayer(new THREE.Group(), new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 2 }], 4);
    const put = (id: number): number => { const i = layer.add(); layer.matrices.fill(id, i * 16, i * 16 + 16); layer.arrays[0].fill(id, i * 2, i * 2 + 2); return i; };
    layer.begin();
    const a = layer.keep(put(1));
    const b = layer.keep(put(2));
    put(3);
    layer.end();
    expect(layer.kept).toBe(2);
    expect(layer.mesh.count).toBe(3);
    // Next frame: nothing awake, nothing changed: count = the kept ones, no upload at all.
    layer.mesh.instanceMatrix.clearUpdateRanges();
    const v0 = layer.mesh.instanceMatrix.version;
    layer.begin();
    layer.end();
    expect(layer.mesh.count).toBe(2);
    expect(layer.mesh.instanceMatrix.version).toBe(v0);
    // One awake instance: only its slot is uploaded.
    layer.begin();
    put(4);
    layer.end();
    expect(layer.mesh.count).toBe(3);
    expect(ranges(layer)).toEqual([[2, 1]]);
    // Free the first kept: the other moves down, slot 0 is rewritten.
    layer.mesh.instanceMatrix.clearUpdateRanges();
    layer.begin();
    layer.release(a);
    layer.end();
    expect(layer.kept).toBe(1);
    expect(layer.mesh.count).toBe(1);
    expect(b.index).toBe(0);
    expect(layer.matrices[0]).toBe(2);
    expect(ranges(layer)).toEqual([[0, 1]]);
    // Growing past the capacity keeps the kept data.
    layer.begin();
    for (let i = 0; i < 9; i++) layer.keep(put(10 + i));
    layer.end();
    expect(layer.kept).toBe(10);
    expect(layer.matrices[b.index * 16]).toBe(2);
  });
});

describe('in-place rewrites of kept instances (stage 9)', () => {
  const ranges = (l: InstanceLayer) => (l.mesh.instanceMatrix.updateRanges as { start: number; count: number }[]).map((r) => [r.start / 16, r.count / 16]);
  it('uploads the rewritten span only; nothing when nothing was rewritten or appended', () => {
    const layer = new InstanceLayer(new THREE.Group(), new THREE.BoxGeometry(), new THREE.MeshBasicMaterial(), null, [{ name: 'iA', size: 2 }], 4);
    layer.begin();
    for (let i = 0; i < 30; i++) layer.keep(layer.add());
    layer.end();
    // Rewrites at 5 and 9, nothing appended: one range [5, 10).
    layer.mesh.instanceMatrix.clearUpdateRanges();
    layer.begin();
    layer.rewrite(9);
    layer.rewrite(5);
    layer.end();
    expect(ranges(layer)).toEqual([[5, 5]]);
    // A skipped frame (kept groups only marked drawn): no upload, no version bump.
    layer.mesh.instanceMatrix.clearUpdateRanges();
    const v0 = layer.mesh.instanceMatrix.version;
    layer.begin();
    layer.end();
    expect(layer.mesh.instanceMatrix.version).toBe(v0);
    expect(ranges(layer)).toEqual([]);
    // A rewrite plus an appended instance: two ranges, the rewrite and the tail.
    layer.begin();
    layer.rewrite(2);
    layer.add();
    layer.end();
    expect(ranges(layer)).toEqual([[30, 1], [2, 1]]);
    // A rewrite touching the tail merges into it.
    layer.mesh.instanceMatrix.clearUpdateRanges();
    layer.begin();
    layer.rewrite(29);
    layer.add();
    layer.end();
    expect(ranges(layer)).toEqual([[29, 2]]);
  });
});

describe('shadow-only proxies (stage 5 fix)', () => {
  it('are seen by the main camera (three r169 tests object layers against it in the shadow pass) and draw nothing in colour', () => {
    const depth = new THREE.MeshDepthMaterial();
    const layer = new InstanceLayer(new THREE.Group(), new THREE.BoxGeometry(), new THREE.MeshStandardMaterial(), depth, [{ name: 'iA', size: 4 }], 4).castOnlyShadows();
    const mainCamera = new THREE.PerspectiveCamera();
    expect(layer.mesh.layers.test(mainCamera.layers)).toBe(true);
    expect(layer.mesh.castShadow).toBe(true);
    expect(layer.mesh.customDepthMaterial).toBe(depth);
    const m = layer.mesh.material as THREE.Material;
    expect(m.visible).toBe(true);
    expect(m.colorWrite).toBe(false);
    expect(m.depthWrite).toBe(false);
    // Growing the layer keeps it a shadow-only proxy.
    layer.begin();
    for (let i = 0; i < 9; i++) layer.add();
    expect((layer.mesh.material as THREE.Material).colorWrite).toBe(false);
    expect(layer.mesh.layers.test(mainCamera.layers)).toBe(true);
  });
});
