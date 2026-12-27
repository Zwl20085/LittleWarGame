import * as THREE from 'three';
import { setGunTip, SOLDIER_SCALE } from '../unitModels';
import type { UnitView } from './unitView';
import type { LoadedAsset, LoadProgress } from './assetLoader';
import { loadUnitAssets } from './assetLoader';
import { copyLodView, newLodView, ppmAt, setLodView, viewChanged } from './lod';
import { boostAt, boostFromSearch, HARDWARE_BOOST, midLiftAt, rampPhase, SOLDIER_BOOST, soldierLiftAt, withLodPpm } from './lodTable';
import { TANK_MID_LIFT } from './tankMaterial';
import { SOLDIER_LIFT_U } from './vatMaterial';
import { kitVariant, type SquadRole } from './kits';
import { drawVehicle, FrozenVehicles, newFrozen } from './tankFreeze';
import { GUN_REST_ELEV, newTankMotion, TankArt, type TankMotion, type TankPose } from './tankArt';
import { SoldierArt, type GroupSlots } from './soldierArt';
import { deadLives } from './life';
import { UnitWarmUp, type WarmHost } from './warmUp';
import { BlastMemory } from './blastMemory';
import {
  advanceClipIn, AnimTracks, CLIP_INDEX, MOVE_SPEED, needsRebase, soldierTraits,
  type ClipName, type PoseInput, type SoldierTraits,
} from './animClips';
import { BODY_GAP, CORPSE_VARIETY, deathClipFor, fallPose, spreadSpot, type BlockedAt, type CorpseGround, type FallPose } from './corpseVariety';

/** A view's id and place (squadLodOf / groupStartOf). */
export interface PlacedView {
  readonly id: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
}

/** Squad animation state: per-member tracks, per-member traits, the squad's level of detail. */
interface SquadAnim {
  readonly tracks: AnimTracks;
  lod: number;
  /** Per-member traits (filled on first sight from the squad seed). */
  traits: SoldierTraits[] | null;
  /** A static squad's instances as last drawn, re-appended while nothing changes (see drawCachedSquad). */
  frozen: Frozen | null;
  /** Where and under which camera version `lod` was picked (unchanged: no new pick). */
  lodX: number;
  lodZ: number;
  lodView: number;
  /** What the group was last drawn from (freezeGroup): kept only when a draw repeats it. */
  drawnKey: number;
  drawnN: number;
  drawnLod: number;
  drawnBase: number;
}

interface Frozen {
  /** Persistent slots of the group (stage 6): drawn every frame without being re-appended. */
  readonly slots: GroupSlots;
  readonly art: SoldierArt;
  readonly owner: SquadAnim;
  readonly n: number;
  readonly lod: number;
  /** Last frame the group was drawn (a group not drawn in a frame loses its slots). */
  seen: number;
  /** What the caller drew from (firing flag, a crew's gun yaw and setup...): any change redraws. */
  readonly key: number;
  readonly base: number;
  /**
   * Stage 9 / 11: a moving squad kept in its slots and rewritten in place (place every frame, or
   * every other frame at half rate; clocks when they change).
   */
  readonly half: boolean;
  /** Clock versions (AnimTracks.ver) written into each soldier's slot (live groups). */
  readonly clockVer: Uint16Array | null;
}

/** Floats per soldier in a member buffer (squadView's draw stride): x, y, z, cos, sin, posture, speed. */
export const MEMBER_STRIDE = 7;

/** Moving squads at this level of detail and coarser are animated and written every other frame. */
export const HALF_LOD = 2;

/** What a half-rate squad does this frame (UnitArt.halfStep). */
export type HalfMode = 'skip' | 'rewrite' | 'draw';

/** Camera move / zoom (fraction of its distance) that counts as a change for parked vehicles. */
const VIEW_EPS = 0.002;

/** Clips that hand over to another by themselves (a squad playing one is not frozen). */
const PASSING = new Set([CLIP_INDEX.stop, CLIP_INDEX.walk, CLIP_INDEX.run]);

/** Cos / sin of each member's facing jitter, cached with the traits. */
interface Traits extends SoldierTraits {
  yc: number;
  ys: number;
}

/** Cached posture codes of UnitViews (0 stand, 1 kneel, 2 prone). */
const POSTURES: readonly PoseInput['posture'][] = ['stand', 'kneel', 'prone'];

/** True when none of the first n members is in a clip that will hand over by itself. */
function settled(tr: AnimTracks, n: number): boolean {
  for (let k = 0; k < n; k++) if (PASSING.has(tr.cur[k])) return false;
  return true;
}

/** Squad role per 4.x soldier model key. */
const ROLE_OF: Readonly<Record<string, SquadRole>> = { soldier: 'rifle', soldierEngineer: 'engineer', soldierRecon: 'recon' };

/**
 * The authored unit path (5.0 Phase 4) as seen from UnitViews: which unit types have a loaded
 * asset, per-unit motion state, level-of-detail view, and the per-frame begin / end of every
 * instanced layer. Until (or unless) an asset loads, `tankFor` / `soldierFor` return undefined
 * and UnitViews draws that type with the 4.x procedural model.
 */
export class UnitArt {
  readonly group = new THREE.Group();
  readonly lod = newLodView();
  /** Bumped on any camera change (parked vehicles re-derive their level and instance). */
  private viewVersion = 0;
  /** Frames begun (kept groups / vehicles record the last frame they were drawn in). */
  private frame = 0;
  private groupProxyStart = 0;
  private soldierShadows = true;

  /** Soldier shadows on (part of the unit stamps' frame inputs). */
  get shadowsOn(): boolean {
    return this.soldierShadows;
  }
  private readonly frozenGroups = new Set<Frozen>();
  private readonly frozenVehicles = new FrozenVehicles();
  /** The camera as of the last version bump. */
  private readonly viewAt = newLodView();
  /** Stage 9: half-rate drawing of distant moving squads (`?unithalf=off` turns it off). */
  halfRate: boolean;
  /**
   * Stage 11: moving squads keep their slots and rewrite their place only (`?unitslim=off`: the
   * stage-10 full re-append every frame, for the A/B).
   */
  liveGroups: boolean;
  /** Stage 12 Variant A (`?unitspread=on`): moving L2 squads re-place their men every SPREAD frames (see shiftSquad). */
  spread: boolean;
  private lastSquadId = -1;
  /** Programs and textures warmed on the first frames after the assets attach (warmUp.ts). */
  private warm: UnitWarmUp | null = null;
  private lastSquad: SquadAnim | null = null;
  private readonly tanks = new Map<string, TankArt>();
  private readonly soldiers = new Map<string, SoldierArt>();
  private readonly motion = new Map<number, TankMotion>();
  private readonly tankOfView = new Map<number, TankArt>();
  private readonly squads = new Map<number, SquadAnim>();
  private tankList: TankArt[] = [];
  private soldierList: SoldierArt[] = [];
  private readonly blasts = new BlastMemory();
  private readonly poseIn: { speed: number; posture: PoseInput['posture']; firing: boolean } = { speed: 0, posture: 'stand', firing: false };
  /**
   * Stage 10: per-soldier values travel in typed arrays, not as arguments: a double passed to a
   * function that is not inlined is boxed into a new heap number (V8), which was ~160 KB of
   * garbage a frame at mid in a live war. `memberIn` (x, y, z, facing cos, sin, -, speed) is the
   * scratch for the argument-style API; `placed` (x, y, z, cos, sin) goes to SoldierArt.
   */
  private readonly memberIn = new Float64Array(MEMBER_STRIDE);
  private readonly placed = new Float64Array(5);
  /** advanceClipIn's (now, rest rate, scale, offset) per soldier (stage 12: no boxed doubles). */
  private readonly advIn = new Float64Array(4);
  progress: LoadProgress = { done: 0, total: 0 };
  errors: string[] = [];
  loaded = false;
  /** Seconds since start (VAT clocks), and the base the shaders' times are relative to. */
  time = 0;
  base = 0;
  /** Units lab: its own clock while the sim is paused, and its draws inside the frame. */
  dtOverride: number | null = null;
  /** Where bodies may lie and the ground height there (set by UnitViews; null: bodies stay on their slots' height). */
  corpseGround: CorpseGround | null = null;
  private readonly fall: FallPose = { x: 0, z: 0, face: 0, pick: 0 };
  labHook: ((art: UnitArt, dt: number) => void) | null = null;
  /** The frame's view frustum (UnitViews), for corpses and wrecks added mid-frame. */
  private frustum = new THREE.Frustum();
  private readonly pose: TankPose = { x: 0, y: 0, z: 0, heading: 0, pitch: 0, roll: 0, scale: 1, turretRel: 0, gunElev: GUN_REST_ELEV, recoil: 0, setup: 0, color: new THREE.Color() };

  /** 5.1 (lodTable.ts): mid-zoom size boosts (`?unitboost=` / `?hwboost=`); thresholds from the table unless `?lodtable=off`. */
  boost: number;
  hardwareBoost: number;
  private readonly lodTable: boolean;

  constructor(parent: THREE.Object3D, search = typeof location === 'undefined' ? '' : location.search) {
    this.boost = boostFromSearch(search, 'unitboost', SOLDIER_BOOST.factor);
    this.hardwareBoost = boostFromSearch(search, 'hwboost', HARDWARE_BOOST.factor);
    this.lodTable = !/[?&]lodtable=off(&|$)/.test(search);
    this.halfRate = !/[?&]unithalf=off(&|$)/.test(search);
    this.spread = /[?&]unitspread=on(&|$)/.test(search);
    this.liveGroups = !/[?&]unitslim=off(&|$)/.test(search);
    this.group.name = 'unitArt';
    parent.add(this.group);
  }

  /** Start loading the shipped assets (resolves when every asset has loaded or failed). */
  load(): Promise<void> {
    return loadUnitAssets({
      onProgress: (p) => { this.progress = p; },
      onError: (what, err) => {
        const msg = `${what}: ${err instanceof Error ? err.message : String(err)}`;
        this.errors.push(msg);
        console.warn(`[units] asset not loaded, procedural model kept (${msg})`);
      },
    }).then((l) => this.attach(l));
  }

  attach(loaded: readonly LoadedAsset[]): void {
    const arts = new Map<LoadedAsset, TankArt | SoldierArt>();
    const lives = deadLives(typeof location === 'undefined' ? '' : location.search);
    for (const l of loaded.map((x) => (this.lodTable ? withLodPpm(x) : x))) arts.set(l, 'wreckLods' in l ? new TankArt(this.group, l, lives) : new SoldierArt(this.group, l, lives));
    // A unit type may have both a prop and figures (the commander's post and his staff): the
    // first asset of each kind serves it.
    for (const [l, art] of arts) {
      for (const unit of l.asset.units) {
        if (art instanceof TankArt) { if (!this.tanks.has(unit)) this.tanks.set(unit, art); }
        else if (!this.soldiers.has(unit)) this.soldiers.set(unit, art);
      }
    }
    this.tankList = [...new Set(this.tanks.values())];
    if (!this.vehicleShadows) for (const t of this.tankList) t.shadows = false;
    this.soldierList = [...new Set(this.soldiers.values())];
    // `?unitwarm=off` skips the warm-up (for the load-time and first-use A/B).
    const search = typeof location === 'undefined' ? '' : location.search;
    if (!/[?&]unitwarm=off(&|$)/.test(search)) this.warm = new UnitWarmUp(this.group, [...this.tankList.flatMap((t) => t.allLayers()), ...this.soldierList.flatMap((s) => s.allLayers())]);
    // Authored guns with their own barrel geometry move the muzzle flash to it.
    for (const l of loaded) if ('wreckLods' in l && l.asset.rig.muzzle) for (const u of l.asset.units) setGunTip(u, l.asset.rig.muzzle);
    this.loaded = true;
  }

  /**
   * Stage 8 warm-up (warmUp.ts): call once per frame before the scene is drawn (renderer.ts). On
   * the frame the stand-ins are drawn it returns the after-render callback and the caller forces a
   * shadow-map update; null on every other frame.
   */
  warmStep(host: WarmHost): (() => void) | null {
    const r = this.warm?.step(host) ?? null;
    if (this.warm?.done) this.warm = null;
    return r;
  }

  tankFor(unitType: string): TankArt | undefined {
    return this.tanks.get(unitType);
  }

  soldierFor(unitType: string): SoldierArt | undefined {
    return this.soldiers.get(unitType);
  }

  /** Camera state for per-instance levels of detail. */
  setView(camera: THREE.Camera, ppmCentre: number, targetDist: number): void {
    const p = camera.position;
    const v = this.lod;
    const persp = (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true;
    setLodView(v, p.x, p.y, p.z, ppmCentre, targetDist, persp);
    for (const s of this.soldierList) s.setBoost(v, this.boost);
    midLiftAt(ppmCentre, TANK_MID_LIFT.value);
    soldierLiftAt(ppmCentre, SOLDIER_LIFT_U.value);
    // A real camera change may change a parked vehicle's level: bump the version (wakes them).
    if (viewChanged(this.viewAt, v, VIEW_EPS)) {
      this.viewVersion++;
      copyLodView(v, this.viewAt);
    }
  }

  begin(dt0: number, frustum: THREE.Frustum): void {
    const dt = this.dtOverride ?? dt0;
    this.time += dt;
    this.frustum = frustum;
    // Keep shader times small (float32): move the base on every REBASE_S (fields rewrite once).
    if (needsRebase(this.time, this.base)) this.base = Math.floor(this.time);
    this.frame++;
    for (const t of this.tankList) t.begin(this.time, this.base);
    for (const s of this.soldierList) s.begin(this.time, this.base);
  }

  /**
   * Draw a live tank, truck or crew gun (and step its wheels, tracks and suspension). Guns pass
   * their elevation above the modelled one and their setup amount (trails open, 0..1).
   */
  drawTank(art: TankArt, id: number, x: number, y: number, z: number, heading: number, pitch: number, roll: number, scale: number, turretRel: number, recoil: number, color: THREE.Color, dt: number, gunElev = GUN_REST_ELEV, setup = 0): void {
    const p = this.pose;
    p.x = x; p.y = y; p.z = z; p.heading = heading; p.pitch = pitch; p.roll = roll; p.scale = scale;
    p.turretRel = turretRel; p.recoil = recoil; p.color = color; p.gunElev = gunElev; p.setup = setup;
    this.drawTankPosed(art, id, dt);
  }

  /**
   * Stage 10: the pose drawTankPosed draws. Hot callers fill it field by field (no doubles passed
   * as arguments, so nothing is boxed per vehicle), then call drawTankPosed.
   */
  tankPose(): TankPose {
    return this.pose;
  }
  /** 5.1: hardware size factor at a point under this frame's camera (lodTable.ts HARDWARE_BOOST). */
  hardwareScaleAt(x: number, y: number, z: number): number { return boostAt(ppmAt(this.lod, x, y, z), HARDWARE_BOOST, this.hardwareBoost); }
  /** 5.1: soldier size factor the shader gives a figure at a point under this frame's camera (lodTable.ts SOLDIER_BOOST). */
  soldierScaleAt(x: number, y: number, z: number): number { return boostAt(ppmAt(this.lod, x, y, z), SOLDIER_BOOST, this.boost); }

  /** drawTank with the pose already in tankPose() (its scale takes the hardware boost here). */
  drawTankPosed(art: TankArt, id: number, dt: number): void {
    this.pose.scale *= this.hardwareScaleAt(this.pose.x, this.pose.y, this.pose.z);
    // (a missile truck changes its model when the missile has gone)
    if (this.tankOfView.has(id) && this.tankOfView.get(id) !== art) this.forget(id);
    let m = this.motion.get(id);
    if (!m) {
      m = newTankMotion();
      this.motion.set(id, m);
      this.tankOfView.set(id, art);
    }
    const p = this.pose;
    // Parked vehicles keep their slot (tankFreeze.ts wakes them on any change).
    const f = (m.frozen ??= newFrozen());
    // Newly frozen vehicles join the sweep list; an already frozen one only marks itself seen.
    if (!drawVehicle(art, m, f, p, this.lod, this.viewVersion, dt, this.frame) && f.ok) this.frozenVehicles.track(f, art);
  }

  /** A tank drawn by this path died: leave its wreck. True if handled. */
  /**
   * Leave the wreck of vehicle `id`. `type` (stage 12): its unit type, so one that dies before its
   * view was ever drawn with the art (off screen, during a fast-forward) still gets its type's art
   * wreck. False: no art for it (the caller draws the 4.x wreck).
   */
  wreckTank(id: number, x: number, y: number, z: number, heading: number, pitch: number, roll: number, scale: number, type?: string): boolean {
    const art = this.tankOfView.get(id) ?? (type !== undefined ? this.tanks.get(type) : undefined);
    if (!art) return false;
    art.addWreck(this.time, x, y, z, heading, pitch, roll, scale * this.hardwareScaleAt(x, y, z), this.lod, this.frustum);
    return true;
  }

  forget(id: number): void {
    const m = this.motion.get(id);
    if (m?.frozen) this.frozenVehicles.drop(m.frozen);
    const q = this.squads.get(id);
    if (q) this.unfreezeGroup(q);
    this.motion.delete(id);
    this.tankOfView.delete(id);
    this.squads.delete(id);
    if (id === this.lastSquadId) this.lastSquad = null;
    this.forgetConvoy(id);
  }

  /** Motion id of truck `slot` (0 lead, 1 trailing) of unit `id`'s column: negative, never a unit id. */
  static convoyId(id: number, slot: number): number {
    return -(id * 2 + 1 + slot);
  }

  /** The column dismounted (or is gone): drop its two trucks' motion. */
  forgetConvoy(id: number): void {
    for (const slot of [0, 1]) {
      const m = this.motion.get(UnitArt.convoyId(id, slot));
      if (m?.frozen) this.frozenVehicles.drop(m.frozen);
      this.motion.delete(UnitArt.convoyId(id, slot));
      this.tankOfView.delete(UnitArt.convoyId(id, slot));
    }
  }

  /** Squad animation state (created on first sight, re-made if the squad grew). */
  private squad(id: number, n: number): SquadAnim {
    // Members of one squad come one after another: skip the map for the same squad.
    if (id === this.lastSquadId && this.lastSquad && this.lastSquad.tracks.n >= n) return this.lastSquad;
    let q = this.squads.get(id);
    if (!q || q.tracks.n < n) {
      q = { tracks: new AnimTracks(Math.max(n, 1)), lod: -1, traits: null, frozen: null, lodX: NaN, lodZ: NaN, lodView: -1, drawnKey: NaN, drawnN: -1, drawnLod: -1, drawnBase: NaN };
      this.squads.set(id, q);
    }
    this.lastSquadId = id;
    this.lastSquad = q;
    return q;
  }

  /** Level of detail for a squad this frame (one level per squad, chosen at its centre). */
  squadLod(art: SoldierArt, id: number, n: number, x: number, y: number, z: number): number {
    const q = this.squad(id, n);
    if (q.lodView === this.viewVersion && q.lodX === x && q.lodZ === z && q.lod >= 0) return q.lod;
    q.lod = art.lodAt(this.lod, x, y, z, q.lod);
    q.lodView = this.viewVersion; q.lodX = x; q.lodZ = z;
    return q.lod;
  }

  /**
   * Stage 12 (unit stamps): are all of unit `id`'s art instances in kept slots, drawn this frame?
   * Only then may the unit be skipped on later frames (nothing of it is re-appended).
   */
  allKept(id: number): boolean {
    let any = false;
    const q = this.squads.get(id);
    if (q) {
      if (!q.frozen || q.frozen.seen !== this.frame) return false;
      any = true;
    }
    // Index loop over the unit and its two convoy trucks (no array per call: units stage 12).
    for (let k = -1; k < 2; k++) {
      const m = this.motion.get(k < 0 ? id : UnitArt.convoyId(id, k));
      if (!m) continue;
      if (!m.frozen?.ok || m.frozen.seen !== this.frame) return false;
      any = true;
    }
    return any;
  }

  /** A skipped unit: its kept instances count as drawn this frame (the sweep keeps them). */
  touch(id: number): void {
    const q = this.squads.get(id);
    if (q?.frozen) q.frozen.seen = this.frame;
    for (let k = -1; k < 2; k++) {
      const f = this.motion.get(k < 0 ? id : UnitArt.convoyId(id, k))?.frozen;
      if (f?.ok) f.seen = this.frame;
    }
  }

  /** Bumped on a real camera change (see setView): a unit's stamped level holds while it and its place do. */
  get viewStamp(): number {
    return this.viewVersion;
  }

  /**
   * The levels unit `id`'s kept art would take at (x, y, z) under this frame's camera (squad and
   * vehicle levels, packed): part of the stamp, so a zoom across a level boundary redraws. 5.1: plus
   * half the boost ramp phase (lodTable.ts rampPhase) in the fraction, so a zoom that changes a
   * size or a squad's opening redraws it.
   */
  stampLevel(id: number, x: number, y: number, z: number): number {
    const q = this.squads.get(id);
    const sq = q?.frozen ? q.frozen.art.lodAt(this.lod, x, y, z, q.lod) : -1;
    const m = this.motion.get(id);
    const t = this.tankOfView.get(id);
    const vh = m && t ? t.lodAt(this.lod, x, y, z, m.lod) : -1;
    // A column's two trucks, each at its own place (their motion keeps it).
    let cv = 0;
    for (let k = 0; k < 2; k++) {
      const cm = this.motion.get(UnitArt.convoyId(id, k));
      const ct = this.tankOfView.get(UnitArt.convoyId(id, k));
      cv = cv * 16 + (cm && ct ? ct.lodAt(this.lod, cm.x, y, cm.z, cm.lod) + 1 : 0);
    }
    return ((sq + 1) * 16 + (vh + 1)) * 256 + cv + rampPhase(ppmAt(this.lod, x, y, z)) * 0.5;
  }

  /** The squad's level of detail this frame (squadLod), -1 if not picked yet. */
  squadLevel(id: number): number {
    return this.squads.get(id)?.lod ?? -1;
  }

  /** Kit variant of squad member k (see kits.ts); `soldierKey` is the 4.x model key of the squad's men. */
  static variant(art: SoldierArt, k: number, hasGunner: boolean, soldierKey = 'soldier', launcher = false): number {
    return kitVariant(art.variants, k, ROLE_OF[soldierKey] ?? 'rifle', hasGunner, launcher);
  }

  /**
   * Animate and draw squad member k at (x, y, z) facing `face`. `speed` is his own ground speed
   * (world m/s), `posture` comes from the squad layout, `firing` from the squad's last shot.
   */
  drawSoldier(art: SoldierArt, id: number, n: number, k: number, x: number, y: number, z: number, fc: number, fs: number, posture: PoseInput['posture'], speed: number, firing: boolean, variant: number, color: THREE.Color, scale: number, seed: number): void {
    this.drawSoldierAt(art, id, n, k, this.member(x, y, z, fc, fs, speed), 0, posture, firing, variant, color, scale, seed);
  }

  /** drawSoldier with soldier k's x, y, z, cos, sin, -, speed at buf[d..] (no boxed doubles). */
  drawSoldierAt(art: SoldierArt, id: number, n: number, k: number, buf: Float64Array, d: number, posture: PoseInput['posture'], firing: boolean, variant: number, color: THREE.Color, scale: number, seed: number): void {
    const q = this.squad(id, n);
    // Drawn soldier by soldier (moving, or a caller without a cache): any kept group is stale.
    if (q.frozen) this.unfreezeGroup(q);
    this.drawInAt(art, q, k, buf, d, posture, firing, variant, color, scale, seed);
  }

  /** The argument-style API's values into the scratch member buffer. */
  private member(x: number, y: number, z: number, fc: number, fs: number, speed: number): Float64Array {
    const b = this.memberIn;
    b[0] = x; b[1] = y; b[2] = z; b[3] = fc; b[4] = fs; b[6] = speed;
    return b;
  }

  /** Draw soldier k of a group being frozen (groupStart ... freezeGroup): drawSoldier keeping the block. */
  drawGroupMember(art: SoldierArt, id: number, n: number, k: number, x: number, y: number, z: number, fc: number, fs: number, posture: PoseInput['posture'], speed: number, variant: number, color: THREE.Color, scale: number, seed: number, firing = false): void {
    this.drawGroupMemberAt(art, id, n, k, this.member(x, y, z, fc, fs, speed), 0, posture, variant, color, scale, seed, firing);
  }

  /** drawGroupMember from a member buffer (see drawSoldierAt). */
  drawGroupMemberAt(art: SoldierArt, id: number, n: number, k: number, buf: Float64Array, d: number, posture: PoseInput['posture'], variant: number, color: THREE.Color, scale: number, seed: number, firing = false): void {
    this.drawInAt(art, this.squad(id, n), k, buf, d, posture, firing, variant, color, scale, seed);
  }

  /** Advance soldier k's clip clock (animClips.advanceClip; his speed is in poseIn); returns his traits. */
  private advance(art: SoldierArt, q: SquadAnim, k: number, posture: PoseInput['posture'], firing: boolean, scale: number, seed: number): Traits {
    const p = this.poseIn;
    p.posture = posture; p.firing = firing;
    const tr = q.tracks;
    const t = (q.traits ??= squadTraits(seed, tr.n))[k] as Traits;
    // Each soldier has his own idle stance, and his own pace in the non-moving loops; the clip
    // choice itself is skipped while his inputs hold (animClips.advanceClip).
    const h = seed * 0.6180339 + k * 0.381966;
    const a = this.advIn;
    a[0] = this.time; a[1] = t.rate; a[2] = scale; a[3] = h - Math.floor(h);
    advanceClipIn(art, tr, k, p, t.idle, a);
    return t;
  }

  /** Advance soldier k from buf[d..] and leave his place and facing in `placed`; returns his traits. */
  private placeAt(art: SoldierArt, q: SquadAnim, k: number, buf: Float64Array, d: number, posture: PoseInput['posture'], firing: boolean, scale: number, seed: number): Traits {
    const speed = buf[d + 6];
    this.poseIn.speed = speed;
    const t = this.advance(art, q, k, posture, firing, scale, seed);
    // Standing, kneeling or prone, nobody faces exactly the squad's way.
    const fc = buf[d + 3];
    const fs = buf[d + 4];
    const still = speed <= MOVE_SPEED;
    const p = this.placed;
    p[0] = buf[d]; p[1] = buf[d + 1]; p[2] = buf[d + 2];
    p[3] = still ? fc * t.yc - fs * t.ys : fc;
    p[4] = still ? fs * t.yc + fc * t.ys : fs;
    return t;
  }

  private drawInAt(art: SoldierArt, q: SquadAnim, k: number, buf: Float64Array, d: number, posture: PoseInput['posture'], firing: boolean, variant: number, color: THREE.Color, scale: number, seed: number): void {
    const t = this.placeAt(art, q, k, buf, d, posture, firing, scale, seed);
    // A caller that skipped squadLod this squad's first frame gets the level at this soldier.
    if (q.lod < 0) q.lod = art.lodAt(this.lod, buf[d], buf[d + 1], buf[d + 2], -1);
    art.pushPlaced(q.lod, this.placed, scale, q.tracks, k, variant, color, t);
  }

  /**
   * A static squad (nobody moving, nothing changed since last frame): redraw from the view's
   * cached positions, facings and postures (UnitViews writes them on the full path).
   */
  drawCachedSquad(art: SoldierArt, v: UnitView, n: number, firing: number, seed: number, launcher: boolean): void {
    const S = SOLDIER_SCALE;
    const gunner = v.spec.gunner !== null;
    const q = this.squad(v.id, n);
    const key = launcher ? firing + 0.5 : firing; // bit k: man k shoots
    if (this.reuseGroup(art, v.id, n, key)) return;
    const start = this.groupStartOf(art, v, n);
    const c = v.cache;
    for (let k = 0; k < n; k++) {
      const o = k * 16;
      const b = this.memberIn;
      b[0] = c[o + 12]; b[1] = c[o + 13]; b[2] = c[o + 14]; b[3] = c[o + 10] / S; b[4] = -c[o + 8] / S; b[6] = 0;
      this.drawInAt(art, q, k, b, 0, POSTURES[v.cacheKneel[k]] ?? 'stand', ((firing >> k) & 1) === 1, UnitArt.variant(art, k, gunner, v.spec.soldier, launcher), v.color, S, seed);
    }
    this.freezeGroup(art, v.id, n, key, start);
  }

  /**
   * A settled group (every clip a loop or a held pose, clocks in the shader) does not change its
   * instance data from frame to frame: while `key` holds, the last frame's block is appended as
   * it is. False: draw it (groupStart, draw each, freezeGroup).
   */
  reuseGroup(art: SoldierArt, id: number, n: number, key: number): boolean {
    const q = this.squads.get(id);
    const f = q?.frozen;
    if (!q || !f) return false;
    if (f.half || f.n !== n || f.lod !== q.lod || f.key !== key || f.base !== this.base || f.art !== art) {
      // Woken: the kept slots go at this frame's end; the caller draws it fresh.
      this.unfreezeGroup(q);
      return false;
    }
    f.seen = this.frame;
    return true;
  }

  /** Free a squad's kept slots (woke, moved, died, left the view, shadows switched). */
  private unfreezeGroup(q: SquadAnim): void {
    const f = q.frozen;
    if (!f) return;
    f.art.releaseGroup(f.slots);
    this.frozenGroups.delete(f);
    q.frozen = null;
  }

  /** Where the group's first soldier will land this frame (fixes its level if not set yet). */
  /** squadLod at the view's place (no double arguments on the per-squad path; stage 12). */
  squadLodOf(art: SoldierArt, v: PlacedView, n: number): number {
    const q = this.squad(v.id, n);
    if (q.lodView === this.viewVersion && q.lodX === v.x && q.lodZ === v.z && q.lod >= 0) return q.lod;
    q.lod = art.lodAt(this.lod, v.x, v.y, v.z, q.lod);
    q.lodView = this.viewVersion; q.lodX = v.x; q.lodZ = v.z;
    return q.lod;
  }

  /** groupStart at the view's place (see squadLodOf). */
  groupStartOf(art: SoldierArt, v: PlacedView, n: number): number {
    const q = this.squad(v.id, n);
    if (q.lod < 0) q.lod = art.lodAt(this.lod, v.x, v.y, v.z, -1);
    this.groupProxyStart = art.proxyFilled();
    return art.filled(q.lod);
  }

  groupStart(art: SoldierArt, id: number, n: number, x: number, y: number, z: number): number {
    const q = this.squad(id, n);
    if (q.lod < 0) q.lod = art.lodAt(this.lod, x, y, z, -1);
    this.groupProxyStart = art.proxyFilled();
    return art.filled(q.lod);
  }

  /**
   * After drawing the group's n soldiers from `start`: keep them for reuseGroup if settled and
   * drawn from the same key as the draw before. A group whose key changes every frame (drifting
   * places, a turning gun) is never kept, so it costs no keep / release / compaction churn.
   */
  freezeGroup(art: SoldierArt, id: number, n: number, key: number, start: number): void {
    const q = this.squad(id, n);
    this.unfreezeGroup(q);
    const repeat = key === q.drawnKey && n === q.drawnN && q.lod === q.drawnLod && this.base === q.drawnBase;
    q.drawnKey = key; q.drawnN = n; q.drawnLod = q.lod; q.drawnBase = this.base;
    if (!repeat || !settled(q.tracks, n)) return;
    const f: Frozen = { slots: art.keepGroup(q.lod, start, this.groupProxyStart, n), art, owner: q, n, lod: q.lod, key, base: this.base, seen: this.frame, half: false, clockVer: null };
    q.frozen = f;
    this.frozenGroups.add(f);
  }

  /**
   * Stage 9: a moving squad at level HALF_LOD or coarser (the caller checks the level, the war
   * running and the squad not selected). Its soldiers keep their slots; on alternate frames
   * (staggered by squad id, so half the squads work each frame) they are rewritten in place
   * ('rewrite': rewriteMember for each), on the others nothing is done ('skip': the instances
   * stand, the clips run in the shader). Anything else that changes the instances (no kept half
   * group yet, a level change, a casualty, firing starting or stopping (`key`), a clock rebase,
   * another asset) answers 'draw' that frame: groupStart, drawGroupMember for each, keepHalf.
   */
  halfStep(art: SoldierArt, id: number, n: number, key: number, half = true): HalfMode {
    const q = this.squad(id, n);
    const f = q.frozen;
    if (!f || !f.half || f.n !== n || f.lod !== q.lod || f.key !== key || f.base !== this.base || f.art !== art) {
      this.unfreezeGroup(q);
      return 'draw';
    }
    f.seen = this.frame;
    return !half || ((this.frame + id) & 1) === 0 ? 'rewrite' : 'skip';
  }

  /** After a 'draw' half step: keep the n soldiers drawn from `start` for half-rate rewriting. */
  keepHalf(art: SoldierArt, id: number, n: number, key: number, start: number): void {
    const q = this.squad(id, n);
    this.unfreezeGroup(q);
    const f: Frozen = { slots: art.keepGroup(q.lod, start, this.groupProxyStart, n), art, owner: q, n, lod: q.lod, key, base: this.base, seen: this.frame, half: true, clockVer: q.tracks.ver.slice(0, n) };
    q.frozen = f;
    this.frozenGroups.add(f);
  }

  /** A 'rewrite' half step: soldier k advanced and rewritten in his kept slot. */
  rewriteMember(art: SoldierArt, id: number, n: number, k: number, x: number, y: number, z: number, fc: number, fs: number, posture: PoseInput['posture'], speed: number, variant: number, color: THREE.Color, scale: number, seed: number, firing = false): void {
    this.rewriteMemberAt(art, id, n, k, this.member(x, y, z, fc, fs, speed), 0, posture, variant, color, scale, seed, firing);
  }

  /** rewriteMember from a member buffer (see drawSoldierAt). */
  /**
   * Variant A (stage 12): between its full updates a moving L2 squad's kept soldiers walk on as they
   * were walking: soldier k's place shifts by (d[2k], d[2k + 1]). False when the squad has no valid
   * kept half-rate group (the caller then takes the full path).
   */
  shiftSquad(art: SoldierArt, id: number, n: number, d: Float64Array): boolean {
    const q = this.squads.get(id);
    const f = q?.frozen;
    if (!q || !f || !f.half || f.n !== n || f.lod !== q.lod || f.base !== this.base || f.art !== art) return false;
    f.seen = this.frame;
    const g = f.slots;
    for (let k = 0; k < n; k++) {
      art.shiftPlaceAt(g.layer, g.main[k].index, d, k * 2);
      if (g.proxyLayer) art.shiftPlaceAt(g.proxyLayer, g.proxy[k].index, d, k * 2);
    }
    return true;
  }

  rewriteMemberAt(art: SoldierArt, id: number, n: number, k: number, buf: Float64Array, d: number, posture: PoseInput['posture'], variant: number, _color: THREE.Color, scale: number, seed: number, firing = false): void {
    const q = this.squad(id, n);
    const f = q.frozen!;
    this.placeAt(art, q, k, buf, d, posture, firing, scale, seed);
    // Stage 11: the place every time, the clocks only when they changed.
    const g = f.slots;
    const i = g.main[k].index;
    art.rewritePlaceAt(g.layer, i, this.placed);
    if (g.proxyLayer) art.rewritePlaceAt(g.proxyLayer, g.proxy[k].index, this.placed);
    const ver = q.tracks.ver[k];
    if (f.clockVer && f.clockVer[k] !== ver) {
      art.rewriteClocksAt(g.layer, i, q.tracks, k, variant);
      if (g.proxyLayer) art.rewriteClocksAt(g.proxyLayer, g.proxy[k].index, q.tracks, k, variant);
      f.clockVer[k] = ver;
    }
  }

  /** Drop a group's kept slots (it moved or changed). */
  thaw(id: number): void {
    const q = this.squads.get(id);
    if (q) this.unfreezeGroup(q);
  }

  /** Squad member k fell at (x, y, z): leave a corpse playing a death clip. */
  /** `keepOut` (optional): more ground the body may not land on (a Desant rider: the tank's hull). */
  killSoldier(art: SoldierArt, id: number, k: number, x: number, y: number, z: number, face: number, scale: number, color: THREE.Color, variant: number, seed: number, keepOut: BlockedAt | null = null): void {
    const q = this.squads.get(id);
    const blast = this.blasts.near(x, z, this.time);
    // Stage 12: a seeded fall angle, spot off the slot and hashed pose (corpseVariety.ts).
    const g = this.corpseGround;
    const p = this.fall;
    if (CORPSE_VARIETY) {
      const gb = g ? g.blocked : null;
      const blocked: BlockedAt | null = keepOut ? (bx, bz) => keepOut(bx, bz) || (gb !== null && gb(bx, bz)) : gb;
      fallPose(seed, x, z, face, blast, blocked, p);
      // Off a heap: the nearest free spot within 1.5 m (stage 12).
      spreadSpot(seed, (sx, sz) => art.corpses.crowdedAt(sx, sz, BODY_GAP), blocked, p);
    }
    else {
      // `?corpsevar=off` (A/B): the 4.x-era fall: on the slot, facing as he stood, poses by seed parity.
      p.x = x; p.z = z; p.face = face; p.pick = seed & 1;
    }
    const death: ClipName = CORPSE_VARIETY ? deathClipFor(seed, blast !== null) : blast ? 'deathBlast' : p.pick === 0 ? 'deathA' : 'deathB';
    // Keep the caller's height offset over the ground (crew bodies are lifted) at the new spot.
    const py = g && (p.x !== x || p.z !== z) ? y + g.height(p.x, p.z) - g.height(x, z) : y;
    const t = q?.traits?.[k] ?? soldierTraits(seed, k, newTraits());
    // Falls differ in speed from man to man (0.85..1.15).
    art.addCorpse(this.time, p.x, py, p.z, Math.cos(p.face), Math.sin(p.face), scale, death, t.rate, q && k < q.tracks.n ? q.tracks : null, k, color, variant, t, this.lod, this.frustum);
  }

  /** Remember an explosion (blast deaths nearby in the next moment). */
  noteExplosion(x: number, z: number, radius: number): void {
    this.blasts.note(x, z, radius, this.time);
  }

  end(dt0: number, frustum: THREE.Frustum): void {
    const dt = this.dtOverride ?? dt0;
    this.labHook?.(this, dt);
    // Kept groups and vehicles not drawn this frame (culled, hidden, dead) give their slots back
    // before the layers settle.
    for (const f of this.frozenGroups) if (f.seen !== this.frame) this.unfreezeGroup(f.owner);
    this.frozenVehicles.sweep(this.frame);
    for (const t of this.tankList) t.end(this.time, frustum, this.lod);
    for (const s of this.soldierList) s.end(this.time, frustum, this.lod);
  }

  /**
   * Capture pin (scripts/perceptual-freeze.mjs): every soldier's looped clip shows phase `t` s with
   * no blend in progress, so paused A/B pages match on idle animation; null releases it. Kept groups
   * go back to fresh drawing so their records are packed with the pin.
   */
  setAnimTime(t: number | null): void {
    for (const s of this.soldierList) s.loopPin = t;
    for (const f of [...this.frozenGroups]) this.unfreezeGroup(f.owner);
  }

  setSoldierShadows(on: boolean): void {
    // The renderer calls this every frame: act only on a change. Kept groups carry (or lack)
    // shadow-proxy copies, so a change sends them back to fresh drawing.
    if (on === this.soldierShadows) return;
    this.soldierShadows = on;
    for (const f of [...this.frozenGroups]) this.unfreezeGroup(f.owner);
    for (const s of this.soldierList) s.shadows = on;
  }

  private vehicleShadows = true;

  /** Vehicle and wreck shadow casting (stage 12, far zooms off; acts on a change; new types inherit it). */
  setVehicleShadows(on: boolean): void {
    if (on === this.vehicleShadows) return;
    this.vehicleShadows = on;
    for (const t of this.tankList) t.shadows = on;
  }

  set soldiersVisible(on: boolean) {
    for (const s of this.soldierList) s.visible = on;
  }

  /** Stats for the lab / perf scripts. */
  stats(): Record<string, number> {
    let corpses = 0;
    let wrecks = 0;
    for (const s of this.soldierList) corpses += s.corpseCount;
    for (const t of this.tankList) wrecks += t.wreckCount;
    return { tanks: this.motion.size, squads: this.squads.size, corpses, wrecks };
  }

  clearDead(): void {
    for (const s of this.soldierList) s.clearCorpses();
    for (const t of this.tankList) t.clearWrecks();
  }
}

function newTraits(): Traits {
  return { idle: 0, rate: 1, yaw: 0, shade: 1, dirt: 0, height: 1, build: 1, yc: 1, ys: 0 };
}

/** Traits of every member of a squad (once per squad). */
function squadTraits(seed: number, n: number): Traits[] {
  const out: Traits[] = [];
  for (let k = 0; k < n; k++) {
    const t = soldierTraits(seed, k, newTraits()) as Traits;
    t.yc = Math.cos(t.yaw);
    t.ys = Math.sin(t.yaw);
    out.push(t);
  }
  return out;
}
