import { readFileSync } from 'node:fs';
import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { loadBuildingAssets, rigModuleGeometry, type BuildingLoaderDeps } from '../src/render/buildings/assetLoader';
import { BUILDING_MANIFEST_VERSION, BuildingManifestError, buildingArtEnabled, parseBuildingAsset, parseBuildingIndex } from '../src/render/buildings/manifest';
import { factoryDims, landmarkDims, townDims } from '../src/render/buildings/layout';
import { CARD_NAMES } from '../src/render/buildings/shellShader';

const kit = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'kit', id: 'town', glb: 'town.glb', albedo: 'town.webp', normal: 'town_n.webp', mask: 'town_m.webp',
  modules: { bay_upper: { triangles: 78 }, roof_seg: { triangles: 28 } }, dims: { bay: 2.9, storey: 3 }, ...over,
});
const cards = (over: Record<string, unknown> = {}): Record<string, unknown> => ({
  kind: 'cards', id: 'facade', albedo: 'facade.webp', normal: 'facade_n.webp', mask: 'facade_m.webp', size: [1024, 512],
  cards: { h_upper: [0, 0, 0.125, 0.25] }, ...over,
});
const read = (f: string): unknown => JSON.parse(readFileSync(`public/assets/buildings/${f}`, 'utf8'));

describe('building manifest', () => {
  it('parses the index and both asset kinds', () => {
    expect(parseBuildingIndex({ version: BUILDING_MANIFEST_VERSION, assets: ['facade', 'town'] }).assets).toEqual(['facade', 'town']);
    const k = parseBuildingAsset(kit());
    expect(k.kind).toBe('kit');
    const c = parseBuildingAsset(cards());
    expect(c.kind === 'cards' && c.cards.h_upper).toEqual([0, 0, 0.125, 0.25]);
  });

  it('rejects a wrong version, odd ids and an empty list', () => {
    expect(() => parseBuildingIndex({ version: 99, assets: ['town'] })).toThrow(BuildingManifestError);
    expect(() => parseBuildingIndex({ version: 1, assets: ['../town'] })).toThrow(/plain id/);
    expect(() => parseBuildingIndex({ version: 1, assets: [] })).toThrow(BuildingManifestError);
  });

  it('accepts only plain file names', () => {
    for (const bad of ['../x.glb', 'a/b.glb', '/x.glb', 'http://x/y.glb', 'a\\b.glb', '']) {
      expect(() => parseBuildingAsset(kit({ glb: bad }))).toThrow(BuildingManifestError);
    }
  });

  it('checks module triangles are integers and dims are numbers', () => {
    expect(() => parseBuildingAsset(kit({ modules: { a: { triangles: 1.5 } } }))).toThrow(/integer/);
    expect(() => parseBuildingAsset(kit({ modules: {} }))).toThrow(/empty/);
    expect(() => parseBuildingAsset(kit({ dims: { bay: 'wide' } }))).toThrow(/number/);
    expect(() => parseBuildingAsset(kit({ modules: { 'a b': { triangles: 3 } } }))).toThrow(/plain id/);
  });

  it('checks card rectangles and atlas size', () => {
    expect(() => parseBuildingAsset(cards({ cards: { a: [0, 0, 1.5, 1] } }))).toThrow(/0\.\.1/);
    expect(() => parseBuildingAsset(cards({ cards: { a: [0.5, 0, 0.5, 1] } }))).toThrow(/empty rectangle/);
    expect(() => parseBuildingAsset(cards({ size: [1024.5, 512] }))).toThrow(/integers/);
    expect(() => parseBuildingAsset({ kind: 'mesh', id: 'x' })).toThrow(/unknown kind/);
  });

  it('`?buildings=old` keeps the 4.x buildings', () => {
    expect(buildingArtEnabled('?buildings=old')).toBe(false);
    expect(buildingArtEnabled('?quick&buildings=new')).toBe(true);
    expect(buildingArtEnabled('')).toBe(true);
  });

  it('the shipped assets parse, carry every layout dimension and every card the shells use', () => {
    const idx = parseBuildingIndex(read('manifest.json'));
    const assets = idx.assets.map((a) => parseBuildingAsset(read(`${a}.json`)));
    const town = assets.find((a) => a.id === 'town');
    const factory = assets.find((a) => a.id === 'factory');
    const facade = assets.find((a) => a.kind === 'cards');
    expect(town?.kind === 'kit' && townDims(town.dims).bay).toBeGreaterThan(0);
    expect(factory?.kind === 'kit' && factoryDims(factory.dims).chimney).toBeGreaterThan(0);
    const landmark = assets.find((a) => a.id === 'landmark');
    expect(landmark?.kind === 'kit' && landmarkDims(landmark.dims).towerSide).toBeGreaterThan(0);
    expect(facade?.kind === 'cards' && CARD_NAMES.filter((n) => !facade.cards[n])).toEqual([]);
  });
});

type Res = Awaited<ReturnType<BuildingLoaderDeps['fetch']>>;
const res = (status: number, body: unknown): Res => ({ ok: status < 400, status, json: async () => body });

function fakes(files: Record<string, unknown>, failTexture: string | null = null) {
  const geometries: THREE.BufferGeometry[] = [];
  const textures: THREE.Texture[] = [];
  const deps: BuildingLoaderDeps = {
    fetch: async (u) => (u in files ? res(200, files[u]) : res(404, null)),
    meshes: async (_url, names) => names.map(() => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
      g.setAttribute('_var', new THREE.Float32BufferAttribute([0, 1, 2], 1));
      vi.spyOn(g, 'dispose');
      geometries.push(g);
      return g;
    }),
    texture: async (url) => {
      await new Promise((r) => setTimeout(r, 5));
      if (url === failTexture) throw new Error(`${url}: 404`);
      const t = new THREE.Texture();
      vi.spyOn(t, 'dispose');
      textures.push(t);
      return t;
    },
  };
  return { deps, geometries, textures };
}

const index = (ids: string[]) => ({ version: BUILDING_MANIFEST_VERSION, assets: ids });

describe('building asset loader', () => {
  it('returns nothing and reports when the manifest is missing', async () => {
    const errs: string[] = [];
    const out = await loadBuildingAssets({ onError: (w) => errs.push(w) }, 'x/', fakes({}).deps);
    expect(out.kits.size).toBe(0);
    expect(out.cards).toBeNull();
    expect(errs).toEqual(['manifest.json']);
  });

  it('loads kits and cards, renaming the variant attribute', async () => {
    const f = fakes({ 'x/manifest.json': index(['facade', 'town']), 'x/town.json': kit(), 'x/facade.json': cards() });
    const out = await loadBuildingAssets({}, 'x/', f.deps);
    const town = out.kits.get('town')!;
    expect([...town.modules.keys()]).toEqual(['bay_upper', 'roof_seg']);
    const g = town.modules.get('bay_upper')!;
    expect(g.getAttribute('aSet').array).toEqual(new Float32Array([0, 1, 2]));
    expect(g.getAttribute('_var')).toBeUndefined();
    expect(out.cards?.asset.id).toBe('facade');
  });

  it('isolates a failing asset and disposes what it had loaded', async () => {
    const errs: string[] = [];
    const f = fakes({ 'x/manifest.json': index(['facade', 'town']), 'x/town.json': kit(), 'x/facade.json': cards() }, 'x/town_n.webp');
    const out = await loadBuildingAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(errs).toEqual(['town']);
    expect(out.kits.size).toBe(0);
    expect(out.cards).not.toBeNull();
    for (const g of f.geometries) expect(g.dispose).toHaveBeenCalled();
    const kept = new Set([out.cards!.maps.albedo, out.cards!.maps.normal, out.cards!.maps.mask]);
    for (const t of f.textures) expect(t.dispose).toHaveBeenCalledTimes(kept.has(t) ? 0 : 1);
  });

  it('reports a malformed description without loading files', async () => {
    const errs: string[] = [];
    const f = fakes({ 'x/manifest.json': index(['town']), 'x/town.json': kit({ glb: '../evil.glb' }) });
    const out = await loadBuildingAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(errs).toEqual(['town']);
    expect(out.kits.size).toBe(0);
    expect(f.geometries).toHaveLength(0);
  });

  it('gives a module without a variant attribute set 0 everywhere', () => {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0], 3));
    expect(rigModuleGeometry(g).getAttribute('aSet').array).toEqual(new Float32Array([0, 0]));
  });
});
