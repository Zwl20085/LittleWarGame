/**
 * Which file a shipped texture loads from (5.1 compressed textures): the GPU-compressed KTX2 copy
 * (Basis Universal, transcoded to BC7 or ASTC 4x4: 1 byte per texel instead of 4) or the original
 * .webp/.png. Pure logic, no DOM, so the choice is unit-tested.
 *
 * The KTX2 copy is used only when the GPU can take a high-quality 1-byte-per-texel format (BC7 or
 * ASTC). With only BC1/BC3, ETC or PVRTC the transcoded result would look worse than today's
 * images, and with none the transcoder would decode to uncompressed RGBA (no saving), so those
 * GPUs keep the original images. `?tex=img` forces the images (A/B stills, fault finding);
 * `?tex=ktx2` forces the KTX2 path even without BC7/ASTC (tests the transcoder's RGBA fallback).
 */

export type TextureSource = 'ktx2' | 'image';
export type TextureOverride = 'img' | 'ktx2' | null;

/** Compressed formats the renderer can sample (WebGL extensions). */
export interface CompressedSupport {
  readonly bptc: boolean;
  readonly astc: boolean;
  readonly s3tc: boolean;
  readonly etc2: boolean;
}

/** One entry of public/assets/ktx2.json (written by assets-src/textures/make_ktx2.py). */
export interface Ktx2Entry {
  readonly ktx2: string;
  readonly kind: 'albedo' | 'normal' | 'mask';
  readonly layers: number;
}

export function textureOverrideFromSearch(search: string): TextureOverride {
  const v = new URLSearchParams(search).get('tex');
  return v === 'img' || v === 'ktx2' ? v : null;
}

/** Read the support flags from a renderer's extension test (names as WebGL exposes them). */
export function supportFromExtensions(has: (name: string) => boolean): CompressedSupport {
  return {
    bptc: has('EXT_texture_compression_bptc'),
    astc: has('WEBGL_compressed_texture_astc'),
    s3tc: has('WEBGL_compressed_texture_s3tc'),
    etc2: has('WEBGL_compressed_texture_etc'),
  };
}

/**
 * `support` is null until a renderer has been registered (then everything loads as images);
 * `entry` is null when the texture has no compressed copy; `transcoder` is false where the Basis
 * transcoder did not pass its start-up probe (worker blocked, or KTX2Loader internals changed).
 */
export function chooseTextureSource(support: CompressedSupport | null, entry: Ktx2Entry | null, override: TextureOverride, transcoder: boolean): TextureSource {
  if (!entry || !support || !transcoder || override === 'img') return 'image';
  if (override === 'ktx2') return 'ktx2';
  return support.bptc || support.astc ? 'ktx2' : 'image';
}

/** Manifest key of an asset URL: the path below `assets/` ('assets/units/a.webp' -> 'units/a.webp'). */
export function ktx2Key(url: string): string | null {
  const m = /(?:^|\/)assets\/(.+)$/.exec(url.split(/[?#]/)[0]);
  return m ? m[1] : null;
}

/** URL of the compressed copy, in the same directory tree as `url`. */
export function ktx2Url(url: string, entry: Ktx2Entry): string {
  const key = ktx2Key(url);
  return key ? url.slice(0, url.length - key.length) + entry.ktx2 : url;
}

/** Parse ktx2.json; anything malformed is dropped (that texture keeps its image). */
export function parseKtx2Manifest(raw: unknown): ReadonlyMap<string, Ktx2Entry> {
  const out = new Map<string, Ktx2Entry>();
  const files = (raw as { files?: unknown } | null)?.files;
  if (!files || typeof files !== 'object') return out;
  for (const [key, v] of Object.entries(files as Record<string, unknown>)) {
    const e = v as Partial<Ktx2Entry> | null;
    if (!e || typeof e.ktx2 !== 'string' || !e.ktx2.endsWith('.ktx2')) continue;
    if (e.kind !== 'albedo' && e.kind !== 'normal' && e.kind !== 'mask') continue;
    const layers = typeof e.layers === 'number' && e.layers >= 1 ? e.layers : 1;
    out.set(key, { ktx2: e.ktx2, kind: e.kind, layers });
  }
  return out;
}

/** Mip levels to drop from the top of a full chain so the base is `scale` of full size (0.5 -> 1). */
export function mipsToDrop(scale: number, levels: number): number {
  if (!(scale > 0) || scale >= 1) return 0;
  return Math.min(Math.max(0, levels - 1), Math.round(Math.log2(1 / scale)));
}
