import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { VEG_ASSET_DIR, parseVegAsset, parseVegIndex, type VegAsset, type VegSpecies } from './manifest';

/**
 * Loads the authored vegetation (5.0 vegetation, stage 1): manifest, per-asset description, the
 * species GLB and the shared atlas. Each asset loads on its own: one that is missing or malformed
 * is reported through `onError` and left out (whatever it had loaded is disposed), and its species
 * keep the 4.x drawing. The game never waits on vegetation.
 *
 * Structure after src/render/buildings/assetLoader.ts (injectable deps, all-or-nothing per asset);
 * the small helpers are repeated rather than imported, as the buildings loader did with the units one.
 */

export interface VegMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
}

export interface LoadedSpecies {
  readonly id: string;
  /** Asset id the species came from. */
  readonly asset: string;
  readonly spec: VegSpecies;
  /** Geometry per level (index 0 = full), with `aVeg` = (flex, phase, part, ao). */
  readonly levels: readonly THREE.BufferGeometry[];
}

export interface LoadedVeg {
  readonly species: ReadonlyMap<string, LoadedSpecies>;
  /** The shared atlas, or null when no asset loaded. */
  readonly maps: VegMaps | null;
  /** Asset ids that failed (their species stay 4.x). */
  readonly failed: readonly string[];
}

export interface VegLoaderHooks {
  onError?: (what: string, err: unknown) => void;
}

export type VegFetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown> }>;

export interface VegLoaderDeps {
  fetch: VegFetcher;
  /** Mesh geometries of a GLB by node name, in the order asked for (rejects if one is missing). */
  meshes(url: string, names: readonly string[]): Promise<THREE.BufferGeometry[]>;
  texture(url: string, srgb: boolean): Promise<THREE.Texture>;
}

async function fetchJson(fetcher: VegFetcher, url: string): Promise<unknown> {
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

export const VEG_BROWSER_DEPS: VegLoaderDeps = { fetch: (u) => fetch(u), meshes: loadMeshes, texture: loadTexture };

const VEG_ATTRS = ['_flex', '_phase', '_part', '_ao'] as const;

/** Pack the four custom attributes into `aVeg` (vec4) and drop them; throws if one is missing. */
export function rigVegGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const n = g.getAttribute('position').count;
  const src = VEG_ATTRS.map((name) => {
    const a = g.getAttribute(name);
    if (!a || a.count !== n) throw new Error(`vegetation mesh without ${name}`);
    return a;
  });
  const out = new Float32Array(n * 4);
  for (let i = 0; i < n; i++) for (let c = 0; c < 4; c++) out[i * 4 + c] = src[c].getX(i);
  for (const name of VEG_ATTRS) g.deleteAttribute(name);
  g.setAttribute('aVeg', new THREE.BufferAttribute(out, 4));
  g.computeBoundingSphere();
  return g;
}

async function loadAsset(a: VegAsset, base: string, d: VegLoaderDeps): Promise<LoadedSpecies[]> {
  const ids = Object.keys(a.species);
  const names = ids.flatMap((s) => a.species[s].levels.map((l) => l.mesh));
  const geos = await d.meshes(base + a.glb, names);
  try {
    let k = 0;
    return ids.map((s) => {
      const spec = a.species[s];
      const levels = spec.levels.map(() => rigVegGeometry(geos[k++]));
      return { id: s, asset: a.id, spec, levels };
    });
  } catch (err: unknown) {
    for (const g of geos) g.dispose();
    throw err;
  }
}

/** Load every asset the manifest lists; resolves with those that loaded (never rejects). */
export async function loadVegAssets(hooks: VegLoaderHooks = {}, base = VEG_ASSET_DIR, deps: VegLoaderDeps = VEG_BROWSER_DEPS): Promise<LoadedVeg> {
  const report = (what: string, err: unknown): void => hooks.onError?.(what, err);
  let ids: readonly string[];
  try {
    ids = parseVegIndex(await fetchJson(deps.fetch, base + 'manifest.json')).assets;
  } catch (err: unknown) {
    report('manifest.json', err);
    return { species: new Map(), maps: null, failed: [] };
  }
  const results = await Promise.all(ids.map(async (id) => {
    try {
      const asset = parseVegAsset(await fetchJson(deps.fetch, `${base}${id}.json`));
      return { id, asset, species: await loadAsset(asset, base, deps) };
    } catch (err: unknown) {
      report(id, err);
      return { id, asset: null, species: [] as LoadedSpecies[] };
    }
  }));
  const ok = results.filter((r) => r.asset !== null);
  const failed = results.filter((r) => r.asset === null).map((r) => r.id);
  const species = new Map<string, LoadedSpecies>();
  if (ok.length === 0) return { species, maps: null, failed };
  // One atlas for every asset (the first asset's file names; make_vegetation.py writes them alike).
  const first = ok[0].asset!;
  const maps = await Promise.allSettled([deps.texture(base + first.albedo, true), deps.texture(base + first.normal, false)]);
  const bad = maps.find((m): m is PromiseRejectedResult => m.status === 'rejected');
  if (bad) {
    report('atlas', bad.reason);
    for (const m of maps) if (m.status === 'fulfilled') m.value.dispose();
    for (const r of ok) for (const s of r.species) for (const g of s.levels) g.dispose();
    return { species, maps: null, failed: ids.slice() };
  }
  const [albedo, normal] = maps.map((m) => (m as PromiseFulfilledResult<THREE.Texture>).value);
  for (const r of ok) for (const s of r.species) species.set(s.id, s);
  return { species, maps: { albedo, normal }, failed };
}
