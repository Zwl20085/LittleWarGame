import * as THREE from 'three';
import type { Terrain } from '../sim/terrain';
import type { V2 } from '../sim/vec';
import { fieldWorkParts } from './fieldWorkParts';
import { InstanceBatch, tintedMaterial, trs } from './instancing';
import { DiffBatch } from './diffBatch';
import { mergeGeometries } from 'three/examples/jsm/utils/BufferGeometryUtils.js';
import { sharedStructureParts, structureKind, type StructureKindDef } from './structureKinds';
import { FortArt } from './fortArt/fortArt';
import { fortArtEnabled } from './fortArt/manifest';
import { artStep, fortState, type FortState } from './fortArt/stages';
import type { LoaderDeps } from './units/assetLoader';
import type { InstanceLayer } from './units/instanceLayer';
import type { Slot } from './units/slotRegion';

/**
 * Built structures — 2.0 pillboxes (炮楼) and bunkers (堡垒), and any kind registered in
 * structureKinds (2.2 hook for economic buildings and town depots): every one drawn through
 * shared InstancedMeshes, one per kind and part (body, roof, skirt) plus a shared footing,
 * rubble and pennant batch. Construction shows foundation → walls rising → roof; damage darkens
 * the instance; a destroyed structure leaves rubble for a while. Instances are refilled only
 * when a cheap per-frame signature (ids, progress step, damage step, owner) changes.
 *
 * 5.0 (trains and fortifications): kinds with an authored asset (fortArt/: pillbox, bunker and
 * the economy buildings) are drawn from it instead: the finished model clipped at the build
 * height while building, with its formwork; its dressing once complete; soot and spalling by
 * damage; an authored ruin; a level of detail per structure from the camera (`setView`).
 * `?forts=old` keeps the 4.x parts for every kind; `setArtEnabled` switches at run time (A/B).
 */
const STEPS = 24;
const RUIN_SECONDS = 90;
/** Construction stages (progress): footing only below `walls`; roof from `roof`. */
const STAGE = { walls: 0.15, roof: 0.85 } as const;
/** Concrete shade by damage (hp ratio ≥ 0.66 / ≥ 0.33 / below). */
const SHADE = [1, 0.82, 0.64] as const;

/** What StructureViews needs of a structure (the sim's Fort satisfies it; so can new records). */
export interface StructureRecord {
  readonly id: number;
  readonly kind: string;
  readonly pos: V2;
  /** Facing (radians, sim convention); 0 when the structure has none. */
  readonly facing?: number;
  /** Construction progress 0..1 (1 = complete). */
  readonly progress: number;
  readonly hp: number;
  readonly maxHp: number;
  readonly owner: number;
  /** A destroyed structure whose ruin stays until the record goes (economic buildings). */
  readonly ruined?: boolean;
}

interface Known {
  rec: StructureRecord;
  def: StructureKindDef;
  seen: number;
  ruinUntil: number;
  /** Authored drawing as last laid (5.0): what it was laid for, and its instance data, reused while unchanged. */
  art: ArtCache | null;
}

interface ArtCache {
  key: number;
  readonly m: Float32Array;
  readonly st: { mode: FortState['mode']; clip: number; damage: FortState['damage'] };
  lvl: number;
  site: boolean;
  /** Pennant matrix, when the complete structure carries the authored one. */
  flag: Float32Array | null;
  /** Where it is kept (5.0 stage 5): its slot in its layer, and its pennant's. */
  layer: InstanceLayer | null;
  slot: Slot | null;
  flagLayer: InstanceLayer | null;
  flagSlot: Slot | null;
}

interface KindBatches {
  readonly body: InstanceBatch;
  readonly roof: InstanceBatch | null;
  readonly skirt: InstanceBatch | null;
  readonly scaffold: InstanceBatch | null;
  readonly ruin: InstanceBatch | null;
  /** Phase 1a: body and roof of a finished structure merged (one draw call instead of two). */
  readonly whole: InstanceBatch | null;
}

/**
 * Body (unit height, scaled to `height`) and roof (on top) of a finished structure as one
 * geometry, in the frame of the body instance (origin at the body's base): the same triangles
 * draw() places with two instances. Null when the parts cannot be merged as they are.
 */
export function wholeGeometry(def: StructureKindDef): THREE.BufferGeometry | null {
  if (!def.roof) return null;
  const body = def.body.clone().scale(1, def.height, 1);
  // draw(): body at ground - 0.05, roof at ground + height.
  const roof = def.roof.clone().translate(0, def.height + 0.05, 0);
  const merged = mergeGeometries([body, roof], false);
  body.dispose();
  roof.dispose();
  return merged;
}

const _m = new THREE.Matrix4();
const _c = new THREE.Color();
const _fc = new THREE.Color();

export class StructureViews {
  readonly group = new THREE.Group();
  /** Live construction sites (for work dust), first `siteCount` valid. */
  readonly sites: THREE.Vector3[] = [];
  siteCount = 0;
  private readonly mat = new THREE.MeshStandardMaterial({ vertexColors: true, roughness: 0.95, metalness: 0.02 });
  private readonly kinds = new Map<string, KindBatches>();
  private readonly footing: InstanceBatch;
  private readonly rubble: InstanceBatch;
  private readonly flags: InstanceBatch;
  private readonly known = new Map<number, Known>();
  private frame = 0;
  private sig = NaN;
  /** 5.0 authored structures (null with `?forts=old`). */
  readonly art: FortArt | null;
  private artOn = true;
  private readonly levels = new Map<number, number>();
  /** Authored structures in (or near) the view; the others are not drawn (5.0). */
  private readonly inView = new Map<number, boolean>();
  private readonly frustum = new THREE.Frustum();
  private readonly _pv = new THREE.Matrix4();
  private readonly _sphere = new THREE.Sphere();
  private readonly tints = new Map<number, THREE.Color>();
  private readonly artDefs = new Map<string, StructureKindDef>();
  /** Bytes the authored layers would upload now (pending ranges), cleared by the call (tests, profile). */
  takeUploadBytes(): number {
    return this.art?.takeUploadBytes() ?? 0;
  }

  /** Rebuilds (frames whose picture changed) and structures laid anew in them (tests, profile). */
  readonly stats = { rebuilds: 0, laid: 0 };
  /** Resolves when the authored art has loaded (or failed). */
  readonly ready: Promise<void>;

  /** `merge` (Phase 1a diet; the renderer passes it): finished structures drawn through the merged batch. */
  constructor(private readonly terrain: Terrain, private readonly colorOf: (owner: number) => string, private readonly merge = false, art = typeof location !== 'undefined' && fortArtEnabled(location.search), artDeps?: LoaderDeps, artBase?: string) {
    this.art = art ? new FortArt() : null;
    this.group.name = 'structures';
    this.ready = Promise.resolve();
    if (this.art) {
      this.group.add(this.art.group);
      this.ready = this.art.load(artDeps, artBase).then(() => {
        if (this.art?.errors.length) console.warn(`[structures] 4.x drawing kept for: ${this.art.errors.join('; ')}`);
        this.sig = NaN;
      });
    }
    const shared = sharedStructureParts();
    this.footing = new DiffBatch(this.group, shared.footing, this.mat, 8).named('structures:footing');
    this.rubble = new DiffBatch(this.group, shared.rubble, this.mat, 8).named('structures:rubble');
    this.flags = new DiffBatch(this.group, fieldWorkParts().pennant, tintedMaterial(0.85, 0.02), 16).named('structures:flags');
  }

  private batchesOf(kind: string, def: StructureKindDef): KindBatches {
    let k = this.kinds.get(kind);
    if (!k) {
      const mk = (g: THREE.BufferGeometry | undefined, part: string): InstanceBatch | null => (g ? new DiffBatch(this.group, g, this.mat, 8).named(`structures:${kind}:${part}`) : null);
      k = { body: mk(def.body, 'body')!, roof: mk(def.roof, 'roof'), skirt: mk(def.skirt, 'skirt'), scaffold: mk(def.scaffold, 'scaffold'), ruin: mk(def.ruin, 'ruin'), whole: this.merge ? mk(wholeGeometry(def) ?? undefined, 'whole') : null };
      this.kinds.set(kind, k);
    }
    return k;
  }

  private batches(): InstanceBatch[] {
    const out = [this.footing, this.rubble, this.flags];
    for (const k of this.kinds.values()) for (const b of [k.body, k.roof, k.skirt, k.scaffold, k.ruin, k.whole]) if (b) out.push(b);
    return out;
  }

  /**
   * Per frame: signature check; instances are rebuilt only when something visible changed.
   * Records of kinds without a registered definition (trenches, sandbags…) are ignored.
   */
  sync(records: readonly StructureRecord[], time: number): void {
    const f = ++this.frame;
    let h = 2166136261;
    for (const rec of records) {
      const def = structureKind(rec.kind) ?? this.artOnlyDef(rec.kind);
      if (!def) continue;
      let k = this.known.get(rec.id);
      if (!k) {
        k = { rec, def, seen: f, ruinUntil: NaN, art: null };
        this.known.set(rec.id, k);
      }
      k.rec = rec;
      k.def = def;
      k.seen = f;
      if (rec.ruined) k.ruinUntil = Infinity;
      else if (rec.hp > 0) k.ruinUntil = NaN;
      else if (Number.isNaN(k.ruinUntil) || k.ruinUntil === Infinity) k.ruinUntil = time + RUIN_SECONDS;
      const art = this.useArt(rec.kind);
      h = mix(mix(mix(mix(mix(mix(h, rec.id), art ? artStep(rec.progress) + 100 : stepOf(rec.progress)), damageStep(rec)), rec.owner), rec.ruined ? 1 : 0), art ? (this.levels.get(rec.id) ?? 0) + (this.inView.get(rec.id) === false ? 8 : 0) : 0);
    }
    this.art?.beginEdits();
    for (const [id, k] of this.known) {
      // An art-only kind whose art was switched off: the renderer draws its 4.x model again.
      if (!this.useArt(k.rec.kind) && !structureKind(k.rec.kind)) {
        this.dropArt(k);
        this.known.delete(id);
        h = mix(h, id);
        continue;
      }
      if (k.seen !== f && (Number.isNaN(k.ruinUntil) || k.ruinUntil === Infinity)) k.ruinUntil = k.rec.progress > 0.3 ? time + RUIN_SECONDS : time;
      if (!Number.isNaN(k.ruinUntil) && time > k.ruinUntil) {
        this.dropArt(k);
        this.known.delete(id);
        this.levels.delete(id);
        this.inView.delete(id);
        continue;
      }
      if (k.seen !== f) h = mix(mix(h, id), 7);
    }
    h = mix(h, this.known.size);
    if (h === this.sig) {
      this.art?.endEdits();
      return;
    }
    this.sig = h;
    this.stats.rebuilds++;
    this.rebuild();
  }

  private rebuild(): void {
    // Batches for every known kind exist before begin(), so each is cleared and refilled.
    // (Only for kinds drawn the 4.x way: an art-only kind has no 4.x parts, and its placeholder
    // definition has no geometry to draw; an empty-geometry batch made the GL draw with no vertex count.)
    for (const k of this.known.values()) if (!this.useArt(k.rec.kind)) this.batchesOf(k.rec.kind, k.def);
    const all = this.batches();
    for (const b of all) b.begin();
    this.siteCount = 0;
    for (const k of this.known.values()) {
      if (this.useArt(k.rec.kind)) this.drawArt(k, !Number.isNaN(k.ruinUntil));
      else this.draw(k.rec, k.def, !Number.isNaN(k.ruinUntil));
    }
    // Authored structures are kept in their slots: only the ones changed this time upload.
    this.art?.endEdits();
    for (const b of all) b.end();
  }

  /** The kind is drawn from an authored asset (loaded, and the art switched on). */
  private useArt(kind: string): boolean {
    return this.artOn && this.art !== null && this.art.has(kind);
  }

  /** Release a structure's kept slots (it is gone, or out of view). */
  private dropArt(kn: Known): void {
    const c = kn.art;
    const art = this.art;
    if (!c || !art) return;
    if (c.slot && c.layer) art.release(c.layer, c.slot);
    if (c.flagSlot && c.flagLayer) art.release(c.flagLayer, c.flagSlot);
    c.slot = c.flagSlot = null;
    c.layer = c.flagLayer = null;
  }

  private drawArt(kn: Known, ruined: boolean): void {
    const art = this.art!;
    const rec = kn.rec;
    const def = kn.def;
    const k = art.kindDef(rec.kind)!;
    if (this.inView.get(rec.id) === false) {
      this.dropArt(kn);
      return;
    }
    const x = rec.pos.x;
    const z = rec.pos.z;
    // Re-laid only when what it is drawn for changed (stage, damage, ruin, level, owner, place);
    // otherwise it stays in its kept slot untouched (no terrain read, no matrix, no upload).
    const prevLvl = this.levels.get(rec.id);
    const key = prevLvl === undefined ? NaN : artKey(rec, ruined, prevLvl);
    let c = kn.art;
    if (!c || c.key !== key || !c.slot) {
      this.stats.laid++;
      const tint = this.tintOf(rec.owner);
      const seed = ((rec.id * 0.6180339) % 1 + 1) % 1;
      const y = this.terrain.heightAt(x, z);
      const facing = rec.facing ?? 0;
      const st = fortState(rec, ruined, k);
      const lvl = prevLvl ?? art.level(rec.kind, x, y, z, -1);
      this.levels.set(rec.id, lvl);
      if (!c) c = kn.art = { key, m: new Float32Array(16), st: { mode: st.mode, clip: st.clip, damage: st.damage }, lvl, site: false, flag: null, layer: null, slot: null, flagLayer: null, flagSlot: null };
      c.key = artKey(rec, ruined, lvl);
      c.st.mode = st.mode;
      c.st.clip = st.clip;
      c.st.damage = st.damage;
      c.lvl = lvl;
      // Kinds sized by the rules (minefields) stretch the authored model to the record's footprint.
      const sx = k.footprint ? def.footprint.x / k.footprint[0] : 1;
      const sz = k.footprint ? def.footprint.z / k.footprint[1] : 1;
      trs(x, y, z, 0, -facing, 0, sx, 1, sz, _m).toArray(c.m);
      c.site = st.mode === 'site';
      const layer = art.layerFor(rec.kind, c.st, lvl);
      if (layer) {
        c.slot = art.place(layer, c.slot, c.layer, c.m, c.st, seed, tint);
        c.layer = layer;
      }
      c.flag = null;
      if (st.mode === 'complete' && def.flag && art.has(PENNANT)) {
        const px = x - Math.cos(facing) * def.flag.back;
        const pz = z - Math.sin(facing) * def.flag.back;
        c.flag = trs(px, y + def.flag.top, pz, 0, -facing, 0, 1, 1, 1, _m).toArray(c.flag ?? new Float32Array(16)) as unknown as Float32Array;
        const fl = art.layerFor(PENNANT, COMPLETE, 0);
        if (fl) {
          c.flagSlot = art.place(fl, c.flagSlot, c.flagLayer, c.flag, COMPLETE, 0, tint);
          c.flagLayer = fl;
        }
      } else if (c.flagSlot && c.flagLayer) {
        art.release(c.flagLayer, c.flagSlot);
        c.flagSlot = null;
        c.flagLayer = null;
      }
    }
    if (c.site) this.siteAt(x, c.m[13] + 1.5, z);
    if (c.st.mode === 'complete' && def.flag && !art.has(PENNANT)) {
      // 4.x pennant fallback (no authored pennant): refilled with the 4.x batches.
      const facing = rec.facing ?? 0;
      _fc.set(this.colorOf(rec.owner));
      trs(x - Math.cos(facing) * def.flag.back, c.m[13] + def.flag.top, z - Math.sin(facing) * def.flag.back, 0, -facing, 0, 0.8, 0.8, 0.8, _m);
      this.flags.push(_m, _fc);
    }
  }

  /**
   * Kinds no 4.x structure part exists for (the squad's field cover and the MG nest, drawn 4.x by
   * the renderer's fort models): drawn here only from an authored asset, with a definition made
   * from it. Undefined when the art does not draw the kind (the renderer keeps the 4.x model).
   */
  private artOnlyDef(kind: string): StructureKindDef | undefined {
    if (!this.useArt(kind)) return undefined;
    let d = this.artDefs.get(kind);
    if (!d) {
      const k = this.art!.kindDef(kind)!;
      const f = k.footprint ?? [6, 6];
      d = { body: EMPTY, height: k.top, footprint: { x: f[0], z: f[1] }, flag: null };
      this.artDefs.set(kind, d);
    }
    return d;
  }

  /** The kind is drawn by these views from an authored asset (the renderer then skips its 4.x model). */
  drawsKind(kind: string): boolean {
    return this.useArt(kind);
  }

  private tintOf(owner: number): THREE.Color {
    let c = this.tints.get(owner);
    if (!c) this.tints.set(owner, (c = new THREE.Color(this.colorOf(owner))));
    return c;
  }

  /**
   * Camera for the authored structures' levels of detail (5.0). Levels are re-picked only on a
   * real camera move; a changed level makes the next sync() rebuild.
   */
  setView(camera: THREE.Camera, ppm: number, targetDist: number): void {
    const art = this.art;
    if (!art || !this.artOn || !art.setView(camera, ppm, targetDist)) return;
    let changed = false;
    // Frustum (with a margin for shadows and tall chimneys): structures outside it are not drawn.
    camera.updateMatrixWorld();
    this.frustum.setFromProjectionMatrix(this._pv.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse));
    for (const k of this.known.values()) {
      if (!art.has(k.rec.kind)) continue;
      const x = k.rec.pos.x;
      const z = k.rec.pos.z;
      const y = this.terrain.heightAt(x, z);
      this._sphere.center.set(x, y, z);
      this._sphere.radius = Math.max(k.def.footprint.x, k.def.footprint.z) + CULL_MARGIN_M;
      const vis = this.frustum.intersectsSphere(this._sphere);
      if (this.inView.get(k.rec.id) !== vis) {
        this.inView.set(k.rec.id, vis);
        changed = true;
      }
      const prev = this.levels.get(k.rec.id) ?? -1;
      const lvl = art.level(k.rec.kind, x, y, z, prev);
      if (lvl !== prev) {
        this.levels.set(k.rec.id, lvl);
        changed = true;
      }
    }
    if (changed) this.sig = NaN;
  }

  /** Same-session A/B: authored structures (true) or the 4.x parts (false). */
  setArtEnabled(on: boolean): void {
    this.artOn = on;
    if (this.art) this.art.group.visible = on;
    this.sig = NaN;
  }

  private draw(rec: StructureRecord, def: StructureKindDef, ruined: boolean): void {
    const x = rec.pos.x;
    const z = rec.pos.z;
    const y = this.terrain.heightAt(x, z);
    const facing = rec.facing ?? 0;
    const yaw = -facing;
    const fp = def.footprint;
    const kb = this.batchesOf(rec.kind, def);
    if (ruined) {
      _c.setScalar(0.8);
      if (kb.ruin) {
        kb.ruin.push(trs(x, y - 0.05, z, 0, yaw, 0, 1, 1, 1, _m), WHITE);
        return;
      }
      const s = Math.max(fp.x, fp.z) / 3.2;
      this.rubble.push(trs(x, y, z, 0, yaw + rec.id, 0, s, 1, s, _m), _c);
      return;
    }
    const p = stepOf(rec.progress) / STEPS;
    _c.setScalar(SHADE[damageStep(rec)]);
    if (p < 1) {
      // Foundation slab with formwork while it is being built.
      this.footing.push(trs(x, y, z, 0, yaw, 0, fp.x + 0.8, 1, fp.z + 0.8, _m), WHITE);
      this.siteAt(x, y + 1.5, z);
    }
    if (p >= 1 && kb.whole) kb.whole.push(trs(x, y - 0.05, z, 0, yaw, 0, 1, 1, 1, _m), _c);
    else if (p >= STAGE.walls) {
      const wall = Math.min(1, (p - STAGE.walls) / (STAGE.roof - STAGE.walls));
      const hgt = def.height * Math.max(0.08, wall);
      kb.body.push(trs(x, y - 0.05, z, 0, yaw, 0, 1, hgt, 1, _m), _c);
      if (p < 1 && kb.scaffold) kb.scaffold.push(trs(x, y - 0.05, z, 0, yaw, 0, 1, 1, 1, _m), WHITE);
      if (p >= STAGE.roof && kb.roof) kb.roof.push(trs(x, y + hgt, z, 0, yaw, 0, 1, 1, 1, _m), _c);
    }
    if (p >= 1) {
      kb.skirt?.push(trs(x, y - 0.1, z, 0, yaw, 0, 1, 1, 1, _m), WHITE);
      if (def.flag) {
        _fc.set(this.colorOf(rec.owner));
        // Pennant at the rear of the roof.
        const px = x - Math.cos(facing) * def.flag.back;
        const pz = z - Math.sin(facing) * def.flag.back;
        this.flags.push(trs(px, y + def.flag.top, pz, 0, yaw, 0, 0.8, 0.8, 0.8, _m), _fc);
      }
    }
  }

  private siteAt(x: number, y: number, z: number): void {
    if (this.siteCount >= this.sites.length) this.sites.push(new THREE.Vector3());
    this.sites[this.siteCount++].set(x, y, z);
  }

  dispose(): void {
    for (const b of this.batches()) b.dispose();
    this.art?.dispose();
    this.group.removeFromParent();
  }
}

const WHITE = new THREE.Color(1, 1, 1);
const EMPTY = new THREE.BufferGeometry();
/** The owner pennant's asset kind, and the state it is drawn in. */
const PENNANT = 'pennant';
const COMPLETE = { mode: 'complete', clip: 1e4, damage: 0 } as const;
/** Culling margin (m) round a structure's footprint: its shadow and chimney can reach into view. */
const CULL_MARGIN_M = 30;

function stepOf(progress: number): number {
  return Math.max(1, Math.min(STEPS, Math.ceil(Math.max(0, progress) * STEPS)));
}

/** What an authored structure is drawn for (stage, damage, ruin, level, owner, place, facing). */
function artKey(rec: StructureRecord, ruined: boolean, lvl: number): number {
  return mix(mix(mix(mix(mix(mix(mix(2166136261, artStep(rec.progress)), damageStep(rec)), ruined ? 1 : 0), lvl), rec.owner), Math.round(rec.pos.x * 100)), Math.round(rec.pos.z * 100) + Math.round((rec.facing ?? 0) * 1000));
}

function damageStep(f: StructureRecord): 0 | 1 | 2 {
  const r = f.maxHp > 0 ? f.hp / f.maxHp : 1;
  return r >= 0.66 ? 0 : r >= 0.33 ? 1 : 2;
}

function mix(h: number, v: number): number {
  return Math.imul(h ^ (v | 0), 16777619) >>> 0;
}
