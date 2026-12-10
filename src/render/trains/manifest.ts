import { AssetError, file, names, num, nums, obj, parseIndexOf, thresholds } from '../assetCheck';

/**
 * Train asset manifest (5.0 trains and fortifications): what `public/assets/trains/` ships.
 * `manifest.json` lists asset ids; `<id>.json` (written by assets-src/trains/make_trains.py)
 * describes one consist: a GLB with one mesh per car type and level plus the wrecks, one atlas
 * (albedo x AO, tangent normals, ORM), and the rig the running gear is posed with. Pure parse and
 * validate; a missing or malformed file keeps the 4.x train.
 */

export const TRAIN_ASSET_DIR = 'assets/trains/';
export const TRAIN_MANIFEST_VERSION = 1;
/** Car types the renderer strings into a train, in this order. */
export const CAR_TYPES = ['loco', 'tender', 'van', 'flat'] as const;
export type CarType = (typeof CAR_TYPES)[number];
/** Car types with an authored wreck (the tender lies in the engine's wreck). */
export const WRECK_TYPES = ['loco', 'van', 'flat'] as const;
export type WreckType = (typeof WRECK_TYPES)[number];

export interface CarDef {
  /** Length over buffers (m): consecutive cars are strung this far apart, centre to centre by halves. */
  readonly length: number;
  /** Mesh names, most detailed first. */
  readonly lods: readonly string[];
}

export interface TrainRig {
  /** Driving wheel rolling radius (m): the crank angle is distance / driverR. */
  readonly driverR: number;
  /** Driving axle height above the rail top (m). */
  readonly axleY: number;
  /** Crank radius (m) and main rod length (crank pin to crosshead, m). */
  readonly crankR: number;
  readonly rodL: number;
  /** Chimney top in the engine's frame [x, y] (m): where the smoke leaves. */
  readonly chimney: readonly [number, number];
}

export interface TrainAsset {
  readonly kind: 'train';
  readonly id: string;
  readonly glb: string;
  readonly albedo: string;
  readonly normal: string;
  readonly orm: string;
  readonly lodPpm: readonly number[];
  readonly cars: Readonly<Record<CarType, CarDef>>;
  readonly wrecks: Readonly<Record<WreckType, readonly string[]>>;
  readonly rig: TrainRig;
}

export function parseTrainIndex(json: unknown): string[] {
  return parseIndexOf(json, TRAIN_MANIFEST_VERSION, 'trains manifest');
}

function rigOf(v: unknown, what: string): TrainRig {
  const r = obj(v, what);
  const driverR = num(r, 'driverR', what, 0.05);
  const crankR = num(r, 'crankR', what, 0);
  const rodL = num(r, 'rodL', what, 0);
  if (!(crankR < driverR)) throw new AssetError(`${what}.crankR: must be below driverR`);
  if (!(rodL > crankR * 2)) throw new AssetError(`${what}.rodL: must exceed twice crankR`);
  const ch = nums(r, 'chimney', what, 2);
  return { driverR, axleY: num(r, 'axleY', what, 0), crankR, rodL, chimney: [ch[0], ch[1]] };
}

export function parseTrainAsset(json: unknown): TrainAsset {
  const o = obj(json, 'train');
  const what = typeof o.id === 'string' ? o.id : 'train';
  if (o.kind !== 'train') throw new AssetError(`${what}.kind: expected "train"`);
  const id = file(o, 'id', what);
  const lodPpmLevels = Array.isArray(o.lodPpm) ? o.lodPpm.length + 1 : 0;
  const lodPpm = thresholds(o, lodPpmLevels, what);
  const carsO = obj(o.cars, `${what}.cars`);
  const cars = {} as Record<CarType, CarDef>;
  for (const t of CAR_TYPES) {
    const c = obj(carsO[t], `${what}.cars.${t}`);
    const lods = names(c, 'lods', `${what}.cars.${t}`, lodPpmLevels, lodPpmLevels);
    cars[t] = { length: num(c, 'length', `${what}.cars.${t}`, 1), lods };
  }
  const wO = obj(o.wrecks, `${what}.wrecks`);
  const wrecks = {} as Record<WreckType, readonly string[]>;
  for (const t of WRECK_TYPES) wrecks[t] = names(wO, t, `${what}.wrecks`, 1, 3);
  return {
    kind: 'train', id, glb: file(o, 'glb', what), albedo: file(o, 'albedo', what), normal: file(o, 'normal', what), orm: file(o, 'orm', what),
    lodPpm, cars, wrecks, rig: rigOf(o.rig, `${what}.rig`),
  };
}

/** Every mesh name the asset's GLB must hold (cars, then wrecks), without repeats. */
export function trainMeshNames(a: TrainAsset): string[] {
  const out = new Set<string>();
  for (const t of CAR_TYPES) for (const n of a.cars[t].lods) out.add(n);
  for (const t of WRECK_TYPES) for (const n of a.wrecks[t]) out.add(n);
  return [...out];
}

/** `?trains=old` keeps the 4.x train and track. */
export function trainArtEnabled(search: string): boolean {
  return new URLSearchParams(search).get('trains') !== 'old';
}
