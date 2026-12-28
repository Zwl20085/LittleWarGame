import * as THREE from 'three';
import type { MapFeature } from '../sim/mapdef';
import { placeOwner, stockCap } from '../sim/settlements';
import type { Fort, Place } from '../sim/types';
import type { Match } from '../sim/sim';
import type { Ground } from '../sim/terrain';
import type { V2 } from '../sim/vec';
import { lang, t as text } from '../ui/i18n';
import { backdropTexture, Haze, LIGHT } from './atmosphere';
import { DayCycle } from './timeOfDay';
import { TiltShift } from './tiltShift';
import { CameraRig, ORTHO, projectionFromSearch } from './camera';
import { LIGHT_PRESETS, presetFromSearch, type LightPreset } from './lightPresets';
import { FireLights } from './fireLights';
import { PostPipeline } from './post/postPipeline';
import { allLoaded, clearWarm, registerWarmVariants, ShaderWarm, warmFromSearch, type Loader } from './perceptual/shaderWarm';
import { autoShadowsOff, ShadowSuppress, shadowsOffWanted } from './perceptual/shadowSuppress';
import { addSunThenFill } from './perceptual/lightOrder';
import { POST_TIERS, postFromSearch } from './post/postSettings';
import { fillPostView, newPostView } from './post/postView';
import { rayToGround } from './picking';
import { fitSunShadow } from './shadowFit';
import { dietFromSearch, vegLevel } from './diet';
import { groundFromSearch } from './ground/groundLayers';
import { GroundTrails } from './ground/groundTrails';
import { groundTier, setGroundFineFade } from './ground/groundTiers';
import { settings } from '../ui/settings';
import { Effects } from './effects';
import { MapLabels } from './mapLabels';
import { ObjectiveMarkers } from './objectiveMarkers';
import { deviceHint, initialLevel, QUALITY_PROFILES, QualityGovernor, type QualityLevel, type QualityMode } from './quality';
import { OpArrows } from './opArrows';
import { GroupMark } from './groupMark';
import { OrderLines } from './orderLines';
import { dumpCap } from '../sim/convoy';
import { NO_DUMPS, SupplyDumpModels } from './supplyDumpModels';
import { SupplyFlowMarks, supplyDemo, supplyDemoOn } from './supplyFlows';
import { DrawnInk } from './drawnInk';
import { SectorInk } from './sectorInk';
import { RouteInk } from './overlay/routeInk';
import { CounterMask } from './overlay/counterMask';
import { runInkDemo } from './overlay/inkDemo';
import { FLAG_TIME } from './flags';
import { FieldWorks, isLineWork } from './fieldWorks';
import { StructureViews, type StructureRecord } from './structures';
import { registerEconModels } from './econModels';
import { registerWorksModels } from './worksModels';
import { structureKind } from './structureKinds';
import { AirHeight } from './airHeight';
import { PlaneView } from './planes';
import { GroundRings, type GroundRing } from './groundRings';
import { isMissile, missileFall, MissileView } from './missiles';
import { inTheAir, raidsShown } from '../sim/air';
import { underMissile } from '../sim/missileNote';
import { AIR } from '../sim/airTable';
import { RailField } from './railField';
import { buildCityMarkers } from './cityMarkers';
import { FrontPainter } from './frontPainter';
import { LooseForts } from './looseForts';
import { BridgeCollapse } from './bridgeCollapse';
import { ShipViews } from './ships/shipViews';
import { SelectionOverlays } from './selectionOverlays';
import { createSun } from './sunLight';
import { ScreenOverlay } from './screenOverlay';
import { FogShroud } from './fogShroud';
import { TerrainView } from './terrainView';
import { UnitCounters } from './unitCounters';
import { UnitViews } from './unitViews';
import { UnitArt } from './units/unitArt';
import { unitArtEnabled } from './units/manifest';
import { BuildingArt } from './buildings/buildingArt';
import { buildingArtEnabled, forcedRuinShare, levelFadeMode, ruinPropsTopple } from './buildings/manifest';
import { forgetTown, townTrees } from './townProps';
import { configureTextureCodec } from './textures/textureCodec';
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
const RED = new THREE.Color('#ff3b22');

export class GameRenderer {
  readonly renderer: THREE.WebGLRenderer;
  readonly scene = new THREE.Scene();
  readonly rig: CameraRig;
  readonly terrainView: TerrainView;
  readonly units: UnitViews;
  readonly effects: Effects;
  readonly layers: Layers = { front: true, supply: false, ranges: false, fronts: true, terrain: false };
  readonly overlay: ScreenOverlay;
  /** 5.1 fog-of-war veil over the ground the player does not see (fogShroud.ts). */
  private readonly fogShroud: FogShroud;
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
  /** 5.1 start screen: pure diorama, see setDiorama. */
  private diorama = false;
  private cityRings: THREE.Mesh[] = [];
  private readonly objectiveMarkers: ObjectiveMarkers;
  /** Pontoons and the 4.x field cover / bunker models (looseForts.ts). */
  private readonly looseForts: LooseForts;
  /** 6.0 stage C: demolition charges and the collapse of a bridge (bridgeCollapse.ts). */
  readonly bridgeCollapse: BridgeCollapse;
  /** The ships and the guns of the ports (ships/shipViews.ts). */
  readonly ships: ShipViews;
  private readonly railField: RailField;
  private readonly planes: PlaneView;
  /** How high the aircraft are drawn, and what is fired at them (airHeight.ts). */
  private readonly airHeight: AirHeight;
  private missiles!: MissileView;
  private rings!: GroundRings;
  private readonly fall = { x: 0, z: 0, s: 0 };
  private readonly ringColor = new THREE.Color();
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
  /** 6.0 the mark of the battle group selected in the groups panel. */
  readonly groupMark: GroupMark;
  /** 6.0 stage D: resupply made visible (chevrons from truck or dump to the squad, crate pips). */
  private readonly supplyFlows = new SupplyFlowMarks();
  private readonly supplyDumps: SupplyDumpModels;
  /** Debug: `?supplyDemo` (render/supplyFlows.ts). */
  private readonly supplyDemo = supplyDemoOn();
  /** 6.0 drawn defence lines and attack arrows (render/drawnInk.ts). */
  readonly drawn: DrawnInk;
  /** 6.0 the sectors of the continuous front, by state (render/sectorInk.ts). */
  readonly sectorInk: SectorInk;
  /** 5.0 map ink for the rally routes and supply lines / rings (selectionOverlays.ts). */
  private readonly routeInk: RouteInk;
  /** Route, supply and range lines of the player and the selection (selectionOverlays.ts). */
  private readonly selOverlays: SelectionOverlays;
  /** The control field on the ground and its ink contact lines (frontPainter.ts). */
  private readonly front: FrontPainter;
  /** 5.0: unit-counter screen mask (last frame) under which the order and operation ink fades. */
  private readonly counterMask = new CounterMask();
  private readonly counterBoxes = new Float32Array(4 * 4096);
  private readonly orderMarkers: { mesh: THREE.Mesh; life: number }[] = [];
  private readonly raycaster = new THREE.Raycaster();
  private readonly labels: MapLabels;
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
    this.renderer.localClippingEnabled = true; // (ships at the edge of the map: ships/shipViews.ts)
    // 5.1: shipped textures load as KTX2 (BC7/ASTC) when the GPU takes them; before any loader starts.
    configureTextureCodec(this.renderer);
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
    this.sun = createSun(this.post);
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
    this.fogShroud = new FogShroud(w.terrain);
    this.scene.add(this.fogShroud.mesh);
    this.front = new FrontPainter(this.renderer, this.terrainView, w);
    this.selOverlays = new SelectionOverlays(match);
    this.ink.add(this.selOverlays.group, this.front.lines.mesh);
    this.looseForts = new LooseForts(this.scene, w.terrain, this.effects);
    // 6.0 stage C: charges on a span and the span falling (bridgeCollapse.ts); its splash and dust are effect recipes.
    this.bridgeCollapse = new BridgeCollapse(w, (r, x, y, z, sc, seed) => { this.effects.fire(r, x, y, z, sc, seed); });
    this.scene.add(this.bridgeCollapse.group);
    this.ships = new ShipViews(w, this.units, { smoke: (x, y, z) => this.effects.chimneySmoke(x, y, z), burst: (r, x, y, z, k) => this.effects.fire(r, x, y, z, k, Math.floor(Math.random() * 1e6)) });
    this.scene.add(this.ships.group);
    this.units.ships = this.ships;
    // Burning wrecks are effect streams started by the vehicle's death event (fx/streams.ts).
    this.units.onWreckFire = null;
    this.units.onTrackDust = (x, y, z, h) => this.effects.trackDust(x, y, z, h);
    this.effects.onBigMuzzle = (x, z) => this.units.recoilAt(x, z);
    this.effects.terrain = w.terrain;
    this.effects.scars = this.terrainView.scars;
    this.effects.setTowns(w.objectives.filter((o) => o.kind !== 'point').map((o) => ({ x: o.pos.x, z: o.pos.z, r: Math.max(30, o.radius), y: w.terrain.heightAt(o.pos.x, o.pos.z) })));
    this.fieldWorks = new FieldWorks(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888');
    this.scene.add(this.fieldWorks.group);
    // 5.1: bare earth under and behind trench bays on the ground's scar map.
    this.fieldWorks.setScarSink(this.terrainView.scars ?? null);
    this.fieldWorks.setSurface((x, z) => this.terrainView.surfaceAt(x, z));
    this.supplyDumps = new SupplyDumpModels((x, z) => this.terrainView.surfaceAt(x, z));
    this.scene.add(this.supplyDumps.group);
    this.structureViews = new StructureViews(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888', this.diet);
    this.scene.add(this.structureViews.group);
    this.extraViews = new StructureViews(w.terrain, (owner) => w.factions[owner]?.color ?? '#888888', this.diet);
    // 2.2 economic buildings (factory, recruitment office, depot) through the kind registry.
    registerEconModels();
    // 3.0: the new works kinds (worksModels.ts).
    const mines = w.data.rules.construction.defensive.tiers?.minefield;
    registerWorksModels(mines?.depth_m, mines?.length_m);
    this.extraStructures = () => w.econ;
    this.scene.add(this.extraViews.group);
    this.opArrows = new OpArrows((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.opArrows.mesh);
    this.orderLines = new OrderLines((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.orderLines.group);
    this.groupMark = new GroupMark((x, z) => w.terrain.heightAt(x, z));
    this.drawn = new DrawnInk((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.drawn.group);
    this.sectorInk = new SectorInk((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.sectorInk.group);
    this.routeInk = new RouteInk((x, z) => w.terrain.heightAt(x, z));
    this.ink.add(this.routeInk.mesh);
    this.orderLines.setCounterMask(this.counterMask);
    this.drawn.setCounterMask(this.counterMask);
    this.sectorInk.setCounterMask(this.counterMask);
    this.opArrows.setCounterMask(this.counterMask);
    // Debug specimen sheet of the map ink (`?inkdemo`): window.__inkDemo(x, z) (overlay/inkDemo.ts).
    if (new URLSearchParams(location.search).has('inkdemo')) {
      (window as unknown as { __inkDemo?: (x: number, z: number, k?: number) => void }).__inkDemo = (x, z, k) => runInkDemo({
        opArrows: this.opArrows, orderLines: this.orderLines, routeInk: this.routeInk, frontLines: this.front.lines,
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
    // 6.1 aircraft (planes.ts).
    this.airHeight = new AirHeight(w.terrain);
    this.planes = new PlaneView((owner) => w.factions[owner]?.color ?? '#888888', this.airHeight);
    this.effects.skyY = (x, y, z) => this.airHeight.drawn(x, y, z);
    this.planes.groundY = (x, z) => w.terrain.heightAt(x, z);
    this.planes.onSmoke = (x, y, z) => this.effects.chimneySmoke(x, y, z);
    this.scene.add(this.planes.group);
    // The ballistic missile in flight, and the rings on the ground under what is in the air.
    this.missiles = new MissileView((owner) => w.factions[owner]?.color ?? '#888888');
    this.scene.add(this.missiles.group);
    this.rings = new GroundRings((x, z) => w.terrain.heightAt(x, z));
    this.scene.add(this.rings.mesh);
    this.cityRings = buildCityMarkers(this.scene, w);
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
    for (const o of [this.scene, this.units.group, this.ships.group, this.effects.group, this.selOverlays.group, this.fieldWorks.group, this.structureViews.group, this.extraViews.group, this.orderLines.group, this.drawn.group]) {
      o.updateMatrix();
      o.matrixAutoUpdate = false;
    }
    this.scene.updateMatrixWorld(true);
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
    this.objectiveMarkers.cull(this.rig.camera);
  }

  private syncForts(dt: number): void {
    const w = this.match.world;
    // Trenches and barricades (including wrecked ones) are batched separately.
    // 5.1: the units let labour crews stand aside where engineers are working (fieldWorksCrews.ts).
    this.fieldWorks.sync(w.forts, w.time, w.aliveUnits);
    for (let i = 0; i < this.fieldWorks.siteCount; i++) this.effects.workSite(this.fieldWorks.sites[i], dt);
    this.structureViews.sync(w.forts, w.time);
    this.supplyDumps.sync(this.match.supplyViews?.[this.playerId]?.dumps ?? NO_DUMPS, this.match.supplyViews?.[this.playerId]?.foeDumps ?? NO_DUMPS, dumpCap(w, this.playerId), this.playerId, (o) => w.factions[o]?.color ?? '#888888');
    for (let i = 0; i < this.structureViews.siteCount; i++) this.effects.workSite(this.structureViews.sites[i], dt);
    if (this.extraStructures) {
      this.extraViews.sync(this.extraStructures(), w.time);
      for (let i = 0; i < this.extraViews.siteCount; i++) this.effects.workSite(this.extraViews.sites[i], dt);
    }
    // 5.0: field covers and MG nests drawn from their authored asset by structureViews (fortArt).
    this.looseForts.sync(w.forts, dt, this.drawnByViews);
  }

  /** Forts a batched view draws: line works, registered structure kinds, fort art. */
  private readonly drawnByViews = (f: Fort): boolean => isLineWork(f.kind) || !!structureKind(f.kind) || this.structureViews.drawsKind(f.kind);

  frame(alpha: number, dt: number): void {
    const w = this.match.world;
    // Camera eases in real time so it still responds while the sim is paused.
    const now = performance.now();
    const realDt = Math.min(0.1, (now - this.lastFrameAt) / 1000);
    // Auto tier steps change no program key (shadows are suppressed by uniform, see applyQuality);
    // they still wait for the warm so a step never lands mid-warm.
    // 6.0: a step back up is taken only when it changes no program key either (shadows merely suppressed).
    const stepped = this.quality.update((now - this.lastFrameAt) / 1000, (next) => this.shaderWarm.complete && (next > this.quality.level || this.tierUpIsFree(next)));
    this.lastFrameAt = now;
    if (stepped !== null) {
      this.applyQuality(true);
      this.onQualityChange?.(stepped);
    }
    // 6.0: a relief step inside the tier (resolution, then smoke) instead of a tier change.
    if (this.quality.takeReliefChange() && stepped === null) this.applyRelief(true);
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
    this.terrainView.vegetation?.frame(w.fx, this.rig.camera, ppm, this.rig.distance, realDt, w.aliveUnits, this.rig.shake);
    this.airHeight.setView(this.rig.halfHeight, this.rig.elevationDeg, this.rig.target.x, this.rig.target.z);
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
    this.front.lines.update(realDt, ppm);
    this.opArrows.sync(w, this.playerId, this.spectator, this.layers.fronts);
    this.opArrows.update(ppm);
    // (6.0 battle groups: of these only the fortified zones and their captions, not the old fronts' orders; the selected group's mark and name are)
    this.orderLines.sync(w, this.playerId, this.spectator, this.layers.fronts, ppm);
    this.drawn.sync(w, this.playerId, this.spectator, this.layers.fronts, ppm);
    this.sectorInk.sync(w, this.playerId, this.spectator, this.layers.fronts, ppm);
    this.routeInk.setZoom(ppm);
    FLAG_TIME.value += realDt;
    // Territory wash: full at the overview, fading down among the troops (the blurred 10 m
    // field smeared the close-up ground; the inked contact line stays).
    this.terrainView.uniforms.uOverlayK.value = Math.min(1, Math.max(0.22, 1.2 - 0.12 * ppm));
    this.terrainView.setGroundDayPhase(this.day.phase);
    this.terrainView.setGroundLevel(ppm);
    const crowd = w.units.size > 1200;
    this.units.showSoldiers = ppm > (crowd ? 1.35 : 0.7);
    this.units.showBlobs = ppm > (crowd ? 2.2 : 1.2);
    this.units.soldierShadowsAt(ppm, this.post, crowd, q.soldierShadows);
    // Units stage 12: vehicles and wrecks stop casting at the far zooms (a few pixels: no visible shadow).
    this.units.vehicleShadowsAt(ppm);
    // Far zoom: the shadow map barely changes on screen — refresh it a few times a second.
    this.shadowTick++;
    const far = ppm < 1;
    this.renderer.shadowMap.autoUpdate = !far;
    if (far && this.shadowTick % 8 === 0) this.renderer.shadowMap.needsUpdate = true;
    this.units.art?.setView(this.rig.camera, ppm, this.rig.distance);
    this.units.sync(alpha, dt, this.rig.camera, this.playerId, this.fog);
    this.ships.sync(alpha, dt, this.playerId, this.fog, ppm);
    this.fogShroud.update(w, this.playerId, this.fog, realDt);
    const fxDt = this.fxDtOverride ?? dt;
    // 5.0 chimney smoke (fx/chimneyLayer.ts): the house chimneys of the buildings at full detail.
    this.effects.chimneys.source = this.buildingArt?.enabled ? this.buildingArt : null;
    // 5.0 battle smoke (fx/battleSmoke.ts): town fires on the buildings the damage ledger marks.
    this.effects.battle.setBurnSource(this.buildingArt?.enabled ? this.buildingArt.ledger : null, w.terrain.buildings, this.buildingArt?.enabled ? this.buildingArt : null);
    this.effects.setGameTime(w.time);
    this.effects.syncProjectiles(w.projectiles, alpha, fxDt);
    this.bridgeCollapse.update(fxDt, this.quality.level);
    this.effects.update(fxDt, this.rig.camera, this.renderer.getDrawingBufferSize(this.bufferSize).y);
    this.fireLights?.update(fxDt, ppm, t.x, t.z, ext);
    // 5.0 ground: this frame's craters (queued by the effects above) and ruts into the scar map.
    this.trails?.update(w.units, w.tick);
    this.terrainView.scars?.update(this.renderer, t.x, t.z, ppm, realDt);
    this.terrainView.cover?.update(ppm, t.x, t.z);
    this.syncObjectives();
    this.syncForts(dt);
    this.railField.update(alpha, dt);
    this.planes.update(w.planes, w.bombs, w.time + (alpha - 1) * w.dt, alpha, dt);
    this.missiles.update(w.projectiles, alpha, w.dt, (x, y, z) => this.units.art?.hardwareScaleAt(x, y, z) ?? 1);
    this.rings.update(this.ringsUnder(ppm));
    this.front.paint(this.match.frontView ?? this.match.front, this.layers.front);
    const l = this.layers;
    this.selOverlays.draw(realDt, { fronts: l.fronts, supply: l.supply, ranges: l.ranges, selected: this.units.selected, playerId: this.playerId, spectator: this.spectator }, this.routeInk);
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
    if (this.pipeline) this.pipeline.render(this.renderer, this.scene, this.ink, this.rig.camera, fillPostView(this.postView, this.rig, ppm, this.depthBlur, settings().ambientOcclusion));
    else {
      // `?post=off` reproduces the Phase 1a default look, where the tilt-shift setting was off.
      this.tilt.strength = 0;
      this.tilt.render(this.renderer, this.scene, this.rig.camera);
    }
    unitWarm?.();
    this.overlay.begin(this.rig.camera);
    if (this.diorama) return;
    this.groupMark.draw(this.overlay);
    this.labels.draw(this.overlay, ppm, this.rig.zoom, lang(), null, this.stockOf, this.allyOf, text('pact.tag'));
    this.counters.draw(this.overlay, ppm, this.playerId, this.fog);
    this.ships.draw(this.overlay, ppm, this.units.markerScale);
    this.planes.draw(this.overlay, w.planes, alpha, ppm, this.units.markerScale);
    this.groupMark.drawNames(this.overlay, ppm); // (6.0 battle groups: every group's name, in the far view only)
    // Next frame's ink fades under these counters (the ink is drawn before the 2D overlay).
    this.counterMask.update(this.counterBoxes, this.counters.screenBoxes(this.counterBoxes), this.overlay.w, this.overlay.h, this.rig.camera.matrixWorld.elements);
    if (this.supplyDemo) {
      const cs = this.rig.viewCorners();
      supplyDemo(this.match, this.playerId, now / 1000, cs.length === 4 ? { x: (cs[0].x + cs[1].x + cs[2].x + cs[3].x) / 4, z: (cs[0].z + cs[1].z + cs[2].z + cs[3].z) / 4 } : null);
    }
    this.supplyFlows.draw(this.overlay, this.match, this.playerId, this.spectator, this.layers.supply, ppm, this.quality.level >= 2, now / 1000, text('supply.dump'));
    this.orderLines.drawLabels(this.overlay, w, this.playerId, this.spectator, this.layers.fronts);
    this.drawn.drawLabels(this.overlay, w, this.playerId, this.spectator, this.layers.fronts);
  }

  /**
   * 5.1 start screen: show the table as a pure diorama: no objective or HQ rings, map labels,
   * unit counters, front / territory ink or selection overlays. Off restores the defaults.
   */
  setDiorama(on: boolean): void {
    this.diorama = on;
    this.objectiveMarkers.group.visible = !on;
    for (const r of this.cityRings) r.visible = !on;
    // The ink layer is the main scene when the frame pipeline is off: hide its members, not it.
    for (const o of [this.selOverlays.group, this.front.lines.mesh, this.opArrows.mesh, this.orderLines.group, this.drawn.group, this.sectorInk.group, this.routeInk.mesh]) o.visible = !on;
    this.layers.front = !on;
    this.layers.fronts = !on;
  }

  private readonly placeOfFeature = new Map<MapFeature, Place | null>();

  /**
   * Supply-stock fill of the place a map label names (2.2 gauge): own places (all, when
   * spectating; none of the enemy's in fog), null for villages and features without a place.
   */
  private readonly stockOf = (f: MapFeature): number | null => {
    const w = this.match.world;
    const p = this.placeOf(f);
    if (!p) return null;
    const owner = placeOwner(w, p);
    if (owner < 0 || (!this.spectator && owner !== this.playerId)) return null;
    const cap = stockCap(w, p);
    return cap > 0 ? p.stock / cap : null;
  };

  /** Is the place a map label names held by an ally of the player's? */
  private readonly allyOf = (f: MapFeature): boolean => {
    const w = this.match.world;
    if (this.spectator || !w.pacts?.pact?.members.includes(this.playerId)) return false;
    const p = this.placeOf(f);
    return !!p && w.inPact(this.playerId, placeOwner(w, p));
  };

  private placeOf(f: MapFeature): Place | null {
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
    return p;
  }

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
    setGroundFineFade(this.quality.level);
    this.terrainView.scars?.setFineEnabled(gt.fine);
    if (this.trails) this.trails.trample = gt.trample;
    this.effects.detail = this.quality.level;
    if (this.quality.level !== 0) this.tilt.release();
    this.applyRelief(false);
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

  /** A climb to `next` needs no relink: its shadow state is the one the programs were built with. */
  private tierUpIsFree(next: QualityLevel): boolean {
    const shadowMap = this.post ? POST_TIERS[next].shadowMap : QUALITY_PROFILES[next].shadowMap;
    return this.renderer.shadowMap.enabled === shadowMap > 0;
  }

  /** The tier's pixel ratio and the smoke amount under the governor's relief step (quality.ts GOVERNOR.relief). */
  private applyRelief(resize: boolean): void {
    const r = this.quality.relief;
    this.renderer.setPixelRatio(Math.min(this.quality.profile.maxPixelRatio, window.devicePixelRatio) * r.pixelRatio);
    this.effects.smokeRelief = r.smoke;
    if (resize) this.resize();
  }

  /** Auto-quality relief step in force (0 = none); the stats overlay may show it. */
  get qualityRelief(): number {
    return this.quality.reliefStep;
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
    this.front.forceRepaint();
  }

  /** Territory overlay uploads so far: rect uploads, bytes sent, full-texture fallbacks (instrumentation). */
  get overlayUploads(): { readonly rects: number; readonly bytes: number; readonly full: number } {
    return this.front.uploads;
  }

  /** Owner-field change detection (scripts/overlay-shots.mjs reads its stats). */
  get frontDiff(): FrontPainter['diff'] {
    return this.front.diff;
  }

  /** Where the missiles in the air will come down (red, an inner ring closing in as they fall), and what our recon aircraft see. */
  private ringsUnder(ppm: number): GroundRing[] {
    const w = this.match.world;
    const out: GroundRing[] = [];
    const width = Math.max(1.6, 2.2 / Math.max(0.05, ppm));
    for (const p of w.projectiles) {
      if (!isMissile(p) || p.done) continue;
      missileFall(p, (x, z) => w.terrain.heightAt(x, z), this.fall);
      // (whose it is, and who is under it: the others only saw it go up)
      if (!this.spectator && p.owner !== this.playerId && !underMissile(w, this.playerId, this.fall)) continue;
      const r = p.blastRadius;
      const beat = 0.55 + 0.35 * Math.sin(performance.now() / 160);
      out.push({ x: this.fall.x, z: this.fall.z, r, width: width * 1.6, color: RED, alpha: beat });
      out.push({ x: this.fall.x, z: this.fall.z, r: Math.max(2, r * Math.min(1, this.fall.s / 30)), width, color: RED, alpha: 0.8 });
    }
    for (const { stops } of raidsShown(w, this.spectator ? null : this.playerId)) for (const s of stops) out.push({ x: s.x, z: s.z, r: AIR.raid.ringM, width: width * 1.4, color: RED, alpha: 0.4 + 0.25 * Math.sin(performance.now() / 260) });
    for (const p of w.planes) {
      if (p.kind !== 'recon' || !inTheAir(p) || (!this.spectator && p.owner !== this.playerId)) continue;
      out.push({ x: p.x, z: p.z, r: AIR.sightM, width, color: this.ringColor.set(w.factions[p.owner].color).clone(), alpha: 0.4 });
    }
    return out;
  }

  dispose(): void {
    clearWarm();
    forgetTown();
    this.buildingArt?.dispose();
    this.structureViews.dispose();
    this.bridgeCollapse.dispose();
    this.railField.dispose();
    this.planes.dispose();
    this.missiles.dispose();
    this.rings.dispose();
    this.extraViews.dispose();
    this.objectiveMarkers.dispose();
    this.routeInk.dispose();
    this.drawn.dispose();
    this.sectorInk.dispose();
    this.counterMask.dispose();
    this.overlay.dispose();
    this.tilt.dispose();
    this.pipeline?.dispose();
    this.fireLights?.dispose();
    this.effects.dispose();
    // Take the scene apart, so that one mesh somebody still points at does not hold all of it.
    const all: THREE.Object3D[] = [];
    this.scene.traverse((o) => all.push(o));
    for (const o of all) o.clear();
    this.renderer.dispose();
  }
}
