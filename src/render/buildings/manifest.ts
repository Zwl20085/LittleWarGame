/**
 * Building asset manifest (5.0 Phase 5): what `public/assets/buildings/` ships. `manifest.json`
 * lists asset ids; each `<id>.json` (written by assets-src/buildings/make_buildings.py) is either
 * a module kit (GLB of modules plus their atlas maps and the dimensions the layout assembles them
 * with) or the facade cards of the far shells. Pure parse and validate: a malformed or missing
 * file leaves its building types on the 4.x procedural buildings. Validation follows the unit
 * manifest (src/render/units/manifest.ts): plain file names, integer and range checks.
 */

export const BUILDING_ASSET_DIR = 'assets/buildings/';
export const BUILDING_MANIFEST_VERSION = 1;

export interface KitModule {
  readonly triangles: number;
}

/** Module kit: one GLB with a mesh per module, one atlas (albedo, normal, mask) for all. */
export interface KitAsset {
  readonly kind: 'kit';
  readonly id: string;
  readonly glb: string;
  readonly albedo: string;
  readonly normal: string;
  /** Linear mask: R wall-render tint weight, G roughness, B paint tint weight. */
  readonly mask: string;
  readonly modules: Readonly<Record<string, KitModule>>;
  /** Nominal module dimensions (m) the layout scales from. */
  readonly dims: Readonly<Record<string, number>>;
}

/** Facade cards: front projections of modules, tiled over the far shells. */
export interface CardsAsset {
  readonly kind: 'cards';
  readonly id: string;
  readonly albedo: string;
  readonly normal: string;
  readonly mask: string;
  /** Atlas size in pixels [w, h]. */
  readonly size: readonly [number, number];
  /** Card rectangles [u0, v0, u1, v1] in Blender UV space (v up). */
  readonly cards: Readonly<Record<string, readonly [number, number, number, number]>>;
}

export type BuildingAsset = KitAsset | CardsAsset;

export interface BuildingIndex {
  readonly version: number;
  readonly assets: readonly string[];
}

export class BuildingManifestError extends Error {}

type Obj = Record<string, unknown>;

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new BuildingManifestError(`${what}: expected an object`);
  return v as Obj;
}

function file(o: Obj, k: string, what: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v.length === 0) throw new BuildingManifestError(`${what}.${k}: expected a non-empty string`);
  if (v.includes('..') || v.includes('/') || v.includes('\\') || /^[a-z]+:/i.test(v)) throw new BuildingManifestError(`${what}.${k}: must be a plain file name`);
  return v;
}

function int(o: Obj, k: string, what: string, min = 0): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new BuildingManifestError(`${what}.${k}: expected an integer >= ${min}`);
  return v;
}

function finite(v: unknown, what: string, min = -Infinity): number {
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new BuildingManifestError(`${what}: expected a number >= ${min}`);
  return v;
}

/** Asset and module ids become file names, mesh names and map keys: letters, digits, `_`, `-`. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ID.test(v)) throw new BuildingManifestError(`${what}: "${String(v)}" is not a plain id`);
  return v;
}

export function parseBuildingIndex(json: unknown): BuildingIndex {
  const o = obj(json, 'manifest');
  const version = finite(o.version, 'manifest.version', 0);
  if (version !== BUILDING_MANIFEST_VERSION) throw new BuildingManifestError(`manifest.version: ${version} is not supported (want ${BUILDING_MANIFEST_VERSION})`);
  const list = o.assets;
  if (!Array.isArray(list) || list.length === 0) throw new BuildingManifestError('manifest.assets: expected a non-empty list');
  return { version, assets: list.map((a, i) => id(a, `manifest.assets[${i}]`)) };
}

function parseKit(o: Obj, what: string): KitAsset {
  const modsRaw = obj(o.modules, `${what}.modules`);
  const modules: Record<string, KitModule> = {};
  for (const [k, v] of Object.entries(modsRaw)) {
    id(k, `${what}.modules key`);
    modules[k] = { triangles: int(obj(v, `${what}.modules.${k}`), 'triangles', `${what}.modules.${k}`, 1) };
  }
  if (Object.keys(modules).length === 0) throw new BuildingManifestError(`${what}.modules: empty`);
  const dimsRaw = obj(o.dims, `${what}.dims`);
  const dims: Record<string, number> = {};
  for (const [k, v] of Object.entries(dimsRaw)) dims[id(k, `${what}.dims key`)] = finite(v, `${what}.dims.${k}`);
  return {
    kind: 'kit', id: id(o.id, `${what}.id`), glb: file(o, 'glb', what), albedo: file(o, 'albedo', what), normal: file(o, 'normal', what),
    mask: file(o, 'mask', what), modules, dims,
  };
}

function parseCards(o: Obj, what: string): CardsAsset {
  const size = o.size;
  if (!Array.isArray(size) || size.length !== 2 || size.some((s) => typeof s !== 'number' || !Number.isInteger(s) || s < 1 || s > 8192)) {
    throw new BuildingManifestError(`${what}.size: expected [w, h] integers in 1..8192`);
  }
  const raw = obj(o.cards, `${what}.cards`);
  const cards: Record<string, [number, number, number, number]> = {};
  for (const [k, v] of Object.entries(raw)) {
    id(k, `${what}.cards key`);
    if (!Array.isArray(v) || v.length !== 4 || v.some((x) => typeof x !== 'number' || !(x >= 0 && x <= 1))) {
      throw new BuildingManifestError(`${what}.cards.${k}: expected [u0, v0, u1, v1] in 0..1`);
    }
    const r = v as number[];
    if (!(r[2] > r[0] && r[3] > r[1])) throw new BuildingManifestError(`${what}.cards.${k}: empty rectangle`);
    cards[k] = [r[0], r[1], r[2], r[3]];
  }
  if (Object.keys(cards).length === 0) throw new BuildingManifestError(`${what}.cards: empty`);
  return {
    kind: 'cards', id: id(o.id, `${what}.id`), albedo: file(o, 'albedo', what), normal: file(o, 'normal', what), mask: file(o, 'mask', what),
    size: [size[0] as number, size[1] as number], cards,
  };
}

/** Validate one asset description (throws BuildingManifestError naming the offending field). */
export function parseBuildingAsset(json: unknown): BuildingAsset {
  const o = obj(json, 'asset');
  const what = typeof o.id === 'string' ? o.id : 'asset';
  if (o.kind === 'kit') return parseKit(o, what);
  if (o.kind === 'cards') return parseCards(o, what);
  throw new BuildingManifestError(`${what}.kind: unknown kind ${String(o.kind)}`);
}

/** `?buildings=old` keeps the 4.x procedural buildings (comparison flag until Phase 5 closes). */
export function buildingArtEnabled(search: string): boolean {
  return new URLSearchParams(search).get('buildings') !== 'old';
}

/** `?bruins=<0..1>` (perf and look checks only): that share of buildings starts ruined. */
export function forcedRuinShare(search: string): number {
  const v = Number(new URLSearchParams(search).get('bruins') ?? 0);
  return Number.isFinite(v) ? Math.max(0, Math.min(1, v)) : 0;
}

/** `?ruinprops=topple` (look checks only): props beside a collapse topple instead of vanishing. */
export function ruinPropsTopple(search: string): boolean {
  return new URLSearchParams(search).get('ruinprops') === 'topple';
}

/** Level change style (`?bfade=band`: the earlier scale-band blend, for A/B); default the time fade. */
export function levelFadeMode(search: string): 'time' | 'band' {
  return new URLSearchParams(search).get('bfade') === 'band' ? 'band' : 'time';
}
