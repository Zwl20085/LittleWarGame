import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { buildLayers } from '../src/render/buildings/artLayers';
import { CARD_NAMES } from '../src/render/buildings/shellShader';
import { kitDims } from '../src/render/buildings/layout';
import { FACTORY_DIMS, LANDMARK_DIMS, TOWN_DIMS } from './fixtures/buildingDims';

describe('building draw layers', () => {
  it('give every layer its own geometry (per-instance attributes live on the geometry)', () => {
    const t = new THREE.Texture();
    const maps = { albedo: t, normal: t, mask: t };
    const modules = new Map([['bay_ground', new THREE.BoxGeometry()], ['roof_seg', new THREE.BoxGeometry()]]);
    const kit = { asset: {} as never, modules, maps };
    const cards = { asset: { size: [64, 64], cards: Object.fromEntries(CARD_NAMES.map((n) => [n, [0, 0, 1, 1]])) } as never, maps };
    const parent = new THREE.Group();
    const layers = buildLayers(parent, { kits: new Map([['town', kit]]), cards }, [kit], kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS), -0.8);
    const all = layers.all();
    expect(new Set(all.map((l) => l.geometry)).size).toBe(all.length);
    // Growing one layer must not touch another layer's attributes.
    const whole = layers.modules.get('bay_ground')!;
    const fading = layers.fading.get('bay_ground')!;
    whole.begin();
    for (let i = 0; i < 100; i++) whole.add();
    whole.end();
    expect(fading.geometry.getAttribute('aVar')).not.toBe(whole.geometry.getAttribute('aVar'));
    expect((fading.geometry.getAttribute('aVar') as THREE.BufferAttribute).count).toBeLessThan((whole.geometry.getAttribute('aVar') as THREE.BufferAttribute).count);
    layers.dispose();
  });

  it('window bays carry the soot-lick column (aLick per vertex: 2 + bay x over the half bay; 0, the unset default, means none), other modules none', () => {
    const t = new THREE.Texture();
    const maps = { albedo: t, normal: t, mask: t };
    const modules = new Map([['bay_upper', new THREE.BoxGeometry(2.9, 3, 0.2)], ['bay_ground_d', new THREE.BoxGeometry(2.9, 3, 0.2)], ['roof_seg', new THREE.BoxGeometry()], ['band', new THREE.BoxGeometry()]]);
    const kit = { asset: {} as never, modules, maps };
    const cards = { asset: { size: [64, 64], cards: Object.fromEntries(CARD_NAMES.map((n) => [n, [0, 0, 1, 1]])) } as never, maps };
    const layers = buildLayers(new THREE.Group(), { kits: new Map([['town', kit]]), cards }, [kit], kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS), -0.8);
    for (const name of ['bay_upper', 'bay_ground_d']) {
      for (const l of [layers.modules.get(name)!, layers.fading.get(name)!]) {
        const a = l.geometry.getAttribute('aLick') as THREE.BufferAttribute;
        const pos = l.geometry.getAttribute('position') as THREE.BufferAttribute;
        expect(a.count).toBe(pos.count);
        for (let v = 0; v < pos.count; v++) expect(a.getX(v)).toBeCloseTo(2 + pos.getX(v) / 1.45, 5);
      }
    }
    for (const name of ['roof_seg', 'band']) expect(layers.modules.get(name)!.geometry.getAttribute('aLick')).toBeUndefined();
    layers.dispose();
  });

  it('a facade bake without the dormer cards still loads (they fall back to the plain roof cards)', () => {
    const t = new THREE.Texture();
    const maps = { albedo: t, normal: t, mask: t };
    const modules = new Map([['bay_ground', new THREE.BoxGeometry()]]);
    const kit = { asset: {} as never, modules, maps };
    const names = CARD_NAMES.filter((n) => n !== 'h_roof_d' && n !== 'm_lower_p');
    const cards = { asset: { size: [64, 64], cards: Object.fromEntries(names.map((n, i) => [n, [0, 0, 1, 1 + i]])) } as never, maps };
    const layers = buildLayers(new THREE.Group(), { kits: new Map([['town', kit]]), cards }, [kit], kitDims(TOWN_DIMS, FACTORY_DIMS, LANDMARK_DIMS), -0.8);
    const u = (layers.shells.get('town')!.l1.mesh.material as THREE.ShaderMaterial & { uniforms?: unknown });
    expect(u).toBeTruthy();
    layers.dispose();
  });
});
