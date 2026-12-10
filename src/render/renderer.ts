import * as THREE from 'three';
import { CONTESTED, type FrontlineField } from '../sim/frontline';
import type { MapFeature } from '../sim/mapdef';
import { placeOwner, stockCap } from '../sim/settlements';
import type { Place } from '../sim/types';
import type { Match } from '../sim/sim';
import type { Ground } from '../sim/terrain';
import type { V2 } from '../sim/vec';
import { lang } from '../ui/i18n';
import { backdropTexture, Haze, LIGHT } from './atmosphere';
import { DayCycle } from './timeOfDay';
import { TiltShift } from './tiltShift';
import { CameraRig, ORTHO, projectionFromSearch } from './camera';
import { LIGHT_PRESETS, presetFromSearch, type LightPreset } from './lightPresets';
import { FireLights } from './fireLights';
import { PostPipeline } from './post/postPipeline';
import { allLoaded, registerWarmVariants, ShaderWarm, unregisterWarm, warmFromSearch, type Loader } from './perceptual/shaderWarm';
import { autoShadowsOff, ShadowSuppress, shadowsOffWanted } from './perceptual/shadowSuppress';
import { addSunThenFill } from './perceptual/lightOrder';
import { PHASE1_LIGHT, POST_TIERS, postFromSearch } from './post/postSettings';
import { fillPostView, newPostView } from './post/postView';
import { rayToGround } from './picking';
import { fitSunShadow } from './shadowFit';
import { dietFromSearch, vegLevel } from './diet';
import { groundFromSearch } from './ground/groundLayers';
import { GroundTrails } from './ground/groundTrails';
import { groundTier } from './ground/groundTiers';
import { settings } from '../ui/settings';
import { Effects } from './effects';
import { MapLabels } from './mapLabels';
import { ObjectiveMarkers } from './objectiveMarkers';
import { deviceHint, initialLevel, QualityGovernor, type QualityLevel, type QualityMode } from './quality';
import { OpArrows } from './opArrows';
import { OrderLines } from './orderLines';
import { RouteInk, type RingSpec, type RouteSpec } from './overlay/routeInk';
import { CounterMask } from './overlay/counterMask';
import { runInkDemo } from './overlay/inkDemo';
import { FieldDiff } from './overlay/fieldDiff';
import { paintFieldCells, uploadRect } from './overlay/fieldUpload';
import { clothFlag, FLAG_TIME } from './flags';
import { FieldWorks, isLineWork } from './fieldWorks';
import { StructureViews, type StructureRecord } from './structures';
import { registerEconModels } from './econModels';
import { registerWorksModels } from './worksModels';
import { structureKind } from './structureKinds';
import { FrontLines } from './frontLines';
import { fortModel } from './models';
import { PontoonView } from './pontoon';
import { RailField } from './railField';
import { ScreenOverlay } from './screenOverlay';
import { TerrainView } from './terrainView';
import { UnitCounters } from './unitCounters';
import { UnitViews } from './unitViews';
import { UnitArt } from './units/unitArt';
import { unitArtEnabled } from './units/manifest';
import { BuildingArt } from './buildings/buildingArt';
import { buildingArtEnabled, forcedRuinShare, levelFadeMode, ruinPropsTopple } from './buildings/manifest';
import { townTrees } from './townProps';
import type { TownTreeSink } from './vegetation/townTrees';

/** Quality setting to the ground's start tier (groundTiers.ts). */
const GROUND_START = { high: 0, medium: 1, low: 2 } as const;

export interface Layers {
  front: boolean;
  supply: boolean;
  ranges: boolean;
  fronts: boolean;
  /** Contours, impassable water, fords and steep (vehicle-impassable) slopes. */
  terrain: boolean;
}

/** Ground conditions under a map point (UI tooltips / terrain readout). */
export interface TerrainInfo {
  readonly height: number;
  readonly slopeDeg: number;
  readonly ground: Ground;
  readonly cover: 0 | 1 | 2 | 3;
  /** Vehicles cannot climb slopes above this (VISUAL terrain layer marks them). */
  readonly steep: boolean;
  readonly feature?: MapFeature;
}

/** Slope (deg) above which the terrain layer marks ground as vehicle-impassable. */
export const STEEP_SLOPE_DEG = 18;

const ORDER_RING = new THREE.RingGeometry(2.5, 4, 24).rotateX(-Math.PI / 2);

/** Owns the Three.js scene for one match. Reads sim state; never mutates it. */
export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  readonly terrainView: TerrainView;
  readonly units: UnitViews;
  readonly effects: Effects;
  readonly layers: Layers = { front: true, supply: false, ranges: false, fronts: true, terrain: false };
  readonly overlay: ScreenOverlay;
  private readonly counters: UnitCounters;
  private readonly sun: THREE.DirectionalLight;
  /** Unit vector toward the sun (afternoon light from the north-west). */
  private readonly sunDir = LIGHT.sunDir.clone();
  private readonly haze: Haze;
  /** 3.0: time-of-day drift (dawn → noon → dusk) and the high-tier tilt-shift at low angles. */
  readonly day: DayCycle;
  private readonly tilt = new TiltShift();
  /**
   * Player setting "depth of field" (high tier only). Phase 1: switches the depth of field of the
   * frame pipeline (on by default). `?post=off`: ignored, as the Phase 1a default (no tilt-shift).
   */
  depthBlur = true;
  private readonly objectiveMarkers: ObjectiveMarkers;
  private readonly fortViews = new Map<number, THREE.Group>();
  private readonly pontoonViews = new Map<number, PontoonView>();
  private readonly railField: RailField;
  private readonly fieldWorks: FieldWorks;
  /** Pillboxes / bunkers (instanced; works agent). */
  private readonly structureViews: StructureViews;
  /**
   * 2.2 hook for the economy wave: further structures (economic buildings, town supply depots)
   * drawn through the structure-kind registry (render/structureKinds.ts). Whoever wires them
   * sets this to return the current records (e.g. from the snapshot mirror) and registers each
   * kind's parts; ids only need to be unique within this source.
   */
  extraStructures: (() => readonly StructureRecord[]) | null = null;
  private readonly extraViews: StructureViews;
  private readonly opArrows: OpArrows;
  /** Supreme-HQ standing orders and the order being placed (2.0). */
  readonly orderLines: OrderLines;
  /** 5.0 map ink for the rally routes and supply lines / rings (drawOverlays). */
  private readonly routeInk: RouteInk;
  /** 5.0: unit-counter screen mask (last frame) under which the order and operation ink fades. */
  private readonly counterMask = new CounterMask();
  private readonly counterBoxes = new Float32Array(4 * 4096);
  private readonly routeScratch: RouteSpec[] = [];
  private readonly ringScratch: RingSpec[] = [];
  /** Reused by syncForts (no per-frame Set). */
  private readonly fortSeen = new Set<number>();
  private readonly overlayGroup = new THREE.Group();
  private readonly orderMarkers: { mesh: THREE.Mesh; life: number }[] = [];
  private frontVersion = -1;
  private readonly raycaster = new THREE.Raycaster();
  private readonly labels: MapLabels;
  private overlayTimer = 0;
  private overlayKey = '';
  playerId = 0;
  /** Spectating: operation arrows are drawn for every faction (thinner). */
  spectator = false;
  private lastFrameAt = performance.now();
  private shadowTick = 0;
  fog = false;
  /** Render quality tier (auto mode steps down when the frame rate drops). */
  private readonly quality = new QualityGovernor();
  /** Called when auto mode lowers the tier (the HUD shows a notice). */
  onQualityChange: ((level: QualityLevel) => void) | null = null;
  /** 5.0 Phase 1a overview diet (render LOD / shadow cuts); `?diet=off` turns it off for A/B runs. */
  readonly diet = dietFromSearch(location.search);
  /** 5.0 ground (textured layers + scar map); `?ground=off` restores the 4.x ground for A/B runs. */
  readonly ground = groundFromSearch(location.search);
  /** Vehicle ruts into the scar map (null with `?ground=off`). */
  private readonly trails: GroundTrails | null;
  /** 5.0 Phase 1 frame pipeline and light; `?post=off` restores the Phase 1a look for A/B runs. */
  readonly post = postFromSearch(location.search);
  /** Lighting preset (lightPresets.ts): low sun with Phase 1 on, the 4.x light with it off. */
  private readonly light: LightPreset = LIGHT_PRESETS[presetFromSearch(location.search, this.post)];
  private readonly pipeline: PostPipeline | null = null;
  /** Links every scene program once all art has settled, before it meets the camera; `?warm=off` for A/B (perceptual/shaderWarm.ts). */
  private readonly shaderWarm = new ShaderWarm(warmFromSearch(location.search));
  private readonly warmLoaders = (): readonly (Loader | null | undefined)[] => [this.units.art, this.buildingArt, this.terrainView.vegetation, this.railField.art, this.structureViews.art, this.terrainView.water.bridges];

  /** Art loaded and the shader warm done: game.ts holds the match behind its overlay until then. */
  get startReady(): boolean {
    return this.shaderWarm.complete && allLoaded(this.warmLoaders());
  }
  /**
   * Map ink (front lines, operation arrows, order ribbons, route lines, order markers). With
   * Phase 1 on it is its own scene, drawn onto the canvas after the post chain (sharp, not
   * bloomed, tone-mapped once by three.js as before); with it off, the main scene as in 4.x.
   */
  private readonly ink: THREE.Scene;
  private readonly fireLights: FireLights | null = null;
  private readonly postView = newPostView();
  /** Effect clock step for this frame when set (the effects lab runs effects with the sim paused). */
  fxDtOverride: number | null = null;
  private readonly bufferSize = new THREE.Vector2();
  /** 5.0 authored buildings (null with `?buildings=old`). */
  readonly buildingArt: BuildingArt | null;

  constructor(private readonly canvas: HTMLCanvasElement, private readonly match: Match) {
    const w = match.world;
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: true, preserveDrawingBuffer: true });
    this.renderer.setPixelRatio(Math.min(2, window.devicePixelRatio));
    this.renderer.shadowMap.enabled = true;
    this.renderer.shadowMap.type = this.post ? THREE.PCFShadowMap : THREE.PCFSoftShadowMap;
    this.renderer.outputColorSpace = THREE.SRGBColorSpace;
    this.renderer.toneMapping = THREE.ACESFilmicToneMapping;
    this.renderer.toneMappingExposure = 1.05;
    this.quality.setAutoStart(initialLevel(deviceHint(this.renderer.getContext())));
    const backdrop = backdropTexture();
    this.scene.background = backdrop.texture;

    this.rig = new CameraRig({ w: w.terrain.width, d: w.terrain.depth }, projectionFromSearch(location.search));
    let lowest = 0;
    for (const hgt of w.terrain.visualHeights) lowest = Math.min(lowest, hgt);
    this.rig.setHeightRange(lowest, w.terrain.maxHeight);
    this.haze = new Haze(this.scene, Math.max(w.terrain.width, w.terrain.depth) / 2, ORTHO.distance);
    const hemi = new THREE.HemisphereLight(LIGHT.skyColor, LIGHT.groundColor, LIGHT.hemiIntensity);
    this.scene.add(hemi);
    // Fixed in world space (lights the south faces the default camera sees); no shadows.
    const fill = new THREE.DirectionalLight(this.light.fillColor, this.light.fillIntensity);
    fill.position.copy(LIGHT.fillDir).multiplyScalar(1000);
    this.sun = new THREE.DirectionalLight(LIGHT.sunColor, LIGHT.sunIntensity);
    this.sun.castShadow = true;
    const shadowSize = this.post ? POST_TIERS[0].shadowMap : 2048;
    this.sun.shadow.mapSize.set(shadowSize, shadowSize);
    if (this.post) this.sun.shadow.radius = PHASE1_LIGHT.pcfRadius;
    // Bias follows the shadow texel size every frame (see frame()): a fixed 0.6 m normal bias
    // detached every shadow from its caster at close zoom (texels ~5 cm), so units floated.
    this.sun.shadow.bias = -0.0002;
    this.sun.shadow.normalBias = 0.6;
    const sc = this.sun.shadow.camera;
    sc.left = -260;
    sc.right = 260;
    sc.top = 260;
    sc.bottom = -260;
    sc.near = 10;
    sc.far = 1500;
    // Sun before fill: shaders that index directionalLights take the sun as [0] (lightOrder.ts names them).
    addSunThenFill(this.scene, this.sun, fill);
    this.tilt.prewarm(this.renderer);
    this.day = new DayCycle({ sun: this.sun, hemi, sunDir: this.sunDir, setHaze: (c) => this.haze.setColor(c), backdrop }, this.light.stops);
    this.ink = this.post ? new THREE.Scene() : this.scene;
    if (this.post) {
      this.pipeline = new PostPipeline();
      this.pipeline.configureFromSearch(location.search);
      this.pipeline.setGrade(this.light.grade);
      this.pipeline.prewarm(this.renderer);
      // Pool sized once for the richest tier; tiers set how many it uses (setActive), never its size.
      this.fireLights = new FireLights(Math.max(...POST_TIERS.map((t) => t.fireLights)));
      this.scene.add(this.fireLights.group);
    }

    // Ground sizes are allocated once: for the player's fixed quality setting, else the auto start tier.
    const fixed = settings().quality;
    const groundStart = fixed === 'auto' ? this.quality.level : GROUND_START[fixed];
    this.terrainView = new TerrainView(w.terrain, this.diet, this.ground, groundStart);
    this.scene.add(this.terrainView.group);
    this.terrainView.initGround(this.renderer);
    // 5.0 town trees: garden and yard trees go to the vegetation; the 4.x ones hide while it draws them.
    const townTreeHook = this.terrainView.townTrees as TownTreeSink & { onTownTreesActive?(cb: (active: boolean) => void): void };
    townTreeHook.setTownTrees(townTrees().points);
    this.terrainView.settlements.setOldTreesVisible(!townTreeHook.townTreesActive);
    townTreeHook.onTownTreesActive?.((active) => this.terrainView.settlements.setOldTreesVisible(!active));
    // 5.0 authored buildings (`?buildings=old` keeps the 4.x ones); kinds stay 4.x until their assets load.
    this.buildingArt = buildingArtEnabled(location.search) ? new BuildingArt(w.terrain, this.terrainView.settlements.legacy) : null;
    if (this.buildingArt) {
      this.buildingArt.setTier(this.quality.level);
      this.buildingArt.setScars(this.terrainView.scars ?? null);
      this.buildingArt.setTownTrees(townTreeHook);
      this.buildingArt.onPropsActive((active) => this.terrainView.settlements.setOldPropsVisible(!active));
      this.buildingArt.toppleRuinProps = ruinPropsTopple(location.search);
      this.buildingArt.forceRuins(forcedRuinShare(location.search));
      this.buildingArt.setLevelFade(levelFadeMode(location.search));
      this.scene.add(this.buildingArt.group);
      void this.buildingArt.load((what, err) => console.warn(`[buildings] ${what}: 4.x buildings kept (${err instanceof Error ? err.message : String(err)})`));
    }
    this.trails = this.terrainView.scars ? new GroundTrails(this.terrainView.scars, w.data.rules, (x, z) => w.terrain.groundAt(x, z)) : null;
    this.terrainView.scars?.setFineEnabled(groundTier(this.quality.level).fine);
    if (this.trails) this.trails.trample = groundTier(this.quality.level).trample;
    // Units stand on the rendered surface (the same triangles and eased banks as the mesh).
    this.units = new UnitViews(w, (x, z) => this.terrainView.surfaceAt(x, z), (b, o) => this.terrainView.surfaceInto(b, o), () => this.terrainView.surfaceRev);
    this.scene.add(this.units.group);
    // 5.0 authored units (`?units=old` keeps the procedural 4.x models); types draw procedurally until their asset loads.
    if (unitArtEnabled(location.search)) {
      this.units.art = new UnitArt(this.units.group);
      void this.units.art.load();
    }
    this.overlay = new ScreenOverlay(canvas);
    this.counters = new UnitCounters(w, this.units, this.diet);
    this.labels = new MapLabels(w.map, w.terrain, this.diet);
    // 5.0 effects (fx/): soft particles and the half-resolution smoke buffer need the post pipeline's depth.
    this.effects = new Effects((x, z) => w.terrain.heightAt(x, z), this.post);
    this.effects.sys.light = { sun: this.sun, hemi, sunDir: this.sunDir };
    this.effects.fireLights = this.fireLights;
    // (C) A machine whose auto quality starts at the middle tier may step down to the shadowless one:
    // the warm (behind the start overlay) also draws the shadows-off state for it, so that step really
    // switches shadows off with every program ready. Tier-0 starters skip it (no overlay time); their rare
    // second step suppresses shadows instead (ShadowSuppress, no relink).
    registerWarmVariants('renderer:shadows-off', (draw) => {
      if (!this.shadowsOffWanted()) return;
      const map = this.renderer.shadowMap.enabled; const cast = this.sun.castShadow;
      this.renderer.shadowMap.enabled = false;
      this.sun.castShadow = false;
      try {
        draw();
      } finally {
        this.renderer.shadowMap.enabled = map;
        this.sun.castShadow = cast;
      }
      this.shadowsOffWarmed = true;
    }, { cross: true });
    this.effects.enabled = new URLSearchParams(location.search).get('fx') !== 'off';
    if (this.pipeline) this.pipeline.fxPass = this.effects.sys.pass;
    this.effects.vehicleNear = (x, z, r) => {
      for (const u of w.spatial.query(x, z, r)) if (u.def.kind === 'vehicle') return true;
      return false;
    };
    this.scene.add(this.effects.group);
    this.ink.add(this.overlayGroup, this.frontLines.mesh);
    // Burning wrecks are effect streams started by the vehicle's death event (fx/streams.ts).
    this.units.onWreckFire = null;
    this.units.onTrackDust = (x, y, z, h) => this.effects.trackDust(x, y, z, h);
    this.effects.onBigMuzzle = (x, z) => this.units.recoilAt(x, z);
    this.effects.terrain = w.terrain;
    this.effects.scars = this.terrainView.scars;
    this.effects.setTowns(w.objectives.filter((o) => o.kind !== 'point').map((o) => ({ x: o.pos.x, z: o.pos.z, r: Math.max(30, o.radius), y: w.terrain.heightAt(o.pos.x, o.pos.z) })));
    this.fieldWorks = new FieldWorks(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888');
    this.scene.add(this.fieldWorks.group);
    this.structureViews = new StructureViews(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888', this.diet);
    this.scene.add(this.structureViews.group);
    this.extraViews = new StructureViews(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888', this.diet);
    // 2.2 economic buildings (factory, recruitment office, depot) through the kind registry.
    registerEconModels();
    // 3.0: economic zones and the new works kinds (worksModels.ts).
    const mines = w.data.rules.construction.defensive.tiers?.minefield;
    registerWorksModels(mines?.depth_m, mines?.length_m);
    const extra: StructureRecord[] = [];
    this.extraStructures = () => {
      if (w.econZones.length === 0) return w.econ;
      extra.length = 0;
      for (const b of w.econ) extra.push(b);
      for (const z of w.econZones) extra.push(z);
      return extra;
    };
    this.scene.add(this.extraViews.group);
    this.opArrows = new OpArrows((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.opArrows.mesh);
    this.orderLines = new OrderLines((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.orderLines.group);
    this.routeInk = new RouteInk((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.routeInk.mesh);
    this.orderLines.setCounterMask(this.counterMask);
    this.opArrows.setCounterMask(this.counterMask);
    // Debug specimen sheet of the map ink (`?inkdemo`): window.__inkDemo(x, z) (overlay/inkDemo.ts).
    if (new URLSearchParams(location.search).has('inkdemo')) {
      (window as unknown as { __inkDemo?: (x: number, z: number, k?: number) => void }).__inkDemo = (x, z, k) => runInkDemo({
        opArrows: this.opArrows, orderLines: this.orderLines, routeInk: this.routeInk, frontLines: this.frontLines,
        heightAt: (px, pz) => w.terrain.heightAt(px, pz), towns: w.terrain.def.towns, colors: w.factions.map((f) => f.color), size: [w.terrain.width, w.terrain.depth],
      }, x, z, k);
    }
    this.objectiveMarkers = new ObjectiveMarkers(w.objectives, w.terrain);
    this.scene.add(this.objectiveMarkers.group);
    // 3.0 railways, stations, trains and engineer roads (railField.ts).
    this.railField = new RailField(w.terrain, () => w.transport, (owner) => w.factions[owner]?.color ?? '#888888', this.diet);
    if (this.terrainView.snow?.winter) this.railField.setSnowAt((x, z) => this.terrainView.snowAt(x, z));
    this.railField.setGroundColorAt((x, z) => { const c = this.terrainView.groundColorAt(x, z); return [c.r, c.g, c.b] as const; });
    if (this.terrainView.snow?.winter) this.terrainView.vegetation?.setSnowAt((x, z) => this.terrainView.snowAt(x, z));
    this.railField.onSteam = (x, y, z) => this.effects.chimneySmoke(x, y, z);
    this.scene.add(this.railField.group);
    this.buildCities();
    this.freezeStatic();
  }

  /**
   * Everything built once (terrain chunks, buildings, trees, markers, city blocks) never moves:
   * mark it static so Three.js skips recomposing ~1 000 matrices every frame.
   */
  private freezeStatic(): void {
    for (const root of [this.terrainView.group, this.objectiveMarkers.group]) {
      root.traverse((o) => {
        o.updateMatrix();
        o.matrixAutoUpdate = false;
      });
    }
    // The scene root and the container groups never move. With matrixAutoUpdate on, the root
    // recomposed its matrix every frame and flagged itself dirty, which forced a world-matrix
    // multiply for every object in the scene; now only objects that move pay for it.
    for (const o of [this.scene, this.units.group, this.effects.group, this.overlayGroup, this.fieldWorks.group, this.structureViews.group, this.extraViews.group, this.orderLines.group]) {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    }
    this.scene.updateMatrixWorld(true);
  }

  private buildCities(): void {
    const w = this.match.world;
    for (const f of w.factions) {
      const c = w.cityOf(f.id);
      const y = w.terrain.heightAt(c.hq.x, c.hq.z);
      const g = new THREE.Group();
      const stone = new THREE.MeshStandardMaterial({ color: '#cfc6b0', roughness: 0.95 });
      const roof = new THREE.MeshStandardMaterial({ color: '#5f5a52', roughness: 0.9 });
      const main = new THREE.Mesh(new THREE.BoxGeometry(22, 12, 16), stone);
      main.position.y = 6;
      const top = new THREE.Mesh(new THREE.BoxGeometry(24, 2, 18), roof);
      top.position.y = 13;
      const tower = new THREE.Mesh(new THREE.BoxGeometry(6, 22, 6), stone);
      tower.position.set(6, 11, 0);
      const flag = clothFlag(f.color);
      flag.scale.setScalar(1.35);
      flag.position.set(6, 28.5, 0);
      const pole = new THREE.Mesh(new THREE.CylinderGeometry(0.3, 0.3, 10, 6), roof);
      pole.position.set(6, 26, 0);
      for (const m of [main, top, tower, flag, pole]) {
        m.castShadow = true;
        m.receiveShadow = true;
        g.add(m);
      }
      g.position.set(c.hq.x, y, c.hq.z);
      g.rotation.y = -(c.forwardDeg * Math.PI) / 180;
      flag.rotation.y -= g.rotation.y; // stream with the world wind, not the building axis
      const ring = new THREE.Mesh(new THREE.RingGeometry(33.5, 35, 64).rotateX(-Math.PI / 2), new THREE.MeshBasicMaterial({ color: f.color, transparent: true, opacity: 0.7, depthWrite: false }));
      ring.position.set(c.hq.x, y + 1.2, c.hq.z);
      this.scene.add(g, ring);
    }
  }

  resize(): void {
    const w = this.canvas.clientWidth;
    const h = this.canvas.clientHeight;
    this.renderer.setSize(w, h, false);
    this.rig.resize(w, h);
    this.overlay.resize(w, h, Math.min(2, window.devicePixelRatio));
  }

  /**
   * Mouse NDC → terrain surface by marching the camera ray against the heightfield
   * (VISUAL_UX §3.2 — no screen-ratio mapping). Null when the ray misses the table.
   */
  groundAt(ndc: THREE.Vector2): V2 | null {
    this.raycaster.setFromCamera(ndc, this.rig.camera);
    return rayToGround(this.raycaster.ray, this.match.world.terrain);
  }

  /** Height, slope, ground type, cover and the named feature under a map point. */
  terrainInfoAt(p: V2): TerrainInfo {
    const t = this.match.world.terrain;
    const slopeDeg = t.slopeAt(p.x, p.z);
    let feature: MapFeature | undefined;
    let best = Infinity;
    for (const f of this.labels.all) {
      const d = Math.hypot(f.pos.x - p.x, f.pos.z - p.z);
      if (d <= f.radius && f.radius < best) {
        best = f.radius;
        feature = f;
      }
    }
    return { height: t.heightAt(p.x, p.z), slopeDeg, ground: t.groundAt(p.x, p.z), cover: t.coverAt(p.x, p.z), steep: slopeDeg > STEEP_SLOPE_DEG, feature };
  }

  orderMarker(p: V2, color: string): void {
    const y = this.match.world.terrain.heightAt(p.x, p.z);
    const mesh = new THREE.Mesh(ORDER_RING, new THREE.MeshBasicMaterial({ color, transparent: true, depthWrite: false }));
    mesh.position.set(p.x, y + 0.6, p.z);
    this.ink.add(mesh);
    this.orderMarkers.push({ mesh, life: 0 });
  }

  private syncObjectives(): void {
    const w = this.match.world;
    const rules = w.data.rules;
    // Capture time depends on the settlement kind (the arc used to assume the point rule).
    this.objectiveMarkers.sync(w.objectives, w.factions, (o) => rules.territory?.capture_seconds[o.kind] ?? rules.victory.point_capture_seconds);
  }

  private syncForts(dt: number): void {
    const w = this.match.world;
    const seen = this.fortSeen;
    seen.clear();
    // Trenches and barricades (including wrecked ones) are batched separately.
    this.fieldWorks.sync(w.forts, w.time);
    for (let i = 0; i < this.fieldWorks.siteCount; i++) this.effects.workSite(this.fieldWorks.sites[i], dt);
    this.structureViews.sync(w.forts, w.time);
    for (let i = 0; i < this.structureViews.siteCount; i++) this.effects.workSite(this.structureViews.sites[i], dt);
    if (this.extraStructures) {
      this.extraViews.sync(this.extraStructures(), w.time);
      for (let i = 0; i < this.extraViews.siteCount; i++) this.effects.workSite(this.extraViews.sites[i], dt);
    }
    for (const f of w.forts) {
      // 5.0: field covers and MG nests drawn from their authored asset by structureViews (fortArt).
      if (f.hp <= 0 || isLineWork(f.kind) || structureKind(f.kind) || this.structureViews.drawsKind(f.kind)) continue;
      seen.add(f.id);
      if (f.kind === 'pontoon') {
        let pv = this.pontoonViews.get(f.id);
        if (!pv) {
          pv = new PontoonView(f, w.terrain);
          this.scene.add(pv.group);
          this.pontoonViews.set(f.id, pv);
        }
        pv.update(f.progress);
        if (pv.building) this.effects.workSite(pv.tip, dt);
        continue;
      }
      let v = this.fortViews.get(f.id);
      if (!v) {
        v = fortModel(f.kind === 'field_cover' ? 'field_cover' : 'mg_bunker'); // pillbox / bunker: StructureViews
        v.position.set(f.pos.x, w.terrain.heightAt(f.pos.x, f.pos.z), f.pos.z);
        v.rotation.y = -f.facing;
        v.traverse((o) => { o.castShadow = true; o.receiveShadow = true; });
        this.scene.add(v);
        this.fortViews.set(f.id, v);
      }
      v.scale.set(1, Math.max(0.15, f.progress), 1);
    }
    for (const [id, v] of this.fortViews) if (!seen.has(id)) { this.scene.remove(v); this.fortViews.delete(id); }
    for (const [id, v] of this.pontoonViews) if (!seen.has(id)) { v.dispose(); this.pontoonViews.delete(id); }
  }

  private readonly fieldCanvas = document.createElement('canvas');
  private readonly frontLines = new FrontLines();
  /** 5.0: owner-field change detection, the reused field image and faction colours for paintFront. */
  private readonly frontDiff = new FieldDiff();
  private fieldImage: ImageData | null = null;
  private frontColors: THREE.Color[] | null = null;
  private frontCleared = false;
  private readonly uploadScratch = { buf: new Uint8Array(0) };
  /** Territory overlay uploads so far: rect uploads, bytes sent, full-texture fallbacks (instrumentation). */
  readonly overlayUploads = { rects: 0, bytes: 0, full: 0 };

  /**
   * Paint the control field: a soft translucent fill per owner (the 10 m grid drawn small, then
   * upscaled with blur — no blocky cells) plus crisp ink contact lines (FrontLines).
   */
  private paintFront(field: FrontlineField): void {
    if (field.version === this.frontVersion) return;
    this.frontVersion = field.version;
    const cv = this.terrainView.overlayCanvas;
    const g = cv.getContext('2d')!;
    if (!this.layers.front) {
      if (this.frontCleared) return;
      this.frontCleared = true;
      g.clearRect(0, 0, cv.width, cv.height);
      this.terrainView.overlayTex.needsUpdate = true;
      this.frontLines.clear();
      this.frontDiff.reset();
      return;
    }
    this.frontCleared = false;
    const nx = field.nx;
    const nz = field.nz;
    // 5.0: a new field version often changes no cell. Repaint (and upload) only when cells
    // changed owner, and only the tiles around them (overlay/fieldDiff.ts).
    const rect = this.frontDiff.diff(field.owner, nx, nz);
    if (!rect) return;
    const w = this.match.world;
    const cols = (this.frontColors ??= w.factions.map((f) => new THREE.Color(f.color)));
    // One pixel per field cell straight into the overlay texture (the terrain shader softens it).
    const direct = cv.width === nx && cv.height === nz;
    if (!direct && this.fieldCanvas.width !== nx) { this.fieldCanvas.width = nx; this.fieldCanvas.height = nz; }
    const target = direct ? g : this.fieldCanvas.getContext('2d')!;
    if (!this.fieldImage || this.fieldImage.width !== nx || this.fieldImage.height !== nz) this.fieldImage = target.createImageData(nx, nz);
    const img = this.fieldImage;
    // The changed cells as tile rectangles (overlay/fieldDiff.ts): repaint and upload only those.
    const rects = this.frontDiff.dirtyRects();
    for (const r of rects) {
      paintFieldCells(img.data, field.owner, nx, r, cols, CONTESTED);
      target.putImageData(img, 0, 0, r.i0, r.j0, r.i1 - r.i0 + 1, r.j1 - r.j0 + 1);
    }
    if (!direct) {
      g.clearRect(0, 0, cv.width, cv.height);
      g.drawImage(this.fieldCanvas, 0, 0, cv.width, cv.height);
    }
    // Sub-rect uploads (overlay/fieldUpload.ts); a full upload from the canvas when the texture is
    // not on the GPU yet or out of date (first frame, context restore).
    let sent = direct ? 0 : -1;
    for (const r of rects) {
      if (sent < 0) break;
      const b = uploadRect(this.renderer, this.terrainView.overlayTex, img.data, nx, nz, r, this.uploadScratch);
      sent = b < 0 ? -1 : sent + b;
    }
    if (sent < 0) this.terrainView.overlayTex.needsUpdate = true;
    this.overlayUploads.rects += rects.length;
    this.overlayUploads.bytes += sent < 0 ? nx * nz * 4 : sent;
    if (sent < 0) this.overlayUploads.full++;
    this.frontLines.rebuild(field, cols, (x, z) => w.terrain.heightAt(x, z), w.terrain.def.towns);
  }

  private readonly overlayMaterials = new Map<string, THREE.Material>();

  /** Overlay materials are shared and kept for the match (a handful of colour / style keys). */
  private overlayMaterial(key: string, make: () => THREE.Material): THREE.Material {
    let m = this.overlayMaterials.get(key);
    if (!m) {
      m = make();
      this.overlayMaterials.set(key, m);
    }
    return m;
  }

  /** Rebuild route/supply/range lines a few times a second (not every frame), disposing the old ones. */
  private drawOverlays(realDt: number): void {
    const key = `${this.layers.fronts}|${this.layers.supply}|${this.layers.ranges}|${[...this.units.selected].join(',')}`;
    this.overlayTimer -= realDt;
    if (this.overlayTimer > 0 && key === this.overlayKey) return;
    this.overlayTimer = 0.25;
    this.overlayKey = key;
    // Geometry is rebuilt; materials come from a cache and stay alive. (Disposing them released
    // their shader programs, and the next rebuild recompiled them — a synchronous link stall
    // four times a second.)
    for (const o of this.overlayGroup.children) (o as THREE.Mesh).geometry?.dispose();
    this.overlayGroup.clear();
    const w = this.match.world;
    const f = w.factions[this.playerId];
    if (!f) return;
    const mk = (pts: THREE.Vector3[], color: string, dashed: boolean, opacity = 0.9): THREE.Line => {
      const geo = new THREE.BufferGeometry().setFromPoints(pts);
      const mat = this.overlayMaterial(`${dashed ? 'dash' : 'line'}|${color}|${opacity}`, () => dashed
        ? new THREE.LineDashedMaterial({ color, dashSize: 6, gapSize: 4, transparent: true, opacity, depthTest: false })
        : new THREE.LineBasicMaterial({ color, transparent: true, opacity, depthTest: false }));
      const l = new THREE.Line(geo, mat);
      if (dashed) l.computeLineDistances();
      l.renderOrder = 5;
      return l;
    };
    const lift = (p: V2, dy = 2): THREE.Vector3 => new THREE.Vector3(p.x, w.terrain.heightAt(p.x, p.z) + dy, p.z);
    const along = (a: V2, b: V2, dy = 2): THREE.Vector3[] => {
      const n = Math.max(2, Math.ceil(Math.hypot(b.x - a.x, b.z - a.z) / 15));
      return Array.from({ length: n + 1 }, (_, k) => lift({ x: a.x + ((b.x - a.x) * k) / n, z: a.z + ((b.z - a.z) * k) / n }, dy));
    };
    // 5.0 map ink (overlay/routeInk.ts): rally routes with a tail dot and an arrowhead (player only,
    // not when spectating), supply lines (dashed red when cut) and supply rings.
    const routes = this.routeScratch;
    const rings = this.ringScratch;
    routes.length = 0;
    rings.length = 0;
    if (this.layers.fronts && f.alive && !this.spectator) {
      const exit = w.cityOf(f.id).exit;
      for (const s of f.fronts) {
        const main = s.id === f.mainFront;
        routes.push({ pts: [exit, s.rally, s.targetPos], color: main ? '#f4ecd9' : '#d8cfb8', dashed: true, alpha: main ? 0.95 : 0.6, anchored: true });
      }
    }
    if (this.layers.supply) {
      for (const n of this.match.supplyNodes[this.playerId] ?? []) {
        if (n.parent) routes.push({ pts: [n.parent, n.pos], color: n.cut ? '#a63f36' : '#e0c070', dashed: n.cut, alpha: 0.9, anchored: false });
        if (n.radius > 0) rings.push({ at: n.pos, radius: n.radius, color: '#e0c070', alpha: 0.35 });
      }
    }
    this.routeInk.set(routes, rings);
    if (this.layers.ranges) {
      for (const id of this.units.selected) {
        const u = w.unitAlive(id);
        if (!u?.primary) continue;
        for (const r of [u.primary.range, u.primary.minRange]) {
          if (r <= 0) continue;
          const pts: THREE.Vector3[] = [];
          for (let k = 0; k <= 72; k++) {
            const a = (k / 72) * Math.PI * 2;
            pts.push(lift({ x: u.pos.x + Math.cos(a) * r, z: u.pos.z + Math.sin(a) * r }, 1.5));
          }
          this.overlayGroup.add(mk(pts, r === u.primary.minRange ? '#a63f36' : '#f4ecd9', r === u.primary.minRange, 0.8));
        }
      }
    }
    // Manual task destinations of selected units.
    for (const id of this.units.selected) {
      const u = w.unitAlive(id);
      if (!u?.manual) continue;
      const m = u.manual;
      const dest = m.type === 'move' || m.type === 'attackMove' ? m.dest : m.type === 'hold' ? m.pos : null;
      if (dest) this.overlayGroup.add(mk(along(u.pos, dest, 1.5), m.type === 'attackMove' ? '#e08050' : '#9fd08a', true, 0.8));
    }
  }

  frame(alpha: number, dt: number): void {
    const w = this.match.world;
    // Camera eases in real time so it still responds while the sim is paused.
    const now = performance.now();
    const realDt = Math.min(0.1, (now - this.lastFrameAt) / 1000);
    // Auto tier steps change no program key (shadows are suppressed by uniform, see applyQuality);
    // they still wait for the warm so a step never lands mid-warm.
    const stepped = this.quality.update((now - this.lastFrameAt) / 1000, () => this.shaderWarm.complete);
    this.lastFrameAt = now;
    if (stepped !== null) {
      this.applyQuality(true);
      this.onQualityChange?.(stepped);
    }
    this.rig.update(realDt, (x, z) => w.terrain.heightAt(x, z));
    // Shadow camera follows the view (shadowFit.ts); the day cycle sets the sun direction first.
    const t = this.rig.target;
    this.day.update(w.time);
    const ext = fitSunShadow(this.sun, this.sunDir, this.rig, this.diet);
    const ppm = this.pixelsPerMetre();
    this.effects.pxPerM = ppm;
    const fv = this.effects.view;
    fv.ppm = ppm;
    fv.cx = t.x;
    fv.cz = t.z;
    fv.ext = ext;
    const art = this.units.art;
    if (art) for (const e of w.fx) if (e.t === 'explosion') art.noteExplosion(e.pos.x, e.pos.z, e.radius);
    this.buildingArt?.frame(w.fx, this.rig.camera, ppm, this.rig.distance, this.rig.shake);
    // Only the hit-table texels of buildings marked this frame go to the GPU.
    this.buildingArt?.uploadHits(this.renderer);
    // 5.0 vegetation: wind clock, shell damage from this frame's explosions, levels on a camera move, canopy reveal over infantry.
    this.terrainView.vegetation?.frame(w.fx, this.rig.camera, ppm, this.rig.distance, realDt, w.units.values(), this.rig.shake);
    this.effects.handleAll(w.fx, w.tick);
    w.fx.length = 0;
    this.rig.shake = this.effects.shake;
    this.haze.update(ppm, this.rig.distance);
    const q = this.quality.profile;
    this.terrainView.scatter.visible = ppm > 1 && q.scatter;
    this.terrainView.forests.setLevel(this.diet ? vegLevel(ppm) : 'near');
    // 5.0 trains and fortifications: per-instance levels of detail from the camera (also the track detail).
    this.railField.setView(this.rig.camera, ppm, this.rig.distance);
    this.structureViews.setView(this.rig.camera, ppm, this.rig.distance);
    this.extraViews.setView(this.rig.camera, ppm, this.rig.distance);
    this.terrainView.uniforms.uDetail.value = q.groundDetail ? 1 : 0;
    // Town detail: sub-pixel at the overview, and dropped on the medium / low tiers.
    const townDetail = ppm > 2.5 && q.townProps;
    this.terrainView.settlements.setDetail(townDetail);
    if (townDetail) this.chimneySmoke(dt, t, ext);
    this.frontLines.update(realDt, ppm);
    this.opArrows.sync(w, this.playerId, this.spectator, this.layers.fronts);
    this.opArrows.update(ppm);
    this.orderLines.sync(w, this.playerId, this.spectator, this.layers.fronts, ppm);
    this.routeInk.setZoom(ppm);
    FLAG_TIME.value += realDt;
    // Territory wash: full at the overview, fading down among the troops (the blurred 10 m
    // field smeared the close-up ground; the inked contact line stays).
    this.terrainView.uniforms.uOverlayK.value = Math.min(1, Math.max(0.22, 1.2 - 0.12 * ppm));
    this.terrainView.setGroundDayPhase(this.day.phase);
    const crowd = w.units.size > 1200;
    this.units.showSoldiers = ppm > (crowd ? 1.35 : 0.7);
    this.units.showBlobs = ppm > (crowd ? 2.2 : 1.2);
    this.units.setSoldierShadows(ppm > (this.post ? PHASE1_LIGHT.soldierShadowPpm : crowd ? 4.2 : 3.5) && q.soldierShadows);
    // Units stage 12: vehicles and wrecks stop casting at the far zooms (a few pixels: no visible shadow).
    this.units.vehicleShadowsAt(ppm);
    // Far zoom: the shadow map barely changes on screen — refresh it a few times a second.
    this.shadowTick++;
    const far = ppm < 1;
    this.renderer.shadowMap.autoUpdate = !far;
    if (far && this.shadowTick % 8 === 0) this.renderer.shadowMap.needsUpdate = true;
    this.units.art?.setView(this.rig.camera, ppm, this.rig.distance);
    this.units.sync(alpha, dt, this.rig.camera, this.playerId, this.fog);
    const fxDt = this.fxDtOverride ?? dt;
    // 5.0 chimney smoke (fx/chimneyLayer.ts): the house chimneys of the buildings at full detail.
    this.effects.chimneys.source = this.buildingArt?.enabled ? this.buildingArt : null;
    // 5.0 battle smoke (fx/battleSmoke.ts): town fires on the buildings the damage ledger marks.
    this.effects.battle.setBurnSource(this.buildingArt?.enabled ? this.buildingArt.ledger : null, w.terrain.buildings, this.buildingArt?.enabled ? this.buildingArt : null);
    this.effects.setGameTime(w.time);
    this.effects.syncProjectiles(w.projectiles, alpha, fxDt);
    this.effects.update(fxDt, this.rig.camera, this.renderer.getDrawingBufferSize(this.bufferSize).y);
    this.fireLights?.update(fxDt, ppm, t.x, t.z, ext);
    // 5.0 ground: this frame's craters (queued by the effects above) and ruts into the scar map.
    this.trails?.update(w.units, w.tick);
    this.terrainView.scars?.update(this.renderer, t.x, t.z, ppm, realDt);
    this.terrainView.cover?.update(ppm, t.x, t.z);
    this.syncObjectives();
    this.syncForts(dt);
    this.railField.update(alpha, dt);
    this.paintFront(this.match.frontView ?? this.match.front);
    this.drawOverlays(realDt);
    for (let i = this.orderMarkers.length - 1; i >= 0; i--) {
      const m = this.orderMarkers[i];
      m.life += realDt;
      (m.mesh.material as THREE.MeshBasicMaterial).opacity = 1 - m.life;
      m.mesh.scale.setScalar(1 + m.life);
      if (m.life > 1) {
        this.ink.remove(m.mesh);
        (m.mesh.material as THREE.Material).dispose();
        this.orderMarkers.splice(i, 1);
      }
    }
    const mapMode = this.layers.terrain;
    this.terrainView.uniforms.uTerrainLayer.value = mapMode ? 1 : 0;
    this.terrainView.water.update(realDt, this.rig.camera, this.sunDir, mapMode, ppm, this.quality.level, w, this.railField);
    // 5.0 units (stage 8): compile their programs and upload their textures on the first frames
    // after the assets attach, not when each first meets the camera (units/warmUp.ts).
    const unitWarm = this.units.art?.warmStep({ renderer: this.renderer, scene: this.scene, camera: this.rig.camera, firePool: this.fireLights?.group ?? null }) ?? null;
    if (unitWarm) this.renderer.shadowMap.needsUpdate = true;
    // Suppressed shadows (auto step to a shadowless tier): no shadow pass at all; intensity 0 makes the
    // programs' lookups return fully lit (three r169: mix( 1.0, shadow, shadowIntensity )).
    this.shadowSuppress.hold(this.renderer.shadowMap);
    if (this.shaderWarm.due(now, this.warmLoaders)) {
      const fx = this.effects.sys.pass;
      void this.shaderWarm.run(this.renderer, this.rig.camera, fx ? [this.scene, fx.halfScene, fx.fullScene] : [this.scene], [this.ink], this.scene, this.fireLights?.count ? [this.fireLights.group] : []);
    }
    if (this.pipeline) this.pipeline.render(this.renderer, this.scene, this.ink, this.rig.camera, fillPostView(this.postView, this.rig, ppm, this.depthBlur));
    else {
      // `?post=off` reproduces the Phase 1a default look, where the tilt-shift setting was off.
      this.tilt.strength = 0;
      this.tilt.render(this.renderer, this.scene, this.rig.camera);
    }
    unitWarm?.();
    this.overlay.begin(this.rig.camera);
    this.labels.draw(this.overlay, ppm, this.rig.zoom, lang(), null, this.stockOf);
    this.counters.draw(this.overlay, ppm, this.playerId, this.fog);
    // Next frame's ink fades under these counters (the ink is drawn before the 2D overlay).
    this.counterMask.update(this.counterBoxes, this.counters.screenBoxes(this.counterBoxes), this.overlay.w, this.overlay.h, this.rig.camera.matrixWorld.elements);
    this.orderLines.drawLabels(this.overlay, w, this.playerId, this.spectator, this.layers.fronts);
  }

  private readonly placeOfFeature = new Map<MapFeature, Place | null>();

  /**
   * Supply-stock fill of the place a map label names (2.2 gauge): own places (all, when
   * spectating; none of the enemy's in fog), null for villages and features without a place.
   */
  private readonly stockOf = (f: MapFeature): number | null => {
    const w = this.match.world;
    if (w.places.length === 0) return null;
    let p = this.placeOfFeature.get(f);
    if (p === undefined) {
      p = null;
      let best = Math.max(60, f.radius);
      for (const q of w.places) {
        const d = Math.hypot(q.pos.x - f.pos.x, q.pos.z - f.pos.z);
        if (d < best) { best = d; p = q; }
      }
      this.placeOfFeature.set(f, p);
    }
    if (!p) return null;
    const owner = placeOwner(w, p);
    if (owner < 0 || (!this.spectator && owner !== this.playerId)) return null;
    const cap = stockCap(w, p);
    return cap > 0 ? p.stock / cap : null;
  };

  /** Faint smoke from the factory chimneys near the view (a wisp every ~1.5 s each). */
  private chimneySmoke(dt: number, at: THREE.Vector3, ext: number): void {
    if (dt <= 0) return;
    const r2 = ext * ext;
    for (const c of this.terrainView.settlements.chimneys) {
      const dx = c.x - at.x;
      const dz = c.z - at.z;
      if (dx * dx + dz * dz < r2 && Math.random() < dt * 0.7) this.effects.chimneySmoke(c.x, c.y, c.z);
    }
  }

  /** Player setting: fixed tier, or auto (start high, step down on slow frames). */
  setQualityMode(mode: QualityMode): void {
    this.quality.setMode(mode);
    this.applyQuality();
  }

  /** The warm drew the shadows-off state (C): an auto step may switch shadows off for real. */
  private shadowsOffWarmed = false;

  /** Auto quality, shadows on now, and a lower tier without them: the start tier's next step could need them off. */
  private shadowsOffWanted(): boolean {
    return shadowsOffWanted({ auto: settings().quality === 'auto', level: this.quality.level, shadowsOn: this.renderer.shadowMap.enabled, tierShadowMaps: POST_TIERS.map((t) => (this.post ? t.shadowMap : 1)) });
  }

  /** Shadows switched off by an AUTO tier step: kept in every program, suppressed by state (no relink). */
  private readonly shadowSuppress = new ShadowSuppress();

  /**
   * `auto`: a governor step mid-game. Turning shadows off then must not change program keys (every lit
   * program would relink at first use, seconds of stalls): the shadow pass stops and the sun's shadow
   * intensity goes to 0 instead. A fixed setting (startup or the settings menu) switches them for real.
   */
  private applyQuality(auto = false): void {
    const q = this.quality.profile;
    // 5.0 buildings: module cap and level thresholds follow the tier.
    this.buildingArt?.setTier(this.quality.level);
    // 5.0 ground: the fine scar level and trampling follow the tier (sizes stay as allocated).
    const gt = groundTier(this.quality.level);
    this.terrainView.scars?.setFineEnabled(gt.fine);
    if (this.trails) this.trails.trample = gt.trample;
    this.effects.detail = this.quality.level;
    if (this.quality.level !== 0) this.tilt.release();
    this.renderer.setPixelRatio(Math.min(q.maxPixelRatio, window.devicePixelRatio));
    const tier = POST_TIERS[this.quality.level];
    if (this.pipeline) {
      this.pipeline.setTier(tier);
      this.fireLights?.setActive(tier.fireLights);
    }
    const shadowMap = this.post ? tier.shadowMap : q.shadowMap;
    const shadows = shadowMap > 0;
    if (auto && !shadows && this.renderer.shadowMap.enabled && autoShadowsOff(this.shadowsOffWarmed) === 'suppress') {
      this.shadowSuppress.suppress(this.sun);
      this.resize();
      return;
    }
    // Leaving suppression (a fixed setting): saved intensity back, shadow map refreshed at once.
    this.shadowSuppress.restore(this.sun, this.renderer.shadowMap);
    if (this.renderer.shadowMap.enabled !== shadows) {
      this.renderer.shadowMap.enabled = shadows;
      // Materials bake the shadow-map define: force a recompile.
      this.scene.traverse((o) => {
        const m = (o as THREE.Mesh).material as THREE.Material | THREE.Material[] | undefined;
        if (!m) return;
        for (const mat of Array.isArray(m) ? m : [m]) mat.needsUpdate = true;
      });
    }
    this.sun.castShadow = shadows;
    if (shadows && this.sun.shadow.mapSize.x !== shadowMap) {
      this.sun.shadow.mapSize.set(shadowMap, shadowMap);
      this.sun.shadow.map?.dispose();
      this.sun.shadow.map = null;
    }
    this.resize();
  }

  /** CSS pixels per metre at the current zoom. */
  pixelsPerMetre(): number {
    return this.rig.pixelsPerMetre(this.overlay.h);
  }

  /** Current render quality tier (0 = high); the stats overlay shows it. */
  get qualityLevel(): QualityLevel {
    return this.quality.level;
  }

  forceFrontRepaint(): void {
    this.frontVersion = -1;
  }

  dispose(): void {
    unregisterWarm('renderer:shadows-off');
    this.buildingArt?.dispose();
    this.structureViews.dispose();
    this.railField.dispose();
    this.extraViews.dispose();
    this.objectiveMarkers.dispose();
    this.routeInk.dispose();
    this.counterMask.dispose();
    this.overlay.dispose();
    this.tilt.dispose();
    this.pipeline?.dispose();
    this.fireLights?.dispose();
    this.effects.dispose();
    this.renderer.dispose();
  }
}
