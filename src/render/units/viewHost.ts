import type * as THREE from 'three';
import type { Unit } from '../../sim/types';
import type { World } from '../../sim/world';
import type { InstanceBatch } from '../instancing';
import { SOLDIER_SCALE } from '../unitModels';
import type { UnitArt } from './unitArt';
import type { UnitView } from './unitView';

/**
 * What the per-kind drawing modules (squadView.ts, gunView.ts) need of UnitViews: the world,
 * the rendered ground, the batches, the corpse list, contact blobs, the unit art. Split out of
 * unitViews.ts (5.0 Phase 4 stage 5) so no file passes 800 lines; behaviour unchanged.
 */

/** A brief 4.x corpse or burning wreck (life counted by UnitViews). */
export interface CorpseInit {
  readonly key: string;
  readonly m: THREE.Matrix4;
  readonly color: THREE.Color;
  readonly wreck: boolean;
  readonly maxLife: number;
  readonly smoke: boolean;
  readonly pos: THREE.Vector3;
}

export interface ViewHost {
  readonly world: World;
  readonly ground: (x: number, z: number) => number;
  /** buf[i + 2] = ground(buf[i], buf[i + 1]) (stage 12: no boxed doubles across the per-soldier call). */
  groundInto(buf: Float64Array, i: number): void;
  readonly art: UnitArt | null;
  readonly showSoldiers: boolean;
  readonly showBlobs: boolean;
  readonly frameNo: number;
  /** Selected units (drawn at full rate: no half-rate stepping under the player's eye). */
  readonly selected: ReadonlySet<number>;
  /** Batch getter bound once (upgrade visuals). */
  readonly batchOf: (key: string) => InstanceBatch;
  batch(key: string, wreck?: boolean): InstanceBatch;
  addCorpse(c: CorpseInit): void;
  /** Ground normal for the soldier blobs that follow (one sample per squad). */
  squadNormal(x: number, z: number): void;
  soldierBlob(x: number, y: number, z: number, fc: number, fs: number, prone?: boolean): void;
  /** soldierBlob from buf[d..] = x, y, z, facing cos, sin. */
  soldierBlobAt(buf: Float64Array, d: number, prone: boolean): void;
  artSoldierDies(v: UnitView, u: Unit | null, k: number, x: number, z: number): boolean;
  bodyMatrix(v: UnitView, out: THREE.Matrix4): THREE.Matrix4;
  turretMatrix(v: UnitView, body: THREE.Matrix4, out: THREE.Matrix4, extraYaw?: number): THREE.Matrix4;
}

/** A fallen soldier lies on its side: lift by half its (scaled) body width. */
export const CORPSE_LIFT = 0.15 * SOLDIER_SCALE;
/** Smoothed speed (m/s) above which a soldier is drawn walking rather than standing/kneeling. */
export const WALKING = 0.3;
