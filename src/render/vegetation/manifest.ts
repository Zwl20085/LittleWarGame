/**
 * Vegetation asset manifest (5.0 vegetation, stage 1): what `public/assets/vegetation/` ships.
 * `manifest.json` lists asset ids; each `<id>.json` (written by
 * assets-src/vegetation/make_vegetation.py) is a species set: one GLB with a mesh per species and
 * level, and the shared atlas (albedo with alpha cut-out; normal RG + leaf variation in B). Pure
 * parse and validate, after src/render/buildings/manifest.ts: a malformed or missing file leaves
 * its species on the 4.x vegetation.
 *
 * GLB vertex attributes per mesh: POSITION, NORMAL, TEXCOORD_0 and the custom `_flex`, `_phase`,
 * `_part`, `_ao` (meaning in assets-src/vegetation/vegmesh.py), packed by the loader into `aVeg`.
 */

import { SPECIES } from './placement';

export const VEG_ASSET_DIR = 'assets/vegetation/';
export const VEG_MANIFEST_VERSION = 1;

export type VegFamily = 'broadleaf' | 'conifer' | 'fruit' | 'bush' | 'fern' | 'debris' | 'rock';
const FAMILIES: readonly VegFamily[] = ['broadleaf', 'conifer', 'fruit', 'bush', 'fern', 'debris', 'rock'];

export interface VegMeshLevel {
  readonly mesh: string;
  readonly triangles: number;
}

export interface VegSpecies {
  readonly family: VegFamily;
  /** Keeps its foliage in winter. */
  readonly evergreen: boolean;
  /** Level 0 (full) and optionally level 1 (low). */
  readonly levels: readonly VegMeshLevel[];
  /** Nominal size at scale 1 (m): total height, crown radius, crown centre height and radius. */
  readonly height: number;
  readonly radius: number;
  readonly crownY: number;
  readonly crownR: number;
}

export interface VegAsset {
  readonly kind: 'species';
  readonly id: string;
  readonly glb: string;
  readonly albedo: string;
  readonly normal: string;
  /** Keyed by species id (placement.ts SPECIES). */
  readonly species: Readonly<Record<string, VegSpecies>>;
}

export interface VegIndex {
  readonly version: number;
  readonly assets: readonly string[];
}

export class VegManifestError extends Error {}

type Obj = Record<string, unknown>;

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new VegManifestError(`${what}: expected an object`);
  return v as Obj;
}

function file(o: Obj, k: string, what: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v.length === 0) throw new VegManifestError(`${what}.${k}: expected a non-empty string`);
  if (v.includes('..') || v.includes('/') || v.includes('\\') || /^[a-z]+:/i.test(v)) throw new VegManifestError(`${what}.${k}: must be a plain file name`);
  return v;
}

function positive(o: Obj, k: string, what: string): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v <= 0) throw new VegManifestError(`${what}.${k}: expected a number > 0`);
  return v;
}

/** Ids become file names, mesh names and map keys: letters, digits, `_`, `-`. */
const ID = /^[A-Za-z0-9_-]{1,64}$/;

function id(v: unknown, what: string): string {
  if (typeof v !== 'string' || !ID.test(v)) throw new VegManifestError(`${what}: "${String(v)}" is not a plain id`);
  return v;
}

export function parseVegIndex(json: unknown): VegIndex {
  const o = obj(json, 'manifest');
  const version = o.version;
  if (version !== VEG_MANIFEST_VERSION) throw new VegManifestError(`manifest.version: ${String(version)} is not supported (want ${VEG_MANIFEST_VERSION})`);
  const list = o.assets;
  if (!Array.isArray(list) || list.length === 0) throw new VegManifestError('manifest.assets: expected a non-empty list');
  return { version, assets: list.map((a, i) => id(a, `manifest.assets[${i}]`)) };
}

function parseLevel(v: unknown, what: string): VegMeshLevel {
  const o = obj(v, what);
  const t = o.triangles;
  if (typeof t !== 'number' || !Number.isInteger(t) || t < 1) throw new VegManifestError(`${what}.triangles: expected an integer >= 1`);
  return { mesh: id(o.mesh, `${what}.mesh`), triangles: t };
}

function parseSpecies(v: unknown, what: string): VegSpecies {
  const o = obj(v, what);
  const family = o.family;
  if (typeof family !== 'string' || !(FAMILIES as readonly string[]).includes(family)) throw new VegManifestError(`${what}.family: unknown family ${String(family)}`);
  if (typeof o.evergreen !== 'boolean') throw new VegManifestError(`${what}.evergreen: expected true or false`);
  const lv = o.levels;
  if (!Array.isArray(lv) || lv.length < 1 || lv.length > 2) throw new VegManifestError(`${what}.levels: expected 1 or 2 levels`);
  return {
    family: family as VegFamily,
    evergreen: o.evergreen,
    levels: lv.map((l, i) => parseLevel(l, `${what}.levels[${i}]`)),
    height: positive(o, 'height', what),
    radius: positive(o, 'radius', what),
    crownY: positive(o, 'crownY', what),
    crownR: positive(o, 'crownR', what),
  };
}

/** Validate one asset description (throws VegManifestError naming the offending field). */
export function parseVegAsset(json: unknown): VegAsset {
  const o = obj(json, 'asset');
  const what = typeof o.id === 'string' ? o.id : 'asset';
  if (o.kind !== 'species') throw new VegManifestError(`${what}.kind: unknown kind ${String(o.kind)}`);
  const raw = obj(o.species, `${what}.species`);
  const species: Record<string, VegSpecies> = {};
  for (const [k, v] of Object.entries(raw)) {
    if (!(SPECIES as readonly string[]).includes(k)) throw new VegManifestError(`${what}.species: unknown species ${k}`);
    species[k] = parseSpecies(v, `${what}.species.${k}`);
  }
  if (Object.keys(species).length === 0) throw new VegManifestError(`${what}.species: empty`);
  return { kind: 'species', id: id(o.id, `${what}.id`), glb: file(o, 'glb', what), albedo: file(o, 'albedo', what), normal: file(o, 'normal', what), species };
}

/** `?veg=old` keeps the 4.x vegetation (comparison flag for the vegetation A/B). */
export function vegArtEnabled(search: string): boolean {
  return new URLSearchParams(search).get('veg') !== 'old';
}

export type Season = 'summer' | 'autumn' | 'winter' | 'spring';
const SEASONS: readonly Season[] = ['summer', 'autumn', 'winter', 'spring'];

/** `?season=autumn|winter|spring` (vegetation only for now; summer is the default). */
export function vegSeasonFromSearch(search: string): Season {
  const s = new URLSearchParams(search).get('season');
  return (SEASONS as readonly (string | null)[]).includes(s) ? (s as Season) : 'summer';
}

export function seasonIndex(s: Season): number {
  return SEASONS.indexOf(s);
}
