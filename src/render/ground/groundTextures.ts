import * as THREE from 'three';
import { loadAssetArrayTexture } from '../textures/textureCodec';
import { GROUND_FILES, GROUND_LAYER_COUNT, GROUND_LAYERS, groundTexFromSearch, metaMismatch, textureSetOrder, type GroundMeta, type GroundTexSet } from './groundLayers';

/**
 * The ground layer stacks as 2D array textures (one layer per material). Until the shipped
 * images arrive the arrays are 1 x 1 per layer holding the layer's mean colour and a flat normal,
 * so the ground draws its tints at once and gains detail in place when the files load (the
 * uniforms keep the same objects; no shader recompiles).
 */

/** Mean linear albedo of each layer as baked (fallback until ground_meta.json loads). */
const BAKED_MEANS: readonly (readonly [number, number, number])[] = [
  [0.127, 0.121, 0.034], [0.247, 0.183, 0.081], [0.123, 0.074, 0.037], [0.211, 0.157, 0.09], [0.049, 0.035, 0.013],
  [0.152, 0.121, 0.08], [0.106, 0.075, 0.04], [0.202, 0.182, 0.148], [0.079, 0.048, 0.023],
];

/** A layer stack: decoded RGBA8 (placeholders, image path) or the compressed KTX2 copy. */
export type GroundArrayTexture = THREE.DataArrayTexture | THREE.CompressedArrayTexture;

export interface GroundTextureUniforms {
  readonly uGAlb: { value: GroundArrayTexture };
  readonly uGNor: { value: GroundArrayTexture };
  /** Linear tint of each layer (r < 0: use the terrain vertex colour). */
  readonly uLayerTint: { value: THREE.Vector3[] };
  /** 1 / mean linear albedo of each layer (the texture's own colour is divided out). */
  readonly uLayerInvMean: { value: THREE.Vector3[] };
  readonly uLayerScale: { value: number[] };
  readonly uLayerBump: { value: number[] };
  readonly uLayerRough: { value: number[] };
  readonly uLayerContrast: { value: number[] };
  /** 1 for row layers (stubble, furrows), 0 otherwise. */
  readonly uLayerDir: { value: number[] };
}

function arrayTexture(data: Uint8Array, size: number, srgb: boolean): THREE.DataArrayTexture {
  const t = new THREE.DataArrayTexture(data, size, size, GROUND_LAYER_COUNT);
  t.format = THREE.RGBAFormat;
  t.type = THREE.UnsignedByteType;
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = size > 1 ? THREE.LinearMipmapLinearFilter : THREE.LinearFilter;
  t.generateMipmaps = size > 1;
  // 4x: the layers are faded to their means before steep angles would need more (1440p cost).
  t.anisotropy = size > 1 ? 4 : 1;
  t.needsUpdate = true;
  return t;
}

const toSrgbByte = (lin: number): number => Math.round(255 * (lin <= 0.0031308 ? lin * 12.92 : 1.055 * lin ** (1 / 2.4) - 0.055));

function placeholders(): { alb: THREE.DataArrayTexture; nor: THREE.DataArrayTexture } {
  const a = new Uint8Array(GROUND_LAYER_COUNT * 4);
  const n = new Uint8Array(GROUND_LAYER_COUNT * 4);
  BAKED_MEANS.forEach((m, i) => {
    a.set([toSrgbByte(m[0]), toSrgbByte(m[1]), toSrgbByte(m[2]), 255], i * 4);
    n.set([128, 128, 128, 255], i * 4);
  });
  return { alb: arrayTexture(a, 1, true), nor: arrayTexture(n, 1, false) };
}

export function makeGroundTextureUniforms(): GroundTextureUniforms {
  const p = placeholders();
  const lin = (hex: string): THREE.Vector3 => {
    const c = new THREE.Color(hex);
    return new THREE.Vector3(c.r, c.g, c.b);
  };
  return {
    uGAlb: { value: p.alb },
    uGNor: { value: p.nor },
    uLayerTint: { value: GROUND_LAYERS.map((l) => (l.tint ? lin(l.tint) : new THREE.Vector3(-1, -1, -1))) },
    uLayerInvMean: { value: BAKED_MEANS.map((m) => new THREE.Vector3(1 / m[0], 1 / m[1], 1 / m[2])) },
    uLayerScale: { value: GROUND_LAYERS.map((l) => 1 / l.tile) },
    uLayerBump: { value: GROUND_LAYERS.map((l) => l.bump) },
    uLayerRough: { value: GROUND_LAYERS.map((l) => l.roughness) },
    uLayerContrast: { value: GROUND_LAYERS.map((l) => l.contrast) },
    uLayerDir: { value: GROUND_LAYERS.map((l) => (l.directional ? 1 : 0)) },
  };
}

/** Decode an image file into RGBA bytes, optionally scaled by `scale` (exact bytes, no colour conversion). */
async function decode(url: string, scale: number): Promise<{ data: Uint8Array; w: number; h: number }> {
  const res = await fetch(url);
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const bmp = await createImageBitmap(await res.blob(), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' });
  const w = Math.max(1, Math.round(bmp.width * scale));
  const h = Math.max(1, Math.round(bmp.height * scale));
  const canvas = new OffscreenCanvas(w, h);
  const ctx = canvas.getContext('2d', { willReadFrequently: true, colorSpace: 'srgb' });
  if (!ctx) throw new Error('no 2d context');
  ctx.drawImage(bmp, 0, 0, w, h);
  bmp.close();
  const img = ctx.getImageData(0, 0, w, h);
  return { data: new Uint8Array(img.data.buffer), w, h };
}

/** Load one set's stacks from `dir` into `u` (in place); throws when anything is missing or off. */
async function loadSet(u: GroundTextureUniforms, dir: string, scale: number): Promise<void> {
  const metaRes = await fetch(`${dir}${GROUND_FILES.meta}`);
  if (!metaRes.ok) throw new Error(`HTTP ${metaRes.status}: ${dir}${GROUND_FILES.meta}`);
  const meta: unknown = await metaRes.json();
  const bad = metaMismatch(meta);
  if (bad) throw new Error(bad);
  const stacks = (await compressedStacks(dir, scale)) ?? (await decodedStacks(dir, scale));
  (meta as GroundMeta).layers.forEach((l, i) => {
    u.uLayerInvMean.value[i].set(1 / l.mean[0], 1 / l.mean[1], 1 / l.mean[2]);
    u.uLayerScale.value[i] = 1 / l.tile;
  });
  const oldA = u.uGAlb.value;
  const oldN = u.uGNor.value;
  u.uGAlb.value = stacks.alb;
  u.uGNor.value = stacks.nor;
  oldA.dispose();
  oldN.dispose();
}

type LayerStacks = { alb: GroundArrayTexture; nor: GroundArrayTexture };

/** The shipped images, decoded and uploaded as RGBA8 (three generates the mips). */
async function decodedStacks(dir: string, scale: number): Promise<LayerStacks> {
  const [alb, nor] = await Promise.all([decode(`${dir}${GROUND_FILES.albedo}`, scale), decode(`${dir}${GROUND_FILES.normal}`, scale)]);
  const size = alb.w;
  if (alb.h !== size * GROUND_LAYER_COUNT || nor.w !== size || nor.h !== alb.h) throw new Error(`stack is ${alb.w}x${alb.h}, expected ${size}x${size * GROUND_LAYER_COUNT}`);
  return { alb: arrayTexture(alb.data, size, true), nor: arrayTexture(nor.data, size, false) };
}

/** The KTX2 copies (5.1), when both are listed and the GPU takes BC7/ASTC; null otherwise. */
async function compressedStacks(dir: string, scale: number): Promise<LayerStacks | null> {
  const [alb, nor] = await Promise.all([
    loadAssetArrayTexture(`${dir}${GROUND_FILES.albedo}`, GROUND_LAYER_COUNT, scale, { srgb: true }),
    loadAssetArrayTexture(`${dir}${GROUND_FILES.normal}`, GROUND_LAYER_COUNT, scale, { srgb: false }),
  ]);
  if (alb && nor && alb.image.width === nor.image.width) return { alb, nor };
  alb?.dispose();
  nor?.dispose();
  return null;
}

/**
 * Load the layer stacks into `u` (in place): the photographic set first (unless `?groundtex=proc`),
 * the procedural set if that fails. `scale` < 1 loads smaller maps (lower tiers). Returns the
 * directory that loaded, or null (then every failure goes to `onError` and the placeholders stay).
 */
export async function loadGroundTextures(u: GroundTextureUniforms, scale: number, onError: (what: string, err: unknown) => void, prefer: GroundTexSet = groundTexFromSearch(typeof location === 'undefined' ? '' : location.search)): Promise<string | null> {
  const failures: [string, unknown][] = [];
  for (const dir of textureSetOrder(prefer)) {
    try {
      await loadSet(u, dir, scale);
      return dir;
    } catch (err) {
      failures.push([dir, err]);
    }
  }
  // Reported only when no set loaded (a missing photographic set with a working fallback is normal).
  for (const [dir, err] of failures) onError(`ground textures (${dir})`, err);
  return null;
}
