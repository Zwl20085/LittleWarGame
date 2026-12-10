import * as THREE from 'three';
import { describe, expect, it, vi } from 'vitest';
import { loadUnitAssets, vatLevel, type LoaderDeps } from '../src/render/units/assetLoader';
import { MANIFEST_VERSION } from '../src/render/units/manifest';
import { soldierJson, tankJson } from './fixtures/unitAssets';

type Res = Awaited<ReturnType<LoaderDeps['fetch']>>;
const res = (status: number, body: unknown, buf = new ArrayBuffer(0)): Res => ({ ok: status < 400, status, json: async () => body, arrayBuffer: async () => buf });

function tankGeometry(): THREE.BufferGeometry {
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
  for (const n of ['_part', '_ax', '_ay', '_rad', '_tint']) g.setAttribute(n, new THREE.Float32BufferAttribute([0, 0, 0], 1));
  return g;
}

/** Fake loaders that record what they created, so disposal can be checked. */
function fakes(files: Record<string, unknown>, failTexture: string | null = null, vat: ArrayBuffer | null = null) {
  const geometries: THREE.BufferGeometry[] = [];
  const textures: THREE.Texture[] = [];
  const deps: LoaderDeps = {
    fetch: async (u) => (u in files ? res(200, files[u]) : u.endsWith('.bin') && vat ? res(200, null, vat) : res(404, null)),
    meshes: async (_url, names) => names.map(() => {
      const g = tankGeometry();
      vi.spyOn(g, 'dispose');
      geometries.push(g);
      return g;
    }),
    texture: async (url) => {
      // Let the other loads finish first, so the failure really leaves loaded resources behind.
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

const index = (ids: string[]) => ({ version: MANIFEST_VERSION, assets: ids });

describe('unit asset loader', () => {
  it('returns nothing and reports when the manifest is missing', async () => {
    const errs: string[] = [];
    const out = await loadUnitAssets({ onError: (w) => errs.push(w) }, 'x/', fakes({}).deps);
    expect(out).toEqual([]);
    expect(errs).toEqual(['manifest.json']);
  });

  it('loads a tank and rigs its geometry', async () => {
    const f = fakes({ 'x/manifest.json': index(['medium_tank']), 'x/medium_tank.json': tankJson });
    const out = await loadUnitAssets({}, 'x/', f.deps);
    expect(out).toHaveLength(1);
    const g = (out[0] as { lods: THREE.BufferGeometry[] }).lods[0];
    expect(g.getAttribute('aPart')).toBeDefined();
    expect(g.getAttribute('aAxle').itemSize).toBe(3);
    expect(g.getAttribute('_part')).toBeUndefined();
  });

  it('skips a malformed asset and keeps progress consistent', async () => {
    const f = fakes({ 'x/manifest.json': index(['bad', 'medium_tank']), 'x/bad.json': { kind: 'tank', id: 'bad' }, 'x/medium_tank.json': tankJson });
    const errs: string[] = [];
    let last = { done: 0, total: 0 };
    const out = await loadUnitAssets({ onError: (w) => errs.push(w), onProgress: (p) => { last = p; } }, 'x/', f.deps);
    expect(out).toHaveLength(1);
    expect(errs).toEqual(['bad']);
    expect(last.done).toBe(last.total);
  });

  it('disposes what an asset had already loaded when one of its files fails', async () => {
    const f = fakes({ 'x/manifest.json': index(['medium_tank']), 'x/medium_tank.json': tankJson }, 'x/medium_tank_n.webp');
    const errs: string[] = [];
    const out = await loadUnitAssets({ onError: (w) => errs.push(w) }, 'x/', f.deps);
    expect(out).toEqual([]);
    expect(errs).toEqual(['medium_tank']);
    expect(f.geometries.length).toBeGreaterThan(0);
    expect(f.textures.length).toBeGreaterThan(0);
    for (const g of f.geometries) expect(g.dispose).toHaveBeenCalled();
    for (const t of f.textures) expect(t.dispose).toHaveBeenCalled();
  });

  it('disposes the soldier meshes and atlas when the VAT is missing', async () => {
    const f = fakes({ 'x/manifest.json': index(['rifleman']), 'x/rifleman.json': soldierJson });
    const out = await loadUnitAssets({}, 'x/', f.deps);
    expect(out).toEqual([]);
    expect(f.geometries.length).toBe(2);
    for (const g of f.geometries) expect(g.dispose).toHaveBeenCalled();
    for (const t of f.textures) expect(t.dispose).toHaveBeenCalled();
  });

  it('slices quantized VAT blocks (RGB16 positions, RG8 octahedral normals) and rejects bad blocks', () => {
    const v = 2;
    const f = 3;
    const posBytes = v * f * 3 * 2;
    const buf = new ArrayBuffer(posBytes + v * f * 2);
    const d = vatLevel(buf, v, f, 0, posBytes);
    expect(d.pos.length).toBe(18);
    expect(d.nrm.length).toBe(12);
    expect(() => vatLevel(buf, v, f, 0, posBytes + 1)).toThrow(/outside/);
    expect(() => vatLevel(buf, v, f, 1, posBytes)).toThrow(/aligned/);
  });
});

describe('VAT upload layout', () => {
  it('widens RGB16 positions to RGBA16 for the integer texture', async () => {
    const { rgbToRgba } = await import('../src/render/units/assetLoader');
    expect(Array.from(rgbToRgba(new Uint16Array([1, 2, 3, 65535, 5, 6])))).toEqual([1, 2, 3, 0, 65535, 5, 6, 0]);
  });
});

describe('tank upgrade attribute (stage 5)', () => {
  it('carries _upg to aUpg, and zeros when an older asset has none', async () => {
    const { rigTankGeometry } = await import('../src/render/units/assetLoader');
    const mk = (upg: boolean): THREE.BufferGeometry => {
      const g = new THREE.BufferGeometry();
      g.setAttribute('position', new THREE.Float32BufferAttribute([0, 0, 0, 1, 0, 0, 0, 1, 0], 3));
      for (const n of ['_part', '_ax', '_ay', '_rad', '_tint']) g.setAttribute(n, new THREE.Float32BufferAttribute([0, 0, 0], 1));
      if (upg) g.setAttribute('_upg', new THREE.Float32BufferAttribute([0, 8, 64], 1));
      return g;
    };
    expect(Array.from(rigTankGeometry(mk(true)).getAttribute('aUpg').array)).toEqual([0, 8, 64]);
    const old = rigTankGeometry(mk(false));
    expect(Array.from(old.getAttribute('aUpg').array)).toEqual([0, 0, 0]);
    expect(old.getAttribute('_upg')).toBeUndefined();
  });
});
