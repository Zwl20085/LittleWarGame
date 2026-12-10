import * as THREE from 'three';
import { GLTFLoader } from 'three/examples/jsm/loaders/GLTFLoader.js';
import { parseAsset, parseIndex, UNIT_ASSET_DIR, type SoldierAsset, type TankAsset, type UnitAsset } from './manifest';

/**
 * Loads the authored unit assets (5.0 Phase 4): manifest, per-asset description, GLB meshes,
 * textures and vertex-animation textures. Each asset loads on its own: one that is missing or
 * malformed is reported through `onError` and left out (anything it had already loaded is
 * disposed), and its unit types keep the procedural 4.x models. The game never waits on a unit
 * asset. File access goes through LoaderDeps so the fallback paths are testable.
 */

export interface TankMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly orm: THREE.Texture;
}

export interface LoadedTank {
  readonly asset: TankAsset;
  readonly lods: THREE.BufferGeometry[];
  readonly wreckLods: THREE.BufferGeometry[];
  readonly maps: TankMaps;
  readonly wreckMaps: TankMaps;
  readonly track: THREE.Texture;
}

export interface VatLevel {
  readonly geometry: THREE.BufferGeometry;
  readonly pos: THREE.DataTexture;
  readonly nrm: THREE.DataTexture;
}

export interface LoadedSoldier {
  readonly asset: SoldierAsset;
  readonly lods: VatLevel[];
  readonly atlas: THREE.Texture;
  readonly dirt: THREE.Texture;
}

export type LoadedAsset = LoadedTank | LoadedSoldier;

export interface LoadProgress {
  /** Files finished (loaded or failed) and files known so far. */
  readonly done: number;
  readonly total: number;
}

export interface LoaderHooks {
  onProgress?: (p: LoadProgress) => void;
  onError?: (what: string, err: unknown) => void;
}

/** A fetch-like function. */
export type Fetcher = (url: string) => Promise<{ ok: boolean; status: number; json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }>;

/** File access (injectable for tests). */
export interface LoaderDeps {
  fetch: Fetcher;
  /** Mesh geometries of a GLB by node name, in the order asked for. */
  meshes(url: string, names: readonly string[]): Promise<THREE.BufferGeometry[]>;
  texture(url: string, srgb: boolean, repeat: boolean): Promise<THREE.Texture>;
}

class Progress {
  done = 0;
  total = 0;
  constructor(private readonly cb?: (p: LoadProgress) => void) {}
  add(n: number): void {
    this.total += n;
    this.cb?.({ done: this.done, total: this.total });
  }
  tick(): void {
    this.done++;
    this.cb?.({ done: this.done, total: this.total });
  }
}

async function track<T>(p: Progress, job: Promise<T>): Promise<T> {
  try {
    return await job;
  } finally {
    p.tick();
  }
}

async function fetchOk(fetcher: Fetcher, url: string): Promise<{ json(): Promise<unknown>; arrayBuffer(): Promise<ArrayBuffer> }> {
  const r = await fetcher(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r;
}

function loadTexture(url: string, srgb: boolean, repeat: boolean): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(url).then((t) => {
    t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    // glTF UV convention: v = 0 at the top of the image.
    t.flipY = false;
    t.anisotropy = 4;
    t.generateMipmaps = true;
    t.minFilter = THREE.LinearMipmapLinearFilter;
    t.magFilter = THREE.LinearFilter;
    if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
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

export const BROWSER_DEPS: LoaderDeps = { fetch: (u) => fetch(u), meshes: loadMeshes, texture: loadTexture };

type Disposable = { dispose(): void };

function disposeAll(v: unknown): void {
  if (Array.isArray(v)) v.forEach(disposeAll);
  else if (v && typeof (v as Disposable).dispose === 'function') (v as Disposable).dispose();
}

/**
 * Run an asset's file loads together; if any fails, dispose the ones that succeeded and rethrow
 * the first failure.
 */
async function allOrNothing<T extends readonly unknown[]>(p: Progress, jobs: { [K in keyof T]: Promise<T[K]> }): Promise<T> {
  p.add(jobs.length);
  const settled = await Promise.allSettled(jobs.map((j) => track(p, j as Promise<unknown>)));
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  if (failed) {
    for (const s of settled) if (s.status === 'fulfilled') disposeAll(s.value);
    throw failed.reason;
  }
  return settled.map((s) => (s as PromiseFulfilledResult<unknown>).value) as unknown as T;
}

function attrArray(g: THREE.BufferGeometry, name: string): Float32Array {
  const a = g.getAttribute(name);
  if (!a) throw new Error(`mesh lacks attribute ${name}`);
  const out = new Float32Array(a.count);
  for (let i = 0; i < a.count; i++) out[i] = a.getX(i);
  return out;
}

/**
 * GLB custom attributes (_part, _ax, _ay, _rad, _tint, optional _upg) → the shader's aPart,
 * aAxle, aTint, aUpg (upgrade part bits; zeros for an asset without upgrade parts).
 */
export function rigTankGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const part = attrArray(g, '_part');
  const ax = attrArray(g, '_ax');
  const ay = attrArray(g, '_ay');
  const rad = attrArray(g, '_rad');
  const tint = attrArray(g, '_tint');
  const upg = g.getAttribute('_upg') ? attrArray(g, '_upg') : new Float32Array(part.length);
  const axle = new Float32Array(part.length * 3);
  for (let i = 0; i < part.length; i++) {
    axle[i * 3] = ax[i];
    axle[i * 3 + 1] = ay[i];
    axle[i * 3 + 2] = rad[i];
  }
  for (const n of ['_part', '_ax', '_ay', '_rad', '_tint', '_upg']) g.deleteAttribute(n);
  g.setAttribute('aPart', new THREE.BufferAttribute(part, 1));
  g.setAttribute('aAxle', new THREE.BufferAttribute(axle, 3));
  g.setAttribute('aTint', new THREE.BufferAttribute(tint, 1));
  g.setAttribute('aUpg', new THREE.BufferAttribute(upg, 1));
  g.computeBoundingSphere();
  return g;
}

/** GLB custom attributes (_vid, _var) → aVid, aVariant (the faction mask is in the atlas). */
export function rigSoldierGeometry(g: THREE.BufferGeometry): THREE.BufferGeometry {
  const vid = attrArray(g, '_vid');
  const variant = attrArray(g, '_var');
  for (const n of ['_vid', '_var']) g.deleteAttribute(n);
  g.setAttribute('aVid', new THREE.BufferAttribute(vid, 1));
  g.setAttribute('aVariant', new THREE.BufferAttribute(variant, 1));
  g.computeBoundingSphere();
  return g;
}

/** RGB triples → RGBA quadruples (three r169 has no RGB integer upload; alpha unused). */
export function rgbToRgba(src: Uint16Array): Uint16Array {
  const n = src.length / 3;
  const out = new Uint16Array(n * 4);
  for (let i = 0; i < n; i++) {
    out[i * 4] = src[i * 3];
    out[i * 4 + 1] = src[i * 3 + 1];
    out[i * 4 + 2] = src[i * 3 + 2];
  }
  return out;
}

function vatTexture(data: Uint16Array | Uint8Array, w: number, h: number, pos: boolean): THREE.DataTexture {
  const t = pos
    ? new THREE.DataTexture(rgbToRgba(data as Uint16Array), w, h, THREE.RGBAIntegerFormat, THREE.UnsignedShortType)
    : new THREE.DataTexture(data, w, h, THREE.RGFormat, THREE.UnsignedByteType);
  if (pos) t.internalFormat = 'RGBA16UI';
  t.colorSpace = THREE.NoColorSpace;
  t.minFilter = t.magFilter = THREE.NearestFilter;
  t.generateMipmaps = false;
  t.flipY = false;
  t.unpackAlignment = 2;
  t.needsUpdate = true;
  return t;
}

/** Slice one level's position (RGB uint16) and normal (RG8 octahedral) blocks out of the VAT file. */
export function vatLevel(buf: ArrayBuffer, vertices: number, frames: number, posOffset: number, nrmOffset: number): { pos: Uint16Array; nrm: Uint8Array } {
  const n = vertices * frames;
  if (posOffset % 2 !== 0) throw new Error('VAT: position block not 2-byte aligned');
  if (posOffset + n * 6 > buf.byteLength || nrmOffset + n * 2 > buf.byteLength) throw new Error(`VAT: block outside the ${buf.byteLength}-byte file`);
  return { pos: new Uint16Array(buf, posOffset, n * 3), nrm: new Uint8Array(buf, nrmOffset, n * 2) };
}

async function loadTank(a: TankAsset, base: string, p: Progress, d: LoaderDeps): Promise<LoadedTank> {
  const tex = (f: string, srgb: boolean, repeat = false): Promise<THREE.Texture> => d.texture(base + f, srgb, repeat);
  const [lods, wreckLods, albedo, normal, orm, wAlbedo, wNormal, wOrm, trackTex] = await allOrNothing<[
    THREE.BufferGeometry[], THREE.BufferGeometry[], THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture, THREE.Texture,
  ]>(p, [
    d.meshes(base + a.glb, a.lods), d.meshes(base + a.wreck.glb, a.wreck.lods),
    tex(a.albedo, true), tex(a.normal, false), tex(a.orm, false),
    tex(a.wreck.albedo, true), tex(a.wreck.normal, false), tex(a.wreck.orm, false), tex(a.track, true, true),
  ]);
  try {
    return {
      asset: a, lods: lods.map(rigTankGeometry), wreckLods: wreckLods.map(rigTankGeometry),
      maps: { albedo, normal, orm }, wreckMaps: { albedo: wAlbedo, normal: wNormal, orm: wOrm }, track: trackTex,
    };
  } catch (err: unknown) {
    disposeAll([lods, wreckLods, albedo, normal, orm, wAlbedo, wNormal, wOrm, trackTex]);
    throw err;
  }
}

async function loadSoldier(a: SoldierAsset, base: string, p: Progress, d: LoaderDeps): Promise<LoadedSoldier> {
  const [meshes, atlas, dirt, buf] = await allOrNothing<[THREE.BufferGeometry[], THREE.Texture, THREE.Texture, ArrayBuffer]>(p, [
    d.meshes(base + a.glb, a.lods.map((l) => l.mesh)),
    d.texture(base + a.atlas, true, false),
    d.texture(base + a.dirt, false, false),
    fetchOk(d.fetch, base + a.vat).then((r) => r.arrayBuffer()),
  ]);
  try {
    const lods = a.lods.map((l, i) => {
      const v = vatLevel(buf, l.vertices, a.frames, l.posOffset, l.nrmOffset);
      return { geometry: rigSoldierGeometry(meshes[i]), pos: vatTexture(v.pos, l.vertices, a.frames, true), nrm: vatTexture(v.nrm, l.vertices, a.frames, false) };
    });
    return { asset: a, lods, atlas, dirt };
  } catch (err: unknown) {
    disposeAll([meshes, atlas, dirt]);
    throw err;
  }
}

/** Load every asset the manifest lists; resolves with those that loaded (never rejects). */
export async function loadUnitAssets(hooks: LoaderHooks = {}, base = UNIT_ASSET_DIR, deps: LoaderDeps = BROWSER_DEPS): Promise<LoadedAsset[]> {
  const p = new Progress(hooks.onProgress);
  p.add(1);
  let ids: readonly string[];
  try {
    ids = parseIndex(await track(p, fetchOk(deps.fetch, `${base}manifest.json`).then((r) => r.json()))).assets;
  } catch (err: unknown) {
    hooks.onError?.('manifest.json', err);
    return [];
  }
  const jobs = ids.map(async (id): Promise<LoadedAsset | null> => {
    try {
      p.add(1);
      const a: UnitAsset = parseAsset(await track(p, fetchOk(deps.fetch, `${base}${id}.json`).then((r) => r.json())));
      return a.kind === 'tank' ? await loadTank(a, base, p, deps) : await loadSoldier(a, base, p, deps);
    } catch (err: unknown) {
      hooks.onError?.(id, err);
      return null;
    }
  });
  return (await Promise.all(jobs)).filter((x): x is LoadedAsset => x !== null);
}
