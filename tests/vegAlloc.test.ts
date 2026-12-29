import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { newLodView, setLodView, type LodView } from '../src/render/units/lod';
import { RebuildGate } from '../src/render/vegetation/rebuildGate';
import { RevealMap } from '../src/render/vegetation/reveal';
import { VegField, type FieldMaterials } from '../src/render/vegetation/vegField';
import { newVegUniforms } from '../src/render/vegetation/vegMaterial';

// Stage 10 (Lead, heap profile): the per-frame vegetation paths allocate nothing and the field
// rebuilds only when its inputs change.

function camera(x: number, z: number): THREE.PerspectiveCamera {
  const c = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
  c.position.set(x, 60, z + 60);
  c.lookAt(x, 0, z);
  c.updateMatrixWorld(true);
  return c;
}

describe('rebuild gate', () => {
  it('unchanged-input frames do zero rebuilds; a move rebuilds once its slack (6 % of distance) is used; dirty at once', () => {
    const g = new RebuildGate(3);
    const cam = camera(100, 100);
    let n = 0;
    for (let f = 0; f < 200; f++) if (g.frame(cam, 20, 80, f === 0)) n++;
    expect(n).toBe(1);
    let moves = 0;
    for (let f = 0; f < 30; f++) {
      cam.position.x += 1;
      cam.updateMatrixWorld(true);
      if (g.frame(cam, 20, 80, false)) moves++;
    }
    // 1 m a frame at distance 80: the slack is 4.8 m, so every 5th frame.
    expect(moves).toBe(6);
    expect(g.frame(cam, 20, 80, true)).toBe(true);
    expect(g.frame(cam, 20, 80, false)).toBe(false);
    expect(g.rebuilds).toBe(8);
  });
});

describe('rebuild gate under camera shake (perceptual: rebuild + full upload on snapshot frames)', () => {
  it('a shaking but otherwise still camera does zero rebuilds when the shake amplitude is passed', () => {
    const g = new RebuildGate(3);
    const cam = camera(100, 100);
    const base = cam.position.clone();
    g.frame(cam, 20, 80, true);
    let n = 0;
    for (let f = 0; f < 120; f++) {
      // camera.ts place(): a pure translation of up to 1.5 x shake per axis.
      cam.position.set(base.x + (Math.random() - 0.5) * 0.6 * 3, base.y, base.z + (Math.random() - 0.5) * 0.6 * 3);
      cam.updateMatrixWorld(true);
      if (g.frame(cam, 20, 80, false, 0.6)) n++;
    }
    expect(n).toBe(0);
  });
});

describe('rebuild gate: a capture forces the next rebuild from the exact view (perceptual: shadow outlines)', () => {
  it('after force(), an unchanged camera rebuilds once, then not again', () => {
    const g = new RebuildGate(3);
    const cam = camera(100, 100);
    g.frame(cam, 20, 80, true);
    // A move under the tolerance: no rebuild, so the drawn set still follows the older pose.
    cam.position.x += 0.1;
    cam.updateMatrixWorld(true);
    for (let f = 0; f < 5; f++) expect(g.frame(cam, 20, 80, false)).toBe(false);
    g.force();
    expect(g.frame(cam, 20, 80, false)).toBe(true);
    expect(g.frame(cam, 20, 80, false)).toBe(false);
  });
});

describe('reveal map', () => {
  it('same units, window and heading: no upload; a moved unit uploads once', () => {
    const r = new RevealMap(64, 2);
    const xz = new Float32Array([60, 60, 70, 64]);
    r.updateXZ(64, 64, xz, 2, 0, 1, true);
    const v = r.texture.version;
    for (let i = 0; i < 10; i++) r.updateXZ(64, 64, xz, 2, 0, 1, true);
    expect(r.texture.version).toBe(v);
    xz[0] = 50;
    r.updateXZ(64, 64, xz, 2, 0, 1, true);
    expect(r.texture.version).toBe(v + 1);
    // Marks of the old position are cleared, the new one is marked.
    const at = (x: number, z: number): number => r.data[Math.floor((z - r.origin.z) / 2) * 64 + Math.floor((x - r.origin.x) / 2)];
    expect(at(50, 60)).toBeGreaterThan(0);
    expect(at(62.5, 61.5)).toBe(0);
  });
});

describe('field damage without a rebuild', () => {
  it('a blast writes the new state into the drawn instances in place', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const species = [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: -1, castBelow: 1 }];
    const plants = [];
    for (let i = 0; i < 12; i++) plants.push({ x: 100 + (i % 4) * 3, z: 100 + Math.floor(i / 4) * 3, sp: 'oak', scale: 1, rot: 0, tint: 0 });
    const f = new VegField(plants as never, species, () => 0, 400, 400, mats);
    const cam = camera(105, 103);
    const view: LodView = newLodView();
    setLodView(view, cam.position.x, cam.position.y, cam.position.z, 40, 85, true);
    const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    f.rebuild(view, fr);
    const drawn = f.census().oak;
    expect(drawn[1] + drawn[2]).toBeGreaterThan(0);
    expect(f.damage(104, 103, 8)).toBe(true);
    f.flush();
    // Every drawn instance's state equals its plant's state (no rebuild ran).
    expect(f.drawnStatesMatch()).toBe(true);
  });

  it('snapshots with no plant change upload nothing; a real hit uploads aTree only, never the matrices', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const geos = [new THREE.BoxGeometry(), new THREE.BoxGeometry()];
    const species = [{ id: 'oak', group: 'tree' as const, levels: geos, impostor: -1, castBelow: 1 }];
    const plants = [];
    for (let i = 0; i < 40; i++) plants.push({ x: 100 + (i % 8) * 3, z: 100 + Math.floor(i / 8) * 3, sp: 'oak', scale: 1, rot: 0, tint: 0 });
    const f = new VegField(plants as never, species, () => 0, 400, 400, mats);
    const cam = camera(110, 106);
    const view: LodView = newLodView();
    setLodView(view, cam.position.x, cam.position.y, cam.position.z, 40, 85, true);
    f.rebuild(view, new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse)));
    const meshes = f.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    const versions = (): number[] => meshes.flatMap((m) => [m.instanceMatrix.version, (m.geometry.getAttribute('aTree') as THREE.BufferAttribute).version]);
    const v0 = versions();
    for (let k = 0; k < 20; k++) {
      // An explosion far from every plant: no state change, so no flush and no upload.
      if (f.damage(350, 350, 8)) f.flush();
    }
    expect(versions()).toEqual(v0);
    expect(f.damage(110, 106, 6)).toBe(true);
    f.flush();
    const v1 = versions();
    for (let m = 0; m < meshes.length; m++) expect(v1[2 * m]).toBe(v0[2 * m]);
    expect(v1.some((v, i) => i % 2 === 1 && v > v0[i])).toBe(true);
  });
});

describe('billboard materials live across field rebuilds (perceptual: program release/relink per town rebuild)', () => {
  it('N rebuilt fields with one set create no new materials and dispose none of the set', async () => {
    const { billboardSet } = await import('../src/render/vegetation/billboards');
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const tex = new THREE.Texture();
    const atlas = { albedo: tex, normal: tex, rows: 2, frames: [{ size: 10, centreY: 5, push: 3 }], dispose: () => undefined };
    const plants = [{ x: 100, z: 100, sp: 'oak', scale: 1, rot: 0, tint: 0 }];
    const make = (): VegField => new VegField(plants as never, [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: 0, castBelow: 1 }], () => 0, 400, 400, mats);
    const first = make();
    const set = billboardSet(atlas, u, (first as unknown as { levels: never }).levels);
    let disposed = 0;
    set.color.addEventListener('dispose', () => disposed++);
    set.depth.addEventListener('dispose', () => disposed++);
    let f = first;
    for (let k = 0; k < 5; k++) {
      f.attachBillboards(atlas, set);
      const mesh = f.group.children.find((o) => (o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh) as THREE.Mesh;
      expect(mesh.material).toBe(set.color);
      expect(mesh.customDepthMaterial).toBe(set.depth);
      expect(set.cells.uCellLevel.value).toBe((f as unknown as { levels: { texture: THREE.Texture } }).levels.texture);
      f.dispose();
      f = make();
    }
    expect(disposed).toBe(0);
  });

  it('impostors in tiles: a hit or a cleared plant changes its own slot only, whatever its species and tile', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const tex = new THREE.Texture();
    const frame = { size: 10, centreY: 5, push: 3 };
    const atlas = { albedo: tex, normal: tex, rows: 2, frames: [frame, frame], dispose: () => undefined };
    const plants: { x: number; z: number; sp: string; scale: number; rot: number; tint: number }[] = [];
    for (let i = 0; i < 300; i++) plants.push({ x: 20 + (i % 20) * 80, z: 20 + Math.floor(i / 20) * 100, sp: i % 3 ? 'oak' : 'fir', scale: 1, rot: 0, tint: 0 });
    const f = new VegField(plants as never, ['oak', 'fir'].map((id, k) => ({ id, group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: k, castBelow: 1 })), () => 0, 1700, 1600, mats);
    f.attachBillboards(atlas as never);
    const tiles = f.group.children.filter((o) => (o as THREE.Mesh).isMesh && !(o as THREE.InstancedMesh).isInstancedMesh) as THREE.Mesh[];
    expect(tiles.length).toBeGreaterThan(4);
    const read = (): Map<string, number[]> => {
      const out = new Map<string, number[]>();
      for (const m of tiles) {
        const at = m.geometry.getAttribute('iPos') as THREE.BufferAttribute, bb = m.geometry.getAttribute('iBb') as THREE.BufferAttribute;
        for (let i = 0; i < at.count; i++) {
          out.set(`${Math.round(at.getX(i))},${Math.round(at.getZ(i))}`, [bb.getX(i), bb.getY(i), bb.getZ(i)]);
          expect(m.geometry.boundingSphere!.containsPoint(new THREE.Vector3(at.getX(i), 10, at.getZ(i)))).toBe(true);
        }
      }
      return out;
    };
    const before = read();
    expect(before.size).toBe(300);
    for (const p of plants) expect(before.get(`${p.x},${p.z}`)![1] % 32).toBe(p.sp === 'oak' ? 0 : 1);
    const [gone, hit] = [plants[47], plants[251]];
    expect(f.remove(gone.x, gone.z, 5)).toBe(1);
    expect(f.damage(hit.x, hit.z, 6)).toBe(true);
    const after = read();
    const changed = [...after].filter(([k, v]) => String(v) !== String(before.get(k))).map(([k]) => k).sort();
    expect(changed).toEqual([`${gone.x},${gone.z}`, `${hit.x},${hit.z}`].sort());
    expect(after.get(`${gone.x},${gone.z}`)![0]).toBe(0);
  });
});

describe('town trees cleared beside a ruin in place (buildings: a full rebuild per collapse)', () => {
  it('remove() hides only the trees within r, uploads their slots only, never re-appends', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const plants = [];
    for (let i = 0; i < 2000; i++) plants.push({ x: 20 + (i % 50) * 7, z: 20 + Math.floor(i / 50) * 7, sp: 'oak', scale: 1, rot: 0, tint: 0 });
    const f = new VegField(plants as never, [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: -1, castBelow: 1 }], () => 0, 400, 400, mats);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    cam.position.set(190, 120, 300);
    cam.lookAt(190, 0, 150);
    cam.updateMatrixWorld(true);
    const view: LodView = newLodView();
    setLodView(view, cam.position.x, cam.position.y, cam.position.z, 40, 150, true);
    const fr = new THREE.Frustum().setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    f.rebuild(view, fr);
    const meshes = f.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[];
    const counts = meshes.map((m) => m.count);
    // Before: clearTownTreesNear remade the town field (new VegField over the kept plants, then a rebuild).
    let t = performance.now();
    const remade = new VegField(plants.slice(1) as never, [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: -1, castBelow: 1 }], () => 0, 400, 400, mats);
    remade.rebuild(view, fr);
    const rebuildMs = performance.now() - t;
    remade.dispose();
    const fullBytes = meshes.reduce((n, m) => n + m.count * 16 * 4, 0);
    for (const m of meshes) m.instanceMatrix.clearUpdateRanges();
    t = performance.now();
    const n = f.remove(190, 150, 8);
    f.flush();
    const removeMs = performance.now() - t;
    const bytes = meshes.reduce((s, m) => s + m.instanceMatrix.updateRanges.reduce((b, r) => b + r.count * 4, 0), 0);
    console.log(`town clear: ${n} trees; remove+flush ${removeMs.toFixed(3)} ms, ${bytes} B instanceMatrix | field remade ${rebuildMs.toFixed(3)} ms, ${fullBytes} B`);
    expect(n).toBeGreaterThan(0);
    expect(meshes.map((m) => m.count)).toEqual(counts);
    // One merged range per layer (InstanceLayer): the span between the removed trees' slots, not the layer.
    expect(bytes).toBeLessThan(fullBytes / 2);
    expect(removeMs).toBeLessThan(rebuildMs);
    expect(f.remove(190, 150, 8)).toBe(0);
  });
});

describe('a camera stop: the drawn set covers what the stop pose needs; a capture rebuild is deterministic', () => {
  it('gated rebuilds along a path, then still frames: a superset of the needed set; force() equals a fresh rebuild', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const plants = [];
    for (let i = 0; i < 3000; i++) plants.push({ x: 10 + (i % 60) * 6.5, z: 10 + Math.floor(i / 60) * 7.5, sp: 'oak', scale: 1, rot: 0, tint: 0 });
    const spec = () => [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: -1, castBelow: 1 }];
    const field = new VegField(plants as never, spec(), () => 0, 400, 400, mats);
    const gate = new RebuildGate(3);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    const view: LodView = newLodView();
    const frustum = new THREE.Frustum();
    const step = (x: number): void => {
      cam.position.set(x, 70, 330);
      cam.lookAt(x, 0, 250);
      cam.updateMatrixWorld(true);
      setLodView(view, cam.position.x, cam.position.y, cam.position.z, 14, 110, true);
      frustum.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
    };
    // A slow pan that stops between gated rebuilds, then 20 still frames.
    let x = 150;
    for (let f = 0; f < 40; f++) { x += 0.11; step(x); if (gate.frame(cam, 14, 110, f === 0)) field.rebuild(view, frustum); }
    for (let f = 0; f < 20; f++) { step(x); if (gate.frame(cam, 14, 110, false)) field.rebuild(view, frustum); }
    const fresh = new VegField(plants as never, spec(), () => 0, 400, 400, mats);
    step(x);
    // The lagged set (slack for the pan) holds everything the stop pose needs (margin-free, no pad).
    fresh.rebuild(view, frustum, 0, 0);
    const have = field.drawnKeys();
    for (const k of fresh.drawnKeys()) expect(have.has(k)).toBe(true);
    // A capture forces a rebuild from the exact pose: identical to a fresh one (path-independent).
    gate.force();
    if (gate.frame(cam, 14, 110, false)) field.rebuild(view, frustum);
    fresh.rebuild(view, frustum);
    expect(field.census()).toEqual(fresh.census());
    const layers = (f: VegField): number[][] => (f.group.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh) as THREE.InstancedMesh[]).map((m) => [...m.instanceMatrix.array.slice(0, m.count * 16)]);
    expect(layers(field)).toEqual(layers(fresh));
  });
});

describe('a pan rebuilds the field only when its slack runs out (perceptual: rebuild every pan frame)', () => {
  const pan = (x: number, cam: THREE.PerspectiveCamera): void => {
    cam.position.set(x, 106, 330);
    cam.lookAt(x, 0, 224);
    cam.updateMatrixWorld(true);
  };
  it('a 300-frame pan does 5x fewer rebuilds than the 0.2 % tolerance gate did', async () => {
    const { ViewChange } = await import('../src/render/buildings/viewChange');
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    const gate = new RebuildGate(3);
    const old = new ViewChange();
    let oldN = 0, since = 3;
    for (let f = 0; f < 300; f++) {
      pan(100 + f * 0.4, cam);
      gate.frame(cam, 6, 150, f === 0);
      since++;
      if (f === 0 || (since >= 3 && old.moved(cam, 6, 150))) { old.keep(cam, 6); since = 0; oldN++; }
    }
    expect(gate.rebuilds * 5).toBeLessThanOrEqual(oldN);
  });

  it('every frame of the pan draws a superset of what a fresh margin-free rebuild at that pose needs', () => {
    const u = newVegUniforms(0);
    const mat = new THREE.MeshBasicMaterial();
    const mats: FieldMaterials = { meshFor: () => mat, depth: mat, solidDepth: mat, uniforms: u, thresholds: { tree: [11, 2.6], bush: [11, 2.6], fern: [6.5], debris: [6.5], rock: [9, 1] } };
    const plants = [];
    for (let i = 0; i < 4000; i++) plants.push({ x: 5 + (i % 80) * 5.2, z: 5 + Math.floor(i / 80) * 6.4, sp: 'oak', scale: 1, rot: 0, tint: 0 });
    const spec = () => [{ id: 'oak', group: 'tree' as const, levels: [new THREE.BoxGeometry(), new THREE.BoxGeometry()], impostor: -1, castBelow: 1 }];
    const lagged = new VegField(plants as never, spec(), () => 0, 420, 420, mats);
    const fresh = new VegField(plants as never, spec(), () => 0, 420, 420, mats);
    const gate = new RebuildGate(3);
    const cam = new THREE.PerspectiveCamera(40, 16 / 9, 1, 5000);
    const view: LodView = newLodView();
    const fr = new THREE.Frustum();
    let missing = 0, checked = 0;
    for (let f = 0; f < 300; f++) {
      pan(120 + f * 0.4, cam);
      // ppm at the target as the renderer gives it: k = ppm x distance stays the view's constant.
      setLodView(view, cam.position.x, cam.position.y, cam.position.z, 12, 150, true);
      fr.setFromProjectionMatrix(new THREE.Matrix4().multiplyMatrices(cam.projectionMatrix, cam.matrixWorldInverse));
      if (gate.frame(cam, 12, 150, f === 0)) lagged.rebuild(view, fr);
      fresh.rebuild(view, fr, 0, 0);
      const have = lagged.drawnKeys();
      for (const k of fresh.drawnKeys()) { checked++; if (!have.has(k)) missing++; }
    }
    expect(checked).toBeGreaterThan(1000);
    expect(missing).toBe(0);
  });
});
