import * as THREE from 'three';
import { FRONTLINE } from '../sim/config';
import { Ground, type Terrain } from '../sim/terrain';
import { smoothBankHeights } from './bankSmoothing';
import { roadDistanceField, roadDistanceTexture } from './roadField';
import { buildScatter } from './scatter';
import { buildSettlements, type Settlements } from './settlements';
import { computeTerrainAttribs, type TerrainAttribs } from './terrainColor';
import { terrainMaterial, type TerrainUniforms } from './terrainMaterial';
import { DIET } from './diet';
import { groundWeights, type GroundWeights } from './ground/groundBlend';
import { groundMaterial, lambertTintAt, makePlanUniforms, type PlanUniforms } from './ground/groundMaterial';
import { bakeGroundPlan, type GroundPlan } from './ground/planBake';
import { GroundCover } from './ground/cover/groundCover';
import { loadGroundTextures, makeGroundTextureUniforms, type GroundTextureUniforms } from './ground/groundTextures';
import { ScarMap } from './ground/scarMap';
import { groundTier } from './ground/groundTiers';
import { farChannels, farGround, farTiles, pickVerts } from './ground/groundFar';
import { buildSnowField, groundSeason, groundSnowAt, isWinter, withPlan, type SnowField } from './ground/groundSnow';
import { makeSnowMapUniforms, snowMapData, snowMapTexture, snowMapXf, snowNoiseTexture, type SnowMapUniforms } from './ground/groundSnowMap';
import { nextSnowVariant, type SnowVariant } from './ground/groundSnowShader';
import { registerWarmVariants } from './perceptual/shaderWarm';
import { groundColorAt, type GroundColorSource } from './ground/groundColor';
import type { SnowDebug } from './ground/groundMaterial';
import { GROUND_DEBUG_FLAGS, groundDebugFromSearch, type GroundDebugFlag } from './ground/groundDebug';
import { buildForests, type Forests } from './vegetation';
import { vegArtEnabled } from './vegetation/manifest';
import { VegetationArt } from './vegetation/vegetationArt';
import { townTreeSink, type TownTreeSink } from './vegetation/townTrees';
import { townField, townGrids, type TownGrid } from './townPlan';
import { buildTownProps } from './townProps';
import { buildWonder } from './wonder/wonder';
import { WaterArt, approachRamps, planBridges, waterFromSearch } from './water/waterArt';
import { applyApproachRamps } from './water/approach';
import { pointBars } from './water/pointBars';
import { bankWeightsOff, shoreField, type ShoreData } from './water/shoreField';

/** Dry cells within this many cells of water get a shore level. */
const SHORE_REACH = 4;

/** Per cell: for dry ground near water, the highest nearby water surface; NaN elsewhere. */
function shoreLevels(t: Terrain): Float32Array {
  const nx = t.nx;
  const nz = t.nz;
  const out = new Float32Array(nx * nz).fill(NaN);
  for (let j = 0; j < nz; j++) {
    for (let i = 0; i < nx; i++) {
      const w = t.waterSurface[j * nx + i];
      if (Number.isNaN(w)) continue;
      for (let dj = -SHORE_REACH; dj <= SHORE_REACH; dj++) {
        for (let di = -SHORE_REACH; di <= SHORE_REACH; di++) {
          const ii = i + di;
          const jj = j + dj;
          if (ii < 0 || jj < 0 || ii >= nx || jj >= nz) continue;
          const k = jj * nx + ii;
          const g = t.ground[k];
          if (g === Ground.Water || g === Ground.Ford || !Number.isNaN(t.waterSurface[k])) continue;
          if (!(out[k] >= w)) out[k] = w;
        }
      }
    }
  }
  return out;
}

/**
 * Copy of an indexed geometry whose groups are merged by material: group k of the source is
 * drawn with material `materialOf[k]`, and the result has one group per material (in order).
 */
export function regroupByMaterial(src: THREE.BufferGeometry, materialOf: readonly number[]): THREE.BufferGeometry {
  const index = src.getIndex();
  if (!index) return src;
  const g = src.clone();
  const out: number[] = [];
  g.clearGroups();
  const mats = [...new Set(materialOf)].sort((a, b) => a - b);
  for (const m of mats) {
    const start = out.length;
    src.groups.forEach((gr, k) => {
      if (materialOf[k] !== m) return;
      for (let i = gr.start; i < gr.start + gr.count; i++) out.push(index.getX(i));
    });
    g.addGroup(start, out.length - start, m);
  }
  g.setIndex(out);
  return g;
}

/**
 * Winter: from this many pixels per metre (camera zoom) the ground keeps its textured near path.
 * Below it (overview, mid and the 2560x1440 close band at ~8 ppm) the winter ground draws the
 * untextured far colour wherever the snow leaves ground showing (round 3: measured -0.2 ms at close
 * against +0.6 with the near path kept from 6 ppm).
 */
const SNOW_FULL_PPM = 10;
/** Winter: below this many pixels per metre (the overview) the ground draws the `far` program. */
const SNOW_FAR_PPM = 2;

/** Grid cells per terrain tile (tiles let the camera and shadow passes cull). */
const TILE_CELLS = 64;
/**
 * Ground tiles' renderOrder when drawn last among the opaque objects (perceptual: early-z then
 * rejects the ground under buildings, trees and units). 0.5 sits after every renderOrder-0 opaque
 * object and before the layers that already draw after the ground (renderOrder >= 1: decals,
 * water, markers, ink), so their order relative to the ground is unchanged.
 */
export const GROUND_LAST_ORDER = 0.5;

/** The snow programs a winter session reaches (groundSnowShader.ts SnowVariant). */
export const SNOW_VARIANTS: readonly SnowVariant[] = ['far', 'lite', 'full'];

/**
 * A warm pass over the snow programs: each variant set and drawn once, the current one restored
 * (also if a draw throws). Summer: nothing to switch, no draw.
 */
export function snowVariantWarmPass(winter: boolean, current: () => SnowVariant, set: (v: SnowVariant) => void): (draw: () => void) => void {
  return (draw) => {
    if (!winter) return;
    const keep = current();
    try {
      for (const v of SNOW_VARIANTS) {
        set(v);
        draw();
      }
    } finally {
      set(keep);
    }
  };
}

/**
 * The diorama table: tiled vertex-coloured heightfield (fields, contours and the front-line
 * overlay are applied in its shader), animated rivers, bridges, forests, towns and the
 * wooden table edge.
 */
export class TerrainView {
  readonly group = new THREE.Group();
  readonly overlayCanvas: HTMLCanvasElement;
  readonly overlayTex: THREE.CanvasTexture;
  /** Rivers, shore term and bridges (5.0 water; `?water=old` keeps the 4.x ones). */
  readonly water: WaterArt;
  readonly uniforms: TerrainUniforms;
  readonly forests: Forests;
  /** Rocks and edge shrubs (hidden at overview zoom where they are sub-pixel). */
  readonly scatter = new THREE.Group();
  /** 4.x scatter (rocks and edge shrubs); hidden when the 5.0 vegetation draws both. */
  private readonly scatterFull: THREE.Group;
  /** 5.0 authored vegetation (null with `?veg=old`); loads in `initGround`. */
  readonly vegetation: VegetationArt | null;

  /** Render heights (visual heights with eased river banks). */
  readonly heights: Float32Array;
  /** Dry cells near water: the local water level (NaN elsewhere); see surfaceAt. */
  private readonly shore: Float32Array;
  /** surfaceAt's scratch (x, z, height) for surfaceInto. */
  private readonly surfBuf = new Float64Array(3);
  /** Street grids of the towns and cities (render-side reconstruction). */
  readonly towns: TownGrid[];
  /** Buildings and landmarks; `setDetail` swaps in the town props (overview / lower tiers off). */
  readonly settlements: Settlements;
  /** 5.0 ground: the persistent scar map (null with `?ground=off`). */
  readonly scars: ScarMap | null;
  /** 5.0 ground: the material layer stacks (null with `?ground=off`). */
  readonly groundTextures: GroundTextureUniforms | null;
  /** 5.0 ground: the static plan's uniforms (texture set by `initGround`). */
  private readonly planUniforms: PlanUniforms = makePlanUniforms();
  private plan: GroundPlan | null = null;
  private tiles: THREE.Group | null = null;
  /** The ground at whole-map zoom (ground/groundFar.ts), drawn in place of the tiles; null on the 4.x ground. */
  private farTiles: THREE.Group | null = null;
  /** 5.0 ground cover (hedgerows, tufts, clods); built by `initGround`. */
  cover: GroundCover | null = null;
  private farm: Float32Array | null = null;
  private readonly tier: number;
  /** Winter ground (`?season=winter`, the vegetation's season query): snow in the ground shader and cover. */
  private readonly winter: boolean;
  /** What `snowAt` reads (groundSnow.ts); replaced, never edited, when the plan is baked. */
  private snowField: SnowField | null = null;
  /** What `groundColorAt` reads (ground/groundColor.ts); replaced, never edited, when the plan is baked. */
  private colorSrc: GroundColorSource | null = null;
  /** Winter: the baked snow map the ground shader reads (texture set by `initGround`). */
  private readonly snowMap: SnowMapUniforms = makeSnowMapUniforms();
  /** Winter A/B: the ground drawn without / with its snow pass on the same page (no-op in summer). */
  readonly setSnowPass: (on: boolean) => void;
  /** Winter: which ground program the zoom asks for (groundSnowShader.ts snowHooks). */
  private readonly setSnowVariant: (v: SnowVariant) => void;
  private snowVariant: SnowVariant = 'full';
  /** Winter: camera ppm from which the textured near path is kept (SNOW_FULL_PPM; settable for A/B runs). */
  snowFullPpm = SNOW_FULL_PPM;
  /** Winter: camera ppm below which the `far` program is drawn (SNOW_FAR_PPM; settable for A/B runs). */
  snowFarPpm = SNOW_FAR_PPM;
  /** Winter attribution (scripts/ground-attrib.mjs): see groundMaterial.ts setSnowDebug. */
  readonly setSnowDebug: (flags: SnowDebug) => void;
  /** Ground cost attribution (groundDebug.ts, `?gdbg=`): drop the named terms; [] = normal. No-op on the 4.x ground. */
  readonly setGroundDebug: (flags: readonly GroundDebugFlag[]) => void;
  /** Ground far-path threshold override (metres per pixel; null = GROUND_FAR_MPP). No-op on the 4.x ground. */
  readonly setGroundFarMpp: (mpp: number | null) => void;
  /** Lambert candidate: brightness factor on the ground colour (parity with PBR). No-op on the 4.x ground. */
  readonly setGroundLambertTint: (k: number) => void;
  /** Per frame (renderer): the day phase (0 dawn .. 1 dusk) sets the Lambert parity tint. No-op on the 4.x ground. */
  readonly setGroundDayPhase: (phase: number) => void;
  /** The 5.0 ground's two lighting materials (setGroundLighting); null on the 4.x ground. */
  private readonly groundMats: { readonly pbr: THREE.Material; readonly lambert: THREE.Material } | null;

  /**
   * `diet` (Phase 1a, default on): vegetation levels of detail and finer town-prop tiles.
   * `ground` (5.0, default on): textured ground layers and the scar map; off = the 4.x ground.
   * `tier`: the quality tier the match starts on (scar map and layer stack sizes).
   */
  constructor(private readonly terrain: Terrain, diet = true, ground = true, tier = 0) {
    // 5.0 water: the bridges are planned first so the approach roads can meet their decks.
    const search = globalThis.location?.search ?? '';
    const freshWater = waterFromSearch(search) === 'new';
    const eased = smoothBankHeights(terrain);
    const plans = freshWater ? planBridges(terrain, eased) : [];
    const rivers = terrain.def.rivers.map((r) => ({ points: r.points, width: r.width }));
    // Point bars on the inside of bends (render heights; before the shore field and the water).
    this.heights = freshWater ? pointBars(terrain, applyApproachRamps(eased, terrain, approachRamps(plans)), rivers) : eased;
    this.shore = shoreLevels(terrain);
    this.towns = townGrids(terrain);
    this.overlayCanvas = document.createElement('canvas');
    // One pixel per control-field cell (2.2): the terrain shader blurs it with a few bilinear
    // taps. (2.1 upscaled it with a canvas blur filter onto a 2.5 m canvas — ~15 ms on the main
    // thread every field update, four times a second at 8×.)
    const fnx = Math.ceil(terrain.width / FRONTLINE.cell);
    const fnz = Math.ceil(terrain.depth / FRONTLINE.cell);
    this.overlayCanvas.width = fnx;
    this.overlayCanvas.height = fnz;
    this.overlayTex = new THREE.CanvasTexture(this.overlayCanvas);
    this.overlayTex.magFilter = THREE.LinearFilter;
    this.overlayTex.minFilter = THREE.LinearFilter;
    this.overlayTex.generateMipmaps = false;
    this.overlayTex.colorSpace = THREE.SRGBColorSpace;
    // Premultiplied: bilinear taps between a tinted and an empty cell fade the tint instead of
    // darkening it toward the empty cells' black.
    this.overlayTex.premultiplyAlpha = true;
    const overlaySize = { w: fnx * FRONTLINE.cell, d: fnz * FRONTLINE.cell, res: new THREE.Vector2(fnx, fnz) };
    this.groundTextures = ground ? makeGroundTextureUniforms() : null;
    this.tier = tier;
    this.winter = isWinter(groundSeason(search));
    const gt = groundTier(tier);
    // The fine scar level (64 MB on tier 0) is allocated at load only on tier 0; other tiers that
    // draw it allocate it on first need (ScarMap.update), tiers without it never.
    this.scars = ground ? new ScarMap(terrain.width, terrain.depth, gt.scar, tier === 0) : null;
    const ground5 = this.groundTextures && this.scars
      ? groundMaterial({ overlay: this.overlayTex, width: overlaySize.w, depth: overlaySize.d, road: roadDistanceTexture(terrain), overlayRes: overlaySize.res, textures: this.groundTextures, scar: this.scars.uniforms, plan: this.planUniforms, winter: this.winter, snow: this.snowMap })
      : null;
    const { material, uniforms } = ground5 ?? terrainMaterial(this.overlayTex, overlaySize.w, overlaySize.d, roadDistanceTexture(terrain), overlaySize.res);
    this.setSnowPass = ground5 ? ground5.setSnow : () => undefined;
    this.setSnowVariant = ground5 ? ground5.setSnowVariant : () => undefined;
    // Shader warm (perceptual): the snow programs compile at load, not on the first zoom change.
    if (ground5 && this.winter) registerWarmVariants('ground', (draw) => this.warmGroundVariants(draw));
    this.setSnowDebug = ground5 ? ground5.setSnowDebug : () => undefined;
    this.setGroundDebug = ground5 ? ground5.setDebug : () => undefined;
    this.setGroundFarMpp = ground5 ? ground5.setFarMpp : () => undefined;
    this.groundMats = ground5 ? { pbr: ground5.material, lambert: ground5.lambert } : null;
    this.setGroundLambertTint = ground5 ? ground5.setLambertTint : () => undefined;
    const season = this.winter ? 'winter' : 'summer';
    let lastPhase = NaN;
    // Per frame from the renderer: the Lambert parity tint follows the day phase (lambertTintAt);
    // a phase equal to the last one writes nothing.
    this.setGroundDayPhase = ground5 ? (phase: number): void => {
      if (phase === lastPhase) return;
      lastPhase = phase;
      ground5.setLambertTint(lambertTintAt(season, phase));
    } : () => undefined;
    if (ground5) {
      // Cost attribution (groundDebug.ts): `?gdbg=NO_SCAR,UNLIT`; nothing is compiled in without it.
      const gd = groundDebugFromSearch(search);
      if (gd.unknown.length > 0) console.warn(`[ground] ?gdbg: unknown ${gd.unknown.join(', ')} (known: ${GROUND_DEBUG_FLAGS.join(', ')})`);
      if (gd.flags.length > 0) ground5.setDebug(gd.flags);
      // `?gfar=0.55`: the far-path threshold (metres per pixel) instead of GROUND_FAR_MPP (escape / A/B).
      const gfar = Number(new URLSearchParams(search).get('gfar'));
      if (Number.isFinite(gfar) && gfar > 0) ground5.setFarMpp(gfar);
    }
    this.uniforms = uniforms;
    if (this.groundTextures) void loadGroundTextures(this.groundTextures, gt.textureScale, (what, err) => console.warn(`[ground] ${what} not loaded; drawing the layer tints`, err));
    const shore = freshWater ? shoreField({ nx: terrain.nx, nz: terrain.nz, cell: terrain.cell, waterSurface: terrain.waterSurface, heights: this.heights }) : null;
    this.tiles = this.buildTiles(material, ground, ground ? shore : null);
    this.group.add(this.tiles);
    if (this.farTiles) this.group.add(this.farTiles);
    // The ground draws after the other opaque objects (GROUND_LAST_ORDER; default since 2026-12-09,
    // pixel identity shown in a paused battle and A-B-B-A in the units lab); `?gorder=first` is the escape.
    this.setGroundDrawLast(new URLSearchParams(search).get('gorder') !== 'first');
    // Matte Lambert lighting with the glossy spots kept (default since 2026-12-09, perceptual item 2:
    // -0.30 ms mid, -0.50 ms overview); `?glight=pbr` and setGroundLighting('pbr') are the escape.
    this.setGroundLighting(new URLSearchParams(search).get('glight') === 'pbr' ? 'pbr' : 'lambert');
    this.water = new WaterArt(terrain, this.heights, tier, search, shore ? { plans, shore, roadDist: roadDistanceField(terrain), heightAt: (x, z) => this.surfaceAt(x, z) } : null);
    this.group.add(this.water.group);
    this.forests = buildForests(terrain, diet);
    this.scatterFull = buildScatter(terrain, diet);
    this.scatter.add(this.scatterFull);
    this.vegetation = vegArtEnabled(location.search) ? this.makeVegetation() : null;
    if (this.vegetation) this.group.add(this.vegetation.group);
    const props = buildTownProps(terrain, this.towns, (x, z) => this.surfaceAt(x, z), diet ? DIET.propTile : undefined);
    this.settlements = buildSettlements(terrain, props, diet);
    this.group.add(this.forests.group, this.scatter, this.settlements.group, this.buildBase(diet));
    const wonder = buildWonder(terrain.def.features?.find((f) => f.kind === 'wonder'), (x, z) => terrain.heightAt(x, z), this.winter);
    if (wonder) this.group.add(wonder);
  }

  /** Allocate the scar map and bake the static ground plan (once, with the renderer). */
  initGround(renderer: THREE.WebGLRenderer): void {
    void this.vegetation?.load(renderer, (what, err) => console.warn(`[vegetation] ${what}: 4.x vegetation kept (${err instanceof Error ? err.message : String(err)})`));
    if (!this.scars || !this.tiles) return;
    this.scars.init(renderer);
    this.plan = bakeGroundPlan(renderer, this.tiles, this.terrain.width, this.terrain.depth);
    this.planUniforms.uPlan.value = this.plan.texture;
    this.planUniforms.uPlanXf.value.copy(this.plan.xf);
    if (this.farm) {
      const t = this.terrain;
      const bytes = { data: this.plan.readBytes(renderer), w: this.plan.size.w, h: this.plan.size.h, texel: this.plan.size.texel };
      const ct = { nx: t.nx, nz: t.nz, cell: t.cell, groundAt: (x: number, z: number) => t.groundAt(x, z) as number, buildingAt: (x: number, z: number) => t.buildingH(x, z) > 0 };
      this.cover = new GroundCover(ct, bytes, this.farm, (x, z) => this.surfaceAt(x, z), groundTier(this.tier).cover, this.winter, this.winter ? (ppm) => this.pickSnowVariant(ppm) : null, !this.vegetation);
      if (this.snowField) this.snowField = withPlan(this.snowField, bytes);
      if (this.colorSrc) this.colorSrc = { ...this.colorSrc, plan: bytes, snow: this.snowField };
      if (this.snowField?.winter) {
        // Winter: bake the cover once (the accessor per 2.5 m texel, groundSnowMap.ts), then let the
        // bridge fill cones read the accessor too (water/waterArt.ts setSnowAt). Summer does neither.
        const m = snowMapData(this.snowField, this.terrain.width, this.terrain.depth);
        this.snowMap.uSnowMap.value = snowMapTexture(m);
        this.snowMap.uSnowXf.value.copy(snowMapXf(m));
        this.snowMap.uSnowNoise.value = snowNoiseTexture();
        this.water.setSnowAt((x, z) => this.snowAt(x, z));
      }
      this.group.add(this.cover.group);
      this.scars.onCrater = (x, z, r, seed) => this.cover?.crater(x, z, r, seed);
      // Hedges only on the tiers that drew the 4.x ones (groundTiers.ts cover.hedges).
      if (this.vegetation && groundTier(this.tier).cover.hedges) this.vegetation.setHedges(this.cover.hedgePoints.filter((p) => { const g = ct.groundAt(p.x, p.z); return g === Ground.Open || g === Ground.Mud; }));
    }
  }

  /**
   * Snow cover (0 bare .. 1 deep) of the undisturbed ground at (x, z), as the ground shader draws
   * it: 0 unless the season is winter and the 5.0 ground is on (groundSnow.ts). For placing props
   * (call at placement time, not per frame); field crops and hedge drifts count once the plan is baked.
   */
  snowAt(x: number, z: number): number {
    return this.snowField ? groundSnowAt(this.snowField, x, z) : 0;
  }

  /**
   * Winter: overview and mid zoom draw the `lite` ground program (no textured near path), close zoom
   * the `full` one; a 1 ppm band of hysteresis keeps a zoom at the edge from flipping programs.
   */
  /**
   * Warm pass for the ground's state-switched programs (perceptual/shaderWarm.ts): winter's snow
   * programs (far / lite / full, chosen by zoom) each drawn once, then the current one restored.
   * Summer has one ground program (the main warm draws it); debug and escape variants are left out.
   */
  private warmGroundVariants(draw: () => void): void {
    snowVariantWarmPass(this.winter, () => this.snowVariant, (v) => this.setSnowVariant(v))(draw);
  }

  private pickSnowVariant(ppm: number): void {
    const next = nextSnowVariant(this.snowVariant, ppm, this.snowFarPpm, this.snowFullPpm);
    if (next === this.snowVariant) return;
    this.snowVariant = next;
    this.setSnowVariant(next);
  }

  /**
   * The ground's own colour at (x, z): linear RGB before lighting, as the far path draws it (summer)
   * or the far snow program over it (winter); written into `out` when given (ground/groundColor.ts).
   * Build time only (e.g. per rail-bank vertex); field crops and hedges count once the plan is baked.
   * With `?ground=off` it is the terrain vertex colour with the same mottle.
   */
  groundColorAt(x: number, z: number, out?: THREE.Color): THREE.Color {
    const target = out ?? new THREE.Color();
    return this.colorSrc ? groundColorAt(this.colorSrc, x, z, target) : target.setRGB(0.2, 0.2, 0.15, THREE.LinearSRGBColorSpace);
  }

  /** The snow field itself (pass to groundSnowAt), for callers that place many props in one loop. */
  get snow(): SnowField | null {
    return this.snowField;
  }

  /** Town-tree hook for the buildings (vegetation/townTrees.ts); a no-op reporting false with `?veg=old`. */
  get townTrees(): TownTreeSink {
    return townTreeSink(this.vegetation);
  }

  /** 5.0 vegetation over this terrain; it hides the 4.x parts it replaces once its assets load. */
  private makeVegetation(): VegetationArt {
    const t = this.terrain;
    const cells = new Set<number>();
    for (const b of t.buildings) cells.add(Math.floor(b.z / 10) * 10000 + Math.floor(b.x / 10));
    const buildingNear = (x: number, z: number, r: number): boolean => {
      for (let j = Math.floor((z - r) / 10); j <= Math.floor((z + r) / 10); j++) {
        for (let i = Math.floor((x - r) / 10); i <= Math.floor((x + r) / 10); i++) if (cells.has(j * 10000 + i)) return true;
      }
      return false;
    };
    const vt = {
      width: t.width, depth: t.depth, maxHeight: t.maxHeight, trees: t.trees, towns: t.def.towns,
      groundAt: (x: number, z: number) => t.groundAt(x, z) as number, heightAt: (x: number, z: number) => t.heightAt(x, z), buildingNear,
    };
    return new VegetationArt(vt, (x, z) => this.surfaceAt(x, z), { showOld: (trees, shrubs) => this.showOldVegetation(trees, shrubs) }, this.tier);
  }

  /** Show or hide the 4.x trees, edge shrubs and placeholder hedges (the 5.0 vegetation's A/B). */
  private showOldVegetation(trees: boolean, shrubs: boolean): void {
    this.forests.group.visible = trees;
    // The 5.0 shrubs asset also carries the boulders: with it, no 4.x scatter (rocks or shrubs).
    this.scatterFull.visible = shrubs;
    // Placeholder hedges are built on first show (load failed, A/B off); none while 5.0 hedges load.
    this.cover?.showHedges(shrubs);
  }

  /** Every ground mesh, of both levels. */
  private groundMeshes(): THREE.Mesh[] {
    return [...(this.tiles?.children ?? []), ...(this.farTiles?.children ?? [])] as THREE.Mesh[];
  }

  /** Per frame (renderer): full or far ground for the view's scale (`far` forces one: A/B, tests). */
  setGroundLevel(ppm: number, far = this.farTiles !== null && farGround(ppm, this.farTiles.visible)): void {
    if (!this.tiles || !this.farTiles) return;
    this.farTiles.visible = far;
    this.tiles.visible = !far;
  }

  /** Ground lighting path (A/B): full PBR (default) or the matte Lambert candidate. No-op on the 4.x ground. */
  setGroundLighting(mode: 'pbr' | 'lambert'): void {
    const m = this.groundMats?.[mode];
    if (!m) return;
    for (const t of this.groundMeshes()) t.material = m;
  }

  /** Draw the ground tiles after the other opaque objects (true) or in the depth-sorted mix (false). */
  setGroundDrawLast(on: boolean): void {
    const tiles = this.groundMeshes();
    for (const m of tiles) m.renderOrder = on ? GROUND_LAST_ORDER : 0;
    // Drawn last, the ground must lose depth ties (feet, flat props at ground depth) as it did when
    // they were drawn after it: strict Less instead of LessEqual. Material state, no recompile. Every
    // ground material: both lighting paths of the 5.0 ground, and the tiles' own (the 4.x ground,
    // `?ground=off`, has no groundMats; its material is used by the tiles only).
    const mats = new Set<THREE.Material>(this.groundMats ? [this.groundMats.pbr, this.groundMats.lambert] : []);
    for (const m of tiles) for (const mat of Array.isArray(m.material) ? m.material : [m.material]) mats.add(mat);
    for (const mat of mats) mat.depthFunc = on ? THREE.LessDepth : THREE.LessEqualDepth;
  }

  /** True while the ground draws after the other opaque objects. */
  get groundDrawLast(): boolean {
    const first = this.tiles?.children[0];
    return first !== undefined && first.renderOrder === GROUND_LAST_ORDER;
  }

  /**
   * Height of the *rendered* ground at (x, z): the same render heights and the same triangle
   * split as the tile meshes (diagonal from (i+1, j) to (i, j+1)), so anything placed with it
   * touches the visible surface exactly. The sim's `heightAt` is bilinear on the un-eased sim
   * grid; it differs by up to a few decimetres on curved ground and by metres on eased river
   * banks. Bridge decks (road cells over water, incl. pontoons) keep the sim height: the render
   * mesh is the carved channel under them.
   */
  /**
   * Changes whenever a value surfaceAt / surfaceInto can return changes, and only then (caches of the
   * ground height, e.g. under halted units). The render heights and shore levels are fixed after
   * construction; the rest is the live sim terrain, whose writers bump `Terrain.surfaceRev`.
   */
  get surfaceRev(): number {
    return this.terrain.surfaceRev;
  }

  surfaceAt(x: number, z: number): number {
    const b = this.surfBuf;
    b[0] = x;
    b[1] = z;
    this.surfaceInto(b, 0);
    return b[2];
  }

  /**
   * `surfaceAt` without allocating, for per-unit callers: x, z in buf[o], buf[o + 1]; the height is
   * written to buf[o + 2]. A number returned from a call that is not inlined is a heap number in V8;
   * a Float64Array slot is not. The one implementation (surfaceAt calls this one).
   */
  surfaceInto(buf: Float64Array, o: number): void {
    const x = buf[o];
    const z = buf[o + 1];
    const t = this.terrain;
    const nx = t.nx;
    const fx = Math.min(Math.max(x / t.cell, 0), nx - 1.0001);
    const fz = Math.min(Math.max(z / t.cell, 0), t.nz - 1.0001);
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const k = j * nx + i;
    // Bridge cells: sim deck height (nearest cell, as the sim rasterises roads).
    const kn = Math.round(fz) * nx + Math.round(fx);
    if (t.ground[kn] === Ground.Road && !Number.isNaN(t.waterSurface[kn])) {
      this.simHeightInto(buf, o);
      return;
    }
    const tx = fx - i;
    const tz = fz - j;
    const h = this.heights;
    let y: number;
    if (tx + tz <= 1) y = h[k] + (h[k + 1] - h[k]) * tx + (h[k + nx] - h[k]) * tz;
    else {
      const d = h[k + nx + 1];
      y = d + (h[k + nx] - d) * (1 - tx) + (h[k + 1] - d) * (1 - tz);
    }
    // Eased banks push the drawn shoreline onto cells the sim treats as dry: keep units there
    // at the water's edge (never under the water sheet, never above the sim ground).
    const sh = this.shore[kn];
    if (!Number.isNaN(sh) && y < sh + 0.15) {
      this.simHeightInto(buf, o);
      y = Math.min(buf[o + 2], sh + 0.15);
    }
    buf[o + 2] = y;
  }

  /**
   * The sim's `Terrain.heightAt` (sim/terrain.ts) at (buf[o], buf[o + 1]) into buf[o + 2]: same
   * clamp and operation order, so bit-identical (tests/surfaceInto.test.ts checks it against the
   * sim method). Written to the buffer, not returned: a returned double from a call V8 does not
   * inline is a heap number (16 B on every bridge sample, measured; banks likewise).
   */
  private simHeightInto(buf: Float64Array, o: number): void {
    const x = buf[o];
    const z = buf[o + 1];
    const t = this.terrain;
    const fx0 = x / t.cell, hx = t.nx - 1.0001;
    const fz0 = z / t.cell, hz = t.nz - 1.0001;
    const fx = fx0 < 0 ? 0 : fx0 > hx ? hx : fx0;
    const fz = fz0 < 0 ? 0 : fz0 > hz ? hz : fz0;
    const i = Math.floor(fx);
    const j = Math.floor(fz);
    const tx = fx - i;
    const tz = fz - j;
    const h = t.heights;
    const n = t.nx;
    const a = h[j * n + i];
    const b = h[j * n + i + 1];
    const c = h[(j + 1) * n + i];
    const d = h[(j + 1) * n + i + 1];
    buf[o + 2] = a * (1 - tx) * (1 - tz) + b * tx * (1 - tz) + c * (1 - tx) * tz + d * tx * tz;
  }

  /**
   * `shore` (5.0 water): each vertex carries the shore field (level, distance from the waterline,
   * band width) for the ground's shore term, which then draws the banks instead of the plan.
   */
  private buildTiles(material: THREE.Material, ground: boolean, shore: ShoreData | null): THREE.Group {
    const t = this.terrain;
    const a = computeTerrainAttribs(t, this.heights);
    const gw0 = ground ? groundWeights(t, this.heights) : null;
    const gw = gw0 && shore ? { a: gw0.a, b: bankWeightsOff(gw0.b, shore) } : gw0;
    if (ground) this.farm = a.farm;
    const roadD = roadDistanceField(t);
    const townD = townField(t, this.towns);
    if (ground) {
      this.snowField = buildSnowField({
        season: this.winter ? 'winter' : 'summer', grid: t, heights: this.heights, roadD, farm: a.farm, shoreLevel: this.shore, plan: null,
        towns: this.towns, buildings: { data: t.bldH, nx: t.bnx, nz: t.bnz, cell: t.bcell },
      });
    }
    const noWeights = gw ? null : new Float32Array(t.nx * t.nz * 4);
    this.colorSrc = {
      nx: t.nx, nz: t.nz, cell: t.cell, color: a.color, farm: ground ? a.farm : new Float32Array(t.nx * t.nz),
      ga: gw?.a ?? noWeights ?? new Float32Array(0), gb: gw?.b ?? noWeights ?? new Float32Array(0), roadD, plan: null, snow: this.snowField,
      normal: a.normal,
    };
    const g = new THREE.Group();
    const nx = t.nx;
    for (let tj = 0; tj < t.nz - 1; tj += TILE_CELLS) {
      for (let ti = 0; ti < nx - 1; ti += TILE_CELLS) {
        const ci = Math.min(TILE_CELLS, nx - 1 - ti);
        const cj = Math.min(TILE_CELLS, t.nz - 1 - tj);
        const vx = ci + 1;
        const vz = cj + 1;
        const pos = new Float32Array(vx * vz * 3);
        const nor = new Float32Array(vx * vz * 3);
        const col = new Float32Array(vx * vz * 3);
        const farm = new Float32Array(vx * vz);
        const ang = new Float32Array(vx * vz);
        const road = new Float32Array(vx * vz);
        const town = new Float32Array(vx * vz * 4);
        const square = new Float32Array(vx * vz);
        const ga = gw ? new Float32Array(vx * vz * 4) : null;
        const gb = gw ? new Float32Array(vx * vz * 4) : null;
        const sy = shore ? new Float32Array(vx * vz * 3) : null;
        for (let j = 0; j < vz; j++) {
          for (let i = 0; i < vx; i++) {
            const k = j * vx + i;
            const src = (tj + j) * nx + ti + i;
            pos[k * 3] = (ti + i) * t.cell;
            pos[k * 3 + 1] = this.heights[src];
            pos[k * 3 + 2] = (tj + j) * t.cell;
            for (let c = 0; c < 3; c++) {
              nor[k * 3 + c] = a.normal[src * 3 + c];
              col[k * 3 + c] = a.color[src * 3 + c];
            }
            farm[k] = a.farm[src];
            ang[k] = a.fieldAngle[src];
            road[k] = roadD[src];
            for (let c = 0; c < 4; c++) town[k * 4 + c] = townD[src * 5 + c];
            square[k] = townD[src * 5 + 4];
            if (sy && shore) {
              sy[k * 3] = shore.level[src];
              sy[k * 3 + 1] = shore.dist[src];
              sy[k * 3 + 2] = shore.width[src];
            }
            if (gw && ga && gb) {
              ga.set(gw.a.subarray(src * 4, src * 4 + 4), k * 4);
              gb.set(gw.b.subarray(src * 4, src * 4 + 4), k * 4);
            }
          }
        }
        const idx: number[] = [];
        for (let j = 0; j < cj; j++) {
          for (let i = 0; i < ci; i++) {
            const p = j * vx + i;
            idx.push(p, p + vx, p + 1, p + 1, p + vx, p + vx + 1);
          }
        }
        const geo = new THREE.BufferGeometry();
        geo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
        geo.setAttribute('normal', new THREE.BufferAttribute(nor, 3));
        geo.setAttribute('color', new THREE.BufferAttribute(col, 3));
        geo.setAttribute('aFarm', new THREE.BufferAttribute(farm, 1));
        geo.setAttribute('aFieldAng', new THREE.BufferAttribute(ang, 1));
        geo.setAttribute('aRoadD', new THREE.BufferAttribute(road, 1));
        geo.setAttribute('aTown', new THREE.BufferAttribute(town, 4));
        geo.setAttribute('aSquare', new THREE.BufferAttribute(square, 1));
        if (ga && gb) {
          geo.setAttribute('aGroundA', new THREE.BufferAttribute(ga, 4));
          geo.setAttribute('aGroundB', new THREE.BufferAttribute(gb, 4));
        }
        if (sy) geo.setAttribute('aShore', new THREE.BufferAttribute(sy, 3));
        geo.setIndex(idx);
        geo.computeBoundingSphere();
        const mesh = new THREE.Mesh(geo, material);
        mesh.receiveShadow = true;
        g.add(mesh);
      }
    }
    if (gw) this.farTiles = this.buildFarTiles(material, a, gw, roadD, townD, shore);
    return g;
  }

  /** The far level of the ground (ground/groundFar.ts): the same attributes on a merged grid, in larger meshes. */
  private buildFarTiles(material: THREE.Material, a: TerrainAttribs, gw: GroundWeights, roadD: Float32Array, townD: Float32Array, shore: ShoreData | null): THREE.Group {
    const t = this.terrain;
    const g = new THREE.Group();
    g.visible = false;
    for (const tile of farTiles(farChannels({ heights: this.heights, normal: a.normal, color: a.color, farm: a.farm, ga: gw.a, gb: gw.b, shore }), t.nx, t.nz)) {
      const v = tile.verts;
      const geo = new THREE.BufferGeometry();
      const set = (name: string, size: number, data: Float32Array): void => void geo.setAttribute(name, new THREE.BufferAttribute(data, size));
      const pos = new Float32Array(v.length * 3);
      const town = new Float32Array(v.length * 4);
      const square = new Float32Array(v.length);
      const sy = shore ? new Float32Array(v.length * 3) : null;
      v.forEach((k, n) => {
        pos.set([(k % t.nx) * t.cell, this.heights[k], Math.floor(k / t.nx) * t.cell], n * 3);
        for (let c = 0; c < 4; c++) town[n * 4 + c] = townD[k * 5 + c];
        square[n] = townD[k * 5 + 4];
        if (sy && shore) sy.set([shore.level[k], shore.dist[k], shore.width[k]], n * 3);
      });
      set('position', 3, pos);
      set('normal', 3, pickVerts(a.normal, 3, v));
      set('color', 3, pickVerts(a.color, 3, v));
      set('aFarm', 1, pickVerts(a.farm, 1, v));
      set('aFieldAng', 1, pickVerts(a.fieldAngle, 1, v));
      set('aRoadD', 1, pickVerts(roadD, 1, v));
      set('aTown', 4, town);
      set('aSquare', 1, square);
      set('aGroundA', 4, pickVerts(gw.a, 4, v));
      set('aGroundB', 4, pickVerts(gw.b, 4, v));
      if (sy) set('aShore', 3, sy);
      geo.setIndex(new THREE.BufferAttribute(tile.index, 1));
      geo.computeBoundingSphere();
      const mesh = new THREE.Mesh(geo, material);
      mesh.receiveShadow = true;
      g.add(mesh);
    }
    return g;
  }

  /** Wooden table edge under the diorama — sells the miniature look. */
  private buildBase(diet: boolean): THREE.Group {
    const g = new THREE.Group();
    const t = this.terrain;
    const depth = 30;
    const mat = new THREE.MeshStandardMaterial({ color: '#5a4632', roughness: 0.85 });
    const side = new THREE.MeshStandardMaterial({ color: '#7b6247', roughness: 0.9 });
    const box = new THREE.BoxGeometry(t.width + 24, depth, t.depth + 24);
    // Phase 1a: faces regrouped by material, two draw calls instead of six (same faces).
    const slab = diet ? new THREE.Mesh(regroupByMaterial(box, [1, 1, 0, 0, 1, 1]), [mat, side]) : new THREE.Mesh(box, [side, side, mat, mat, side, side]);
    // The table top sits under the lowest drawn ground: a river bed carved below sea level showed
    // the table's top face as a flat brown sheet across the river (5.0 water fix).
    let low = Infinity;
    for (let k = 0; k < this.heights.length; k++) low = Math.min(low, this.heights[k]);
    const top = Math.min(-0.5, low - 0.5);
    slab.position.set(t.width / 2, top - depth / 2, t.depth / 2);
    // (no shadows on it: a ship near the edge of the map would throw hers on the frame)
    g.add(slab);
    // Skirt walls from ground to slab so edges look like a cut terrain block.
    const skirtMat = new THREE.MeshStandardMaterial({ color: '#8a7454', roughness: 1, side: THREE.DoubleSide });
    const edges: [number, number, number, number][] = [
      [0, 0, t.width, 0], [t.width, 0, t.width, t.depth], [t.width, t.depth, 0, t.depth], [0, t.depth, 0, 0],
    ];
    for (const [x0, z0, x1, z1] of edges) {
      const n = Math.ceil(Math.hypot(x1 - x0, z1 - z0) / 8);
      const pos: number[] = [];
      for (let k = 0; k <= n; k++) {
        const x = x0 + ((x1 - x0) * k) / n;
        const z = z0 + ((z1 - z0) * k) / n;
        pos.push(x, t.heightAt(x, z), z, x, top - 0.5, z);
      }
      const idx: number[] = [];
      for (let k = 0; k < n; k++) idx.push(k * 2, k * 2 + 1, k * 2 + 2, k * 2 + 1, k * 2 + 3, k * 2 + 2);
      const geo = new THREE.BufferGeometry();
      geo.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
      geo.setIndex(idx);
      geo.computeVertexNormals();
      g.add(new THREE.Mesh(geo, skirtMat));
    }
    return g;
  }
}
