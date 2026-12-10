import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { loadVegAssets, rigVegGeometry, type VegLoaderDeps } from '../src/render/vegetation/assetLoader';
import { VEG_MANIFEST_VERSION } from '../src/render/vegetation/manifest';

const species = (mesh: string, levels = 2): Record<string, unknown> => ({
  family: 'broadleaf', evergreen: false, height: 10, radius: 4, crownY: 6, crownR: 4,
  levels: Array.from({ length: levels }, (_, k) => ({ mesh: `${mesh}_${k}`, triangles: 100 >> k })),
});
const asset = (id: string, sp: Record<string, unknown>, over: Record<string, unknown> = {}): Record<string, unknown> => ({
  id, kind: 'species', glb: `${id}.glb`, albedo: 'veg_albedo.webp', normal: 'veg_normal.webp', species: sp, ...over,
});

type Res = Awaited<ReturnType<VegLoaderDeps['fetch']>>;
const res = (status: number, body: unknown): Res => ({ ok: status < 400, status, json: async () => body });

function vegGeometry(withAttrs = true): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  if (withAttrs) {
    g.setAttribute('_flex', new THREE.Float32BufferAttribute([0, 0.5, 1], 1));
    g.setAttribute('_phase', new THREE.Float32BufferAttribute([0.1, 0.2, 0.3], 1));
    g.setAttribute('_part', new THREE.Float32BufferAttribute([0, 1, 2], 1));
    g.setAttribute('_ao', new THREE.Float32BufferAttribute([1, 0.5, 0.25], 1));
  }
  return g;
}

function fakes(files: Record<string, unknown>, opts: { failGlb?: string; missingMesh?: string; noAttrs?: boolean } = {}) {
  const geometries: THREE.BufferGeometry[] = [];
  const textures: THREE.Texture[] = [];
  const deps: VegLoaderDeps = {
    fetch: async (u) => (u in files ? res(200, files[u]) : res(404, null)),
    meshes: async (url, names) => {
      await new Promise((r) => setTimeout(r, 2));
      if (url === opts.failGlb) throw new Error(`${url}: 404`);
      if (opts.missingMesh && names.includes(opts.missingMesh)) throw new Error(`${url}: no mesh named ${opts.missingMesh}`);
      return names.map(() => {
        const g = vegGeometry(!opts.noAttrs);
        vi.spyOn(g, 'dispose');
        geometries.push(g);
        return g;
      });
    },
    texture: async () => {
      const t = new THREE.Texture();
      vi.spyOn(t, 'dispose');
      textures.push(t);
      return t;
    },
  };
  return { deps, geometries, textures };
}

const index = (ids: string[]) => ({ version: VEG_MANIFEST_VERSION, assets: ids });

describe('vegetation asset loader', () => {
  it('returns nothing and reports when the manifest is missing (the 4.x vegetation stays)', async () => {
    const errs: string[] = [];
    const out = await loadVegAssets({ onError: (w) => errs.push(w) }, 'x/', fakes({}).deps);
    expect(out.species.size).toBe(0);
    expect(out.maps).toBeNull();
    expect(errs).toEqual(['manifest.json']);
  });

  it('loads every species level and packs the vertex data into aVeg', async () => {
    const f = fakes({ 'x/manifest.json': index(['trees']), 'x/trees.json': asset('trees', { oak: species('oak'), fern: species('fern', 1) }) });
    const out = await loadVegAssets({}, 'x/', f.deps);
    expect([...out.species.keys()].sort()).toEqual(['fern', 'oak']);
    expect(out.species.get('oak')!.levels).toHaveLength(2);
    expect(out.species.get('fern')!.levels).toHaveLength(1);
    expect(out.species.get('oak')!.asset).toBe('trees');
    const g = out.species.get('oak')!.levels[0];
    expect(Array.from(g.getAttribute('aVeg').array)).toEqual(Array.from(new Float32Array([0, 0.1, 0, 1, 0.5, 0.2, 1, 0.5, 1, 0.3, 2, 0.25])));
    expect(g.getAttribute('_flex')).toBeUndefined();
    expect(out.maps).not.toBeNull();
    // One atlas shared by every asset.
    expect(f.textures).toHaveLength(2);
  });

  it('isolates a failing asset (its species keep the 4.x drawing) and disposes what it loaded', async () => {
    const errs: string[] = [];
    const files = {
      'x/manifest.json': index(['trees', 'shrubs']),
      'x/trees.json': asset('trees', { oak: species('oak'), birch: species('birch') }),
      'x/shrubs.json': asset('shrubs', { hedge_a: species('hedge_a') }),
    };
    const f = fakes(files, { missingMesh: 'birch_1' });
    const out = await loadVegAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(errs).toEqual(['trees']);
    expect([...out.species.keys()]).toEqual(['hedge_a']);
    expect(out.failed).toEqual(['trees']);
  });

  it('rejects a GLB without the vegetation attributes', async () => {
    const errs: string[] = [];
    const f = fakes({ 'x/manifest.json': index(['trees']), 'x/trees.json': asset('trees', { oak: species('oak') }) }, { noAttrs: true });
    const out = await loadVegAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(errs).toEqual(['trees']);
    expect(out.species.size).toBe(0);
    for (const g of f.geometries) expect(g.dispose).toHaveBeenCalled();
    // No asset left: the atlas is released too.
    for (const t of f.textures) expect(t.dispose).toHaveBeenCalled();
    expect(out.maps).toBeNull();
  });

  it('reports a malformed description without loading files', async () => {
    const errs: string[] = [];
    const f = fakes({ 'x/manifest.json': index(['trees']), 'x/trees.json': asset('trees', { oak: species('oak') }, { glb: '../evil.glb' }) });
    const out = await loadVegAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(errs).toEqual(['trees']);
    expect(f.geometries).toHaveLength(0);
    expect(out.species.size).toBe(0);
  });

  it('rigVegGeometry throws when an attribute is missing', () => {
    expect(() => rigVegGeometry(vegGeometry(false))).toThrow(/_flex/);
  });
});
