import * as THREE from 'three';
import { groundPackedAt, groundSnowAt, type SnowField } from './groundSnow';

/**
 * The winter cover baked once into a map-space texture: each texel is `groundSnowAt` itself, so
 * what the ground shader draws (before the war and the per-pixel breakup) is exactly what the
 * accessor returns, and the shader reads one bilinear tap instead of re-deriving roads, fields,
 * hedge drifts and relief per pixel (5.0 winter ground; the per-pixel version cost +1 to +3 ms).
 */

/** Texel size (m): 2.5 m keeps the 7.5 m carriageway and the hedge drifts; ~2 M texels on a 3.6 km map. */
export const SNOW_MAP_TEXEL = 2.5;
/** Largest side (texels); bigger maps get coarser texels. */
export const SNOW_MAP_MAX = 2048;

export interface SnowMapUniforms {
  readonly uSnowMap: { value: THREE.Texture };
  /** 1 / (map width in metres), 1 / (map depth in metres), texel (m), 0. */
  readonly uSnowXf: { value: THREE.Vector4 };
  /** Tileable RG noise (snowNoiseTexture), set with the map. */
  readonly uSnowNoise: { value: THREE.Texture };
}

/** Uniforms with a 1 x 1 bare stand-in until the bake runs (summer never bakes). */
export function makeSnowMapUniforms(): SnowMapUniforms {
  const t = new THREE.DataTexture(new Uint8Array([0, 0, 128, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.unpackAlignment = 1;
  t.needsUpdate = true;
  return { uSnowMap: { value: t }, uSnowXf: { value: new THREE.Vector4(1, 1, 1e6, 0) }, uSnowNoise: { value: t } };
}

export interface SnowMapData {
  readonly data: Uint8Array;
  readonly w: number;
  readonly h: number;
  readonly texel: number;
}

/**
 * RGBA bytes at texel centres (pure; 255 = 1.0): R the cover (groundSnowAt), G the packed share
 * (groundPackedAt), B the wind-formed snow tone (snowTone), A 255 (spare). 4 bytes per texel:
 * 8.5 MB on a 3.6 km map at 2.5 m.
 */
export function snowMapData(field: SnowField, mapW: number, mapD: number): SnowMapData {
  const texel = Math.max(SNOW_MAP_TEXEL, Math.max(mapW, mapD) / SNOW_MAP_MAX);
  const w = Math.max(1, Math.ceil(mapW / texel));
  const h = Math.max(1, Math.ceil(mapD / texel));
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    const z = (j + 0.5) * texel;
    for (let i = 0; i < w; i++) {
      const x = (i + 0.5) * texel;
      const o = (j * w + i) * 4;
      data[o] = Math.round(groundSnowAt(field, x, z) * 255);
      data[o + 1] = Math.round(groundPackedAt(field, x, z) * 255);
      data[o + 2] = Math.round(snowTone(x, z) * 255);
      data[o + 3] = 255;
    }
  }
  return { data, w, h, texel };
}

/**
 * The GPU texture for `snowMapData` (linear, clamped, mipmapped: the overview minifies the far side
 * of the map, and an 8.5 MB texture without mips thrashes the texture cache there).
 */
export function snowMapTexture(m: SnowMapData): THREE.DataTexture {
  const t = new THREE.DataTexture(m.data, m.w, m.h, THREE.RGBAFormat, THREE.UnsignedByteType);
  // RG8 rows are 2 * w bytes: no 4-byte row alignment.
  t.unpackAlignment = 1;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.wrapS = t.wrapT = THREE.ClampToEdgeWrapping;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}

/** Transform for the shader: uv = world xz * (xf.x, xf.y). */
export function snowMapXf(m: SnowMapData): THREE.Vector4 {
  return new THREE.Vector4(1 / (m.w * m.texel), 1 / (m.h * m.texel), m.texel, 0);
}

/** Tileable noise for the snow pass (one texture tap instead of several value-noise evaluations). */
export const SNOW_NOISE = { size: 256, cells: 16 } as const;

/** Wind direction (toward x, z; groundSnow.ts SNOW.wind) and the drift cells along / across it (m). */
const TONE = { wind: [0.864, 0.503] as const, along: 55, across: 16 } as const;

/**
 * Wind-formed snow tone 0..1 at (x, z): long drifts across the wind (two octaves of value noise in
 * wind-aligned cells ~55 m along, ~16 m across), baked into the snow map's B channel.
 */
export function snowTone(x: number, z: number): number {
  const u = (x * TONE.wind[0] + z * TONE.wind[1]) / TONE.along;
  const v = (-x * TONE.wind[1] + z * TONE.wind[0]) / TONE.across;
  return valueNoise(u, v, 51) * 0.65 + valueNoise(u * 2.1 + 7.3, v * 2.1 + 3.1, 67) * 0.35;
}

function valueNoise(u: number, v: number, seed: number): number {
  const iu = Math.floor(u);
  const iv = Math.floor(v);
  const s = (t: number): number => t * t * (3 - 2 * t);
  const tu = s(u - iu);
  const tv = s(v - iv);
  const top = hash2(iu, iv, seed) + (hash2(iu + 1, iv, seed) - hash2(iu, iv, seed)) * tu;
  const bot = hash2(iu, iv + 1, seed) + (hash2(iu + 1, iv + 1, seed) - hash2(iu, iv + 1, seed)) * tu;
  return top + (bot - top) * tv;
}

function hash2(x: number, y: number, seed: number): number {
  let h = Math.imul(x * 374761393 + y * 668265263 + seed * 2246822519, 1274126177);
  h = Math.imul(h ^ (h >>> 13), 1103515245);
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296;
}

/** Periodic value noise (smooth-step interpolated) on a `cells` lattice over `size` texels. */
function periodicNoise(size: number, cells: number, seed: number, x: number, y: number): number {
  const fx = (x / size) * cells;
  const fy = (y / size) * cells;
  const ix = Math.floor(fx);
  const iy = Math.floor(fy);
  const s = (t: number): number => t * t * (3 - 2 * t);
  const tx = s(fx - ix);
  const ty = s(fy - iy);
  const at = (a: number, b: number): number => hash2(((a % cells) + cells) % cells, ((b % cells) + cells) % cells, seed);
  const top = at(ix, iy) + (at(ix + 1, iy) - at(ix, iy)) * tx;
  const bot = at(ix, iy + 1) + (at(ix + 1, iy + 1) - at(ix, iy + 1)) * tx;
  return top + (bot - top) * ty;
}

/** RG bytes: R one octave, G two octaves (both tile seamlessly). Deterministic. */
export function snowNoiseData(size: number = SNOW_NOISE.size, cells: number = SNOW_NOISE.cells): Uint8Array {
  const out = new Uint8Array(size * size * 2);
  for (let y = 0; y < size; y++) {
    for (let x = 0; x < size; x++) {
      const o = (y * size + x) * 2;
      out[o] = Math.round(periodicNoise(size, cells, 11, x, y) * 255);
      out[o + 1] = Math.round((periodicNoise(size, cells, 23, x, y) * 0.62 + periodicNoise(size, cells * 2, 37, x, y) * 0.38) * 255);
    }
  }
  return out;
}

export function snowNoiseTexture(): THREE.DataTexture {
  const t = new THREE.DataTexture(snowNoiseData(), SNOW_NOISE.size, SNOW_NOISE.size, THREE.RGFormat, THREE.UnsignedByteType);
  t.wrapS = t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.needsUpdate = true;
  return t;
}
