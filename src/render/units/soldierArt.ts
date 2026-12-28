import * as THREE from 'three';
import { ALIVE, AnimTracks, CLIP_INDEX, CLIP_NAMES, clipSeconds, clipTable, packAnim, type ClipName, type SoldierTraits } from './animClips';
import type { LoadedSoldier } from './assetLoader';
import { CorpseRecord } from './corpseRecord';
import { CORPSE_VARIETY } from './corpseVariety';
import { DeadField } from './deadField';
import { InstanceLayer } from './instanceLayer';
import type { Slot } from './slotRegion';
import { LONG_LIVES, type DeadLives } from './life';
import { pickLod, ppmAt, type LodView } from './lod';
import { CORPSE_LOD_PPM, SOLDIER_BOOST, type BoostRamp } from './lodTable';
import type { ClipDef } from './manifest';
import { A_CLOCK, A_PLACE, newVatClock, SOLDIER_ATTRS, vatMaterials, type VatClock } from './vatMaterial';

/**
 * Vertex-animated soldiers (5.0 Phase 4): one instanced layer per level of detail for the living,
 * refilled every frame (clip clocks run in the shader, so a soldier costs a copy of his clocks,
 * not clip maths), and a persistent field of corpses that play their death clip once and lie.
 * Corpses keep their distance level (coarser than the living, lodTable.ts CORPSE_LOD_PPM); past the cap the oldest sink away.
 * Nothing per corpse runs on the CPU while the camera is still.
 */

/** Sink of a corpse pushed out by the cap (s, model m), the cap, the culling radius. */
const CORPSE_SINK_S = 3;
const CORPSE_SINK_M = 0.5;
const MAX_CORPSES = 4000;
const CORPSE_RADIUS = 4;
/**
 * Per-area cap (stage 12): at most 10 bodies lie in one 8 m square; past that the oldest there
 * sink, one every 15 s, so a fought-over square stays heavily fought but is never a carpet.
 */
const CORPSE_AREA_CAP = { cell: 8, max: 10, gapS: 15 } as const;
/** From this level on a living man is posed on whole frames (20 a second), not between two: a step is under a pixel there. */
const STEP20_LOD = 2;
/** Shadow proxies shrink this far (model m) along the normal so they never shadow level 0. */
const PROXY_SHRINK = 0.025;

/**
 * Soldier matrix: T(x, y, z) · yaw (c, s) · scale, with `height` stretching y and `build` x and z
 * (per-soldier variety; the VAT pose is in model space, so the whole figure stretches).
 */
export function writeSoldierMatrix(te: Float32Array, o: number, x: number, y: number, z: number, c: number, s: number, scale: number, height: number, build: number): void {
  const sb = scale * build;
  const sh = scale * height;
  te[o] = c * sb; te[o + 1] = 0; te[o + 2] = s * sb; te[o + 3] = 0;
  te[o + 4] = 0; te[o + 5] = sh; te[o + 6] = 0; te[o + 7] = 0;
  te[o + 8] = -s * sb; te[o + 9] = 0; te[o + 10] = c * sb; te[o + 11] = 0;
  te[o + 12] = x; te[o + 13] = y; te[o + 14] = z; te[o + 15] = 1;
}

/** The persistent slots of a kept soldier group (and its shadow-proxy copies). */
export interface GroupSlots {
  readonly layer: InstanceLayer;
  readonly main: readonly Slot[];
  readonly proxyLayer: InstanceLayer | null;
  readonly proxy: readonly Slot[];
}

export class SoldierArt {
  readonly layers: InstanceLayer[];
  readonly clips: ClipDef[];
  readonly fps: number;
  readonly lodPpm: readonly number[];
  readonly variants: Readonly<Record<string, number>>;
  readonly clock: VatClock;
  readonly corpses: DeadField;
  /** Length of the `stop` clip (s): the follow-through before idling. */
  readonly stopSeconds: number;
  private readonly corpseLayers: InstanceLayer[];
  /** Level 0 casts its shadow through a shrunken level-1 proxy (same instance data). */
  private readonly proxy: InstanceLayer | null;
  private shadowOn = true;
  /** Debug (`?unitlod=N`, stage 12 look comparisons): every soldier at level N; -1 off. */
  private readonly forcedLod: number;
  /** Scratch place for the argument-style push / rewriteAt. */
  private readonly scratch = new Float64Array(5);
  /** Corpse records the field let go of, reused by the next deaths (stage 12: no allocation per body). */
  private readonly corpsePool: CorpseRecord[] = [];
  /** The fallen soldier's death clock and look, refilled per death (copied into his record). */
  private readonly deathTrack = new AnimTracks(1);
  private readonly deathLook = new Float64Array(7);
  private base = 0;
  /** Clock time `time - base` at this frame (for the loop pin). */
  private now = 0;
  /** Capture pin (setAnimTime): every looped clip shows phase `loopPin` s, blends done; null: live. */
  loopPin: number | null = null;

  constructor(parent: THREE.Object3D, readonly loaded: LoadedSoldier, lives: DeadLives = LONG_LIVES) {
    const a = loaded.asset;
    const forced = /[?&]unitlod=(\d)/.exec(typeof location === 'undefined' ? '' : location.search);
    this.forcedLod = forced ? Number(forced[1]) : -1;
    const clips = clipTable(a.clips);
    if (!clips) throw new Error(`${a.id}: clip set incomplete (need ${CLIP_NAMES.join(', ')})`);
    this.clips = clips;
    this.fps = a.fps;
    this.lodPpm = a.lodPpm;
    this.variants = a.variants;
    this.stopSeconds = clipSeconds(clips[CLIP_INDEX.stop], a.fps);
    this.clock = newVatClock(CORPSE_SINK_S, CORPSE_SINK_M);
    const src = (i: number) => ({ pos: loaded.lods[i].pos, nrm: loaded.lods[i].nrm, min: a.bounds.min, max: a.bounds.max, fps: a.fps });
    const mats = loaded.lods.map((_, i) => vatMaterials(`${a.id}-${i}`, src(i), loaded.atlas, loaded.dirt, this.clock, 0, i >= STEP20_LOD));
    // (a man falling is watched closer than that: the fallen step in whole frames only as the far figure)
    const deadMats = loaded.lods.map((_, i) => (i === STEP20_LOD ? vatMaterials(`${a.id}-dead-${i}`, src(i), loaded.atlas, loaded.dirt, this.clock) : mats[i]));
    // Matrix-less layers: the VAT shader composes the transform from the slim record (stage 11).
    const layer = (i: number, cap: number, name: string, m = mats) => new InstanceLayer(parent, loaded.lods[i].geometry.clone(), m[i].color, m[i].depth, SOLDIER_ATTRS, cap, true, { matrix: false, name });
    this.layers = loaded.lods.map((_, i) => layer(i, 256, `${a.id}-L${i}`));
    this.corpseLayers = loaded.lods.map((_, i) => layer(i, 256, `${a.id}-corpse-L${i}`, deadMats).persistent());
    // Corpses lie flat: their shadows are not worth a shadow-pass draw of thousands of bodies.
    for (const l of this.corpseLayers) l.shadow = false;
    const last = loaded.lods.length - 1;
    this.corpses = new DeadField(this.corpseLayers, CORPSE_LOD_PPM.slice(0, last), {
      life: lives.corpseS, cap: MAX_CORPSES, fadeS: CORPSE_SINK_S, radius: CORPSE_RADIUS, ...(CORPSE_VARIETY ? { areaCap: CORPSE_AREA_CAP } : {}),
      ...(lives.retireS !== undefined ? { retireAfter: lives.retireS, retireLod: last } : {}),
    }, (e) => { this.corpsePool.push(e as CorpseRecord); });
    if (loaded.lods[1]) {
      const pm = vatMaterials(`${a.id}-proxy`, src(1), loaded.atlas, loaded.dirt, this.clock, PROXY_SHRINK);
      this.proxy = new InstanceLayer(parent, loaded.lods[1].geometry.clone(), pm.color, pm.depth, SOLDIER_ATTRS, 256, true, { matrix: false, name: `${a.id}-shadowProxy` }).castOnlyShadows();
      this.layers[0].shadow = false;
    } else this.proxy = null;
  }

  clipIndex(name: ClipName): number {
    return CLIP_INDEX[name];
  }

  set shadows(on: boolean) {
    this.shadowOn = on;
    for (const l of this.layers) l.shadow = on;
    if (this.proxy) {
      this.layers[0].shadow = false;
      this.proxy.shadow = on;
    }
  }

  get shadows(): boolean {
    return this.shadowOn;
  }

  /** Soldiers hidden at the farthest zoom (counters only). */
  set visible(on: boolean) {
    this.corpses.setVisible(on);
  }

  /** Every instance layer (live, corpses, shadow proxy): the warm-up draws each once. */
  allLayers(): InstanceLayer[] {
    return [...this.layers, ...this.corpseLayers, ...(this.proxy ? [this.proxy] : [])];
  }

  /** Frame start: `time` absolute, `base` the clock base the shader times are relative to. */
  begin(time: number, base: number): void {
    this.base = base;
    this.now = time - base;
    this.clock.uTime.value = time - base;
    this.corpses.base = base;
    for (const l of this.layers) l.begin();
    this.proxy?.begin();
  }

  /** 5.1: the mid-zoom size boost under this frame's camera (lodTable.ts; the shader applies it per instance). */
  setBoost(view: LodView, factor: number, ramp: BoostRamp = SOLDIER_BOOST): void {
    this.clock.uBoost.value.set(view.k, factor - 1, Math.log(ramp.fullBelowPpm), Math.log(ramp.noneAbovePpm));
    this.clock.uLodEye.value.set(view.x, view.y, view.z, view.perspective ? 1 : 0);
  }

  lodAt(view: LodView, x: number, y: number, z: number, prev: number): number {
    if (this.forcedLod >= 0) return Math.min(this.forcedLod, this.layers.length - 1);
    return pickLod(ppmAt(view, x, y, z), this.lodPpm, prev);
  }

  /** Draw soldier k of a squad whose clocks are up to date. `c, s` = cos / sin of the facing. */
  push(lod: number, x: number, y: number, z: number, c: number, s: number, scale: number, tr: AnimTracks, k: number, variant: number, color: THREE.Color, traits: SoldierTraits): void {
    const p = this.scratch;
    p[0] = x; p[1] = y; p[2] = z; p[3] = c; p[4] = s;
    this.pushPlaced(lod, p, scale, tr, k, variant, color, traits);
  }

  /** push with (x, y, z, cos, sin) in `p` (stage 10: no boxed doubles on the per-soldier path). */
  pushPlaced(lod: number, p: Float64Array, scale: number, tr: AnimTracks, k: number, variant: number, color: THREE.Color, traits: SoldierTraits): void {
    const layer = this.layers[Math.min(lod, this.layers.length - 1)];
    this.write(layer, layer.add(), lod, p, scale, tr, k, variant, color, traits);
  }

  /**
   * Rewrite kept soldier instance `i` of `layer` in place (stage 9 half-rate squads, levels with
   * no shadow proxy); the layer uploads it at its end().
   */
  rewriteAt(layer: InstanceLayer, i: number, x: number, y: number, z: number, c: number, s: number, scale: number, tr: AnimTracks, k: number, variant: number, color: THREE.Color, traits: SoldierTraits): void {
    const p = this.scratch;
    p[0] = x; p[1] = y; p[2] = z; p[3] = c; p[4] = s;
    this.rewritePlaced(layer, i, p, scale, tr, k, variant, color, traits);
  }

  /** rewriteAt with (x, y, z, cos, sin) in `p`. */
  rewritePlaced(layer: InstanceLayer, i: number, p: Float64Array, scale: number, tr: AnimTracks, k: number, variant: number, color: THREE.Color, traits: SoldierTraits): void {
    this.write(layer, i, -1, p, scale, tr, k, variant, color, traits);
    layer.rewrite(i);
  }

  /**
   * The full slim record of instance i: place (x, y, z, facing angle), clocks, tint, variety and
   * shape (stage 11: no matrix; the shader composes it, vatMaterial.placeMatrix).
   */
  private write(layer: InstanceLayer, i: number, lod: number, p: Float64Array, scale: number, tr: AnimTracks, k: number, variant: number, color: THREE.Color, traits: SoldierTraits): void {
    const arr = layer.arrays;
    writePlace(arr[A_PLACE], i, p);
    packAnim(arr[1], arr[2], arr[3], i * 4, this.clips, tr, k, variant, ALIVE, this.base, this.fps);
    this.pinClocks(arr, i);
    const tint = arr[4];
    tint[i * 3] = color.r;
    tint[i * 3 + 1] = color.g;
    tint[i * 3 + 2] = color.b;
    const v = arr[5];
    v[i * 4] = traits.shade;
    v[i * 4 + 1] = traits.dirt;
    v[i * 4 + 2] = scale * traits.build;
    v[i * 4 + 3] = scale * traits.height;
    if (lod === 0 && this.proxy && this.shadowOn) this.proxy.copyFrom(layer, i);
  }

  /** Stage 11: a kept soldier moved: rewrite his place only (one attribute uploaded per layer). */
  /** Move instance i's place by (dx, dz) in its slot (Variant A, stage 12); uploaded at the layer's end(). */
  shiftPlaceAt(layer: InstanceLayer, i: number, d: Float64Array, o: number): void {
    const p = layer.arrays[A_PLACE];
    p[i * 4] += d[o];
    p[i * 4 + 2] += d[o + 1];
    layer.rewriteAttr(i, A_PLACE);
  }

  rewritePlaceAt(layer: InstanceLayer, i: number, p: Float64Array): void {
    writePlace(layer.arrays[A_PLACE], i, p);
    layer.rewriteAttr(i, A_PLACE);
  }

  /** Stage 11: a kept soldier's clip changed: rewrite his three clock records only. */
  rewriteClocksAt(layer: InstanceLayer, i: number, tr: AnimTracks, k: number, variant: number): void {
    const arr = layer.arrays;
    packAnim(arr[1], arr[2], arr[3], i * 4, this.clips, tr, k, variant, ALIVE, this.base, this.fps);
    this.pinClocks(arr, i);
    for (let a = A_CLOCK; a < A_CLOCK + 3; a++) layer.rewriteAttr(i, a);
  }

  /**
   * Capture pin: a looped current clip starts `loopPin` s before now (so every page shows the same
   * phase whatever its clock history) and the blend from the previous clip is over. One-shot clips
   * (deaths, stop) keep their own clocks.
   */
  private pinClocks(arr: Float32Array[], i: number): void {
    if (this.loopPin === null) return;
    const o = i * 4;
    if (arr[1][o + 1] > 0) arr[1][o + 2] = this.now - this.loopPin;
    arr[3][o] = this.now - 10;
  }

  /** Instances already in level `lod` this frame (where the next push lands). */
  filled(lod: number): number {
    return this.layers[Math.min(lod, this.layers.length - 1)].count;
  }

  /** Shadow-proxy instances already pushed this frame (a level-0 group's proxy copies follow). */
  proxyFilled(): number {
    return this.proxy ? this.proxy.count : 0;
  }

  /**
   * Keep n soldiers pushed at level `lod` from `start` this frame (and, at level 0 with shadows
   * on, their proxy copies from `proxyStart`) in persistent slots (stage 6).
   */
  keepGroup(lod: number, start: number, proxyStart: number, n: number): GroupSlots {
    const layer = this.layers[Math.min(lod, this.layers.length - 1)];
    const main: Slot[] = [];
    for (let k = 0; k < n; k++) main.push(layer.keep(start + k));
    const withProxy = lod === 0 && this.proxy !== null && this.shadowOn;
    const proxy: Slot[] = [];
    if (withProxy) for (let k = 0; k < n; k++) proxy.push(this.proxy!.keep(proxyStart + k));
    return { layer, main, proxyLayer: withProxy ? this.proxy : null, proxy };
  }

  /** Free a kept group's slots. */
  releaseGroup(g: GroupSlots): void {
    for (const s of g.main) g.layer.release(s);
    if (g.proxyLayer) for (const s of g.proxy) g.proxyLayer.release(s);
  }

  /**
   * A soldier falls at time `now`: he plays `death` once (at his own speed `rate`), fading out of
   * his current clip. A prone soldier is already down: he goes straight to the lying end.
   */
  addCorpse(now: number, x: number, y: number, z: number, c: number, s: number, scale: number, death: ClipName, rate: number, tr: AnimTracks | null, k: number, color: THREE.Color, variant: number, traits: SoldierTraits, view: LodView, frustum: THREE.Frustum): void {
    const d = this.clipIndex(death);
    const t = this.deathTrack;
    const live = tr !== null && tr.cur[k] !== 255;
    const prone = live && (tr.cur[k] === CLIP_INDEX.prone || tr.cur[k] === CLIP_INDEX.proneFire);
    t.cur[0] = d;
    t.t0[0] = prone ? now - clipSeconds(this.clips[d], this.fps) / rate : now;
    t.rate[0] = rate;
    t.prev[0] = live ? tr.cur[k] : d;
    t.prevT0[0] = live ? tr.t0[k] : now;
    t.prevRate[0] = live ? tr.rate[k] : 1;
    t.tSwitch[0] = now;
    const look = this.deathLook;
    look[0] = color.r; look[1] = color.g; look[2] = color.b; look[3] = traits.shade; look[4] = traits.dirt;
    look[5] = scale * traits.build; look[6] = scale * traits.height;
    const rec = (this.corpsePool.pop() ?? new CorpseRecord(this.clips, this.fps)).set(x, y, z, c, s, now, t, look, variant);
    this.corpses.add(rec, now, view, frustum);
  }

  get corpseCount(): number {
    return this.corpses.count;
  }

  clearCorpses(): void {
    this.corpses.clear();
  }

  end(time: number, frustum: THREE.Frustum, view: LodView): void {
    this.corpses.update(time, view, frustum);
    for (const l of this.layers) l.end();
    this.proxy?.end();
  }

  triangles(): number[] {
    return this.loaded.lods.map((l) => (l.geometry.index ? l.geometry.index.count : l.geometry.getAttribute('position').count) / 3);
  }
}

/** iPlace of instance i from (x, y, z, cos, sin): the facing as an angle (the shader takes cos / sin). */
function writePlace(dst: Float32Array, i: number, p: Float64Array): void {
  dst[i * 4] = p[0];
  dst[i * 4 + 1] = p[1];
  dst[i * 4 + 2] = p[2];
  dst[i * 4 + 3] = Math.atan2(p[4], p[3]);
}
