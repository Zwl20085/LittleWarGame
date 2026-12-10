import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { BUILDING_ASSET_DIR, parseBuildingAsset, parseBuildingIndex, type CardsAsset, type KitAsset } from './manifest';

/**
 * Loads the authored building assets (5.0 Phase 5): manifest, per-asset description, module GLBs
 * and atlas maps. Each asset loads on its own: one that is missing or malformed is reported
 * through `onError` and left out (whatever it had loaded is disposed), and the building types
 * that need it keep the 4.x procedural buildings. The game never waits on a building asset.
 *
 * The structure (injectable LoaderDeps, all-or-nothing per asset, disposal on failure) follows
 * src/render/units/assetLoader.ts; the shared helpers are copied rather than imported while that
 * file is being edited (stage-1 report: later merge).
 */

export interface AtlasMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly mask: THREE.Texture;
}

export interface LoadedKit {
  readonly asset: KitAsset;
  /** Module geometries by module name (the `_var` attribute renamed to `aSet`). */
  readonly modules: ReadonlyMap<string, THREE.BufferGeometry>;
  readonly maps: AtlasMaps;
}

export interface LoadedCards {
  readonly asset: CardsAsset;
  readonly maps: AtlasMaps;
}

export interface LoadedBuildings {
  readonly kits: ReadonlyMap<string, LoadedKit>;
  readonly cards: LoadedCards | null;
}

export interface BuildingLoaderHooks {
  onError?: (what: string, err: unknown) => void;
}

/** A fetch-like function. */
export type BuildingFetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

/** File access (injectable for tests). */
export interface BuildingLoaderDeps {
  fetch: BuildingFetcher;
  /** Mesh geometries of a GLB by node name, in the order asked for (rejects if one is missing). */
  meshes(url: string, names: readonly string[]): Promise<THREE.BufferGeometry[]>;
  texture(url: string, srgb: boolean): Promise<THREE.Texture>;
}

async function fetchJson(fetcher: BuildingFetcher, url: string): Promise<unknown> {
  const r = await fetcher(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

function loadTexture(url: string, srgb: boolean): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(url).then((t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    // glTF UV convention: v = 0 at the top of the image.
    t.flipY = false;
    t.anisotropy = 4;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    t.needsUpdate = true;
    return t;
  });
}

async function loadMeshes(url: string, names: readonly string[]): Promise<THREE.BufferGeometry[]> {
  const gltf = await new GLTFLoader().loadAsync(url);
  const found = new Map<string, THREE.BufferGeometry>();
  gltf.scene.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh) found.set(m.name, m.geometry);
  });
  const missing = names.find((n) => !found.has(n));
  if (missing) {
    for (const g of found.values()) g.dispose();
    throw new Error(`${url}: no mesh named ${missing}`);
  }
  return names.map((n) => found.get(n)!);
}

export const BUILDING_BROWSER_DEPS: BuildingLoaderDeps = { fetch: (u) => fetch(u), meshes: loadMeshes, texture: loadTexture };

type Disposable = { dispose(): void };

function disposeAll(v: unknown): void {
  if (Array.isArray(v)) v.forEach(disposeAll);
  else if (v && typeof (v as Disposable).dispose === 'function') (v as Disposable).dispose();
}

/** Run an asset's loads together; if any fails, dispose the ones that succeeded and rethrow. */
async function allOrNothing<T extends readonly unknown[]>(jobs: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  const settled = await Promise.allSettled(jobs as readonly Promise<unknown>[]);
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (failed) {
    for (const s of settled) if (s.status === 'fulfilled') disposeAll(s.value);
    throw failed.reason;
  }
  return settled.map((s) => (s as PromiseFulfilledResult<unknown>).value) as unknown as T;
}

/** GLB custom attribute `_var` (variant set 0 / 1 / 2) → `aSet`; a module without it gets 0. */
export function rigModuleGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const src = g.getAttribute('_var');
  const n = g.getAttribute('position').count;
  const out = new Float32Array(n);
  if (src) for (let i = 0; i < n; i++) out[i] = src.getX(i);
  if (src) g.deleteAttribute('_var');
  g.setAttribute('aSet', new THREE.BufferAttribute(out, 1));
  g.computeBoundingSphere();
  return g;
}

function maps(base: string, a: { albedo: string; normal: string; mask: string }, d: BuildingLoaderDeps): Promise<THREE.Texture>[] {
  return [d.texture(base + a.albedo, true), d.texture(base + a.normal, false), d.texture(base + a.mask, false)];
}

async function loadKit(a: KitAsset, base: string, d: BuildingLoaderDeps): Promise<LoadedKit> {
  const names = Object.keys(a.modules);
  const [geos, albedo, normal, mask] = await allOrNothing<[THREE.BufferGeometry[], THREE.Texture, THREE.Texture, THREE.Texture]>([
    d.meshes(base + a.glb, names), ...maps(base, a, d),
  ] as [Promise<THREE.BufferGeometry[]>, Promise<THREE.Texture>, Promise<THREE.Texture>, Promise<THREE.Texture>]);
  try {
    const modules = new Map<string, THREE.BufferGeometry>();
    names.forEach((n, i) => modules.set(n, rigModuleGeometry(geos[i])));
    return { asset: a, modules, maps: { albedo, normal, mask } };
  } catch (err: unknown) {
    disposeAll([geos, albedo, normal, mask]);
    throw err;
  }
}

async function loadCards(a: CardsAsset, base: string, d: BuildingLoaderDeps): Promise<LoadedCards> {
  const [albedo, normal, mask] = await allOrNothing<[THREE.Texture, THREE.Texture, THREE.Texture]>(
    maps(base, a, d) as [Promise<THREE.Texture>, Promise<THREE.Texture>, Promise<THREE.Texture>],
  );
  return { asset: a, maps: { albedo, normal, mask } };
}

/** Load every asset the manifest lists; resolves with those that loaded (never rejects). */
export async function loadBuildingAssets(hooks: BuildingLoaderHooks = {}, base = BUILDING_ASSET_DIR, deps: BuildingLoaderDeps = BUILDING_BROWSER_DEPS): Promise<LoadedBuildings> {
  let ids: readonly string[];
  try {
    ids = parseBuildingIndex(await fetchJson(deps.fetch, `${base}manifest.json`)).assets;
  } catch (err: unknown) {
    hooks.onError?.('manifest.json', err);
    return { kits: new Map(), cards: null };
  }
  const kits = new Map<string, LoadedKit>();
  let cards: LoadedCards | null = null;
  await Promise.all(ids.map(async (id) => {
    try {
      const a = parseBuildingAsset(await fetchJson(deps.fetch, `${base}${id}.json`));
      if (a.kind === 'kit') kits.set(a.id, await loadKit(a, base, deps));
      else if (!cards) cards = await loadCards(a, base, deps);
    } catch (err: unknown) {
      hooks.onError?.(id, err);
    }
  }));
  return { kits, cards };
}

/** Free everything a load produced (GPU buffers and textures). */
export function disposeBuildings(b: LoadedBuildings): void {
  for (const k of b.kits.values()) {
    for (const g of k.modules.values()) g.dispose();
    disposeAll([k.maps.albedo, k.maps.normal, k.maps.mask]);
  }
  if (b.cards) disposeAll([b.cards.maps.albedo, b.cards.maps.normal, b.cards.maps.mask]);
}
