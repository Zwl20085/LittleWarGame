import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { StructureViews, type StructureRecord } from '../src/render/structures';
import type { LoaderDeps } from '../src/render/units/assetLoader';

/** A pillbox asset served from memory, as tests/fortArt.test.ts does. */
function deps(): LoaderDeps {
  const desc = {
    kind: 'structures', id: 'forts', glb: 'forts.glb', albedo: 'forts.webp', normal: 'forts_n.webp', orm: 'forts_orm.webp', lodPpm: [5, 1.8],
    kinds: { pillbox: { lods: ['pillbox0', 'pillbox1', 'pillbox2'], ruin: ['pillbox_ruin0', 'pillbox_ruin1'], slab: 0.12, wall: 2.25, top: 3.45 } },
  };
  const files: Record<string, unknown> = { 'x/manifest.json': { version: 1, assets: ['forts'] }, 'x/forts.json': desc };
  const geo = (): THREE.BufferGeometry => {
    const g = new THREE.BoxGeometry(1, 1, 1);
    const n = g.getAttribute('position').count;
    for (const a of ['_part', '_tint']) g.setAttribute(a, new THREE.BufferAttribute(new Float32Array(n), 1));
    return g;
  };
  return {
    fetch: async (u) => ({ ok: u in files, status: u in files ? 200 : 404, json: async () => files[u], arrayBuffer: async () => new ArrayBuffer(0) }),
    meshes: async (_u, names) => names.map(() => geo()),
    texture: async () => new THREE.Texture(),
  };
}

const terrain = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
/** A worker snapshot: new records every time; fort 1 is being built (progress `p`). */
const snapshot = (p: number): StructureRecord[] => Array.from({ length: 40 }, (_, i) => ({
  id: i + 1, kind: 'pillbox', pos: { x: 400 + (i % 8) * 40, z: 400 + Math.floor(i / 8) * 40 }, facing: 0.3, progress: i === 0 ? p : 1, hp: 1000, maxHp: 1000, owner: i % 4,
}));

describe('structures per snapshot: work only for what changed', () => {
  it('unchanged snapshots rebuild nothing; a fort under construction re-lays only itself', async () => {
    const v = new StructureViews(terrain, () => '#808080', false, true, deps(), 'x/');
    await v.ready;
    v.sync(snapshot(0.2), 0);
    expect(v.stats.rebuilds).toBe(1);
    expect(v.stats.laid).toBe(40);
    for (let n = 0; n < 15; n++) v.sync(snapshot(0.2), n * 0.07);
    expect(v.stats.rebuilds).toBe(1);
    expect(v.stats.laid).toBe(40);
    // The site advances a step: one rebuild, one structure laid again, the other 39 reused.
    v.sync(snapshot(0.5), 1.2);
    expect(v.stats.rebuilds).toBe(2);
    expect(v.stats.laid).toBe(41);
  });

  it('kept slots: an unchanged snapshot uploads 0 bytes, even when a view change forces a rebuild', async () => {
    const v = new StructureViews(terrain, () => '#808080', false, true, deps(), 'x/');
    await v.ready;
    v.sync(snapshot(0.2), 0);
    // First fill: 40 forts, each 16 matrix + 4 state + 3 tint floats.
    expect(v.takeUploadBytes()).toBe(40 * 23 * 4);
    for (let n = 0; n < 5; n++) v.sync(snapshot(0.2), n * 0.07);
    expect(v.takeUploadBytes()).toBe(0);
    // A forced rebuild (setView / art switch) with nothing changed: no structure re-laid, nothing uploaded.
    v.setArtEnabled(true);
    v.sync(snapshot(0.2), 0.5);
    expect(v.stats.rebuilds).toBe(2);
    expect(v.stats.laid).toBe(40);
    expect(v.takeUploadBytes()).toBe(0);
    // One site step: that fort's one slot.
    v.sync(snapshot(0.5), 1.2);
    expect(v.takeUploadBytes()).toBe(23 * 4);
  });

  it('kept slots: a fort gone frees its slot; the layer draws one fewer', async () => {
    const v = new StructureViews(terrain, () => '#808080', false, true, deps(), 'x/');
    await v.ready;
    const all = snapshot(1);
    v.sync(all, 0);
    v.takeUploadBytes();
    // Authored layers only (the 4.x pennant batch also loses the fort's flag).
    const artGroup = (v as unknown as { art: { group: THREE.Group } }).art.group;
    const drawn = (): number => artGroup.children.filter((o) => (o as THREE.InstancedMesh).isInstancedMesh && o.visible).reduce((a, o) => a + (o as THREE.InstancedMesh).count, 0);
    const before = drawn();
    // Fort 40 is gone: a ruin first, then removed past its ruin time.
    v.sync(all.slice(0, 39), 1);
    expect(drawn()).toBe(before);
    v.sync(all.slice(0, 39), 1 + 600);
    expect(drawn()).toBe(before - 1);
    expect(drawn()).toBe(39);
  });
});
