import * as THREE from 'three';
import { burstsAloft } from '../fx/arsenal';
import type { Building, BuildingKind, Terrain } from '../../sim/terrain';
import type { FxEvent } from '../../sim/types';
import { newLodView, ppmAt, setLodView } from '../units/lod';
import type { InstanceBlock, InstanceLayer } from '../units/instanceLayer';
import type { LegacyMask } from './legacyMask';
import { disposeBuildings, loadBuildingAssets, type LoadedBuildings, type LoadedKit } from './assetLoader';
import { buildLayers, moduleVar, type ArtLayers, type ShellKind } from './artLayers';
import { DamageLedger, ruinScorch } from './damage';
import { razedOf } from '../../sim/buildings';
import { HIT_TEX_W, hitRuns } from './hitSlots';
import { texSubUpload } from '../gl/subUpload';
import { BLEND_BAND, blendOf, chooseLevelsFor, RUIN_LO, ruinFine } from './levels';
import { JUMP_RATIO, LevelFades } from './levelFade';
import { kitDims, planBuilding, SHELL_KIT, type BuildingPlan, type KitDimsSet } from './layout';
import { buildingSeed, ruinPicked, type Archetype, type DamageState } from './look';
import { buildingTier, withLevel0Ppm, type BuildingTier } from './tiers';
import { ChimneySet, movesChimneyList, shellChimneys } from './chimneys';
import { PropArt } from './propArt';
import { ShownInstances } from './shown';
import { Throttle } from './throttle';
import { BurnFades, FireClock } from './burnFades';
import { townPropRecords } from '../townProps';
import { ViewChange } from './viewChange';
import { farFadeBand, ruralFade } from './ruralFade';

/** The part of the ground scar map (render/ground/scarMap.ts) a collapse writes into. */
export interface ScarScorch {
  scorch(x: number, z: number, radius: number, soot: number, churn: number, seed: number): void;
}

/**
 * The 5.0 authored buildings (Phase 5): every town building kind is drawn at one of three levels
 * picked from its on-screen scale: assembled modules (level 0, near), a detailed facade shell (1)
 * or a simple one (2), cross-fading by ordered dither inside a band round each threshold so a zoom
 * never pops. Damage comes from the explosions the sim already reports (damage.ts). Instances
 * are rebuilt only when the camera really moves or a building changes; a still frame costs
 * nothing here. A kind whose assets fail to load keeps its 4.x drawing (settlements'
 * LegacyMask), as does every kind with `?buildings=old` (this class is then not created).
 */

const ARCHETYPE: Readonly<Record<BuildingKind, Archetype>> = {
  house: 'house', block: 'block', factory: 'factory', tower: 'tower', church: 'church', barn: 'barn',
};
/** Extra cull radius so buildings just off screen still cast their shadows in. */
const SHADOW_MARGIN = 45;
const SKIRT = -0.8;
/** Shell instance: matrix (16), aDim, aRow, aBay, aChim, aLook, aType (4 each). */
const SHELL_FLOATS = 40;

interface Entry {
  readonly k: number;
  readonly b: Building;
  readonly archetype: Archetype;
  readonly seed: number;
  readonly ground: number;
  readonly centre: THREE.Vector3;
  readonly radius: number;
  /** Countryside and village buildings: the far shell fades out on this px/m band at overview zoom (ruralFade.ts); null: never. */
  readonly fade: readonly [number, number] | null;
}

export class BuildingArt {
  readonly group = new THREE.Group();
  loaded = false;
  readonly ledger: DamageLedger;
  /** How many buildings were rubble at the last look. */
  private rubble = 0;
  /** The ledger's hit table as a float texture (hitsGlsl.ts reads it per building). */
  private readonly hitTexture: THREE.DataTexture;
  private assets: LoadedBuildings | null = null;
  private layers: ArtLayers | null = null;
  private dims: KitDimsSet | null = null;
  private entries: Entry[] = [];
  private ppm = new Float32Array(0);
  private visible = new Uint8Array(0);
  private prev = new Int8Array(0);
  private level = new Int8Array(0);
  private readonly plans = new Map<number, BuildingPlan>();
  /** Cached level-0 instance blocks per building (blocksOf). */
  private readonly blocks = new Map<number, { state: DamageState; fine: boolean; blocks: readonly [InstanceLayer, InstanceBlock][] }>();
  /** Grid cells of entries (culled as a whole first), this move's candidates, entries drawn. */
  private cells: { centre: THREE.Vector3; radius: number; entries: number[] }[] = [];
  private readonly cand: number[] = [];
  private readonly drawn: number[] = [];
  /** Level-0 changes left for the next frame (budget LEVEL0_PER_FRAME). */
  private deferred = false;
  /** Per entry: signature and persistent instance slots of what it shows. */
  private shown = new ShownInstances(0);
  /** Per entry: shell instance data (SHELL_FLOATS), the state it shows, its shell kind. */
  private shellData = new Float32Array(0);
  private shellState = new Int8Array(0);
  private shellKind: ShellKind[] = [];
  private readonly ready = new Set<Archetype>();
  private readonly lod = newLodView();
  private readonly frustum = new THREE.Frustum();
  private readonly pm = new THREE.Matrix4();
  private readonly sphere = new THREE.Sphere();
  private readonly view = new ViewChange();
  private tier: BuildingTier = buildingTier(0);
  private enabledFlag = true;
  private scars: ScarScorch | null = null;
  private props: PropArt | null = null;
  private readonly propListeners: ((active: boolean) => void)[] = [];
  private tierLevel = 0;
  /** Level changes: 'time' cross-fades a building over a fixed real time when it crosses a
   * threshold (levelFade.ts); 'band' is the earlier blend inside a scale band (escape, A/B). */
  private fadeMode: 'time' | 'band' = 'time';
  private readonly fades = new LevelFades(0);
  private lastPpm = new Float32Array(0);
  /** Real time in seconds for the level fades (tests replace it). */
  fadeNow: () => number = () => performance.now() / 1000;
  private level0Ppm: number | null = null;
  /** Look-check flag (`?ruinprops=topple`): props beside a collapse topple instead of vanishing. */
  toppleRuinProps = false;
  private propsOn = true;
  private chimneyList: number[] = [];
  private chimneyTick = 0;
  private readonly chimneySet = new ChimneySet();
  private trees: { clearTownTreesNear(x: number, z: number, r: number): void } | null = null;
  /** Town trees round new ruins are cleared a few a frame (each clear rebuilds the town field). */
  private readonly burns: BurnFades;
  private readonly fireClock = new FireClock();
  private readonly treeClears = new Throttle<number>(TREE_CLEARS_PER_FRAME, (k) => {
    const b = this.terrain.buildings[k];
    this.trees?.clearTownTreesNear(b.x, b.z, Math.hypot(b.w, b.d) / 2 + 3);
  });
  /** Level-0 buildings in the last rebuild (stats / tests). */
  level0 = 0;

  constructor(private readonly terrain: Terrain, private readonly legacy: LegacyMask | null) {
    this.ledger = new DamageLedger(terrain);
    this.burns = new BurnFades(this.ledger.hits);
    const hits = this.ledger.hits;
    this.hitTexture = new THREE.DataTexture(hits.data, HIT_TEX_W, hits.rows, THREE.RGBAFormat, THREE.FloatType);
    this.hitTexture.needsUpdate = true;
    this.group.name = 'buildings';
    this.group.matrixAutoUpdate = false;
  }

  /** Load the assets (never rejects); kinds whose assets are all there switch to the new art. */
  async load(onError: (what: string, err: unknown) => void = () => {}): Promise<void> {
    const assets = await loadBuildingAssets({ onError });
    this.assets = assets;
    try {
      const town = assets.kits.get('town');
      if (!assets.cards || !town) throw new Error('town kit or facade cards missing');
      const optional = (id: string): LoadedKit | null => {
        const k = assets.kits.get(id) ?? null;
        try {
          if (k) kitDims(town.asset.dims, id === 'factory' ? k.asset.dims : null, id === 'landmark' ? k.asset.dims : null);
          return k;
        } catch (err: unknown) {
          onError(id, err);
          return null;
        }
      };
      const factory = optional('factory');
      const landmark = optional('landmark');
      this.dims = kitDims(town.asset.dims, factory?.asset.dims ?? null, landmark?.asset.dims ?? null);
      this.layers = buildLayers(this.group, assets, [town, landmark, factory].filter((k): k is LoadedKit => k !== null), this.dims, SKIRT, this.hitTexture);
      const propKit = assets.kits.get('props');
      if (propKit) {
        this.props = new PropArt(this.group, propKit, townPropRecords().records, this.layers.pal);
        this.props.setTier(this.tierLevel);
      }
      for (const a of ['house', 'block', 'tower'] as const) this.ready.add(a);
      if (factory) this.ready.add('factory');
      if (landmark) this.ready.add('church').add('barn');
    } catch (err: unknown) {
      onError('buildings', err);
      disposeBuildings(assets);
      this.assets = null;
      this.loaded = true;
      return;
    }
    this.index();
    this.applyLegacy();
    this.loaded = true;
    this.notifyProps();
  }

  /** Authored town props draw (kit loaded, art enabled): the 4.x ones should hide then. */
  get propsActive(): boolean {
    return this.props !== null && this.enabledFlag && this.propsOn;
  }

  /** Runtime switch of the authored props alone (A/B of their cost; the 4.x ones show when off). */
  setPropsEnabled(on: boolean): void {
    if (on === this.propsOn) return;
    this.propsOn = on;
    if (this.props) this.props.group.visible = on;
    this.notifyProps();
  }

  /** Called whenever propsActive changes (load, the runtime A/B switch). */
  onPropsActive(cb: (active: boolean) => void): void {
    this.propListeners.push(cb);
    cb(this.propsActive);
  }

  private notifyProps(): void {
    for (const cb of this.propListeners) cb(this.propsActive);
  }

  private index(): void {
    const t = this.terrain;
    this.entries = [];
    t.buildings.forEach((b, k) => {
      const archetype = ARCHETYPE[b.kind ?? 'house'];
      if (!this.ready.has(archetype)) return;
      const ground = t.heightAt(b.x, b.z);
      const top = archetype === 'factory' || archetype === 'church' ? b.h * 2.7 : b.h + Math.max(b.w, b.d) * 0.6;
      this.entries.push({
        k, b, archetype, seed: buildingSeed(b.x, b.z), ground, fade: farFadeBand(t.def, b),
        centre: new THREE.Vector3(b.x, ground + top / 2, b.z), radius: Math.hypot(b.w, b.d, top) / 2,
      });
    });
    const n = this.entries.length;
    this.ppm = new Float32Array(n);
    this.visible = new Uint8Array(n);
    this.prev = new Int8Array(n).fill(-1);
    this.level = new Int8Array(n).fill(-1);
    this.fades.reset(n);
    this.lastPpm = new Float32Array(n);
    this.shellData = new Float32Array(n * SHELL_FLOATS);
    this.shellState = new Int8Array(n);
    this.shellKind = new Array<ShellKind>(n);
    this.shown = new ShownInstances(n);
    this.cells = gridCells(this.entries);
    this.cand.length = 0;
    this.drawn.length = 0;
    this.entries.forEach((e, i) => this.fillShell(i, e, 0));
  }

  private applyLegacy(): void {
    for (const kind of Object.keys(ARCHETYPE) as BuildingKind[]) {
      this.legacy?.setHidden(kind, this.enabledFlag && this.ready.has(ARCHETYPE[kind]));
    }
    this.group.visible = this.enabledFlag;
  }

  /** Town trees next to a building that collapses are cleared (vegetation town-tree hook). */
  setTownTrees(trees: { clearTownTreesNear(x: number, z: number, r: number): void } | null): void {
    this.trees = trees;
  }

  /** Ground scar map a collapse burns the ground into (null: none, e.g. `?ground=off`). */
  setScars(scars: ScarScorch | null): void {
    this.scars = scars;
    // Debris and dust on the ground beside a hit wall.
    this.ledger.onGround = (x, z, r) => {
      scars?.scorch(x, z, r, 0.25, 0.8, Math.floor(x * 7 + z * 13));
      this.props?.knock(x, z, r + 1);
    };
  }

  /** Runtime switch (same-session A/B): off shows the 4.x buildings again. */
  setEnabled(on: boolean): void {
    if (on === this.enabledFlag) return;
    this.enabledFlag = on;
    this.applyLegacy();
    this.notifyProps();
    this.view.reset();
  }

  get enabled(): boolean {
    return this.enabledFlag;
  }

  /** Render quality tier (0 high, 1 medium, 2 low): module cap and level thresholds. */
  setTier(level: number): void {
    this.tierLevel = level;
    this.props?.setTier(level);
    this.applyTier();
  }

  /** Level change style (see fadeMode); a switch redraws every building. */
  setLevelFade(mode: 'time' | 'band'): void {
    if (mode === this.fadeMode) return;
    this.fadeMode = mode;
    this.fades.reset(this.entries.length);
    this.prev.fill(-1);
    this.view.reset();
  }

  /** Module-to-shell threshold override (px/m, perf A/B; null: the tier's own). Default unchanged. */
  setLevel0Ppm(ppm: number | null): void {
    withLevel0Ppm(buildingTier(this.tierLevel), ppm);
    this.level0Ppm = ppm;
    this.applyTier();
  }

  private applyTier(): void {
    const t = withLevel0Ppm(buildingTier(this.tierLevel), this.level0Ppm);
    if (t.ppm[0] === this.tier.ppm[0] && t.ppm[1] === this.tier.ppm[1] && t.cap === this.tier.cap) return;
    this.tier = t;
    this.view.reset();
  }

  /**
   * Per frame, before the effects consume `fx`: damage from this frame's explosions, then the
   * levels and instances if the view or a building changed.
   */
  frame(fx: readonly FxEvent[], camera: THREE.Camera, ppmCentre: number, targetDist: number, shake = 0): void {
    let changed = false;
    for (const e of fx) {
      if (e.t === 'explosion' && !burstsAloft(e.weapon)) {
        if (this.ledger.note({ x: e.pos.x, z: e.pos.z, radius: e.radius, kind: e.kind, y: e.pos.y }) >= 0) changed = true;
      } else if (e.t === 'tracer') this.ledger.volley(e.from, e.to, e.weapon);
      else if (e.t === 'ricochet') this.ledger.chip(e.pos.x, e.pos.y, e.pos.z);
      else if (e.t === 'death') this.ledger.death(e.pos, e.vehicle);
    }
    // What is rubble in the war is a ruin here, also when its burst was not among the effects (snapshot.ts `rubble`).
    const rubble = razedOf(this.terrain);
    if (rubble.size !== this.rubble) {
      this.rubble = rubble.size;
      for (const k of rubble) this.ledger.set(k, 2);
    }
    if (!this.layers || !this.enabledFlag) return;
    for (const k of this.ledger.drain()) {
      this.plans.delete(k);
      this.blocks.delete(k);
      changed = true;
      if (this.scars && this.ledger.stateOf(k) === 2) {
        const b = this.terrain.buildings[k];
        const m = ruinScorch(b, buildingSeed(b.x, b.z));
        this.scars.scorch(m.x, m.z, m.radius, m.soot, m.churn, m.seed);
      }
      if (this.ledger.stateOf(k) === 2) {
        const b = this.terrain.buildings[k];
        if (this.trees) this.treeClears.push(k);
        this.props?.knock(b.x, b.z, Math.hypot(b.w, b.d) / 2 + 4, !this.toppleRuinProps);
      }
    }
    this.treeClears.run();
    // Fire: burn levels fade over 2 s; the glow flickers on real time.
    const clock = this.fireClock.tick();
    this.burns.step(clock.dt);
    this.layers.pal.uTime.value = clock.t;
    if (!changed && !this.deferred && !this.view.moved(camera, ppmCentre, targetDist, shake)) {
      if (this.props?.pending) this.props.frame(this.frustum, this.lod);
      return;
    }
    camera.updateMatrixWorld();
    this.view.keep(camera, ppmCentre);
    const p = camera.position;
    setLodView(this.lod, p.x, p.y, p.z, ppmCentre, targetDist, (camera as THREE.PerspectiveCamera).isPerspectiveCamera === true);
    this.rebuild(camera);
    this.props?.frame(this.frustum, this.lod);
  }

  private rebuild(camera: THREE.Camera): void {
    this.pm.multiplyMatrices(camera.projectionMatrix, camera.matrixWorldInverse);
    this.frustum.setFromProjectionMatrix(this.pm);
    // Candidates: buildings in grid cells the frustum reaches, and those drawn until now.
    for (const i of this.cand) this.visible[i] = 0;
    const cand = this.cand;
    cand.length = 0;
    for (const c of this.cells) {
      this.sphere.set(c.centre, c.radius + SHADOW_MARGIN);
      if (!this.frustum.intersectsSphere(this.sphere)) continue;
      for (const i of c.entries) {
        const e = this.entries[i];
        this.sphere.set(e.centre, e.radius + SHADOW_MARGIN);
        if (!this.frustum.intersectsSphere(this.sphere)) continue;
        this.visible[i] = 1;
        this.ppm[i] = ppmAt(this.lod, e.centre.x, e.centre.y, e.centre.z);
        cand.push(i);
      }
    }
    for (const i of this.drawn) if (!this.visible[i]) cand.push(i);
    // Time mode: a building takes its level from the thresholds (with hysteresis on its last
    // level) and cross-fades over a fixed real time when that changes. Band mode: it takes the
    // finest level whose blend band it has entered and draws the next coarser one too inside it.
    // Ruins keep the tier's own module threshold (their shell differs most from their modules).
    const time = this.fadeMode === 'time';
    const [t0, t1] = this.tier.ppm;
    const r0 = buildingTier(this.tierLevel).ppm[0];
    const band = (a: number, b: number): number[] => (time ? [a, b] : [a * (1 - BLEND_BAND), b * (1 - BLEND_BAND)]);
    const isRuin = (i: number): boolean => this.ledger.stateOf(this.entries[i].k) === 2;
    this.level0 = chooseLevelsFor(this.cand, this.ppm, this.visible, this.prev, this.level, band(t0, t1), this.tier.cap, { thresholds: band(r0, t1), use: isRuin });
    if (time) for (const i of cand) this.prev[i] = this.level[i];
    const now = this.fadeNow();
    const layers = this.layers!;
    const all = layers.all();
    // Incremental: only buildings whose level, fade step or state changed release their
    // instances and append new ones (kept in persistent slots); the rest stay as they are.
    for (const l of all) l.begin();
    const drawn = this.drawn;
    drawn.length = 0;
    let heavy = 0;
    let planned = 0;
    let replaced = 0;
    this.deferred = false;
    for (const i of cand) {
      let lvl = this.level[i];
      let w: number;
      if (time) {
        const last = this.lastPpm[i];
        const ppm = this.ppm[i];
        const jump = last > 0 && ppm > 0 && (ppm > last * JUMP_RATIO || last > ppm * JUMP_RATIO);
        this.lastPpm[i] = ppm;
        const d = this.fades.draw(i, lvl, now, jump);
        lvl = d.finer;
        w = d.w;
      } else {
        w = lvl === 0 ? blendOf(this.ppm[i], isRuin(i) ? r0 : t0) : lvl === 1 ? blendOf(this.ppm[i], t1) : 1;
      }
      // 5.1: a rural (or village) building's simple shell dissolves into the ground at overview zoom.
      const fade = this.entries[i].fade;
      if (lvl === 2 && fade) {
        w = ruralFade(this.ppm[i], fade);
        if (Math.round(w * FADE_STEPS) === 0) lvl = -1;
      }
      if (lvl >= 0) drawn.push(i);
      const e = this.entries[i];
      const state = lvl < 0 ? 0 : this.ledger.stateOf(e.k);
      // Fade in eighths (two of the dither's 16 cells a step): a pan through the band then
      // re-adds a building's instances every few frames, not every frame.
      const q = Math.round(w * FADE_STEPS);
      // Ruins at level 0: full rubble and corner pier close up, the low variants further out
      // (signature state 3 = a ruin drawn fine).
      const fine = state === 2 && lvl === 0 && ruinFine(this.ppm[i], this.shown.stateOf(i) === 3);
      const sig = ShownInstances.signature(lvl, q, fine ? 3 : state);
      if (this.shown.unchanged(i, sig)) continue;
      // Level-0 changes (a hundred module instances each) are spread over frames: past the
      // budget a building keeps what it shows and the next frame picks it up.
      // Planning a building's modules costs about 1-2 ms: at most one new plan per frame.
      const plans = lvl === 0 && !this.hasPlan(e.k, state);
      if (((lvl === 0 || this.shown.levelOf(i) === 0) && heavy++ >= LEVEL0_PER_FRAME) || (plans && planned++ >= PLANS_PER_FRAME)) {
        this.deferred = true;
        if (lvl < 0 && this.shown.levelOf(i) >= 0) drawn.push(i);
        continue;
      }
      // The chimney list changes only when a building starts or stops being drawn at level 0-1
      // or changes state (a fade step does not move a chimney).
      if (movesChimneyList(this.shown.levelOf(i), lvl, this.shellState[i] !== state)) replaced++;
      this.shown.replace(i, sig);
      if (lvl < 0) continue;
      if (this.shellState[i] !== state) this.fillShell(i, e, state);
      const sl = layers.shells.get(this.shellKind[i]);
      if (!sl) continue;
      const f = q / FADE_STEPS;
      if (lvl === 0) {
        if (q < FADE_STEPS) {
          this.pushModules(i, this.modulePlan(e, state), layers.fading, f, fine);
          this.pushShell(sl.l1, i, f + 2);
        } else {
          for (const [layer, block] of this.blocksOf(e, state, fine)) {
            const from = layer.count;
            layer.addBlock(block);
            this.shown.keep(i, layer, from, block.n);
          }
          this.pushShell(sl.proxy, i, 1);
        }
      } else if (lvl === 1) {
        this.pushShell(sl.l1, i, f);
        if (q < FADE_STEPS) this.pushShell(sl.l2, i, f + 2);
      } else this.pushShell(sl.l2, i, q < FADE_STEPS ? f : 2);
    }
    for (const l of all) l.end();
    // Buildings mid-fade need the next frames even with the camera at rest.
    if (time && this.fades.pending) this.deferred = true;
    // The chimney list follows the drawn set; its nearest-first order is refreshed every few moves.
    if (replaced > 0 || ++this.chimneyTick % 8 === 0) this.listChimneys(camera);
  }

  private hasPlan(k: number, state: DamageState): boolean {
    const p = this.plans.get(k);
    return p !== undefined && p.state === state;
  }

  /** A building's level-0 modules as one instance block per layer (look and hit row baked in). */
  private blocksOf(e: Entry, state: DamageState, fine = false): readonly [InstanceLayer, InstanceBlock][] {
    const cached = this.blocks.get(e.k);
    if (cached && cached.state === state && cached.fine === fine) return cached.blocks;
    const plan = this.modulePlan(e, state);
    const look = lookVector(plan);
    const eave = plan.base.y + plan.shell.dim[2];
    const out: [InstanceLayer, InstanceBlock][] = [];
    for (const [name, run] of plan.modules) {
      const layer = this.layers!.modules.get(this.ruinName(name, fine, this.layers!.modules));
      if (!layer) continue;
      const n = run.sets.length;
      const lk = new Float32Array(n * 4);
      const vr = new Float32Array(n * 4);
      for (let j = 0; j < n; j++) {
        lk.set(look, j * 4);
        vr[j * 4] = moduleVar(run.sets[j], plan.shell.dim[2]);
        vr[j * 4 + 1] = 1;
        vr[j * 4 + 2] = e.k;
        vr[j * 4 + 3] = eave;
      }
      out.push([layer, { n, matrices: Float32Array.from(run.matrices.slice(0, n * 16)), arrays: [lk, vr] }]);
    }
    this.blocks.set(e.k, { state, fine, blocks: out });
    if (this.blocks.size > 1200) for (const [k] of this.blocks) if (this.blocks.size > 800) this.blocks.delete(k);
    return out;
  }

  private input(e: Entry, state: DamageState): { b: Building; ground: number; archetype: Archetype; state: DamageState; seed: number } {
    return { b: e.b, ground: e.ground, archetype: e.archetype, state, seed: e.seed };
  }

  /** Copy a building's precomputed shell instance into a layer (fade code, hit-table row) and keep it. */
  private pushShell(layer: InstanceLayer, i: number, fade: number): void {
    const d = this.shellData;
    const j = layer.add();
    const o = i * SHELL_FLOATS;
    const m = layer.matrices;
    for (let q = 0; q < 16; q++) m[j * 16 + q] = d[o + q];
    for (let a = 0; a < 6; a++) {
      const arr = layer.arrays[a];
      for (let q = 0; q < 4; q++) arr[j * 4 + q] = d[o + 16 + a * 4 + q];
    }
    layer.arrays[5][j * 4 + 2] = fade;
    layer.arrays[5][j * 4 + 3] = this.entries[i].k;
    this.shown.keep(i, layer, j);
  }

  private fillShell(i: number, e: Entry, state: DamageState): void {
    const plan = planBuilding(this.input(e, state), this.dims!, false);
    const o = i * SHELL_FLOATS;
    _m.compose(plan.base, _q.setFromAxisAngle(_up, plan.yaw), _s);
    this.shellData.set(_m.elements, o);
    const sh = plan.shell;
    // aType packs kit and roof form (kit x 8 + form), the parapet height; fade and the hit-table row come per push.
    const type = [sh.type[0] * 8 + sh.type[1], sh.type[2], 0, 0];
    [sh.dim, sh.row, sh.bay, sh.chim, lookVector(plan), type].forEach((v, a) => this.shellData.set(v, o + 16 + a * 4));
    this.shellState[i] = state;
    this.shellKind[i] = shellKindOf(sh.type[0]);
  }

  private modulePlan(e: Entry, state: DamageState): BuildingPlan {
    let p = this.plans.get(e.k);
    if (!p || p.state !== state) {
      p = planBuilding(this.input(e, state), this.dims!, true);
      this.plans.set(e.k, p);
      // Plans of buildings far away are dropped now and then (memory stays bounded).
      if (this.plans.size > 1200) for (const [k] of this.plans) if (this.plans.size > 800) this.plans.delete(k);
    }
    return p;
  }

  /** Modules of a building inside a blend band (dithered layers), kept for building i. */
  /** The layer a module draws on: a ruin's rubble or corner pier as its low variant unless fine (when the kit has it). */
  private ruinName(name: string, fine: boolean, layers: Map<string, InstanceLayer>): string {
    const lo = fine ? undefined : RUIN_LO[name];
    return lo !== undefined && layers.has(lo) ? lo : name;
  }

  private pushModules(i: number, plan: BuildingPlan, layers: Map<string, InstanceLayer>, fade: number, fine = false): void {
    const look = lookVector(plan);
    const eave = plan.base.y + plan.shell.dim[2];
    const k = this.entries[i].k;
    for (const [name, run] of plan.modules) {
      const layer = layers.get(this.ruinName(name, fine, layers));
      if (!layer) continue;
      const n = run.sets.length;
      const from = layer.count;
      for (let j = 0; j < n; j++) {
        const t = layer.add();
        const m = layer.matrices;
        for (let q = 0; q < 16; q++) m[t * 16 + q] = run.matrices[j * 16 + q];
        layer.arrays[0].set(look, t * 4);
        const v = layer.arrays[1];
        v[t * 4] = moduleVar(run.sets[j], plan.shell.dim[2]);
        v[t * 4 + 1] = fade;
        v[t * 4 + 2] = k;
        v[t * 4 + 3] = eave;
      }
      this.shown.keep(i, layer, from, n);
    }
  }

  /** Changes when the set of buildings chimneyTops() lists changes (not on every move). */
  get chimneyVersion(): number {
    return this.chimneySet.version;
  }

  /**
   * Chimney pots of the buildings shown at level 0 or 1, nearest the camera first: [x, y, z,
   * kind (1 house pot, 2 factory stack)] per pot into `out` (world space); returns the pot count (stops when `out` is full).
   * For the chimney smoke.
   */
  chimneyTops(out: Float32Array): number {
    let n = 0;
    for (const i of this.chimneyList) {
      const o = i * SHELL_FLOATS;
      const d = this.shellData;
      n += shellChimneys(d.subarray(o, o + 16), d.subarray(o + 16, o + 20), d.subarray(o + 28, o + 32), Math.floor(d[o + 36] / 8), out, n * 4);
      if ((n + 1) * 4 > out.length) break;
    }
    return n;
  }

  /** After a rebuild: the drawn buildings with chimneys, nearest first, at most CHIMNEY_BUILDINGS. */
  private listChimneys(camera: THREE.Camera): void {
    const p = camera.position;
    const list: [number, number][] = [];
    for (const i of this.drawn) {
      if (this.level[i] > 1 || this.shellState[i] === 2) continue;
      const c = this.entries[i].centre;
      list.push([i, (c.x - p.x) ** 2 + (c.z - p.z) ** 2]);
    }
    list.sort((a, b) => a[1] - b[1]);
    this.chimneyList = list.slice(0, CHIMNEY_BUILDINGS).map((e) => e[0]);
    this.chimneySet.update(this.chimneyList);
  }

  /**
   * Burning look of building `index` (world.terrain.buildings index), for fx town fires:
   * 0 none, 1 roof scorched and walls smoke-blackened, glass blown; 2 roof burnt through to the
   * rafters, windows glowing. Shader only (hit-table header): no draw call, no new asset.
   */
  /**
   * Pin the fire clock (glow flicker, burn fades) to `t` seconds for frozen-frame captures; null
   * returns it to real time. The perceptual captures pin every real-time clock.
   */
  setFireTime(t: number | null): void {
    this.fireClock.pin(t);
  }

  setBurning(index: number, level: 0 | 1 | 2): void {
    this.burns.set(index, level);
  }

  /** Bytes of hit-table texels uploaded so far (partial uploads; stats and tests). */
  hitUploadBytes = 0;

  /**
   * Upload the hit-table texels of the buildings marked since the last call: one texSubImage2D
   * per row run (8 texels a building) through the shared texSubUpload, nothing when no mark
   * changed. Before the table is on the GPU (first frame, context restore) a full upload is
   * requested instead. Call once a frame after frame(), before rendering.
   */
  uploadHits(renderer: THREE.WebGLRenderer): void {
    const hits = this.ledger.hits;
    if (!hits.dirty) return;
    const ks = hits.takeDirty();
    const gl = renderer.getContext() as WebGL2RenderingContext;
    for (const r of hitRuns(ks)) {
      const o = (r.y * HIT_TEX_W + r.x) * 4;
      // Shared helper (render/gl/subUpload.ts); false: not on the GPU yet / out of date.
      if (!texSubUpload(renderer, this.hitTexture, r.x, r.y, r.w, 1, hits.data.subarray(o, o + r.w * 4), gl.RGBA, gl.FLOAT)) {
        this.hitTexture.needsUpdate = true;
        return;
      }
      this.hitUploadBytes += r.w * 16;
    }
  }

  /** Debug flag `?bruins=`: start that share of buildings ruined (ruin-heavy perf views). */
  forceRuins(share: number): void {
    if (!(share > 0)) return;
    this.terrain.buildings.forEach((b, k) => {
      if (ruinPicked(buildingSeed(b.x, b.z), share)) this.ledger.set(k, 2);
    });
  }

  /** Force a building's damage state (labs, screenshots). */
  setState(k: number, s: DamageState): void {
    this.ledger.set(k, s);
  }

  dispose(): void {
    this.setEnabled(false);
    this.layers?.dispose();
    this.props?.dispose();
    this.hitTexture.dispose();
    if (this.assets) disposeBuildings(this.assets);
    this.group.removeFromParent();
  }
}

function shellKindOf(kit: number): ShellKind {
  if (kit === SHELL_KIT.factory) return 'factory';
  if (kit === SHELL_KIT.church) return 'church';
  if (kit === SHELL_KIT.ruinTown || kit === SHELL_KIT.ruinFactory) return 'ruin';
  return 'town';
}

/** aLook: wall, roof, paint palette indices; damage state + a seed fraction (tone variation). */
export function lookVector(plan: BuildingPlan): [number, number, number, number] {
  return [plan.look.wall, plan.look.roof, plan.look.paint, plan.state + ((plan.seed & 0xffff) / 65536) * 0.999];
}

const _m = new THREE.Matrix4();
const _q = new THREE.Quaternion();
const _s = new THREE.Vector3(1, 1, 1);
const _up = new THREE.Vector3(0, 1, 0);

/** Town-tree clears round new ruins per frame. */
const TREE_CLEARS_PER_FRAME = 4;

/** Buildings whose chimneys are listed for the smoke (two pots each at most: 384 pots). */
const CHIMNEY_BUILDINGS = 192;

/** New level-0 module plans per frame (the rest wait a frame). */
const PLANS_PER_FRAME = 1;

/** Buildings that may enter, leave or re-fade at level 0 per frame. */
const LEVEL0_PER_FRAME = 3;

/** Cross-fade steps per band. */
const FADE_STEPS = 8;

/** Side (m) of the cells entries are culled in first. */
const CELL = 96;

/** Entries grouped by grid cell, with a sphere holding every entry's own sphere. */
function gridCells(entries: readonly Entry[]): { centre: THREE.Vector3; radius: number; entries: number[] }[] {
  const by = new Map<string, number[]>();
  entries.forEach((e, i) => {
    const key = `${Math.floor(e.b.x / CELL)},${Math.floor(e.b.z / CELL)}`;
    const list = by.get(key);
    if (list) list.push(i);
    else by.set(key, [i]);
  });
  return [...by.values()].map((list) => {
    const box = new THREE.Box3();
    for (const i of list) box.expandByPoint(entries[i].centre);
    const centre = box.getCenter(new THREE.Vector3());
    const radius = Math.max(...list.map((i) => centre.distanceTo(entries[i].centre) + entries[i].radius));
    return { centre, radius, entries: list };
  });
}
