/**
 * Validators for the asset descriptions of the trains and fortification art (5.0). Same rules
 * as the unit and building manifests: plain relative file names, finite numbers, descending
 * level thresholds; any failure throws AssetError naming the field, and the caller keeps the
 * 4.x drawing for that asset.
 */

export class AssetError extends Error {}

export type Obj = Record<string, unknown>;

export function obj(v: unknown, what: string): Obj {
  if (typeof v !== 'object' || v === null || Array.isArray(v)) throw new AssetError(`${what}: expected an object`);
  return v as Obj;
}

export function file(o: Obj, k: string, what: string): string {
  const v = o[k];
  if (typeof v !== 'string' || v.length === 0) throw new AssetError(`${what}.${k}: expected a non-empty string`);
  if (v.includes('..') || v.startsWith('/') || v.includes('\\') || /^[a-z]+:/i.test(v)) throw new AssetError(`${what}.${k}: must be a plain relative file name`);
  return v;
}

export function num(o: Obj, k: string, what: string, min = -Infinity): number {
  const v = o[k];
  if (typeof v !== 'number' || !Number.isFinite(v) || v < min) throw new AssetError(`${what}.${k}: expected a number >= ${min}`);
  return v;
}

export function names(o: Obj, k: string, what: string, min = 1, max = 8): string[] {
  const v = o[k];
  if (!Array.isArray(v) || v.length < min || v.length > max || v.some((s) => typeof s !== 'string' || s.length === 0)) throw new AssetError(`${what}.${k}: expected ${min}..${max} names`);
  return v as string[];
}

export function nums(o: Obj, k: string, what: string, n: number): number[] {
  const v = o[k];
  if (!Array.isArray(v) || v.length !== n || v.some((x) => typeof x !== 'number' || !Number.isFinite(x))) throw new AssetError(`${what}.${k}: expected ${n} numbers`);
  return v as number[];
}

/** Level thresholds (px/m): `levels - 1` positive numbers, strictly descending. */
export function thresholds(o: Obj, levels: number, what: string): number[] {
  const v = nums(o, 'lodPpm', what, levels - 1);
  if (v.some((x) => !(x > 0))) throw new AssetError(`${what}.lodPpm: must be positive`);
  for (let i = 1; i < v.length; i++) if (!(v[i] < v[i - 1])) throw new AssetError(`${what}.lodPpm: must descend`);
  return v;
}

const ASSET_ID = /^[A-Za-z0-9_-]{1,64}$/;

/** `manifest.json`: { version, assets: [ids] } with plain ids. */
export function parseIndexOf(json: unknown, version: number, what: string): string[] {
  const o = obj(json, what);
  if (o.version !== version) throw new AssetError(`${what}.version: ${String(o.version)} is not supported (want ${version})`);
  const ids = names(o, 'assets', what, 1, 64);
  for (const id of ids) if (!ASSET_ID.test(id)) throw new AssetError(`${what}.assets: "${id}" is not a plain asset name`);
  return ids;
}
