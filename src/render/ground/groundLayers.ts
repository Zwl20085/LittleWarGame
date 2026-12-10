/**
 * The ground material layers, in the order `assets-src/ground/make_ground_textures.py` stacks
 * them in `public/assets/ground/ground_*.webp`. Each layer's albedo is divided by its mean (from
 * `ground_meta.json`) and multiplied by a tint, so the texture brings detail and the tint (or the
 * map's own vertex colour) keeps the large-scale palette: the overview reads as before.
 */

/** `?ground=off` restores the 4.x ground (vertex colours, painted fields, decal scorch) for A/B runs. */
export function groundFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('ground') !== 'off';
}

export type LayerName = 'grass' | 'stubble' | 'plough' | 'road' | 'forest' | 'gravel' | 'mud' | 'rock' | 'churn';

export interface GroundLayer {
  readonly name: LayerName;
  /** World size (m) of one texture tile; must match the bake. */
  readonly tile: number;
  /** Average colour (sRGB hex) the layer is tinted to; null: the terrain vertex colour. */
  readonly tint: string | null;
  /** Detail normal strength (1 = as baked). */
  readonly bump: number;
  readonly roughness: number;
  /** Detail contrast around the layer mean (1 = as baked; quiet layers lower). */
  readonly contrast: number;
  /**
   * Rows run along the texture's u axis (stubble, furrows): rows fade out before they are a few
   * pixels apart, and the large-scale breakup sample is not used (it would magnify the rows).
   */
  readonly directional: boolean;
}

export const GROUND_LAYERS: readonly GroundLayer[] = [
  { name: 'grass', tile: 6, tint: null, bump: 1, roughness: 0.95, contrast: 0.8, directional: false },
  { name: 'stubble', tile: 6, tint: '#b8a56c', bump: 1, roughness: 0.95, contrast: 0.7, directional: true },
  { name: 'plough', tile: 8, tint: '#7d644a', bump: 1.2, roughness: 0.97, contrast: 0.75, directional: true },
  { name: 'road', tile: 6, tint: '#a8916c', bump: 1, roughness: 0.92, contrast: 0.8, directional: false },
  { name: 'forest', tile: 6, tint: '#7d6a4b', bump: 0.8, roughness: 0.97, contrast: 0.4, directional: false },
  { name: 'gravel', tile: 4, tint: '#a39a82', bump: 1, roughness: 0.9, contrast: 0.8, directional: false },
  { name: 'mud', tile: 6, tint: '#6e5d44', bump: 1, roughness: 0.75, contrast: 0.7, directional: false },
  { name: 'rock', tile: 10, tint: null, bump: 1, roughness: 0.9, contrast: 0.9, directional: false },
  { name: 'churn', tile: 6, tint: '#6a5540', bump: 1.1, roughness: 0.96, contrast: 0.55, directional: false },
];

export const GROUND_LAYER_COUNT = GROUND_LAYERS.length;

export function layerIndex(name: LayerName): number {
  return GROUND_LAYERS.findIndex((l) => l.name === name);
}

/**
 * Layer drawn for each of the six field colours (PAL.fields: wheat, young green, ploughed, pale
 * meadow, fallow, mustard); the field colour is its tint.
 */
const FIELD_LAYERS: readonly LayerName[] = ['stubble', 'grass', 'plough', 'grass', 'stubble', 'stubble'];

export function fieldLayer(colourIndex: number): number {
  return layerIndex(FIELD_LAYERS[colourIndex] ?? 'grass');
}

/** Shipped texture sets (under the app's base URL): photographic (Poly Haven CC0) and procedural. */
export const GROUND_SETS = { photo: 'assets/ground/photo/', proc: 'assets/ground/' } as const;
export type GroundTexSet = keyof typeof GROUND_SETS;
/** The procedural set's directory (kept for older callers). */
export const GROUND_ASSET_DIR = GROUND_SETS.proc;
export const GROUND_FILES = { albedo: 'ground_albedo.webp', normal: 'ground_normal.webp', meta: 'ground_meta.json' } as const;

/** `?groundtex=proc` forces the procedural layers (A/B against the photographic set). */
export function groundTexFromSearch(search: string): GroundTexSet {
  return new URLSearchParams(search).get('groundtex') === 'proc' ? 'proc' : 'photo';
}

/** Directories to try, in order: the photographic set falls back to the procedural one. */
export function textureSetOrder(prefer: GroundTexSet): string[] {
  return prefer === 'photo' ? [GROUND_SETS.photo, GROUND_SETS.proc] : [GROUND_SETS.proc];
}

/** What a set's ground_meta.json holds (`set: 'photo'` sets carry their own tile sizes and sources). */
export interface GroundMeta {
  readonly size: number;
  readonly set?: GroundTexSet;
  readonly layers: readonly { readonly name: string; readonly tile: number; readonly amp: number; readonly mean: readonly [number, number, number]; readonly source?: string }[];
}

/** Check a parsed ground_meta.json against the layer table; returns a reason or null. */
export function metaMismatch(meta: unknown): string | null {
  const m = meta as Partial<GroundMeta> | null;
  if (!m || typeof m.size !== 'number' || !Array.isArray(m.layers)) return 'not a ground meta file';
  if (m.layers.length !== GROUND_LAYER_COUNT) return `expected ${GROUND_LAYER_COUNT} layers, got ${m.layers.length}`;
  const photo = m.set === 'photo';
  for (let i = 0; i < GROUND_LAYER_COUNT; i++) {
    const a = m.layers[i];
    const b = GROUND_LAYERS[i];
    if (a?.name !== b.name) return `layer ${i} is ${String(a?.name)}, expected ${b.name}`;
    if (!(a.tile > 0) || (!photo && a.tile !== b.tile)) return `layer ${b.name} tile ${a.tile} m, expected ${photo ? '> 0' : `${b.tile}`} m`;
    if (!Array.isArray(a.mean) || a.mean.length !== 3 || a.mean.some((v: number) => !(v > 0))) return `layer ${b.name} has no mean colour`;
    if (photo && !(typeof a.source === 'string' && a.source.length > 0)) return `layer ${b.name} has no source`;
  }
  return null;
}
