import { AssetError, file, names, num, nums, obj, parseIndexOf, thresholds } from '../assetCheck';

/**
 * Fortification and economy-structure assets (5.0 trains and fortifications): what
 * `public/assets/structures/` ships. `manifest.json` lists asset ids; each `<id>.json` (written
 * by assets-src/structures/make_*.py) is one GLB with, per structure kind, one mesh per level
 * (structure, dressing and construction site told apart by a vertex attribute) and its ruin, one
 * atlas for all of them, and the heights the construction stages clip at. Pure parse and
 * validate: a kind whose asset is missing or malformed keeps its 4.x drawing.
 */

export const FORT_ASSET_DIR = 'assets/structures/';
export const FORT_MANIFEST_VERSION = 1;

export interface FortKind {
  /** Mesh names, most detailed first (as many as lodPpm + 1). */
  readonly lods: readonly string[];
  /** Ruin mesh names, most detailed first (1..3). */
  readonly ruin: readonly string[];
  /** Model heights (m): footing slab top, wall top (the roof starts), top of everything. */
  readonly slab: number;
  readonly wall: number;
  readonly top: number;
  /** Authored footprint [along the facing, across] (m) when the game stretches the model to the record's (minefields). */
  readonly footprint: readonly [number, number] | null;
}

export interface FortAsset {
  readonly kind: 'structures';
  readonly id: string;
  readonly glb: string;
  readonly albedo: string;
  readonly normal: string;
  readonly orm: string;
  readonly lodPpm: readonly number[];
  readonly kinds: Readonly<Record<string, FortKind>>;
}

const KIND_NAME = /^[a-z][a-z0-9_]{0,31}$/;

export function parseFortIndex(json: unknown): string[] {
  return parseIndexOf(json, FORT_MANIFEST_VERSION, 'structures manifest');
}

export function parseFortAsset(json: unknown): FortAsset {
  const o = obj(json, 'structures');
  const what = typeof o.id === 'string' ? o.id : 'structures';
  if (o.kind !== 'structures') throw new AssetError(`${what}.kind: expected "structures"`);
  const levels = Array.isArray(o.lodPpm) ? o.lodPpm.length + 1 : 0;
  const lodPpm = thresholds(o, levels, what);
  const ko = obj(o.kinds, `${what}.kinds`);
  const kinds: Record<string, FortKind> = {};
  for (const [k, v] of Object.entries(ko)) {
    if (!KIND_NAME.test(k)) throw new AssetError(`${what}.kinds: "${k}" is not a structure kind name`);
    const w = `${what}.kinds.${k}`;
    const d = obj(v, w);
    const slab = num(d, 'slab', w, -1);
    const wall = num(d, 'wall', w, 0);
    const top = num(d, 'top', w, 0);
    if (!(slab < wall && wall <= top)) throw new AssetError(`${w}: expected slab < wall <= top`);
    let footprint: [number, number] | null = null;
    if (d.footprint !== undefined) {
      const f = nums(d, 'footprint', w, 2);
      if (!(f[0] > 0 && f[1] > 0)) throw new AssetError(`${w}.footprint: expected two positive sizes`);
      footprint = [f[0], f[1]];
    }
    kinds[k] = { lods: names(d, 'lods', w, levels, levels), ruin: names(d, 'ruin', w, 1, 3), slab, wall, top, footprint };
  }
  if (Object.keys(kinds).length === 0) throw new AssetError(`${what}.kinds: empty`);
  return { kind: 'structures', id: file(o, 'id', what), glb: file(o, 'glb', what), albedo: file(o, 'albedo', what), normal: file(o, 'normal', what), orm: file(o, 'orm', what), lodPpm, kinds };
}

/** Every mesh name of the asset, without repeats. */
export function fortMeshNames(a: FortAsset): string[] {
  const out = new Set<string>();
  for (const k of Object.values(a.kinds)) for (const n of [...k.lods, ...k.ruin]) out.add(n);
  return [...out];
}

/** `?forts=old` keeps the 4.x fortifications and economy structures. */
export function fortArtEnabled(search: string): boolean {
  return new URLSearchParams(search).get('forts') !== 'old';
}
