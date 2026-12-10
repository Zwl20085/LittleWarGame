import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { buildSettlements } from '../src/render/settlements';

/** Triangles and draw objects of a settlements group (instanced: per-instance triangles x count). */
function census(g: THREE.Group): { tris: number; meshes: number; instances: number } {
  let tris = 0; let meshes = 0; let instances = 0;
  g.traverse((o) => {
    const m = o as THREE.Mesh;
    if (!m.isMesh || !m.visible) return;
    const geo = m.geometry;
    const t = (geo.index ? geo.index.count : geo.getAttribute('position').count) / 3;
    const n = (m as THREE.InstancedMesh).isInstancedMesh ? (m as THREE.InstancedMesh).count : 1;
    tris += t * n; meshes++; instances += n;
  });
  return { tris, meshes, instances };
}

describe('4.x settlements with the authored-buildings record', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));

  it('recording draws the same triangles and meshes as the plain 4.x build', () => {
    for (const diet of [true, false]) {
      const plain = buildSettlements(t, new Map(), diet, false);
      const rec = buildSettlements(t, new Map(), diet, true);
      expect(plain.legacy).toBeNull();
      expect(rec.legacy).not.toBeNull();
      expect(census(rec.group)).toEqual(census(plain.group));
      expect(rec.chimneys).toEqual(plain.chimneys);
    }
  });

  it('hiding every authored kind leaves only the other kinds visible, and showing restores', () => {
    const rec = buildSettlements(t, new Map(), true, true);
    const before = census(rec.group);
    for (const k of ['house', 'block', 'factory']) rec.legacy!.setHidden(k, true);
    const hidden = census(rec.group);
    expect(hidden.meshes).toBeLessThan(before.meshes);
    for (const k of ['house', 'block', 'factory']) rec.legacy!.setHidden(k, false);
    expect(census(rec.group)).toEqual(before);
  });
}, 60000);
