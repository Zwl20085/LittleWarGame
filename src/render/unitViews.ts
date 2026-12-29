import * as THREE from 'three';
import { isRailGun, RAIL_GUNS } from '../sim/railGunTable';
import { RAIL_TOP_M } from './trains/trackGeometry';
import { drawRailGun, railGunParts, type TrackUnder } from './units/railGunView';
import { aliveMembers } from '../sim/formulas';
import { Ground } from '../sim/terrain';
import type { Unit } from '../sim/types';
import type { World } from '../sim/world';
import { ContactShadows } from './contactShadows';
import { groundNormal, setYZ, writeTilted } from './unitMatrices';
import { InstanceBatch, soldierMaterial, tintedMaterial } from './instancing';
import { registerWarm } from './perceptual/shaderWarm';
import type { SoldierKey } from './soldierModels';
import { PAL } from './palette';
import { modelSpec, SOLDIER_SCALE, TRUCK_FOOT, unitGeometry, VEHICLE_SCALE } from './unitModels';
import { pickUnit, unitsInRect } from './units/viewPick';
import { UnitArt } from './units/unitArt';
import { soldierShadowsNext } from './units/lodTable';
import { markEnd, marking, marks, MARKS_ON, markStart, markWeight, sampleAll, sampleUnit } from './units/syncMarks';
import { sameStamp, STAMP_SIZE, stampUnit, type StampFrame } from './units/unitStamp';
import { StampGate } from './units/stampGate';
import { smoothSpeed } from './units/squadView';
import { markMutable, type UnitView } from './units/unitView';
import { interpolateFacing } from './units/facing';
import { drawHardware } from './units/gunView';
import { drawSquad } from './units/squadView';
import { carrierView, drawDesant } from './units/desantView';
import { staffVariant } from './units/staffView';
import { CORPSE_LIFT, type CorpseInit, type ViewHost } from './units/viewHost';
import { CONVOY_LEAD, dismountLayout, restOnGround, rideBackM, stepConvoy, stepRide, stepTow, TOW_LEAD } from './units/convoy';
import { TOW } from '../sim/tow';
import { gunElevation } from './units/kits';
import type { CorpseGround } from './units/corpseVariety';
import { SC, SOL_STRIDE, SS, SX, SZ, Trail } from './soldierMotion';
import type { ShipViews } from './ships/shipViews';

export type { UnitView } from './units/unitView';

interface Corpse extends CorpseInit {
  life: number;
}

const MAX_CORPSES = 4000;
const _m = new THREE.Matrix4();
const _t = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _v = new THREE.Vector3();
const _s = new THREE.Vector3();
const _e = new THREE.Euler();
/** Scratch: the ground normal under the unit being drawn. */
const _n = new Float32Array(3);
/** Contact blob half-size of one soldier (m) and how far apart the slope samples are. */
const BLOB_SOLDIER = 0.42 * SOLDIER_SCALE;
const NORMAL_STEP = 2;
/** Tilt easing rate (1/s): smooths the facet-to-facet steps of the triangulated ground. */
const TILT_RATE = 9;
// Generous enough for an opened-up squad (SQUAD_SPREAD) or a big vehicle.
const _sphere = new THREE.Sphere(new THREE.Vector3(), 30);
/** Selection-ring radius (m) around vehicles / squads and guns (matches the scaled models). */
const RING_VEHICLE = 8.5;
const RING_SQUAD = 14;
const RING_COLOR = new THREE.Color('#f4ecd9');
const _lead = new Float32Array(2);
/** Authored model of the column's trucks (an art-only pseudo unit type). */
const TROOP_TRUCK = 'troop_truck';
/** 6.0 stage E: the truck stands this far off the gun before it backs up to hitch it, and pulls this far ahead to unhitch (m). */
const TOW_SLACK_M = 3;
/** Scratch result of restOn: [y, pitch, roll]. */
/** Stage 12 scratch stamp. */
const _stamp = new Float64Array(STAMP_SIZE);
const _rest = new Float32Array(3);
/** `?perf`: log the average unit-view update cost (ms) every PERF_WINDOW frames. */
const PERF = typeof location !== 'undefined' && new URLSearchParams(location.search).has('perf');
const PERF_WINDOW = 300;
let perfAcc = 0;
let perfFrames = 0;


/**
 * Draws every unit through a handful of InstancedMeshes (one per merged part geometry), with
 * interpolation, squad layout, crews around guns, brief casualties and burning wrecks.
 */
/** Blob arguments for ContactShadows.pushFrom (module scratch, filled and read at once; stage 12 allocation). */
const _blobArgs = new Float64Array(10);
/**
 * Seconds a unit counts as already halted when its view is made while it stands still. With 0, a
 * view made during a pause (dt 0: right after a fast-forward, or any paused first sight) counted as
 * "just stopped" for ever, so its squad stayed in the moving layout, never settled and was never
 * skipped (stage 12, browser diagnostic at overview: 561 of 788 drawn units without a stamp).
 */
const STILL_AT_FIRST_SIGHT = 3600;
/**
 * Vehicle shadows off under / on over these pixels per metre (see vehicleShadowsAt). From the A/B
 * stills (tick 18000, same pose): at 2.0 px/m a convoy's shadow is an 870 px blob, at 1.6 still
 * 200-270 px blobs, at 1.1 at most 118 px. Kept only if a timing hold shows >= 0.1 ms at overview.
 */
export const VEHICLE_SHADOW_OFF = 1.1;
export const VEHICLE_SHADOW_ON = 1.4;
/** The 4.x soldier models (all on the one soldier material); warmed at load (see warmSoldier). */
const SOLDIER_KEYS_4X: readonly SoldierKey[] = ['soldier', 'soldierKneel', 'soldierOfficer', 'soldierMG', 'soldierRecon', 'soldierEngineer'];
const _white = new THREE.Color(1, 1, 1);
/** groundCache[3]: what the cached rest pose is (UnitView.groundCache). */
const REST_TILT = 1;
const REST_FLAT = 2;

export class UnitViews implements ViewHost {
  readonly group = new THREE.Group();
  readonly views = new Map<number, UnitView>();
  private readonly corpses: Corpse[] = [];
  private readonly batches = new Map<string, InstanceBatch>();
  private readonly wreckBatches = new Map<string, InstanceBatch>();
  private readonly material = tintedMaterial(0.9, 0.06);
  private readonly soldierMaterial = soldierMaterial(0.9, 0.06);
  private readonly wreckMaterial = new THREE.MeshStandardMaterial({ color: PAL.wreck, roughness: 1 });
  private readonly rings: InstanceBatch;
  private readonly frustum = new THREE.Frustum();
  private readonly colors = new Map<number, THREE.Color>();
  /** Frames drawn (engineers' digging rhythm). */
  frameNo = 0;
  selected = new Set<number>();
  hovered: number | null = null;
  markerScale = 1;
  /** 5.1 setting: small counters above the troops at the mid zoom (UnitCounters reads it). */
  countersMid = false;
  /** Burning-wreck flames/smoke through this callback (Effects); intensity fades 1 → 0. */
  onWreckFire: ((x: number, y: number, z: number, intensity: number) => void) | null = null;
  /** Dust thrown up by a moving vehicle's tracks (Effects). */
  onTrackDust: ((x: number, y: number, z: number, heading: number) => void) | null = null;
  /** Draw soldier figures (off at the farthest zoom where they are sub-pixel). */
  showSoldiers = true;
  /** Contact shadows under units (off at far zoom where they are sub-pixel). */
  showBlobs = true;
  private readonly blobs: ContactShadows;
  /** Stage 12: per-unit change stamps (`?stamps=off` for the A/B; tests switch it). */
  stampsOn = typeof location === 'undefined' || !/[?&]stamps=off(&|$)/.test(location.search);
  private readonly frameIn: { showSoldiers: boolean; showBlobs: boolean; soldierShadows: boolean; base: number } = { showSoldiers: true, showBlobs: true, soldierShadows: true, base: 0 };
  /** 5.0 authored units (null with `?units=old`): types with a loaded asset are drawn by it. */
  art: UnitArt | null = null;
  /** Height of the rendered ground (units stand on the visible surface, not the sim grid). */
  readonly ground: (x: number, z: number) => number;

  /**
   * `groundBuf` (optional): ground into buf[o + 2] from (buf[o], buf[o + 1]), the same numbers as
   * `ground` with no double crossing the call (TerrainView.surfaceInto; stage 12).
   */
  constructor(
    readonly world: World,
    ground?: (x: number, z: number) => number,
    private readonly groundBuf: ((buf: Float64Array, o: number) => void) | null = null,
    /**
     * Revision of the rendered surface (bumped by ground on any height change: a bridge cut or
     * repaired, a pontoon or a bridged road built). The ground caches and kept stamps assume the
     * surface under a still unit does not change; a new revision clears them all once.
     */
    private readonly surfaceRev: () => number = () => 0,
  ) {
    this.ground = ground ?? ((x, z) => world.terrain.heightAt(x, z));
    this.blobs = new ContactShadows(this.group);
    const ringGeo = new THREE.RingGeometry(0.85, 1, 32).rotateX(-Math.PI / 2);
    const ringMat = new THREE.MeshBasicMaterial({ color: '#ffffff', transparent: true, opacity: 0.9, depthWrite: false });
    this.rings = new InstanceBatch(this.group, ringGeo, ringMat, 32, false);
    this.rings.mesh.renderOrder = 3;
    // Named for the upload probes (stage 12); 4.x batch meshes are named in batch() (lost if one grows).
    this.group.name = 'unitViews';
    this.rings.mesh.name = 'unitRings';
    // Stage 12: the 4.x soldier batches still draw with the new art on (squads before their asset
    // loads, Tank Desant riders, gun crews before the gun's asset): warm their programs at load.
    registerWarm('units4x', () => SOLDIER_KEYS_4X.map((k) => this.warmSoldier(k)));
  }

  /** A one-instance stand-in of the 4.x soldier batch `key` for the shader warm (its own geometry copy). */
  private warmSoldier(key: SoldierKey): THREE.InstancedMesh {
    const b = new InstanceBatch(new THREE.Group(), unitGeometry(key).clone(), this.soldierMaterial, 1, true, true);
    b.begin();
    b.push(new THREE.Matrix4().makeScale(0, 0, 0), _white);
    b.end();
    b.mesh.name = `unitWarm4x:${key}`;
    return b.mesh;
  }

  /** The drawn track (set by the renderer once the railways are up): railway guns run on it. */
  trackUnder: TrackUnder | null = null;

  /** Bound once (upgrade visuals take a batch getter; no closure per unit per frame). */
  readonly batchOf = (key: string): InstanceBatch => this.batch(key);

  batch(key: string, wreck = false): InstanceBatch {
    const map = wreck ? this.wreckBatches : this.batches;
    let b = map.get(key);
    if (!b) {
      const soldier = key.startsWith('soldier');
      const mat = wreck ? this.wreckMaterial : soldier ? this.soldierMaterial : this.material;
      b = new InstanceBatch(this.group, unitGeometry(key), mat, soldier ? 512 : 64, true, soldier && !wreck);
      // A soldier batch made after the last shadow switch takes its state (setSoldierShadows acts on changes only).
      if (soldier && !wreck && this.soldierShadowsOn !== null) b.mesh.castShadow = this.soldierShadowsOn;
      b.mesh.name = `${wreck ? 'unitWreck4x' : 'unit4x'}:${key}`;
      map.set(key, b);
    }
    return b;
  }

  private factionColor(owner: number): THREE.Color {
    let c = this.colors.get(owner);
    if (!c) {
      c = new THREE.Color(this.world.factions[owner]?.color ?? '#888888');
      this.colors.set(owner, c);
    }
    return c;
  }

  private create(u: Unit): UnitView {
    const spec = modelSpec(u.def.id, u.fixed);
    const n = Math.max(1, u.def.memberCount);
    const v: UnitView = {
      id: u.id, unitType: u.def.id, spec, color: this.factionColor(u.owner),
      members: u.def.kind === 'vehicle' ? 0 : u.def.memberCount,
      x: u.pos.x, y: u.y, z: u.pos.z, heading: u.heading, hFrom: u.heading, turretYaw: u.turret, tFrom: u.turret, tick: -1,
      turretRel: 0, pitch: 0, roll: 0, tilted: false, recoil: 0, raise: u.setup === 'set' ? 1 : 0, raising: false, visible: true, onScreen: true, seen: 0,
      offs: new Float32Array(n * 2), laidOut: false,
      goal: new Float32Array(n * 2), sol: new Float32Array(n * SOL_STRIDE), order: new Uint8Array(n),
      trail: spec.body || spec.turret ? null : new Trail(), drawn: false, still: u.moving ? 0 : STILL_AT_FIRST_SIGHT, spd: 0,
      pattern: '', patternN: -1, patternMen: 0, patternFace: 0, settled: false, lay: null, ride: 0,
      cache: new Float32Array(Math.max(1, u.def.memberCount) * 16), cacheGround: new Float32Array(Math.max(1, u.def.memberCount)), cacheKneel: new Uint8Array(Math.max(1, u.def.memberCount)),
      cacheN: -1, cacheSit: '', cacheX: 0, cacheZ: 0, cacheFace: 0, cacheSpread: 1, stamp: null, keptOk: false, groundAt: new Float64Array(n * 3).fill(NaN), groundCache: new Float64Array(12).fill(NaN), facingAlpha: NaN, facingH: NaN, facingT: NaN, spreadDt: 0, spreadHeading: 0, stampView: -1, blobSlots: null, mounted: false, convoy: null,
    };
    markMutable(v);
    this.views.set(u.id, v);
    return v;
  }

  addCorpse(c: CorpseInit): void {
    if (this.corpses.length >= MAX_CORPSES) this.corpses.shift();
    this.corpses.push({ ...c, life: 0 });
  }

  /** Rest a rigid body on the rendered ground (see restOnGround); result in _rest = [y, pitch, roll]. */
  private restOn(x: number, z: number, heading: number, a: number, b: number): Float32Array {
    return restOnGround(this.ground, x, z, heading, a, b, _rest);
  }

  /** A truck resting on the ground at (x, z), pitched and rolled to the slope. */
  private truckMatrix(x: number, z: number, heading: number, out: THREE.Matrix4): THREE.Matrix4 {
    const r = this.restOn(x, z, heading, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
    writeTilted(out.elements, 0, x, r[0], z, heading, r[1], r[2], VEHICLE_SCALE);
    if (this.showBlobs) this.hullBlob(x, r[0], z, heading, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
    return out;
  }

  /** Authored troop truck `slot` (0 lead, 1 trailing) of a mounted column, rested on the slope. */
  private drawArtTruck(v: UnitView, slot: number, x: number, z: number, heading: number, dt: number): void {
    const r = this.restOn(x, z, heading, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
    this.art!.drawTank(this.art!.tankFor(TROOP_TRUCK)!, UnitArt.convoyId(v.id, slot), x, r[0], z, heading, r[1], r[2], VEHICLE_SCALE, 0, 0, v.color, dt);
    if (this.showBlobs) this.hullBlob(x, r[0], z, heading, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
  }

  groundInto(buf: Float64Array, i: number): void {
    if (this.groundBuf) this.groundBuf(buf, i);
    else buf[i + 2] = this.ground(buf[i], buf[i + 1]);
  }

  /** Ground normal under a squad for the soldier blobs that follow. */
  squadNormal(x: number, z: number): void {
    groundNormal(this.ground, x, z, NORMAL_STEP, _n);
  }

  /** soldierBlob from buf[d..] = x, y, z, facing cos, sin (no doubles passed per soldier, units stage 10). */
  soldierBlobAt(buf: Float64Array, d: number, prone: boolean): void {
    // Through a scratch array, not ten double arguments (each would be boxed: stage 12 allocation).
    const b = _blobArgs;
    b[0] = buf[d]; b[1] = buf[d + 1]; b[2] = buf[d + 2]; b[3] = _n[0]; b[4] = _n[1]; b[5] = _n[2];
    b[6] = buf[d + 3]; b[7] = buf[d + 4]; b[8] = prone ? BLOB_SOLDIER * 2.1 : BLOB_SOLDIER; b[9] = BLOB_SOLDIER;
    this.blobs.pushFrom(b);
  }

  /** Contact blob under one soldier (prone figures get a longer one). */
  soldierBlob(x: number, y: number, z: number, fc: number, fs: number, prone = false): void {
    this.blobs.push(x, y, z, _n[0], _n[1], _n[2], fc, fs, prone ? BLOB_SOLDIER * 2.1 : BLOB_SOLDIER, BLOB_SOLDIER);
  }

  /**
   * hullBlob for view v at (v.x, v.y, v.z, v.heading) with its footprint (no double arguments;
   * stage 12). The ground normal is cached with the view's rest pose: re-read only after a move.
   */
  private hullBlobOf(v: UnitView): void {
    const c = v.groundCache;
    const a = v.spec.foot[0] * v.spec.scale;
    const b = v.spec.foot[1] * v.spec.scale;
    if (!(c[7] === v.heading && c[11] === v.y)) {
      groundNormal(this.ground, v.x, v.z, Math.max(NORMAL_STEP, b), _n);
      c[7] = v.heading; c[8] = _n[0]; c[9] = _n[1]; c[10] = _n[2]; c[11] = v.y;
    } else {
      // The shared normal is read after this by the gun crew's blobs: leave it as a fresh read would.
      _n[0] = c[8]; _n[1] = c[9]; _n[2] = c[10];
    }
    const o = _blobArgs;
    o[0] = v.x; o[1] = v.y; o[2] = v.z; o[3] = c[8]; o[4] = c[9]; o[5] = c[10];
    o[6] = Math.cos(v.heading); o[7] = Math.sin(v.heading); o[8] = a * 1.12 + 0.6; o[9] = b * 1.15 + 0.6;
    this.blobs.pushFrom(o);
  }

  /** Contact blob under a hull / gun of half-extents (a, b) metres, along the ground normal. */
  private hullBlob(x: number, y: number, z: number, heading: number, a: number, b: number): void {
    groundNormal(this.ground, x, z, Math.max(NORMAL_STEP, b), _n);
    const o = _blobArgs;
    o[0] = x; o[1] = y; o[2] = z; o[3] = _n[0]; o[4] = _n[1]; o[5] = _n[2];
    o[6] = Math.cos(heading); o[7] = Math.sin(heading); o[8] = a * 1.12 + 0.6; o[9] = b * 1.15 + 0.6;
    this.blobs.pushFrom(o);
  }

  /** Mounted motorized infantry: two troop trucks in column (layout in units/convoy.ts). */
  private drawConvoy(v: UnitView, u: Unit, dt: number, draw: boolean): void {
    v.members = Math.min(v.members, aliveMembers(u.def, u.hp, u.def.maxHp));
    const [lx, lz] = stepConvoy(v, _lead, rideBackM(v.ride));
    const c = v.convoy!;
    if (!draw) return;
    if (this.art?.tankFor(TROOP_TRUCK)) {
      this.drawArtTruck(v, 0, lx, lz, v.heading, dt);
      this.drawArtTruck(v, 1, c[0], c[1], c[2], dt);
    } else {
      const b = this.batch('troopTruck');
      b.push(this.truckMatrix(lx, lz, v.heading, _m), v.color);
      b.push(this.truckMatrix(c[0], c[1], c[2], _m), v.color);
    }
    if (u.moving && this.onTrackDust && Math.random() < dt * 3.5) {
      const g = this.world.terrain.groundAt(lx, lz);
      if (g !== Ground.Road && g !== Ground.Water && g !== Ground.Ford) this.onTrackDust(lx, v.y, lz, v.heading);
    }
  }

  /**
   * 6.0 stage E (sim/tow.ts): a limbered gun. The troop truck leads, the gun follows on its tow bar, barrel to the
   * rear and lowered (the packed pose); the crew ride in the truck. While it hitches the truck backs up to the gun and
   * the gun swings from its line of fire onto the bar; unhitching is the reverse. Two instanced draws, no crew.
   */
  private drawTow(v: UnitView, u: Unit, hitchS: number, dt: number, draw: boolean): void {
    v.members = Math.min(v.members, aliveMembers(u.def, u.hp, u.def.maxHp));
    // 1 at the start of a hitch (or the end of an unhitch): the truck stands off, the gun still on its line of fire.
    const left = Math.max(0, Math.min(1, (u.mountUntil - this.world.time) / Math.max(0.1, hitchS)));
    const k = u.mounted ? left : 1 - left;
    const e = k * k * (3 - 2 * k);
    const boost = this.art ? this.art.hardwareScaleAt(v.x, v.y, v.z) : 1;
    const fresh = !v.mounted;
    const [lx, lz] = stepTow(v, _lead, boost, TOW_SLACK_M * e);
    const c = v.convoy!;
    if (fresh) c[2] = v.heading;
    v.drawn = false;
    if (!draw) return;
    // The gun on the bar points back along it; hitching, it turns there from where it stood.
    let d = c[2] + Math.PI - v.turretYaw;
    d = Math.atan2(Math.sin(d), Math.cos(d));
    const gunHeading = v.turretYaw + d * (1 - e);
    const spec = v.spec;
    const gr = this.restOn(c[0], c[1], gunHeading, 2 * spec.scale, 1 * spec.scale);
    const gy = gr[0];
    const gp = gr[1];
    const groll = gr[2];
    const gunArt = this.art?.tankFor(u.def.id);
    if (gunArt) {
      const p = this.art!.tankPose();
      p.x = c[0]; p.y = gy; p.z = c[1]; p.heading = gunHeading; p.pitch = gp; p.roll = groll; p.scale = spec.scale;
      p.turretRel = 0; p.recoil = 0; p.color = v.color; p.gunElev = gunElevation(u.def.id, 0); p.setup = 0;
      this.art!.drawTankPosed(gunArt, v.id, dt);
    } else {
      writeTilted(_m.elements, 0, c[0], gy, c[1], gunHeading, gp, groll, spec.scale);
      if (spec.body) this.batch(spec.body).push(_m, v.color);
      if (spec.turret) this.batch(spec.turret).push(_m, v.color);
    }
    if (this.art?.tankFor(TROOP_TRUCK)) this.drawArtTruck(v, 0, lx, lz, v.heading, dt);
    else this.batch('troopTruck').push(this.truckMatrix(lx, lz, v.heading, _m), v.color);
    if (u.moving && this.onTrackDust && Math.random() < dt * 3.5) {
      const g = this.world.terrain.groundAt(lx, lz);
      if (g !== Ground.Road && g !== Ground.Water && g !== Ground.Ford) this.onTrackDust(lx, v.y, lz, v.heading);
    }
  }

  /** The gun is off its truck: the truck goes, the crew stand at the gun again. */
  private untow(v: UnitView): void {
    v.mounted = false;
    this.art?.forgetConvoy(v.id);
    v.drawn = false;
  }

  /** Troops jump down from the trucks. */
  private dismount(v: UnitView): void {
    this.art?.forgetConvoy(v.id);
    dismountLayout(v);
  }

  /** Body / turret / crew matrices for a unit with a hull or a gun. */
  bodyMatrix(v: UnitView, out: THREE.Matrix4): THREE.Matrix4 {
    const pitchKick = v.spec.vehicle && v.recoil > 0 ? -Math.sin(v.recoil * Math.PI) * 0.055 * v.recoil : 0;
    writeTilted(out.elements, 0, v.x, v.y, v.z, v.heading, v.pitch + pitchKick, v.roll, v.spec.scale);
    return out;
  }

  turretMatrix(v: UnitView, body: THREE.Matrix4, out: THREE.Matrix4, extraYaw = 0): THREE.Matrix4 {
    const [px, py, pz] = v.spec.pivot;
    _q.setFromEuler(_e.set(0, v.turretRel + extraYaw, 0));
    _t.compose(_v.set(px, py, pz), _q, _s.set(1, 1, 1));
    if (v.recoil > 0) {
      // Kick back along the gun's own axis (turret-local +x), sharp then easing home.
      const te = _t.elements;
      const d = 0.5 * v.recoil * v.recoil;
      te[12] -= te[0] * d;
      te[13] -= te[1] * d;
      te[14] -= te[2] * d;
    }
    return out.multiplyMatrices(body, _t);
  }

  private toWreck(v: UnitView): void {
    const spec = v.spec;
    if (!v.onScreen) v.y = this.ground(v.x, v.z);
    if (v.mounted && v.convoy && (spec.body || spec.turret)) {
      // 6.0 stage E: a limbered gun shot up on the road: its truck burns out, and the gun is wrecked where it trailed (below).
      const lx = v.x + Math.cos(v.heading) * TOW_LEAD;
      const lz = v.z + Math.sin(v.heading) * TOW_LEAD;
      const rest = this.restOn(lx, lz, v.heading, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
      if (!this.art?.wreckTank(UnitArt.convoyId(v.id, 0), lx, rest[0] - 0.2, lz, v.heading, rest[1], rest[2], VEHICLE_SCALE, TROOP_TRUCK)) {
        const m = this.truckMatrix(lx, lz, v.heading, new THREE.Matrix4());
        m.elements[13] -= 0.2;
        this.addCorpse({ key: 'troopTruck', m, color: v.color, wreck: true, maxLife: 60, smoke: true, pos: new THREE.Vector3(lx, m.elements[13], lz) });
      }
      v.x = v.convoy[0];
      v.z = v.convoy[1];
      v.y = this.ground(v.x, v.z);
    } else if (v.mounted && v.convoy) {
      // Shot up on the road: both trucks burn out.
      const c = v.convoy;
      const lx = v.x + Math.cos(v.heading) * CONVOY_LEAD;
      const lz = v.z + Math.sin(v.heading) * CONVOY_LEAD;
      for (const [x, z, h, slot] of [[lx, lz, v.heading, 0], [c[0], c[1], c[2], 1]]) {
        const m = this.truckMatrix(x, z, h, new THREE.Matrix4());
        const rest = this.restOn(x, z, h, TRUCK_FOOT[0] * VEHICLE_SCALE, TRUCK_FOOT[1] * VEHICLE_SCALE);
        if (this.art?.wreckTank(UnitArt.convoyId(v.id, slot), x, rest[0] - 0.2, z, h, rest[1], rest[2], VEHICLE_SCALE, TROOP_TRUCK)) continue;
        m.elements[13] -= 0.2;
        this.addCorpse({ key: 'troopTruck', m, color: v.color, wreck: true, maxLife: 60, smoke: true, pos: new THREE.Vector3(x, m.elements[13], z) });
      }
      return;
    }
    if (!spec.wreck) {
      // Remaining squad members fall where they stood.
      for (let k = 0; k < v.members; k++) {
        const x = v.drawn ? v.sol[k * SOL_STRIDE + SX] : v.x;
        const z = v.drawn ? v.sol[k * SOL_STRIDE + SZ] : v.z;
        if (this.artSoldierDies(v, null, k, x, z)) continue;
        const y = this.ground(x, z) + CORPSE_LIFT;
        this.addCorpse({ key: spec.soldier, m: setYZ(new THREE.Matrix4(), x, y, z, Math.random() * 6, Math.PI / 2, SOLDIER_SCALE), color: v.color, wreck: false, maxLife: 25, smoke: false, pos: new THREE.Vector3(x, y, z) });
      }
      return;
    }
    v.y -= 0.2;
    if (this.art?.wreckTank(v.id, v.x, v.y, v.z, spec.crew.length ? v.turretYaw : v.heading, v.pitch, v.roll, spec.scale, v.unitType)) return;
    const body = this.bodyMatrix(v, new THREE.Matrix4());
    const life = spec.vehicle ? 75 : 40;
    const pos = new THREE.Vector3(v.x, v.y, v.z);
    if (spec.body) this.addCorpse({ key: spec.body, m: body, color: v.color, wreck: true, maxLife: life, smoke: spec.vehicle, pos });
    if (RAIL_GUNS[v.unitType]) {
      // (its barrel sinks)
      const mount = new THREE.Matrix4();
      const barrel = new THREE.Matrix4();
      body.elements[13] += RAIL_TOP_M;
      railGunParts(v, body, 0.25, mount, barrel);
      this.addCorpse({ key: `railMount:${v.unitType}`, m: mount, color: v.color, wreck: true, maxLife: life, smoke: false, pos });
      this.addCorpse({ key: `railBarrel:${v.unitType}`, m: barrel, color: v.color, wreck: true, maxLife: life, smoke: false, pos });
    } else if (spec.turret) {
      const t = this.turretMatrix(v, body, new THREE.Matrix4(), spec.vehicle ? (Math.random() - 0.5) * 1.2 : 0);
      this.addCorpse({ key: spec.turret, m: t, color: v.color, wreck: true, maxLife: life, smoke: false, pos });
    }
  }

  sync(alpha: number, dt: number, camera: THREE.Camera, playerId: number, fog: boolean): void {
    if (!PERF) {
      this.syncAll(alpha, dt, camera, playerId, fog);
      return;
    }
    const t0 = performance.now();
    this.syncAll(alpha, dt, camera, playerId, fog);
    perfAcc += performance.now() - t0;
    if (++perfFrames === PERF_WINDOW) {
      const avg = perfAcc / PERF_WINDOW;
      console.log(`[perf] unitViews.sync avg ${avg.toFixed(3)} ms over ${PERF_WINDOW} frames (${this.views.size} units)`);
      (globalThis as { __unitPerf?: number[] }).__unitPerf?.push(avg);
      perfAcc = 0;
      perfFrames = 0;
    }
  }

  private syncAll(alpha: number, dt: number, camera: THREE.Camera, playerId: number, fog: boolean): void {
    const w = this.world;
    const frame = ++this.frameNo;
    // `?perf` sub-marks (units/syncMarks.ts): zero cost when off.
    let t = markStart();
    _m.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(_m);
    for (const b of this.batches.values()) b.begin();
    for (const b of this.wreckBatches.values()) b.begin();
    this.rings.begin();
    this.blobs.begin();
    this.blobs.visible = this.showBlobs;
    if (this.art) {
      this.art.corpseGround ??= this.corpseGround;
      this.art.begin(dt, this.frustum);
      this.art.soldiersVisible = this.showSoldiers;
    }
    const fogOn = fog && w.factions[playerId]?.alive !== false;
    const rev = this.surfaceRev();
    if (rev !== this.seenSurfaceRev) this.surfaceChanged(rev);
    let gateSeen = 0;
    let gateKept = 0;
    t = markEnd('begin', t);
    for (const u of w.aliveUnits) {
      if (u.hp <= 0) continue;
      if (MARKS_ON) {
        sampleUnit(u.id);
        t = markStart();
      }
      let v = this.views.get(u.id);
      if (!v) v = this.create(u);
      v.seen = frame;
      // 3.0: units aboard a train are hidden (the train is drawn by railField.ts), those in landing craft too (ships/shipViews.ts).
      v.visible = !(fogOn && !w.shown(playerId, u)) && u.rail?.stage !== 'aboard' && u.rail?.stage !== 'craft';
      v.x = u.prev.x + (u.pos.x - u.prev.x) * alpha;
      v.z = u.prev.z + (u.pos.z - u.prev.z) * alpha;
      interpolateFacing(v, u, alpha, dt, w.tick);
      t = markEnd('interp', t);
      // Cull with last frame's height (the sphere is generous); ground only what is on screen.
      _sphere.center.set(v.x, v.y, v.z);
      v.onScreen = this.frustum.intersectsSphere(_sphere);
      const draw = v.visible && v.onScreen;
      t = markEnd('cull', t);
      // Stage 12: an unchanged unit whose art is all kept is skipped whole.
      const art = this.art;
      // Squads are stamped only while the gate is open (units/stampGate.ts); vehicles and guns always.
      const squad = v.spec.body === null && v.spec.turret === null;
      const stamping = art !== null && this.stampsOn && (!squad || this.gate.active);
      if (!stamping && v.keptOk) this.unkeep(v);
      if (stamping && v.keptOk) {
        const skipped = this.skipUnit(v, u, dt, art);
        t = markEnd('skip', t);
        // Each squad counts once a frame: here when skipped, else at its restamp below.
        if (squad && skipped) { gateSeen++; gateKept++; }
        if (skipped) continue;
      }
      if (v.blobSlots) {
        this.blobs.releaseBlock(v.blobSlots);
        v.blobSlots = null;
      }
      const blob0 = this.blobs.count;
      if (draw && v.spec.tilt) {
        // Hulls and gun carriages rest on the ground: pitch and roll to the local slope.
        // Stage 12: the rest pose is re-read only when the hull moved or turned (same numbers otherwise).
        const c = v.groundCache;
        if (!(c[3] === REST_TILT && c[0] === v.x && c[1] === v.z && c[2] === v.heading)) {
          const sc = v.spec.scale;
          const r = this.restOn(v.x, v.z, v.heading, v.spec.foot[0] * sc, v.spec.foot[1] * sc);
          c[0] = v.x; c[1] = v.z; c[2] = v.heading; c[3] = REST_TILT; c[4] = r[0]; c[5] = r[1]; c[6] = r[2]; c[7] = NaN;
        }
        v.y = c[4];
        const k = v.tilted ? Math.min(1, dt * TILT_RATE) : 1;
        v.pitch += (c[5] - v.pitch) * k;
        v.roll += (c[6] - v.roll) * k;
        v.tilted = true;
        if (this.showBlobs) this.hullBlobOf(v);
      } else if (v.onScreen) {
        const c = v.groundCache;
        if (!(c[3] === REST_FLAT && c[0] === v.x && c[1] === v.z)) {
          c[0] = v.x; c[1] = v.z; c[2] = NaN; c[3] = REST_FLAT; c[7] = NaN;
          this.groundInto(c, 0);
          c[4] = c[2];
          c[2] = NaN;
        }
        v.y = c[4];
        if (draw && this.showBlobs && v.spec.foot[0] > 0) this.hullBlobOf(v);
      } else v.tilted = false;
      if (v.recoil > 0) v.recoil = Math.max(0, v.recoil - dt * 2.2);
      if (draw && v.spec.vehicle && !isRailGun(u) && u.moving && this.onTrackDust && Math.random() < dt * 3.5) {
        const g = w.terrain.groundAt(v.x, v.z);
        if (g !== Ground.Road && g !== Ground.Water && g !== Ground.Ford) this.onTrackDust(v.x, v.y, v.z, u.heading);
      }
      t = markEnd('ground', t);
      if (v.spec.body || v.spec.turret) {
        // 6.0 stage E: a limbered gun is the truck with the gun behind it (also while it unhitches).
        const row = TOW.rows[u.def.arm];
        if (isRailGun(u)) { if (draw) drawRailGun(this, v, u, this.trackUnder); }
        else if (row && !row.selfMoved && (u.mounted || (v.mounted && w.time < u.mountUntil))) this.drawTow(v, u, row.hitchS, dt, draw);
        else {
          if (v.mounted) this.untow(v);
          drawHardware(this, v, u, dt, draw);
        }
        t = markEnd('hardware', t);
      } else if (u.mounted || u.ridingTankId != null) {
        if (u.mounted) {
          // (seen for the first time, or out of view: aboard already)
          if (!v.drawn && !v.mounted) v.ride = 1;
          stepRide(v, true, draw ? dt : Infinity);
          if (v.ride < 1) drawSquad(this, v, u, dt, draw && this.showSoldiers);
          this.drawConvoy(v, u, dt, draw);
          if (v.ride < 1) v.settled = false;
        } else {
          // Drawn after the loop, on the tank's pose of this frame (units/desantView.ts).
          this.riders.push(v);
          this.riderUnits.push(u);
          this.riderDraw.push(draw && this.showSoldiers);
        }
        t = markEnd('convoy', t);
      } else {
        // (the trucks were still coming up: nobody was aboard yet)
        if (v.mounted && v.ride > 0 && v.ride < 0.5) v.mounted = false;
        if (v.mounted) this.dismount(v);
        const inner = marking() ? marks.ms.squadPlace + marks.ms.squadArt : 0;
        drawSquad(this, v, u, dt, draw && this.showSoldiers);
        if (v.ride > 0) {
          stepRide(v, false, draw ? dt : Infinity);
          if (v.ride > 0) this.drawConvoy(v, u, dt, draw);
          else this.art?.forgetConvoy(v.id);
          v.mounted = false;
          v.settled = false;
        }
        if (marking()) {
          const now = performance.now();
          // Place and art were added weighted; this unit's own time is weighted the same way.
          marks.ms.squadOther += (now - t) * markWeight() - (marks.ms.squadPlace + marks.ms.squadArt - inner);
          t = now;
        }
      }
      if (draw && this.selected.has(u.id)) {
        const r = v.spec.vehicle ? Math.max(RING_VEHICLE, v.spec.foot[0] * v.spec.scale) : RING_SQUAD;
        _m.makeScale(r, 1, r).setPosition(v.x, v.y + 0.4, v.z);
        this.rings.push(_m, RING_COLOR);
      }
      t = markEnd('rings', t);
      if (stamping) {
        this.restamp(v, u, art, blob0, draw, dt);
        if (squad && draw) gateSeen++;
      }
      t = markEnd('stamp', t);
    }
    if (MARKS_ON) {
      sampleAll();
      t = markStart();
    }
    this.gate.frame(gateSeen, gateKept);
    for (let i = 0; i < this.riders.length; i++) {
      const ru = this.riderUnits[i];
      drawDesant(this, this.riders[i], ru, carrierView(w, this.views, ru), this.riderDraw[i]);
    }
    this.riders.length = 0; this.riderUnits.length = 0; this.riderDraw.length = 0;
    for (const v of this.views.values()) {
      if (v.seen === frame) continue;
      if (v.visible) this.toWreck(v);
      if (v.blobSlots) this.blobs.releaseBlock(v.blobSlots);
      this.art?.forget(v.id);
      this.views.delete(v.id);
      this.selected.delete(v.id);
    }
    t = markEnd('forget', t);
    this.syncCorpses(dt);
    t = markEnd('corpses4x', t);
    this.art?.end(dt, this.frustum);
    t = markEnd('artEnd', t);
    for (const b of this.batches.values()) b.end();
    for (const b of this.wreckBatches.values()) b.end();
    this.rings.end();
    this.blobs.end();
    markEnd('batchEnd', t);
    if (MARKS_ON) marks.frames++;
  }

  /** The frame inputs every stamp shares (one object, refilled per call). */
  private stampFrame(art: UnitArt): StampFrame {
    const f = this.frameIn;
    f.showSoldiers = this.showSoldiers; f.showBlobs = this.showBlobs; f.soldierShadows = art.shadowsOn; f.base = art.base;
    return f;
  }

  private seenSurfaceRev = 0;

  /** Capture pin (perceptual-freeze): soldiers' idle loops at phase `t` s (null: live); see UnitArt.setAnimTime. */
  setAnimTime(t: number | null): void {
    this.art?.setAnimTime(t);
    for (const v of this.views.values()) if (v.keptOk) this.unkeep(v);
  }

  /** The rendered surface changed: every cached ground read and every kept stamp is void (once). */
  private surfaceChanged(rev: number): void {
    this.seenSurfaceRev = rev;
    for (const v of this.views.values()) {
      v.groundCache.fill(NaN);
      v.groundAt.fill(NaN);
      if (v.keptOk) this.unkeep(v);
    }
  }

  /** Stop treating v as skippable (its kept blobs are released on the draw path; its stamp is void). */
  private unkeep(v: UnitView): void {
    v.keptOk = false;
    if (v.stamp) v.stamp[0] = NaN;
  }

  /**
   * Unit u's level of detail for its stamp: the stamped one while the camera (UnitArt.viewStamp)
   * and the unit's place hold, else asked of the art (seven map lookups: stage 12 "rings" cost).
   */
  private stampLevelOf(v: UnitView, art: UnitArt): number {
    const s = v.stamp;
    if (s && v.stampView === art.viewStamp && s[0] === v.x && s[1] === v.z && s[31] === v.y) return s[27];
    return art.stampLevel(v.id, v.x, v.y, v.z);
  }

  /**
   * Stage 12: skip unit u if its stamp equals the one it was last drawn with (its kept art and
   * blobs stay; the clocks run in the shader). Keeps the bookkeeping drawing would do, so halt
   * timers and smoothed speeds go on converging. True when skipped.
   */
  private skipUnit(v: UnitView, u: Unit, dt: number, art: UnitArt): boolean {
    const s = v.stamp!;
    // Kept while paused but not settled: when time runs again his men walk on, so he is drawn.
    if (dt > 0 && !v.settled && v.spec.body === null && v.spec.turret === null) return false;
    // Quick reject: a unit that moved or turned is drawn (no full stamp).
    if (s[0] !== v.x || s[1] !== v.z || s[2] !== v.heading || s[3] !== v.turretYaw) return false;
    stampUnit(v, u, this.world, this.stampFrame(art), this.stampLevelOf(v, art), this.selected.has(u.id), _stamp);
    if (!sameStamp(_stamp, s)) return false;
    // Same level under this view: later skips reuse it until the camera really moves again.
    v.stampView = art.viewStamp;
    art.touch(v.id);
    const hardware = v.spec.body !== null || v.spec.turret !== null;
    if (!hardware) v.still = u.moving ? 0 : v.still + dt;
    if (!hardware || v.spec.crew.length) smoothSpeed(v, u.speedNow, dt);
    return true;
  }

  /**
   * Stage 12: after drawing unit u, record its stamp; if it held since the last draw and every
   * instance of it is kept (no transient 4.x parts, not selected), keep its blobs drawn this frame
   * (from `blob0`) and let the next frames skip it. Units that cannot be kept this frame (not
   * drawn, selected, a squad still walking into its slots, or moved / turned since the last stamp)
   * cost a few compares, not a stamp: they become skippable one frame later than a full stamp
   * would allow (same drawing, see tests/unitStamp.test.ts).
   */
  private restamp(v: UnitView, u: Unit, art: UnitArt, blob0: number, draw: boolean, dt: number): void {
    v.keptOk = false;
    const hardware = v.spec.body !== null || v.spec.turret !== null;
    const selected = this.selected.has(u.id);
    const s = v.stamp;
    // A squad still walking into its slots changes every frame, except while the war is paused (dt 0:
    // nothing of it moves; a squad paused in mid-march is skipped like a settled one).
    if (!draw || selected || (!hardware && !v.settled && dt > 0)) {
      if (s) s[0] = NaN;
      return;
    }
    if (s && (s[0] !== v.x || s[1] !== v.z || s[2] !== v.heading || s[3] !== v.turretYaw || s[31] !== v.y)) {
      // Moved or turned: note where, so the frame it stops writes the full stamp.
      s[0] = v.x; s[1] = v.z; s[2] = v.heading; s[3] = v.turretYaw; s[31] = v.y; s[30] = NaN;
      v.stampView = -1;
      return;
    }
    // Fresh level here (the art may have just frozen or changed level); skips reuse it (stampLevelOf).
    stampUnit(v, u, this.world, this.stampFrame(art), art.stampLevel(v.id, v.x, v.y, v.z), selected, _stamp);
    const held = s !== null && sameStamp(_stamp, s);
    (v.stamp ??= new Float64Array(STAMP_SIZE)).set(_stamp);
    v.stampView = art.viewStamp;
    if (!held) return;
    const tank = v.spec.vehicle ? art.tankFor(u.def.id) : undefined;
    const fourX = u.ridingTankId != null || isRailGun(u) || (u.upg !== 0 && v.spec.vehicle && !tank?.loaded.asset.rig.upgrades);
    v.keptOk = !fourX && art.allKept(v.id);
    if (v.keptOk && this.blobs.count > blob0) v.blobSlots = this.blobs.keepBlock(blob0, this.blobs.count - blob0);
  }

  private syncCorpses(dt: number): void {
    let write = 0;
    for (let i = 0; i < this.corpses.length; i++) {
      const c = this.corpses[i];
      c.life += dt;
      if (c.life > c.maxLife) continue;
      this.corpses[write++] = c;
      if (c.smoke) {
        const k = Math.max(0, 1 - c.life / c.maxLife);
        if (Math.random() < dt * (1 + 4 * k)) this.onWreckFire?.(c.pos.x, c.pos.y + 2.1 * VEHICLE_SCALE, c.pos.z, k);
      }
      if (!c.wreck && !this.showSoldiers) continue;
      _sphere.center.copy(c.pos);
      if (!this.frustum.intersectsSphere(_sphere)) continue;
      this.batch(c.key, c.wreck).push(c.m, c.color);
    }
    this.corpses.length = write;
  }

  /** A big gun fired at (x, z): kick the turret / gun of the nearest armed unit there. */
  recoilAt(x: number, z: number): void {
    let best: UnitView | null = null;
    let bd = 64;
    for (const v of this.views.values()) {
      if (!v.spec.turret || !v.onScreen) continue;
      // (a railway gun's muzzle is a long way from its middle)
      const fore = RAIL_GUNS[v.unitType]?.muzzleM ?? 0;
      const dx = v.x + Math.cos(v.turretYaw) * fore - x;
      const dz = v.z + Math.sin(v.turretYaw) * fore - z;
      const d = dx * dx + dz * dz;
      if (d < bd) {
        bd = d;
        best = v;
      }
    }
    if (best) best.recoil = 1;
  }

  /**
   * Vehicle (and wreck) shadow casters by zoom, with hysteresis (stage 12): off under
   * VEHICLE_SHADOW_OFF pixels per metre, back on over VEHICLE_SHADOW_ON, so a zoom resting at the
   * boundary does not flicker. Soldiers' shadows are switched by the renderer (setSoldierShadows).
   */
  vehicleShadowsAt(ppm: number): void {
    if (this.vehicleShadowsOn && ppm < VEHICLE_SHADOW_OFF) this.vehicleShadowsOn = false;
    else if (!this.vehicleShadowsOn && ppm > VEHICLE_SHADOW_ON) this.vehicleShadowsOn = true;
    this.art?.setVehicleShadows(this.vehicleShadowsOn);
  }

  private vehicleShadowsOn = true;

  /** 5.1: soldier shadows by zoom with hysteresis (units/lodTable.ts SOLDIER_SHADOW); `allowed`: the quality tier's switch. */
  soldierShadowsAt(ppm: number, post: boolean, crowd: boolean, allowed: boolean): void {
    this.setSoldierShadows(allowed && soldierShadowsNext(this.soldierShadowsOn === true, ppm, post, crowd));
  }

  /** Set soldier shadow casting (expensive at far zoom). */
  setSoldierShadows(on: boolean): void {
    // The renderer calls this every frame: act on a change only (no entry arrays per frame, stage 12).
    if (on === this.soldierShadowsOn) return;
    this.soldierShadowsOn = on;
    for (const [k, b] of this.batches) if (k.startsWith('soldier')) b.mesh.castShadow = on;
    this.art?.setSoldierShadows(on);
  }

  private soldierShadowsOn: boolean | null = null;
  /** Adaptive squad stamping (stage 12): off while few squads can be skipped. */
  private readonly gate = new StampGate();
  /** Tank Desant squads of this frame, drawn after the loop (their tank's pose is then current). */
  private readonly riders: UnitView[] = [];
  private readonly riderUnits: Unit[] = [];
  private readonly riderDraw: boolean[] = [];

  /** Where bodies may lie (stage 12 corpse variety): not inside a building, not on water. */
  private readonly corpseGround: CorpseGround = {
    blocked: (x, z) => this.world.terrain.buildingH(x, z) > 0 || this.world.terrain.groundAt(x, z) === Ground.Water,
    height: (x, z) => this.ground(x, z),
  };

  /** Squad member k of an authored squad falls (null unit: the whole squad is gone). True if handled. */
  artSoldierDies(v: UnitView, u: Unit | null, k: number, x: number, z: number): boolean {
    const art = this.art && v.unitType ? this.art.soldierFor(v.unitType) : undefined;
    if (!art) return false;
    const face = Math.atan2(v.sol[k * SOL_STRIDE + SS], v.sol[k * SOL_STRIDE + SC]) || v.heading;
    const variant = v.spec.turret === 'staff' ? staffVariant(art.variants, k) : UnitArt.variant(art, k, v.spec.gunner !== null, v.spec.soldier, u?.launcher);
    this.art!.killSoldier(art, v.id, k, x, this.ground(x, z), z, face, SOLDIER_SCALE, v.color, variant, (u?.vseed ?? v.id) + k * 13);
    return true;
  }

  /** The ships, picked by their hulls (ships/shipViews.ts, set by the renderer). */
  ships: Pick<ShipViews, 'pick' | 'inRect'> | null = null;

  /** Screen-space pick of the nearest unit (ground point or counter point) to an NDC point. */
  pick(ndc: THREE.Vector2, camera: THREE.Camera, maxPx: number, viewport: { w: number; h: number }, filter: (u: Unit) => boolean): Unit | null {
    return this.ships?.pick(ndc, camera, maxPx, viewport, filter) ?? pickUnit(this.views, this.world, ndc, camera, maxPx, viewport, filter);
  }

  /** Units whose ground position projects inside a screen rectangle (NDC). */
  inRect(a: THREE.Vector2, b: THREE.Vector2, camera: THREE.Camera, filter: (u: Unit) => boolean): Unit[] {
    const land = unitsInRect(this.views, this.world, a, b, camera, filter);
    return land.length > 0 ? land : this.ships?.inRect(a, b, camera, filter) ?? land; // (a box over both takes the troops: ships and squads never share an order)
  }
}
