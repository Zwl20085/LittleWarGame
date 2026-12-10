import * as THREE from 'three';
import { makeRipplePixels, RIPPLE_SIZE } from './rippleTexture';
import type { PierSpot, RiverLine, WaterGrid } from './waterField';
import { buildWaterArrays } from './waterMesh';
import { ScreenCopy } from './screenCopy';
import { WaterClock } from './waterClock';
import { WATER_FRAG, WATER_VERT } from './waterShader';
import { ICE, bankSnowFrom } from './iceLook';
import { screenMode, waterTier, type ScreenFeatures } from './waterTier';

/** Water colours (linear-ish sRGB hex; the shader lights them). */
export const WATER_LOOK = {
  deep: '#465e58',
  shallow: '#7f9479',
  ford: '#97a083',
  foam: '#e4e6df',
  bank: '#3a3a26',
  /** Artistic gain on the sky reflection (the diorama's water reads lighter than a photo's). */
  reflect: 3.2,
  /** Screen path: absorption per metre of water along the view ray (red, green, blue). */
  absorb: [1.05, 0.85, 1.4] as const,
} as const;

export type WaterSeason = 'summer' | 'winter';

/** `?season=winter` (water only for now: the renderer has no seasons yet) freezes the rivers. */
export function seasonFromSearch(search: string): WaterSeason {
  return new URLSearchParams(search).get('season') === 'winter' ? 'winter' : 'summer';
}

let rippleTex: THREE.DataTexture | null = null;

function rippleTexture(): THREE.DataTexture {
  if (rippleTex) return rippleTex;
  const t = new THREE.DataTexture(makeRipplePixels(), RIPPLE_SIZE, RIPPLE_SIZE, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.wrapS = THREE.RepeatWrapping;
  t.wrapT = THREE.RepeatWrapping;
  t.magFilter = THREE.LinearFilter;
  t.minFilter = THREE.LinearMipmapLinearFilter;
  t.generateMipmaps = true;
  t.anisotropy = 4;
  t.colorSpace = THREE.NoColorSpace;
  t.needsUpdate = true;
  rippleTex = t;
  return t;
}

export interface DebrisSpotLike {
  readonly x: number;
  readonly z: number;
  readonly r: number;
}

/** Debris foam slots in the shader (uDebris). */
const DEBRIS_MAX = 8;
/** Re-pick the nearest debris after the camera moved this far (m). */
const DEBRIS_REPICK_M = 25;

/** The `n` spots nearest (x, z), nearest first (pure). */
export function nearestSpots<T extends DebrisSpotLike>(spots: readonly T[], x: number, z: number, n: number): T[] {
  if (spots.length <= n) return [...spots];
  return [...spots].sort((a, b) => Math.hypot(a.x - x, a.z - z) - Math.hypot(b.x - x, b.z - z)).slice(0, n);
}

/**
 * The 5.0 river sheet (waterShader.ts): one mesh, one draw call, drawn after the opaque scene.
 * Same per-frame interface as the 4.x `WaterView` (water.ts), which `?water=old` keeps.
 */
export class WaterSurface {
  readonly mesh: THREE.Mesh | null;
  /** Drives uTime: ripples, flow, foam, shoreline and the winter ice (waterClock.ts). */
  private readonly clock = new WaterClock();
  readonly uniforms = {
    uTime: this.clock.uniform,
    uRipple: { value: null as THREE.Texture | null },
    uMap: { value: 0 },
    uIce: { value: 0 },
    uBankSnow: { value: 0 },
    uDetail: { value: 1 },
    uReflect: { value: WATER_LOOK.reflect as number },
    uDeep: { value: new THREE.Color(WATER_LOOK.deep) },
    uShallow: { value: new THREE.Color(WATER_LOOK.shallow) },
    uFordCol: { value: new THREE.Color(WATER_LOOK.ford) },
    uFoam: { value: new THREE.Color(WATER_LOOK.foam) },
    uBank: { value: new THREE.Color(WATER_LOOK.bank) },
    uAbsorb: { value: new THREE.Vector3(...WATER_LOOK.absorb) },
    uScreen: { value: 0 },
    tSceneColor: { value: null as THREE.Texture | null },
    tSceneDepth: { value: null as THREE.Texture | null },
    uRes: { value: new THREE.Vector2(1, 1) },
    uCamNear: { value: 1 },
    uCamFar: { value: 2 },
    uDebris: { value: Array.from({ length: 8 }, () => new THREE.Vector4()) },
    uDebrisN: { value: 0 },
  };
  /** Opaque scene copy for the screen path (refraction, soft edges, reflections). */
  readonly copy = new ScreenCopy();
  private features: ScreenFeatures = 'full';
  private debrisAll: readonly DebrisSpotLike[] = [];
  private debrisAt: { x: number; z: number } | null = null;
  private readonly debrisCam = new THREE.Vector3();
  private ppm = 3;
  private mapMode = false;
  /** Screen mode used by the last drawn frame (0 off, 1 refraction, 2 also reflections). */
  lastMode = 0;

  /** `tier`: 0 high, 1 medium (one ripple scale), 2 low (one scale, no glint detail). */
  constructor(grid: WaterGrid, heights: ArrayLike<number>, rivers: readonly RiverLine[], piers: readonly PierSpot[], tier = 0, season: WaterSeason = 'summer') {
    this.uniforms.uIce.value = season === 'winter' ? 1 : 0;
    this.uniforms.uBankSnow.value = season === 'winter' ? ICE.fallbackBankSnow : 0;
    this.setTier(tier);
    this.mesh = this.build(grid, heights, rivers, piers);
  }

  /** Pin the water clock to `t` s (captures), or resume from it with `null` (waterClock.ts). */
  setTime(t: number | null): void {
    this.clock.set(t);
  }

  /** Debris of destroyed bridges lying in the river (foam around and behind it): the 8 nearest the camera are drawn. */
  setDebris(spots: readonly DebrisSpotLike[]): void {
    this.debrisAll = spots;
    this.debrisAt = null;
    this.pickDebris(this.debrisCam.x, this.debrisCam.z);
  }

  private pickDebris(x: number, z: number): void {
    const near = nearestSpots(this.debrisAll, x, z, DEBRIS_MAX);
    for (let i = 0; i < near.length; i++) this.uniforms.uDebris.value[i].set(near[i].x, near[i].z, near[i].r, 1);
    this.uniforms.uDebrisN.value = near.length;
    this.debrisAt = { x, z };
  }

  /** Winter: the ground's snow cover (terrainView.snowAt) sets how much the bank dusts the ice. */
  setBankSnow(snowAt: (x: number, z: number) => number): void {
    if (this.uniforms.uIce.value < 0.5 || !this.mesh) return;
    const pos = this.mesh.geometry.getAttribute('position');
    const info = this.mesh.geometry.getAttribute('aInfo');
    const depths = new Float32Array(info.count);
    for (let i = 0; i < info.count; i++) depths[i] = info.getX(i);
    this.uniforms.uBankSnow.value = bankSnowFrom(depths, (i) => pos.getX(i), (i) => pos.getZ(i), snowAt, 5);
  }

  /** Render quality tier (may change at run time). */
  setTier(tier: number): void {
    const t = waterTier(tier);
    this.uniforms.uDetail.value = t.detail;
    this.features = t.screen;
  }

  private build(grid: WaterGrid, heights: ArrayLike<number>, rivers: readonly RiverLine[], piers: readonly PierSpot[]): THREE.Mesh | null {
    const a = buildWaterArrays(grid, heights, rivers, piers);
    if (!a) return null;
    this.uniforms.uRipple.value = rippleTexture();
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.BufferAttribute(a.position, 3));
    g.setAttribute('aFlow', new THREE.BufferAttribute(a.flow, 2));
    g.setAttribute('aInfo', new THREE.BufferAttribute(a.info, 4));
    g.setIndex(new THREE.BufferAttribute(a.index, 1));
    g.computeBoundingSphere();
    const mat = new THREE.ShaderMaterial({
      uniforms: THREE.UniformsUtils.merge([THREE.UniformsLib.lights, THREE.UniformsLib.fog]),
      vertexShader: WATER_VERT,
      fragmentShader: WATER_FRAG,
      lights: true,
      fog: true,
      transparent: true,
      premultipliedAlpha: true,
      depthWrite: false,
    });
    // Our uniforms by reference (merge would clone them).
    Object.assign(mat.uniforms, this.uniforms);
    const mesh = new THREE.Mesh(g, mat);
    mesh.name = 'water';
    mesh.renderOrder = 1;
    mesh.receiveShadow = true;
    mesh.frustumCulled = true;
    // After the opaque scene, before the water: copy it for the screen path, or fall back.
    mesh.onBeforeRender = (renderer, _scene, camera) => {
      const u = this.uniforms;
      let mode = screenMode(this.features, this.ppm, true, this.mapMode || u.uIce.value > 0.5);
      if (mode > 0 && !this.copy.capture(renderer)) mode = 0;
      u.uScreen.value = mode;
      this.lastMode = mode;
      if (mode === 0) return;
      u.tSceneColor.value = this.copy.color;
      u.tSceneDepth.value = this.copy.depth;
      u.uRes.value.copy(this.copy.size);
      const cam = camera as THREE.PerspectiveCamera;
      u.uCamNear.value = cam.near;
      u.uCamFar.value = cam.far;
    };
    return mesh;
  }

  /** `ppm`: screen pixels per metre (the screen path is off at the overview). */
  update(dt: number, camera: THREE.Camera, _sunDir: THREE.Vector3, mapMode: boolean, ppm = 3): void {
    this.clock.advance(dt);
    this.debrisCam.set(camera.position.x, 0, camera.position.z);
    const at = this.debrisAt;
    if (this.debrisAll.length > DEBRIS_MAX && (!at || Math.hypot(at.x - this.debrisCam.x, at.z - this.debrisCam.z) > DEBRIS_REPICK_M)) this.pickDebris(this.debrisCam.x, this.debrisCam.z);
    this.uniforms.uMap.value = mapMode ? 1 : 0;
    this.mapMode = mapMode;
    this.ppm = ppm;
  }

  dispose(): void {
    this.copy.dispose();
    if (!this.mesh) return;
    this.mesh.geometry.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
