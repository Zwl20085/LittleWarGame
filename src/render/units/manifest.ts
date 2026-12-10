/**
 * Unit asset manifest (5.0 Phase 4): what `public/assets/units/` ships and how each asset is
 * rigged. `manifest.json` lists asset ids; each `<id>.json` (written by the Blender scripts in
 * `assets-src/units/`) describes one asset. Everything here is pure: parse and validate, so a
 * malformed or missing file degrades to the procedural 4.x model instead of breaking the game.
 */

export const UNIT_ASSET_DIR = 'assets/units/';
/** 2: quantized VAT (RGB16 positions in `bounds`, octahedral RG8 normals), tank normal / ORM maps, soldier atlas. */
export const MANIFEST_VERSION = 2;

/** Articulated tank: one mesh per level of detail, parts told apart by a vertex attribute. */
export interface TankAsset {
  readonly kind: 'tank';
  readonly id: string;
  /** Sim unit types drawn with this asset. */
  readonly units: readonly string[];
  readonly glb: string;
  readonly albedo: string;
  /** Tangent-space normal map (Blender convention: green flipped against glTF UVs). */
  readonly normal: string;
  /** Occlusion / roughness / metalness map (glTF ORM: R unused, G roughness, B metalness). */
  readonly orm: string;
  readonly track: string;
  /** Mesh names, most detailed first. */
  readonly lods: readonly string[];
  /** Instance pixels-per-metre thresholds between consecutive levels (descending). */
  readonly lodPpm: readonly number[];
  readonly rig: {
    readonly turretPivot: readonly [number, number];
    readonly gunPivot: readonly [number, number];
    /** Track link pitch (m): one texture repeat. */
    readonly link: number;
    /** +1 / -1: direction the belt texture runs (depends on the belt's winding). */
    readonly trackDir: number;
    /** Height (m) of the hull's pitch axis for the suspension bob. */
    readonly bobY: number;
    /** Gun recoil travel at recoil 1 (model m); tanks default to DEFAULT_RECOIL. */
    readonly recoil: number;
    /**
     * Crew guns: trail hinge [x, |z| (model m), spread (rad)] about which parts 6 / 7 (left / right
     * trail or tripod leg) swing open by the setup amount; null without trails.
     */
    readonly trail: readonly [number, number, number] | null;
    /** The meshes carry upgrade parts (`_upg` bits; the instance sends its mask). */
    readonly upgrades: boolean;
    /** Muzzle flash point of a crew gun [barrel origin x, y, elevation, length] (model m, rad). */
    readonly muzzle: readonly [number, number, number, number] | null;
  };
  readonly wreck: { readonly glb: string; readonly albedo: string; readonly normal: string; readonly orm: string; readonly lods: readonly string[] };
}

export interface ClipDef {
  /** First VAT row of the clip. */
  readonly start: number;
  readonly frames: number;
  readonly loop: boolean;
  /** Ground covered per loop (model metres), for locomotion clips; 0 = not a locomotion clip. */
  readonly stride: number;
  /** Sample rate of this clip's rows when it differs from the asset's (slow breathing loops). */
  readonly fps?: number;
}

export interface SoldierLod {
  readonly mesh: string;
  /** Columns of this level's VAT (= vertices). */
  readonly vertices: number;
  /** Byte offsets of this level's position (RGB uint16 in `bounds`) and normal (RG8 octahedral) blocks. */
  readonly posOffset: number;
  readonly nrmOffset: number;
}

/** Vertex-animated soldier: one rest mesh per level, positions and normals per frame in a VAT. */
export interface SoldierAsset {
  readonly kind: 'soldier';
  readonly id: string;
  readonly units: readonly string[];
  readonly glb: string;
  readonly vat: string;
  /** Texture atlas: sRGB albedo in RGB, faction mask in A. */
  readonly atlas: string;
  /** Dirt map (linear): R = where mud and grime gather (knees, elbows, boots, hems, skin). */
  readonly dirt: string;
  /** Box the quantized VAT positions span (model metres, glTF axes). */
  readonly bounds: { readonly min: readonly [number, number, number]; readonly max: readonly [number, number, number] };
  readonly fps: number;
  /** Rows of every VAT (all clips back to back). */
  readonly frames: number;
  readonly lods: readonly SoldierLod[];
  readonly lodPpm: readonly number[];
  readonly clips: Readonly<Record<string, ClipDef>>;
  /** Variant bit per squad role (per-vertex mask selects the kit). */
  readonly variants: Readonly<Record<string, number>>;
}

export type UnitAsset = TankAsset | SoldierAsset;

export interface ManifestIndex {
  readonly version: number;
  readonly assets: readonly string[];
}

export class ManifestError extends Error {}

type Obj = Record<string, unknown>;

function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new ManifestError(`${what}: expected an object`);
  return v as Obj;
}

function str(o: Obj, k: string, what: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v.length === 0) throw new ManifestError(`${what}.${k}: expected a non-empty string`);
  if (v.includes('..') || v.startsWith('/') || /^[a-z]+:/i.test(v)) throw new ManifestError(`${what}.${k}: must be a plain relative file name`);
  return v;
}

function num(o: Obj, k: string, what: string, min = -Infinity): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new ManifestError(`${what}.${k}: expected a number >= ${min}`);
  return v;
}

function int(o: Obj, k: string, what: string, min = 0): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isInteger(v) || v < min) throw new ManifestError(`${what}.${k}: expected an integer >= ${min}`);
  return v;
}

/** Recoil travel of a tank gun (model m) when its rig names none. */
export const DEFAULT_RECOIL = 0.45;
/** Trails never open past this (rad): a wider spread would fold them back on themselves. */
const MAX_TRAIL_SPREAD = 1.2;

function muzzleOf(rig: Obj, what: string): [number, number, number, number] | null {
  const v = rig.muzzle;
  if (v === undefined) return null;
  if (!Array.isArray(v) || v.length !== 4 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new ManifestError(`${what}.muzzle: expected [x, y, elevation, length]`);
  return [v[0], v[1], v[2], v[3]] as [number, number, number, number];
}

function flag(rig: Obj, k: string, what: string): boolean {
  const v = rig[k];
  if (v === undefined) return false;
  if (typeof v !== 'boolean') throw new ManifestError(`${what}.${k}: expected true or false`);
  return v;
}

function trailOf(rig: Obj, what: string): [number, number, number] | null {
  if (rig.trail === undefined) return null;
  const t = triple(rig, 'trail', what);
  if (!(t[2] >= 0 && t[2] <= MAX_TRAIL_SPREAD) || t[1] < 0) throw new ManifestError(`${what}.trail: expected [x, |z| >= 0, spread 0..${MAX_TRAIL_SPREAD}]`);
  return t;
}

/** Asset ids become file names and URLs: letters, digits, `_` and `-` only. */
const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/;

function triple(o: Obj, k: string, what: string): [number, number, number] {
  const v = o[k];
  if (!Array.isArray(v) || v.length !== 3 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new ManifestError(`${what}.${k}: expected [number, number, number]`);
  return [v[0] as number, v[1] as number, v[2] as number];
}

function strs(o: Obj, k: string, what: string): string[] {
  const v = o[k];
  if (!Array.isArray(v) || v.length === 0 || v.some((s) => typeof s !== 'string' || s.length === 0)) throw new ManifestError(`${what}.${k}: expected a non-empty string list`);
  return v as string[];
}

function pair(o: Obj, k: string, what: string): [number, number] {
  const v = o[k];
  if (!Array.isArray(v) || v.length !== 2 || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new ManifestError(`${what}.${k}: expected [number, number]`);
  return [v[0] as number, v[1] as number];
}

/** Thresholds must descend and number one fewer than the levels. */
function thresholds(o: Obj, levels: number, what: string): number[] {
  const v = o.lodPpm;
  if (!Array.isArray(v) || v.length !== levels - 1 || v.some((x) => typeof x !== 'number' || !(x > 0))) throw new ManifestError(`${what}.lodPpm: expected ${levels - 1} positive numbers`);
  for (let i = 1; i < v.length; i++) if (!((v[i] as number) < (v[i - 1] as number))) throw new ManifestError(`${what}.lodPpm: must descend`);
  return v as number[];
}

export function parseIndex(json: unknown): ManifestIndex {
  const o = obj(json, 'manifest');
  const version = num(o, 'version', 'manifest', 0);
  if (version !== MANIFEST_VERSION) throw new ManifestError(`manifest.version: ${version} is not supported (want ${MANIFEST_VERSION})`);
  const assets = strs(o, 'assets', 'manifest');
  for (const id of assets) if (!ASSET_ID.test(id)) throw new ManifestError(`manifest.assets: "${id}" is not a plain asset name`);
  return { version, assets };
}

function parseTank(o: Obj, what: string): TankAsset {
  const lods = strs(o, 'lods', what);
  const rig = obj(o.rig, `${what}.rig`);
  const wreck = obj(o.wreck, `${what}.wreck`);
  const trackDir = num(rig, 'trackDir', `${what}.rig`);
  if (trackDir !== 1 && trackDir !== -1) throw new ManifestError(`${what}.rig.trackDir: must be 1 or -1`);
  return {
    kind: 'tank', id: str(o, 'id', what), units: strs(o, 'units', what), glb: str(o, 'glb', what), albedo: str(o, 'albedo', what),
    normal: str(o, 'normal', what), orm: str(o, 'orm', what), track: str(o, 'track', what), lods, lodPpm: thresholds(o, lods.length, what),
    rig: {
      turretPivot: pair(rig, 'turretPivot', `${what}.rig`), gunPivot: pair(rig, 'gunPivot', `${what}.rig`),
      link: num(rig, 'link', `${what}.rig`, 1e-3), trackDir, bobY: num(rig, 'bobY', `${what}.rig`),
      recoil: rig.recoil === undefined ? DEFAULT_RECOIL : num(rig, 'recoil', `${what}.rig`, 0),
      trail: trailOf(rig, `${what}.rig`),
      upgrades: flag(rig, 'upgrades', `${what}.rig`),
      muzzle: muzzleOf(rig, `${what}.rig`),
    },
    wreck: {
      glb: str(wreck, 'glb', `${what}.wreck`), albedo: str(wreck, 'albedo', `${what}.wreck`), normal: str(wreck, 'normal', `${what}.wreck`),
      orm: str(wreck, 'orm', `${what}.wreck`), lods: strs(wreck, 'lods', `${what}.wreck`),
    },
  };
}

function parseClips(v: unknown, frames: number, what: string): Record<string, ClipDef> {
  const o = obj(v, `${what}.clips`);
  const out: Record<string, ClipDef> = {};
  for (const [name, c0] of Object.entries(o)) {
    const c = obj(c0, `${what}.clips.${name}`);
    const start = int(c, 'start', `${what}.clips.${name}`, 0);
    const n = int(c, 'frames', `${what}.clips.${name}`, 1);
    if (start + n > frames) throw new ManifestError(`${what}.clips.${name}: rows ${start}+${n} outside the ${frames}-row VAT`);
    if (typeof c.loop !== 'boolean') throw new ManifestError(`${what}.clips.${name}.loop: expected a boolean`);
    const fps = c.fps === undefined ? undefined : int(c, 'fps', `${what}.clips.${name}`, 1);
    out[name] = { start, frames: n, loop: c.loop, stride: typeof c.stride === 'number' ? c.stride : 0, ...(fps ? { fps } : {}) };
  }
  if (Object.keys(out).length === 0) throw new ManifestError(`${what}.clips: empty`);
  return out;
}

function parseSoldier(o: Obj, what: string): SoldierAsset {
  const frames = int(o, 'frames', what, 1);
  const lodsRaw = o.lods;
  if (!Array.isArray(lodsRaw) || lodsRaw.length === 0) throw new ManifestError(`${what}.lods: expected a non-empty list`);
  const lods = lodsRaw.map((l, i) => {
    const lo = obj(l, `${what}.lods[${i}]`);
    const w = `${what}.lods[${i}]`;
    return { mesh: str(lo, 'mesh', w), vertices: int(lo, 'vertices', w, 1), posOffset: int(lo, 'posOffset', w, 0), nrmOffset: int(lo, 'nrmOffset', w, 0) };
  });
  const variants = obj(o.variants, `${what}.variants`);
  const vmap: Record<string, number> = {};
  for (const k of Object.keys(variants)) vmap[k] = int(variants, k, `${what}.variants`, 1);
  const b = obj(o.bounds, `${what}.bounds`);
  const min = triple(b, 'min', `${what}.bounds`);
  const max = triple(b, 'max', `${what}.bounds`);
  if (max.some((x, i) => !(x > min[i]))) throw new ManifestError(`${what}.bounds: max must exceed min on every axis`);
  return {
    kind: 'soldier', id: str(o, 'id', what), units: strs(o, 'units', what), glb: str(o, 'glb', what), vat: str(o, 'vat', what),
    atlas: str(o, 'atlas', what), dirt: str(o, 'dirt', what), bounds: { min, max }, fps: int(o, 'fps', what, 1), frames, lods, lodPpm: thresholds(o, lods.length, what), clips: parseClips(o.clips, frames, what), variants: vmap,
  };
}

/** Validate one asset description (throws ManifestError with the offending field). */
export function parseAsset(json: unknown): UnitAsset {
  const o = obj(json, 'asset');
  const what = typeof o.id === 'string' ? o.id : 'asset';
  if (o.kind === 'tank') return parseTank(o, what);
  if (o.kind === 'soldier') return parseSoldier(o, what);
  throw new ManifestError(`${what}.kind: unknown kind ${String(o.kind)}`);
}

/**
 * Which asset draws each sim unit type: the first loaded asset that lists it. Types no asset
 * claims (or whose asset failed to load) map to nothing and keep the procedural model.
 */
export function assetsByUnit(assets: readonly UnitAsset[]): Map<string, UnitAsset> {
  const out = new Map<string, UnitAsset>();
  for (const a of assets) for (const u of a.units) if (!out.has(u)) out.set(u, a);
  return out;
}

/** `?units=old` keeps the 4.x procedural units (comparison flag until Phase 4 closes). */
export function unitArtEnabled(search: string): boolean {
  return new URLSearchParams(search).get('units') !== 'old';
}
