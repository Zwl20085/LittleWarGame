import * as THREE from 'three';
import { DecalLayer } from './decals';
import { DebrisMesh } from './debrisMesh';
import { expandRecipe, type SpawnCtx, type SpawnSink } from './expand';
import { loadFxAtlases, proceduralFxTextures, type FxTextures } from './fxTextures';
import { newFxUniforms, type FxUniforms } from './fxUniforms';
import { GpuPool, quadTemplate } from './gpuPool';
import { FX_LOOK, fireMaterial, smokeMaterial, streakMaterial } from './materials';
import type { Vec3 } from './motion';
import type { BandId, PoolId, Recipe } from './recipeTypes';
import { RECIPES } from './recipes';
import { Ribbons } from './ribbons';
import type { BandSpec } from './ringPool';
import { makeRng } from './rng';
import { TranslucentPass } from './translucentPass';

/**
 * Pool sizes on the high tier (slots per lifetime band). Medium and low run the same pools with
 * `TIER_FRACTION` of each band. Sized from the measured war barrage (docs/archive/PERFORMANCE_LOG.md,
 * "Effects rewrite"): the earth fingers keep about 5,000 short smoke puffs alive in a heavy
 * barrage, landed flecks live 6-10 s and clods 12-15 s. Smoke 9,000, fire 2,700, streaks 9,500,
 * debris 2,800 particles, 3,000 trail segments, 1,500 ground marks.
 */
export const FX_CAPS = {
  // Long smoke 6,000 (was 3,000): the battle-smoke columns (towns.ts, wreck streams) are many small puffs.
  smoke: [{ name: 'short', cap: 6000, policy: 'overwrite' }, { name: 'long', cap: 6000, policy: 'drop' }],
  fire: [{ name: 'short', cap: 2500, policy: 'overwrite' }, { name: 'long', cap: 200, policy: 'drop' }],
  streak: [{ name: 'short', cap: 7000, policy: 'overwrite' }, { name: 'long', cap: 2500, policy: 'overwrite' }],
  debris: [{ name: 'short', cap: 300, policy: 'overwrite' }, { name: 'long', cap: 2500, policy: 'overwrite' }],
  trails: 3000,
  decals: 1500,
  shadows: 160,
} as const satisfies Record<string, readonly BandSpec[] | number>;

export const TIER_FRACTION = [1, 0.5, 0.25] as const;

/** Prevailing wind (m/s): every drifting particle leans the same way (one weather system). */
export const WIND = new THREE.Vector3(2.1, 0.15, 0.8);

/** Light folded into the effect shaders: radiance per unit of the scene's light intensity. */
export const FX_LIGHT = { sunK: 0.34, skyK: 0.2, groundK: 0.16 } as const;

/** Size gain of lasting smoke at a zoom (pixels per metre): 1 at mid and close zoom. */
export function farBoost(ppm: number): number {
  if (!Number.isFinite(ppm)) return 1;
  const k = Math.min(1, Math.max(0, (FX_LOOK.boostFromPpm - ppm) / (FX_LOOK.boostFromPpm - FX_LOOK.boostFullPpm)));
  return 1 + (FX_LOOK.farBoost - 1) * k * k * (3 - 2 * k);
}

/** An extra smoke sprite layer (addSmokeLayer): its pool, its mesh, and whether it is drawn. */
export interface SmokeLayer {
  readonly name: string;
  readonly pool: GpuPool;
  readonly mesh: THREE.Mesh;
  shown: boolean;
  /**
   * Where it is drawn: the half-res smoke pass (soft edges), the main scene (never switches the
   * pass on by itself), or 'auto' (the pass while other effects keep it on, else the main scene).
   */
  target: 'pass' | 'main' | 'auto';
  /** Drawn in the pass now (FxSystem keeps it in step with `target`). */
  inPass: boolean;
  readonly passMat: THREE.ShaderMaterial;
  readonly mainMat: THREE.ShaderMaterial;
  /** Whole-layer size and opacity multipliers (set by the owner per frame; opacity 0 hides it). */
  readonly zoom: { readonly size: THREE.IUniform<number>; readonly alpha: THREE.IUniform<number> };
}

/** The scene lights the effects follow (renderer.ts owns them; the day cycle changes them). */
export interface FxLightSource {
  readonly sun: THREE.DirectionalLight;
  readonly hemi: THREE.HemisphereLight;
  /** Unit vector toward the sun. */
  readonly sunDir: THREE.Vector3;
}

/**
 * The GPU side of the effects: the four particle pools (lit smoke, emissive fire, streaks, mesh
 * debris), smoke trails, ground marks, the shared uniforms and textures, and — with the post
 * pipeline — the translucent pass. Spawning goes through `spawn(recipe, ctx)`; event routing
 * lives in fxRouter.ts.
 */
export class FxSystem implements SpawnSink {
  readonly u: FxUniforms = newFxUniforms();
  /** Objects for the main scene (debris, decals; everything when there is no post pipeline). */
  readonly group = new THREE.Group();
  readonly pass: TranslucentPass | null;
  readonly smoke: GpuPool;
  readonly fire: GpuPool;
  readonly streak: GpuPool;
  readonly debris: DebrisMesh;
  readonly trails: Ribbons;
  readonly decals: DecalLayer;
  /** Soft cast shadows of plumes and smoke columns on the ground. */
  readonly shadows: DecalLayer;
  private readonly textures: Record<keyof FxTextures, THREE.IUniform<THREE.Texture>>;
  private readonly meshes: THREE.Mesh[];
  private readonly layers: SmokeLayer[] = [];
  private readonly sunUp = { value: 0.5 };
  private readonly tmpV = new THREE.Vector3();
  private readonly tmpC = new THREE.Color();
  private time = 0;
  private tierK = 0;
  /** Spawn context reused for every expansion (fields set by the caller). */
  readonly ctx: SpawnCtx;
  light: FxLightSource | null = null;
  /** The recipe set by id (battleSmoke.ts: by the season). */
  recipes: ReadonlyMap<string, Recipe> = RECIPES;

  constructor(readonly heightAt: (x: number, z: number) => number, readonly soft: boolean) {
    const tex = proceduralFxTextures();
    this.textures = { smokeP: { value: tex.smokeP }, smokeN: { value: tex.smokeN }, fire: { value: tex.fire }, decal: { value: tex.decal } };
    loadFxAtlases((key, t) => {
      const old = this.textures[key].value;
      this.textures[key].value = t;
      old.dispose();
    }, (file, err) => console.warn(`[fx] atlas ${file} not loaded; using the procedural stand-in`, err));
    this.u.uWind.value.copy(WIND);
    this.pass = soft ? new TranslucentPass(this.u) : null;
    const halfRes = this.pass ? this.pass.halfRes : { value: new THREE.Vector2(1, 1) };
    const fullRes = this.pass ? this.pass.fullRes : { value: new THREE.Vector2(1, 1) };
    const quad = quadTemplate();
    this.smoke = new GpuPool(FX_CAPS.smoke, quad);
    this.fire = new GpuPool(FX_CAPS.fire, quad);
    this.streak = new GpuPool(FX_CAPS.streak, quad);
    const smokeMesh = new THREE.Mesh(this.smoke.geometry, smokeMaterial(this.u, { uRes: halfRes }, soft, this.textures.smokeP, this.textures.smokeN));
    const fireMesh = new THREE.Mesh(this.fire.geometry, fireMaterial(this.u, { uRes: fullRes }, soft, this.textures.fire));
    const streakMesh = new THREE.Mesh(this.streak.geometry, streakMaterial(this.u, { uRes: fullRes }, soft, this.sunUp));
    this.trails = new Ribbons(FX_CAPS.trails, this.u, soft, { tDepth: this.u.tDepth, uNear: this.u.uNear, uFar: this.u.uFar, uOrtho: this.u.uOrtho, uRes: halfRes });
    smokeMesh.renderOrder = 3;
    fireMesh.renderOrder = 4;
    streakMesh.renderOrder = 5;
    this.meshes = [smokeMesh, fireMesh, streakMesh, this.trails.mesh];
    for (const m of this.meshes) m.frustumCulled = false;
    if (this.pass) {
      this.pass.halfScene.add(smokeMesh, this.trails.mesh);
      this.pass.fullScene.add(fireMesh, streakMesh);
    } else {
      this.group.add(smokeMesh, this.trails.mesh, fireMesh, streakMesh);
    }
    this.debris = new DebrisMesh(FX_CAPS.debris, this.u);
    this.decals = new DecalLayer(FX_CAPS.decals, this.u, this.textures.decal, heightAt);
    this.shadows = new DecalLayer(FX_CAPS.shadows, this.u, this.textures.decal, heightAt, 'shadow');
    this.group.add(this.debris.mesh, this.decals.mesh, this.shadows.mesh);
    this.ctx = {
      x: 0, y: 0, z: 0, scale: 1, fx: 1, fy: 0, fz: 0, now: 0, ground: heightAt, wind: this.u.uWind.value as Vec3,
      detail: 1, ppm: 4, smoke: 1, tier: 0, budget: 1, minLife: 0,
    };
  }

  /** Effect clock (s). */
  get now(): number {
    return this.time;
  }

  /** Quality tier 0 high, 1 medium, 2 low. */
  get tier(): number {
    return this.tierK;
  }

  set tier(v: number) {
    const t = Math.max(0, Math.min(2, Math.round(v)));
    this.tierK = t;
    const f = TIER_FRACTION[t];
    for (const p of [this.smoke, this.fire, this.streak, this.debris.pool]) p.ring.setLimit(f);
    this.debris.shadows = t === 0;
    this.ctx.tier = t;
  }

  spawn(pool: PoolId, band: BandId, rec: Float32Array): boolean {
    const p = pool === 'smoke' ? this.smoke : pool === 'fire' ? this.fire : pool === 'streak' ? this.streak : this.debris.pool;
    return p.spawn(band, rec, this.time);
  }

  /** Expand a recipe by id with the current `ctx` and a seed. Returns particles spawned. */
  emit(recipe: string | Recipe, seed: number): number {
    const r = typeof recipe === 'string' ? this.recipes.get(recipe) : recipe;
    if (!r) return 0;
    return expandRecipe(r, this.ctx, makeRng(seed), this);
  }

  /**
   * An extra lit-smoke sprite layer with its own pool (one band of `cap` slots, overwrite) and
   * one draw call, in the smoke pass: ambient smoke (chimneys) that must neither recycle nor be
   * recycled by battle smoke, and is hidden at once when its owner sets `shown` false. Lasting
   * sprites are not boosted at the overview (the owner switches the layer off there).
   */
  addSmokeLayer(name: string, cap: number): SmokeLayer {
    const pool = new GpuPool([{ name, cap, policy: 'overwrite' }], quadTemplate());
    const zoom = { size: { value: 1 }, alpha: { value: 1 } };
    const make = (soft: boolean, res: THREE.IUniform<THREE.Vector2>): THREE.ShaderMaterial => {
      const m = smokeMaterial(this.u, { uRes: res }, soft, this.textures.smokeP, this.textures.smokeN);
      m.uniforms.uFarBoost = { value: 1 };
      m.uniforms.uLongLife = { value: 1e6 };
      m.uniforms.uLayerSize = zoom.size;
      m.uniforms.uLayerAlpha = zoom.alpha;
      m.defines = { ...m.defines, LAYER_ZOOM: '' };
      return m;
    };
    // Main-scene material: hardware depth test, no soft edge (only needed without the pass or for 'main').
    const mainMat = make(false, { value: new THREE.Vector2(1, 1) });
    const passMat = this.pass ? make(this.soft, this.pass.halfRes) : mainMat;
    const mesh = new THREE.Mesh(pool.geometry, passMat);
    mesh.renderOrder = 3;
    mesh.frustumCulled = false;
    mesh.visible = false;
    (this.pass ? this.pass.halfScene : this.group).add(mesh);
    const layer: SmokeLayer = { name, pool, mesh, shown: false, target: 'pass', inPass: this.pass !== null, passMat, mainMat, zoom };
    this.layers.push(layer);
    return layer;
  }

  /** Draw a layer in the half-res smoke pass (soft) or in the main scene (depth-tested). */
  private placeLayer(l: SmokeLayer, wantPass: boolean): void {
    const inPass = wantPass && this.pass !== null;
    if (inPass === l.inPass) return;
    l.mesh.removeFromParent();
    l.mesh.material = inPass ? l.passMat : l.mainMat;
    (inPass ? this.pass!.halfScene : this.group).add(l.mesh);
    l.inPass = inPass;
  }

  /** Advance the clock, refresh the view-dependent uniforms, upload new particles. */
  update(dt: number, camera: THREE.Camera, bufferHeight: number, ppm = 3): void {
    this.time += Math.max(0, dt);
    const u = this.u;
    u.uTime.value = this.time;
    u.uFarBoost.value = farBoost(ppm);
    const view = camera.matrixWorldInverse;
    const L = this.light;
    if (L) {
      u.uSunV.value.copy(L.sunDir).transformDirection(view);
      u.uSunCol.value.copy(L.sun.color).multiplyScalar(L.sun.intensity * FX_LIGHT.sunK);
      // (a low sun is orange, but brown earth lit by it turned pink: half its colour)
      u.uSunCol.value.lerp(this.tmpC.setScalar((u.uSunCol.value.r + u.uSunCol.value.g + u.uSunCol.value.b) / 3), 0.5);
      u.uSkyCol.value.copy(L.hemi.color).multiplyScalar(L.hemi.intensity * FX_LIGHT.skyK);
      u.uGroundCol.value.copy(L.hemi.groundColor).multiplyScalar(L.hemi.intensity * FX_LIGHT.groundK);
      this.sunUp.value = Math.max(0, L.sunDir.y);
      this.trails.setSunUp(this.sunUp.value);
    }
    u.uUpV.value.copy(this.tmpV.set(0, 1, 0)).transformDirection(view);
    const proj = (camera as THREE.PerspectiveCamera).projectionMatrix.elements;
    u.uPxK.value = 0.5 * bufferHeight * proj[5];
    u.uIsOrtho.value = (camera as THREE.OrthographicCamera).isOrthographicCamera ? 1 : 0;
    this.smoke.flush();
    this.fire.flush();
    this.streak.flush();
    this.debris.update(this.time);
    this.decals.update();
    this.shadows.update();
    const now = this.time;
    let smokeOn = this.smoke.active(now) || this.trails.active();
    const fullOn = this.fire.active(now) || this.streak.active(now);
    const othersOn = smokeOn || fullOn;
    for (const l of this.layers) {
      l.pool.flush(now);
      l.mesh.visible = l.shown && l.zoom.alpha.value > 0 && l.pool.active(now);
      this.placeLayer(l, l.target === 'pass' || (l.target === 'auto' && othersOn));
      if (l.inPass) smokeOn ||= l.mesh.visible;
    }
    this.meshes[0].visible = this.smoke.active(now);
    this.meshes[1].visible = this.fire.active(now);
    this.meshes[2].visible = this.streak.active(now);
    if (this.pass) this.pass.active = smokeOn || fullOn;
  }

  /** Particles alive per pool (O(capacity); stats and the lab readout). */
  liveCounts(): Record<string, number> {
    const now = this.time;
    return { smoke: this.smoke.live(now), fire: this.fire.live(now), streak: this.streak.live(now), debris: this.debris.pool.live(now) };
  }

  /** Kill every particle, trail and mark (lab reset). */
  clear(): void {
    for (const p of [this.smoke, this.fire, this.streak, this.debris.pool]) p.clear();
    for (const l of this.layers) l.pool.clear();
    this.trails.clear();
    this.decals.clear();
    this.shadows.clear();
  }

  dispose(): void {
    for (const p of [this.smoke, this.fire, this.streak]) p.dispose();
    for (const m of this.meshes) (m.material as THREE.Material).dispose();
    for (const l of this.layers) {
      l.pool.dispose();
      if (l.passMat !== l.mainMat) l.passMat.dispose();
      l.mainMat.dispose();
    }
    this.debris.dispose();
    this.trails.dispose();
    this.decals.dispose();
    this.shadows.dispose();
    this.pass?.dispose();
    for (const t of Object.values(this.textures)) t.value.dispose();
  }
}
