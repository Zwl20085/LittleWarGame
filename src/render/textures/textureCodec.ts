import * as THREE from 'three';
import type { KTX2Loader } from 'three/examples/jsm/loaders/KTX2Loader.js';
import { TRANSCODER_DIR, TRANSCODER_WASM_FILE, TRANSCODER_WORKER_FILE } from './basisWorkerSource';
import { probeKtx2Bytes } from './probeKtx2';
import { withStallTolerantTimeout } from './stallTolerantTimeout';
import {
  chooseTextureSource, ktx2Key, ktx2Url, mipsToDrop, parseKtx2Manifest, supportFromExtensions, textureOverrideFromSearch,
  type CompressedSupport, type Ktx2Entry, type TextureOverride,
} from './textureChoice';
import { WorkerFileKTX2Loader } from './workerKtx2Loader';

/**
 * Shipped-texture loading (5.1): one KTX2 loader for the whole game, registered with the renderer
 * once (`configureTextureCodec`), and `loadAssetTexture`, which loads the compressed copy listed
 * in assets/ktx2.json when the GPU takes BC7/ASTC and the original image otherwise. The transcoder
 * runs in workers started from `basis/basis_worker.js` (built by the Vite plugin in
 * vite.config.ts from three's own transcoder). Before any texture uses it, a tiny KTX2 is
 * transcoded as a probe; if that fails or times out (worker blocked by a security policy, a three
 * upgrade that changed KTX2Loader's internals, ...) every texture loads as its image. A copy that
 * fails later also falls back to the image, so a broken transcoder never costs a texture.
 */

export const KTX2_MANIFEST_URL = 'assets/ktx2.json';
/** A KTX2 load still pending after this long (unstalled time) falls back to the image (a stuck transcoder never blocks a texture). */
export const KTX2_TIMEOUT_MS = 30000;
/** The start-up probe must come back within this much unstalled time (worker start, wasm compile, one 8 x 8 transcode). */
export const PROBE_TIMEOUT_MS = 10000;
/** Anisotropic filtering of every shipped texture (as the loaders used before 5.1). */
export const ASSET_ANISOTROPY = 4;

export interface AssetTextureOptions {
  /** Albedo: sRGB colour space; data maps (normal, mask) are linear. */
  readonly srgb: boolean;
  readonly repeat?: boolean;
  /** Image path only: flip rows on upload (effect atlases; their KTX2 copies are stored flipped). */
  readonly flipY?: boolean;
}

interface CodecState {
  loader: KTX2Loader | null;
  support: CompressedSupport | null;
  override: TextureOverride;
  /** Resolves true once the probe transcoded; false: images only. */
  transcoder: Promise<boolean>;
  manifest: Promise<ReadonlyMap<string, Ktx2Entry>> | null;
}

const state: CodecState = { loader: null, support: null, override: null, transcoder: Promise.resolve(false), manifest: null };

/** This module outlives every match: it holds nothing that belongs to one (a callback of the first renderer kept that whole match in memory). */
const warn = (what: string, err: unknown): void => console.warn(`[textures] ${what}`, err);

/** Transcode the embedded 8 x 8 KTX2 end to end; true when a compressed, mipmapped texture comes back. */
async function probeTranscoder(loader: KTX2Loader): Promise<boolean> {
  const job = new Promise<THREE.Texture>((resolve, reject) => loader.parse(probeKtx2Bytes(), resolve, reject));
  try {
    const t = await withStallTolerantTimeout(job, PROBE_TIMEOUT_MS, 'KTX2 transcoder probe', (v) => v.dispose());
    const ok = (t as THREE.CompressedTexture).isCompressedTexture === true && (t.mipmaps?.length ?? 0) >= 2;
    t.dispose();
    if (!ok) warn('KTX2 transcoder probe', new Error('unexpected probe texture'));
    return ok;
  } catch (err: unknown) {
    warn('KTX2 transcoder probe (using the images)', err);
    return false;
  }
}

/** Register the renderer (once, after it is created): detects BC7/ASTC, probes the transcoder, fetches the manifest. */
export function configureTextureCodec(renderer: THREE.WebGLRenderer): void {
  if (state.loader) return;
  state.override = textureOverrideFromSearch(typeof location === 'undefined' ? '' : location.search);
  state.support = supportFromExtensions((n) => renderer.extensions.has(n));
  const loader = new WorkerFileKTX2Loader(TRANSCODER_DIR + TRANSCODER_WORKER_FILE, TRANSCODER_DIR + TRANSCODER_WASM_FILE).detectSupport(renderer);
  state.loader = loader;
  // Workers start only where a compressed copy could be chosen at all.
  const wanted = chooseTextureSource(state.support, { ktx2: 'probe.ktx2', kind: 'albedo', layers: 1 }, state.override, true) === 'ktx2';
  state.transcoder = wanted ? probeTranscoder(loader) : Promise.resolve(false);
  state.manifest = fetch(KTX2_MANIFEST_URL)
    .then((r) => (r.ok ? r.json() : null))
    .then(parseKtx2Manifest)
    .catch((err: unknown) => {
      warn(KTX2_MANIFEST_URL, err);
      return new Map<string, Ktx2Entry>();
    });
}

/** The compressed copy to load for `url`, or null for the original image. */
async function ktx2For(url: string): Promise<Ktx2Entry | null> {
  if (!state.manifest) return null;
  const key = ktx2Key(url);
  const entry = key ? (await state.manifest).get(key) ?? null : null;
  if (!entry) return null;
  return chooseTextureSource(state.support, entry, state.override, await state.transcoder) === 'ktx2' ? entry : null;
}

function finish(t: THREE.Texture, o: AssetTextureOptions): THREE.Texture {
  t.colorSpace = o.srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.anisotropy = ASSET_ANISOTROPY;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  if (o.repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.needsUpdate = true;
  return t;
}

function loadImage(url: string, o: AssetTextureOptions): Promise<THREE.Texture> {
  return new THREE.TextureLoader().loadAsync(url).then((t) => {
    t.flipY = o.flipY ?? false;
    t.generateMipmaps = true;
    return finish(t, o);
  });
}

async function loadKtx2(url: string, entry: Ktx2Entry): Promise<THREE.CompressedTexture> {
  const file = ktx2Url(url, entry);
  const t = await withStallTolerantTimeout(state.loader!.loadAsync(file) as Promise<THREE.Texture>, KTX2_TIMEOUT_MS, file, (v) => v.dispose());
  if (!(t as THREE.CompressedTexture).isCompressedTexture && !(t as THREE.DataTexture).isDataTexture) throw new Error(`${url}: unexpected KTX2 texture`);
  if ((t.mipmaps?.length ?? 0) < 2) throw new Error(`${url}: KTX2 copy has no mip chain`);
  return t as THREE.CompressedTexture;
}

/**
 * Load one shipped texture: the KTX2 copy when listed and supported, else the image (also when
 * the copy fails). Mip chain, colour space, filtering and anisotropy match the image path.
 */
export async function loadAssetTexture(url: string, o: AssetTextureOptions): Promise<THREE.Texture> {
  const entry = await ktx2For(url);
  if (entry && entry.layers === 1) {
    try {
      return finish(await loadKtx2(url, entry), o);
    } catch (err: unknown) {
      warn(`${url} (KTX2; using the image)`, err);
    }
  }
  return loadImage(url, o);
}

/**
 * Load the compressed copy of a layer stack (`layers` square layers stacked vertically in the
 * image at `url`) as an array texture, `scale` of full size (top mips dropped). Null when there is
 * no usable copy: the caller decodes the image instead.
 */
export async function loadAssetArrayTexture(url: string, layers: number, scale: number, o: AssetTextureOptions): Promise<THREE.CompressedArrayTexture | null> {
  const entry = await ktx2For(url);
  if (!entry || entry.layers !== layers) return null;
  try {
    const t = await loadKtx2(url, entry);
    const arr = t as THREE.CompressedArrayTexture;
    if (!arr.isCompressedArrayTexture || arr.image.depth !== layers) throw new Error(`${url}: KTX2 copy is not a ${layers}-layer array`);
    const mips = arr.mipmaps ?? [];
    const drop = mipsToDrop(scale, mips.length);
    if (drop > 0) {
      arr.mipmaps = mips.slice(drop);
      const top = mips[drop] as { width: number; height: number };
      arr.image = { width: top.width, height: top.height, depth: layers };
    }
    arr.wrapR = THREE.ClampToEdgeWrapping;
    return finish(arr, { ...o, repeat: true }) as THREE.CompressedArrayTexture;
  } catch (err: unknown) {
    warn(`${url} (KTX2; using the image)`, err);
    return null;
  }
}
