import * as THREE from 'three';
import type { LoaderDeps } from '../units/assetLoader';
import { InstanceLayer } from '../units/instanceLayer';
import { newLodView, pickLod, ppmAt, setLodView, type LodView } from '../units/lod';
import { loadTrainAsset, type LoadedTrain } from './assetLoader';
import { layCars, newPoses, type CarPose, type P2, type TrackHit } from './consist';
import { addDistance } from './kinematics';
import { RAIL_TOP_M, TRACK_SCALE } from './trackGeometry';
import { CAR_TYPES, WRECK_TYPES, type CarType, type WreckType } from './manifest';
import { TRAIN_ATTRS, TRAIN_WRECK_ATTRS, trainMaterials } from './trainMaterial';

/**
 * Authored trains (5.0 trains and fortifications). Every train is strung from the consist's cars
 * (engine, tender, and a covered van or, while troops ride, a loaded flat wagon) along the rail line under its head (consist.ts), each
 * car at its own level of detail (pixels per metre at the car, as the units), with its running
 * gear posed in the vertex shader from the distance the train has run. The flat wagon carries its
 * load while troops ride. A train the renderer is told has died (noteDeath) leaves a wreck where
 * its cars stood; the sim has no train deaths today, so only the lab makes them.
 */

/** What the art needs of a train (the main-thread mirror's Train satisfies it). */
export interface TrainLike {
  readonly id: number;
  readonly owner: number;
  readonly pos: P2;
  readonly prev: P2;
  readonly heading: number;
  readonly riders: readonly number[];
}

interface TrainState {
  d: number;
  hint: TrackHit | null;
  cars: readonly CarType[];
  hx: number;
  hz: number;
  seen: number;
  readonly levels: number[];
  readonly poses: CarPose[];
  readonly ys: number[];
  readonly pitch: number[];
  /** What the cars were laid for (position in mm, heading in 1e-4 rad, consist): unchanged = reuse. */
  kx: number;
  kz: number;
  kh: number;
  kc: number;
  /** The cars' instance matrices as last laid (NCARS x 16). */
  readonly mats: Float32Array;
}

interface Wreck {
  readonly type: WreckType;
  readonly matrix: THREE.Matrix4;
  readonly burn: readonly [number, number];
}

/** Cars a train is drawn with: engine, tender and one wagon (about 48 m at 1.75x): the flat wagon with its load while troops ride, otherwise the covered van. */
export function consistFor(troops: boolean): readonly CarType[] {
  return troops ? WITH_TROOPS : WITHOUT;
}
const WITH_TROOPS: readonly CarType[] = ['loco', 'tender', 'flat'];
const WITHOUT: readonly CarType[] = ['loco', 'tender', 'van'];
const NCARS = 3;
/** Wreck drawn for each car type (the tender lies in the engine's wreck). */
const WRECK_OF: Readonly<Record<CarType, WreckType | null>> = { loco: 'loco', tender: null, van: 'van', flat: 'flat' };
const MAX_WRECKS = 24;
/** Rail top above the track bed height the field reports (m); the cars' origin sits on it. */
export const RAIL_TOP = RAIL_TOP_M;
/** Cars are drawn at the track's scale (the vehicles' 1.75x, render only). */
export const TRAIN_SCALE = TRACK_SCALE;
const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _p = new THREE.Vector3();
const _s = new THREE.Vector3(TRAIN_SCALE, TRAIN_SCALE, TRAIN_SCALE);
const _e = new THREE.Euler(0, 0, 0, 'YZX');

export class TrainArt {
  readonly group = new THREE.Group();
  loaded = false;
  failed: string | null = null;
  private asset: LoadedTrain | null = null;
  private layers: Record<CarType, InstanceLayer[]> | null = null;
  private wreckLayers: Record<WreckType, InstanceLayer[]> | null = null;
  private readonly states = new Map<number, TrainState>();
  private readonly wrecks: Wreck[] = [];
  private wrecksDirty = false;
  private readonly view: LodView = newLodView();
  private viewSet = false;
  private frameNo = 0;
  private readonly tint = new Map<number, THREE.Color>();
  private lastSig = NaN;
  /** Trains drawn last frame (for the A/B and the lab). */
  drawn = 0;
  /** Instance refills (frames whose picture changed) and trains re-laid along the track in them (tests, profile). */
  readonly stats = { refills: 0, laid: 0 };
  private lenT: number[] = [];
  private lastLines: readonly (readonly P2[])[] | null = null;
  private lenV: number[] = [];

  constructor() {
    this.group.name = 'trainArt';
  }

  /** Load the consist; on failure the art stays unloaded and the 4.x train is drawn. */
  async load(onError?: (err: unknown) => void, base?: string, deps?: LoaderDeps): Promise<void> {
    try {
      const a = await loadTrainAsset(base, deps);
      this.build(a);
      this.loaded = true;
    } catch (err: unknown) {
      this.failed = err instanceof Error ? err.message : String(err);
      onError?.(err);
    }
  }

  private build(a: LoadedTrain): void {
    this.asset = a;
    this.lenT = this.lengths(WITH_TROOPS);
    this.lenV = this.lengths(WITHOUT);
    const live = trainMaterials(a.asset.rig, a.maps, false);
    const dead = trainMaterials(a.asset.rig, a.maps, true);
    const layers = {} as Record<CarType, InstanceLayer[]>;
    for (const t of CAR_TYPES) layers[t] = a.cars[t].map((g, i) => new InstanceLayer(this.group, g, live.color, live.depth, TRAIN_ATTRS, 8, true, { name: `trainArt:${t}:lod${i}` }));
    const wl = {} as Record<WreckType, InstanceLayer[]>;
    for (const t of WRECK_TYPES) wl[t] = a.wrecks[t].map((g, i) => new InstanceLayer(this.group, g, dead.color, dead.depth, TRAIN_WRECK_ATTRS, 4, true, { name: `trainArt:wreck:${t}:${i}` }));
    this.layers = layers;
    this.wreckLayers = wl;
    for (const t of WRECK_TYPES) for (const l of wl[t]) l.end();
  }

  /** Camera for the per-car level of detail (pixels per metre at the car). */
  setView(camera: THREE.Camera, ppmCentre: number, targetDist: number): void {
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    setLodView(this.view, camera.position.x, camera.position.y, camera.position.z, ppmCentre, targetDist, persp);
    this.viewSet = true;
  }

  /** Car lengths of a consist, front to back (m). */
  lengths(cars: readonly CarType[]): number[] {
    const a = this.asset?.asset;
    return a ? cars.map((t) => a.cars[t].length * TRAIN_SCALE) : [];
  }

  private tintOf(owner: number, colorOf: (owner: number) => string): THREE.Color {
    let c = this.tint.get(owner);
    if (!c) {
      c = new THREE.Color(colorOf(owner));
      this.tint.set(owner, c);
    }
    return c;
  }

  /**
   * Pose and draw the trains (head interpolated by alpha). `lines` = the rail polylines,
   * `bedY` = track bed height. `onSmoke(x, y, z)` is called for chimney puffs.
   */
  frame(trains: readonly TrainLike[], alpha: number, dt: number, lines: readonly (readonly P2[])[], bedY: (x: number, z: number) => number, colorOf: (owner: number) => string, onSmoke: ((x: number, y: number, z: number) => void) | null): void {
    const layers = this.layers;
    const a = this.asset;
    if (!layers || !a) return;
    // A still picture (paused, or every train standing) under a still camera: keep last frame's instances.
    let sig = 2166136261;
    const mix = (v: number): void => {
      sig = Math.imul(sig ^ (v | 0), 16777619) >>> 0;
    };
    for (const tr of trains) {
      mix(tr.id);
      mix(Math.round((tr.prev.x + (tr.pos.x - tr.prev.x) * alpha) * 1000));
      mix(Math.round((tr.prev.z + (tr.pos.z - tr.prev.z) * alpha) * 1000));
      mix(Math.round(tr.heading * 1000));
      mix(tr.riders.length > 0 ? 1 : 0);
    }
    mix(Math.round(this.view.x * 10));
    mix(Math.round(this.view.y * 10));
    mix(Math.round(this.view.z * 10));
    mix(trains.length);
    if (sig === this.lastSig && !this.wrecksDirty && lines === this.lastLines) return;
    this.lastSig = sig;
    this.stats.refills++;
    // New track (lines rebuilt, bed heights with them): every train is laid again.
    const linesChanged = lines !== this.lastLines;
    this.lastLines = lines;
    const f = ++this.frameNo;
    for (const t of CAR_TYPES) for (const l of layers[t]) l.begin();
    const lengthsT = this.lenT;
    const lengthsV = this.lenV;
    const lodPpm = a.asset.lodPpm;
    for (const tr of trains) {
      const x = tr.prev.x + (tr.pos.x - tr.prev.x) * alpha;
      const z = tr.prev.z + (tr.pos.z - tr.prev.z) * alpha;
      let st = this.states.get(tr.id);
      if (!st) {
        st = { d: (tr.id * 7.31) % 20, hint: null, hx: x, hz: z, seen: f, cars: WITHOUT, levels: [-1, -1, -1], poses: newPoses(NCARS), ys: [0, 0, 0], pitch: [0, 0, 0], kx: NaN, kz: NaN, kh: NaN, kc: NaN, mats: new Float32Array(NCARS * 16) };
        this.states.set(tr.id, st);
      }
      const step = Math.hypot(x - st.hx, z - st.hz);
      if (step < 30) st.d = addDistance(st.d, step);
      st.hx = x;
      st.hz = z;
      st.seen = f;
      const cars = consistFor(tr.riders.length > 0);
      if (cars !== st.cars) {
        st.cars = cars;
        st.levels.fill(-1);
      }
      const lengths = cars === WITH_TROOPS ? lengthsT : lengthsV;
      // Lay the cars along the track only when the train moved, turned or changed load since it
      // was last laid (most trains stand between snapshots): otherwise reuse its cars as they were.
      const kx = Math.round(x * 1000);
      const kz = Math.round(z * 1000);
      const kh = Math.round(tr.heading * 10000);
      const kc = cars === WITH_TROOPS ? 1 : 0;
      const relay = linesChanged || kx !== st.kx || kz !== st.kz || kh !== st.kh || kc !== st.kc;
      if (relay) {
        st.kx = kx;
        st.kz = kz;
        st.kh = kh;
        st.kc = kc;
        this.stats.laid++;
        st.hint = layCars(lines, x, z, tr.heading, lengths, st.hint, st.poses);
      }
      const tint = this.tintOf(tr.owner, colorOf);
      const cargo = cars === WITH_TROOPS ? 1 : 0;
      for (let i = 0; i < NCARS; i++) {
        const p = st.poses[i];
        if (relay) {
          const yf = bedY(p.fx, p.fz);
          const yb = bedY(p.bx, p.bz);
          st.ys[i] = (yf + yb) / 2 + RAIL_TOP;
          st.pitch[i] = Math.atan2(yf - yb, lengths[i]);
          compose(p.x, st.ys[i], p.z, p.heading, st.pitch[i]).toArray(st.mats, i * 16);
        }
        const y = st.ys[i];
        const ppm = this.viewSet ? ppmAt(this.view, p.x, y, p.z) : lodPpm[0] + 1;
        const lod = pickLod(ppm, lodPpm, st.levels[i]);
        st.levels[i] = lod;
        const layer = layers[cars[i]][Math.min(lod, layers[cars[i]].length - 1)];
        const k = layer.add();
        layer.matrices.set(st.mats.subarray(i * 16, i * 16 + 16), k * 16);
        const tr4 = layer.arrays[0];
        // The shader turns the wheels in model metres.
        tr4[k * 4] = st.d / TRAIN_SCALE;
        tr4[k * 4 + 1] = cargo;
        tr4[k * 4 + 2] = 0;
        tr4[k * 4 + 3] = 0;
        const ti = layer.arrays[1];
        ti[k * 3] = tint.r;
        ti[k * 3 + 1] = tint.g;
        ti[k * 3 + 2] = tint.b;
      }
      if (onSmoke && dt > 0 && step > 0.02 && Math.random() < dt * Math.min(14, 4 + (step / dt) * 0.6)) {
        const e = st.poses[0];
        const cx = a.asset.rig.chimney[0] * TRAIN_SCALE;
        const cy = a.asset.rig.chimney[1] * TRAIN_SCALE;
        onSmoke(e.x + Math.cos(e.heading) * cx, st.ys[0] + cy, e.z + Math.sin(e.heading) * cx);
      }
    }
    for (const t of CAR_TYPES) for (const l of layers[t]) l.end();
    this.drawn = trains.length;
    for (const [id, st] of this.states) if (st.seen !== f && f - st.seen > 600) this.states.delete(id);
    if (this.wrecksDirty) this.drawWrecks();
  }

  /** A train has been destroyed: leave its cars as wrecks where they last stood. */
  noteDeath(id: number): void {
    const st = this.states.get(id);
    if (!st) return;
    st.cars.forEach((car, i) => {
      const type = WRECK_OF[car];
      if (!type) return;
      const p = st.poses[i];
      const h = (id * 0.618 + i * 0.37) % 1;
      this.wrecks.push({ type, matrix: compose(p.x, st.ys[i], p.z, p.heading, st.pitch[i]).clone(), burn: [h, h * 6.28] });
    });
    while (this.wrecks.length > MAX_WRECKS) this.wrecks.shift();
    this.states.delete(id);
    this.wrecksDirty = true;
  }

  private drawWrecks(): void {
    const wl = this.wreckLayers;
    if (!wl) return;
    this.wrecksDirty = false;
    for (const t of WRECK_TYPES) for (const l of wl[t]) l.begin();
    for (const w of this.wrecks) {
      const list = wl[w.type];
      const p = new THREE.Vector3().setFromMatrixPosition(w.matrix);
      const ppm = this.viewSet ? ppmAt(this.view, p.x, p.y, p.z) : 99;
      const layer = list[Math.min(list.length - 1, ppm > (this.asset?.asset.lodPpm[0] ?? 6) ? 0 : 1)];
      const k = layer.add();
      w.matrix.toArray(layer.matrices, k * 16);
      layer.arrays[0][k * 2] = w.burn[0];
      layer.arrays[0][k * 2 + 1] = w.burn[1];
    }
    for (const t of WRECK_TYPES) for (const l of wl[t]) l.end();
  }

  /** Wrecks re-pick their level when the camera moved (called by the field on a view change). */
  refreshWrecks(): void {
    if (this.wrecks.length > 0) this.wrecksDirty = true;
  }

  /** Last car poses of a train (lab and tests). */
  posesOf(id: number): readonly CarPose[] | null {
    return this.states.get(id)?.poses ?? null;
  }

  wreckCount(): number {
    return this.wrecks.length;
  }

  dispose(): void {
    if (this.layers) for (const t of CAR_TYPES) for (const l of this.layers[t]) l.dispose();
    if (this.wreckLayers) for (const t of WRECK_TYPES) for (const l of this.wreckLayers[t]) l.dispose();
    this.group.removeFromParent();
  }
}

function compose(x: number, y: number, z: number, heading: number, pitch: number): THREE.Matrix4 {
  _p.set(x, y, z);
  _q.setFromEuler(_e.set(0, -heading, pitch, 'YZX'));
  return _m.compose(_p, _q, _s);
}
