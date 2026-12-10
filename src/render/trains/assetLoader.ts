import type * as THREE from 'three';
import { BROWSER_DEPS, rigTankGeometry, type LoaderDeps } from '../units/assetLoader';
import { CAR_TYPES, parseTrainAsset, parseTrainIndex, TRAIN_ASSET_DIR, trainMeshNames, WRECK_TYPES, type CarType, type TrainAsset, type WreckType } from './manifest';
import type { TrainMaps } from './trainMaterial';

/**
 * Loads the train consist (5.0): manifest, description, GLB and atlas maps, through the unit
 * loader's file access (units/assetLoader.ts, injectable for tests). All or nothing: on any
 * failure everything already loaded is disposed and the caller keeps the 4.x train.
 */

export interface LoadedTrain {
  readonly asset: TrainAsset;
  readonly cars: Readonly<Record<CarType, THREE.BufferGeometry[]>>;
  readonly wrecks: Readonly<Record<WreckType, THREE.BufferGeometry[]>>;
  readonly maps: TrainMaps;
}

type Disposable = { dispose(): void };

async function fetchJson(d: LoaderDeps, url: string): Promise<unknown> {
  const r = await d.fetch(url);
  if (!r.ok) throw new Error(`${url}: HTTP ${r.status}`);
  return r.json();
}

export async function loadTrainAsset(base = TRAIN_ASSET_DIR, deps: LoaderDeps = BROWSER_DEPS): Promise<LoadedTrain> {
  const ids = parseTrainIndex(await fetchJson(deps, `${base}manifest.json`));
  const a = parseTrainAsset(await fetchJson(deps, `${base}${ids[0]}.json`));
  const meshNames = trainMeshNames(a);
  const jobs: Promise<unknown>[] = [
    deps.meshes(base + a.glb, meshNames),
    deps.texture(base + a.albedo, true, false),
    deps.texture(base + a.normal, false, false),
    deps.texture(base + a.orm, false, false),
  ];
  const settled = await Promise.allSettled(jobs);
  const failed = settled.find((s): s is PromiseRejectedResult => s.status === 'rejected');
  const values = settled.map((s) => (s.status === 'fulfilled' ? s.value : null));
  const dispose = (): void => {
    for (const v of values) for (const x of Array.isArray(v) ? v : [v]) if (x && typeof (x as Disposable).dispose === 'function') (x as Disposable).dispose();
  };
  if (failed) {
    dispose();
    throw failed.reason;
  }
  try {
    const geos = values[0] as THREE.BufferGeometry[];
    const byName = new Map<string, THREE.BufferGeometry>();
    meshNames.forEach((n, i) => byName.set(n, rigTankGeometry(geos[i])));
    const cars = {} as Record<CarType, THREE.BufferGeometry[]>;
    for (const t of CAR_TYPES) cars[t] = a.cars[t].lods.map((n) => byName.get(n)!);
    const wrecks = {} as Record<WreckType, THREE.BufferGeometry[]>;
    for (const t of WRECK_TYPES) wrecks[t] = a.wrecks[t].map((n) => byName.get(n)!);
    return { asset: a, cars, wrecks, maps: { albedo: values[1] as THREE.Texture, normal: values[2] as THREE.Texture, orm: values[3] as THREE.Texture } };
  } catch (err: unknown) {
    dispose();
    throw err;
  }
}
