import * as THREE from 'three';
import { deckSpots, hullHalfExtents } from './deckSpots';
import { writeTilted } from '../unitMatrices';
import type { LoadedTank } from './assetLoader';
import { InstanceLayer } from './instanceLayer';
import type { Slot } from './slotRegion';
import { DeadField } from './deadField';
import { LONG_LIVES, type DeadLives } from './life';
import { pickLod, ppmAt, type LodView } from './lod';
import type { Frozen, TankSink } from './tankFreeze';
import { newTankClock, TANK_ATTRS, tankMaterials, WRECK_ATTRS, type TankClock } from './tankMaterial';

/**
 * Authored tanks (5.0 Phase 4): one instanced layer per level of detail for live tanks and per
 * level for wrecks. Each live tank keeps a small motion state (track distances, suspension
 * spring) stepped from its rendered pose, so the tracks run at the hull's real ground speed,
 * the inner track slows in a turn and the hull pitches on acceleration, braking and recoil.
 */

/** Half the track gauge (model m) used for differential track speed in turns. */
const HALF_GAUGE = 1.09;
/** Suspension spring (1/s²) and damping (1/s) of the hull pitch / heave. */
const SPRING = 70;
/** The longest step of the hull's springs (s). */
const SPRING_STEP_S = 1 / 30;
const DAMP = 7;
/** Hull pitch per m/s² of acceleration (rad), and the kick of a shot. */
const PITCH_PER_ACCEL = 0.012;
const RECOIL_KICK = 0.35;
/** Ground roughness: heave amplitude (model m) at full speed, wavelength (m). */
const ROUGH_HEAVE = 0.022;
const ROUGH_WAVE = 2.3;
/** Speed (world m/s) at which roughness is full. */
const ROUGH_SPEED = 4;
/** A jump faster than this (m/s) is a re-sighting, not motion. */
const TELEPORT_SPEED = 40;
/** Gun elevation at rest (rad): a little above level reads as "aimed". */
export const GUN_REST_ELEV = 0.03;
/** Past the cap (or their life) wrecks sink away over WRECK_SINK_S. */
const WRECK_SINK_S = 6;
/** Wreck sphere radius (world m) for culling. */
const WRECK_RADIUS = 9;

/** Spread of the per-type rust lean (the rest of a wreck's rust share is per instance). */
const RUST_BIAS_SPAN = 0.4;

/** Stable 0..1 hash of a string (per-type look). */
export function idHash(id: string): number {
  let h = 2166136261;
  for (let i = 0; i < id.length; i++) h = Math.imul(h ^ id.charCodeAt(i), 16777619);
  return (h >>> 0) / 4294967296;
}

/**
 * A wreck's burn from its type's rust lean and its place: [rust share 0..1, pattern angle rad].
 * Deterministic, so a replay or a rebuilt field draws the same wreck.
 */
export function wreckBurn(rustBias: number, x: number, z: number): [number, number] {
  const a = Math.sin(x * 12.9898 + z * 78.233) * 43758.5453;
  const b = Math.sin(x * 39.3468 + z * 11.135) * 24634.6345;
  const u = a - Math.floor(a);
  const v = b - Math.floor(b);
  return [Math.min(1, rustBias + u * (1 - RUST_BIAS_SPAN)), v * Math.PI * 2];
}

/** Motion state of one live tank (owned by the view; created by newTankMotion). */
export interface TankMotion {
  trackL: number;
  trackR: number;
  x: number;
  z: number;
  heading: number;
  speed: number;
  pitch: number;
  pitchV: number;
  heave: number;
  heaveV: number;
  dist: number;
  recoil: number;
  lod: number;
  init: boolean;
  /** Parked-vehicle instance (tankFreeze.ts), created on first draw. */
  frozen: Frozen | null;
}

export function newTankMotion(): TankMotion {
  return { trackL: 0, trackR: 0, x: 0, z: 0, heading: 0, speed: 0, pitch: 0, pitchV: 0, heave: 0, heaveV: 0, dist: 0, recoil: 0, lod: -1, init: false, frozen: null };
}

function wrap(a: number): number {
  return a - Math.round(a / (2 * Math.PI)) * 2 * Math.PI;
}

/**
 * Step a tank's motion from its new rendered pose (world x, z, heading) over dt; `scale` turns
 * world metres into model metres. `recoil` (0..1) kicks the hull when it jumps up.
 */
export function stepTankMotion(m: TankMotion, x: number, z: number, heading: number, recoil: number, scale: number, dt: number): void {
  if (!m.init || dt <= 0) {
    m.x = x;
    m.z = z;
    m.heading = heading;
    m.init = true;
    m.recoil = recoil;
    return;
  }
  const dx = x - m.x;
  const dz = z - m.z;
  if (dx * dx + dz * dz > (TELEPORT_SPEED * dt + 5) ** 2) {
    // Off screen for a while (or respawned): pick up from here, no spin-up of the tracks.
    m.init = false;
    stepTankMotion(m, x, z, heading, recoil, scale, 0);
    return;
  }
  // Distance along the hull (reversing runs the tracks backward).
  const ds = (dx * Math.cos(heading) + dz * Math.sin(heading)) / scale;
  const dh = wrap(heading - m.heading);
  m.trackL += ds + HALF_GAUGE * dh;
  m.trackR += ds - HALF_GAUGE * dh;
  m.dist += Math.abs(ds);
  const speed = (ds * scale) / dt;
  const accel = Math.max(-12, Math.min(12, (speed - m.speed) / dt));
  m.speed += (speed - m.speed) * Math.min(1, dt * 4);
  if (recoil > m.recoil + 0.5) m.pitchV += RECOIL_KICK;
  m.recoil = recoil;
  const rough = Math.min(1, Math.abs(m.speed) / ROUGH_SPEED);
  const target = rough * ROUGH_HEAVE * (Math.sin(m.dist * (2 * Math.PI / ROUGH_WAVE)) + 0.5 * Math.sin(m.dist * 5.3 + 1.7));
  // (in short steps: over the one long step of a slow frame the springs run away, and the hull leaves its wheels)
  const n = Math.max(1, Math.ceil(Math.min(0.5, dt) / SPRING_STEP_S));
  const h = Math.min(0.5, dt) / n;
  for (let i = 0; i < n; i++) {
    m.pitchV += (-SPRING * (m.pitch - accel * PITCH_PER_ACCEL) - DAMP * m.pitchV) * h;
    m.pitch += m.pitchV * h;
    m.heaveV += (-SPRING * (m.heave - target) - DAMP * m.heaveV) * h;
    m.heave += m.heaveV * h;
  }
  m.pitch = Math.max(-0.08, Math.min(0.08, m.pitch));
  m.x = x;
  m.z = z;
  m.heading = heading;
}

/** The persistent slots of a kept vehicle: its level's slot and its shadow proxy's. */
export interface VehicleSlots {
  readonly layer: InstanceLayer;
  readonly slot: Slot;
  readonly proxy: InstanceLayer | null;
  readonly proxySlot: Slot | null;
}

/** A live tank's pose for one frame. */
export interface TankPose {
  x: number;
  y: number;
  z: number;
  heading: number;
  pitch: number;
  roll: number;
  scale: number;
  turretRel: number;
  gunElev: number;
  recoil: number;
  /** Crew guns: trails open 0 (packed) .. 1 (set up). */
  setup: number;
  color: THREE.Color;
}

export class TankArt implements TankSink {
  private readonly live: InstanceLayer[];
  private readonly wreckLayers: InstanceLayer[];
  private readonly wrecks: DeadField;
  private readonly proxy: InstanceLayer | null;
  private readonly clock: TankClock;
  readonly lodPpm: readonly number[];
  /** Proxy slot of the last push (-1: none). */
  private lastProxy = -1;
  /** This type's lean toward rust (vs soot) in its wrecks. */
  private readonly rustBias: number;
  private deckCache: Float32Array | null | undefined;

  private extentCache: [number, number] | null = null;

  /** The hull's half length and half width (model units): rider bodies fall beside it (desantView). */
  get hullExtents(): [number, number] {
    if (this.extentCache) return this.extentCache;
    const g = this.loaded.lods[0];
    const pos = g.getAttribute('position');
    const part = g.getAttribute('aPart');
    const upg = g.getAttribute('aUpg');
    this.extentCache = pos && part ? hullHalfExtents(pos.array, part.array, upg ? upg.array : null) : [0, 0];
    return this.extentCache;
  }

  /** Tank Desant rider spots on the rear deck (model units; units/deckSpots.ts), from the level 0 hull; null: no deck. */
  get deck(): Float32Array | null {
    if (this.deckCache !== undefined) return this.deckCache;
    const g = this.loaded.lods[0];
    const pos = g.getAttribute('position');
    const part = g.getAttribute('aPart');
    const upg = g.getAttribute('aUpg');
    this.deckCache = pos && part ? deckSpots(pos.array, g.index ? g.index.array : null, part.array, upg ? upg.array : null) : null;
    return this.deckCache;
  }

  constructor(parent: THREE.Object3D, readonly loaded: LoadedTank, lives: DeadLives = LONG_LIVES) {
    const a = loaded.asset;
    this.clock = newTankClock(WRECK_SINK_S);
    const live = tankMaterials(a, loaded.maps, loaded.track, false, this.clock);
    const dead = tankMaterials(a, loaded.wreckMaps, loaded.track, true, this.clock);
    this.live = loaded.lods.map((g, i) => new InstanceLayer(parent, g, live.color, live.depth, TANK_ATTRS, 32, true, { name: `${a.id}-L${i}` }));
    // Level 0 casts its shadow through a level-1 proxy (the shadow map cannot resolve its detail).
    this.proxy = loaded.lods[1] ? new InstanceLayer(parent, loaded.lods[1].clone(), live.color, live.depth, TANK_ATTRS, 32, true, { name: `${a.id}-shadowProxy` }).castOnlyShadows() : null;
    if (this.proxy) this.live[0].shadow = false;
    this.wreckLayers = loaded.wreckLods.map((g, i) => new InstanceLayer(parent, g, dead.color, dead.depth, WRECK_ATTRS, 32, true, { name: `${a.id}-wreck-L${i}` }).persistent());
    this.lodPpm = a.lodPpm;
    this.rustBias = idHash(a.id) * RUST_BIAS_SPAN;
    const wreckPpm = a.lodPpm.slice(0, this.wreckLayers.length - 1);
    this.wrecks = new DeadField(this.wreckLayers, wreckPpm, { life: lives.wreckS, cap: lives.wreckCap, fadeS: WRECK_SINK_S, radius: WRECK_RADIUS });
  }

  /**
   * Shadow casting of this type's live hulls (level 0 through its proxy) and wrecks (stage 12: off at
   * the far zooms, where a vehicle is a few pixels and its shadow cannot be seen; UnitViews decides).
   */
  set shadows(on: boolean) {
    for (const [i, l] of this.live.entries()) l.shadow = on && !(i === 0 && this.proxy);
    if (this.proxy) this.proxy.shadow = on;
    for (const l of this.wreckLayers) l.shadow = on;
  }

  /** Every instance layer of this type (live, shadow proxy, wrecks): the warm-up draws each once. */
  allLayers(): InstanceLayer[] {
    return [...this.live, ...(this.proxy ? [this.proxy] : []), ...this.wreckLayers];
  }

  begin(time: number, base: number): void {
    this.clock.uTime.value = time - base;
    this.wrecks.base = base;
    for (const l of this.live) l.begin();
    this.proxy?.begin();
  }

  /** Draw one live tank at level `lod`; returns its slot in that level. */
  push(p: TankPose, m: TankMotion, lod: number): number {
    const layer = this.live[Math.min(lod, this.live.length - 1)];
    const i = layer.add();
    writeTilted(layer.matrices, i * 16, p.x, p.y, p.z, p.heading, p.pitch, p.roll, p.scale);
    const [a0, a1, tint] = layer.arrays;
    a0[i * 4] = p.turretRel;
    a0[i * 4 + 1] = p.gunElev;
    a0[i * 4 + 2] = p.recoil * p.recoil;
    a0[i * 4 + 3] = p.setup;
    a1[i * 4] = m.trackL;
    a1[i * 4 + 1] = m.trackR;
    a1[i * 4 + 2] = m.pitch;
    a1[i * 4 + 3] = m.heave;
    tint[i * 3] = p.color.r;
    tint[i * 3 + 1] = p.color.g;
    tint[i * 3 + 2] = p.color.b;
    this.lastProxy = -1;
    if (lod === 0 && this.proxy) {
      this.proxy.copyFrom(layer, i);
      this.lastProxy = this.proxy.count - 1;
    }
    return i;
  }

  /**
   * Keep instance i of level `lod` (pushed this frame) in its slot from now on, with its shadow
   * proxy copy (a parked vehicle, stage 6): it is drawn every frame without being re-appended.
   */
  keep(lod: number, i: number): VehicleSlots {
    const layer = this.live[Math.min(lod, this.live.length - 1)];
    const proxy = lod === 0 && this.proxy && this.lastProxy >= 0 ? this.proxy.keep(this.lastProxy) : null;
    return { layer, slot: layer.keep(i), proxy: proxy ? this.proxy : null, proxySlot: proxy };
  }

  /** Free a kept vehicle (it woke, died, left the view or changed level). */
  release(h: VehicleSlots): void {
    h.layer.release(h.slot);
    if (h.proxy && h.proxySlot) h.proxy.release(h.proxySlot);
  }

  /** Level for a tank at a world point (`prev` = last frame's level for hysteresis). */
  lodAt(view: LodView, x: number, y: number, z: number, prev: number): number {
    return pickLod(ppmAt(view, x, y, z), this.lodPpm, prev);
  }

  /** Leave a burnt-out wreck at time `now` (replaces the live model on death; kept all battle). */
  addWreck(now: number, x: number, y: number, z: number, heading: number, pitch: number, roll: number, scale: number, view: LodView, frustum: THREE.Frustum): void {
    const m = new Float32Array(16);
    writeTilted(m, 0, x, y, z, heading, pitch, roll, scale);
    const burn = wreckBurn(this.rustBias, x, z);
    const e = {
      x, y, z, born: now, fadeAt: Infinity, lod: -1,
      write: (l: InstanceLayer, i: number, base: number) => {
        l.matrices.set(m, i * 16);
        l.arrays[0][i] = e.fadeAt === Infinity ? 1e9 : e.fadeAt - base;
        l.arrays[1][i * 2] = burn[0];
        l.arrays[1][i * 2 + 1] = burn[1];
      },
    };
    this.wrecks.add(e, now, view, frustum);
  }

  get wreckCount(): number {
    return this.wrecks.count;
  }

  clearWrecks(): void {
    this.wrecks.clear();
  }

  end(time: number, frustum: THREE.Frustum, view: LodView): void {
    this.wrecks.update(time, view, frustum);
    for (const l of this.live) l.end();
    this.proxy?.end();
  }

  /** Triangles per level (stats). */
  triangles(): number[] {
    return this.loaded.lods.map((g) => (g.index ? g.index.count : g.getAttribute('position').count) / 3);
  }
}
