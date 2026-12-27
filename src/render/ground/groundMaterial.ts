import * as THREE from 'three';
import type { RoadTexture } from '../roadField';
import { FRAG_OVERLAY, FRAG_PARS, FRAG_PRELUDE, FRAG_TOWN, VERT_MAIN, VERT_PARS, terrainMaterial, type TerrainUniforms } from '../terrainMaterial';
import { fieldLayer } from './groundLayers';
import { GROUND_FINE_FADE } from './groundTiers';
import { GROUND_FRAG_MAIN, GROUND_FRAG_PARS, groundFragMain, GROUND_FRAG_SCAR, GROUND_NORMAL, GROUND_ROUGHNESS, GROUND_VERT_MAIN, GROUND_VERT_PARS, LAMBERT_GLOSS } from './groundShader';
import type { GroundTextureUniforms } from './groundTextures';
import type { ScarUniforms } from './scarMap';
import { SNOW_FRAG_PARS, snowFrag, snowHooks, type SnowVariant } from './groundSnowShader';
import type { SnowMapUniforms } from './groundSnowMap';
import { applyGroundDebug, GROUND_DEBUG_FLAGS, groundDebugKey, NO_GROUND_DEBUG, type GroundDebug, type GroundDebugFlag } from './groundDebug';
import { SHORE_FRAG, SHORE_FRAG_PARS, SHORE_UNIFORMS, SHORE_VERT_MAIN, SHORE_VERT_PARS } from '../water/shoreShader';

export interface GroundMaterialInputs {
  readonly overlay: THREE.Texture;
  readonly width: number;
  readonly depth: number;
  readonly road: RoadTexture | null;
  readonly overlayRes: THREE.Vector2;
  readonly textures: GroundTextureUniforms;
  readonly scar: ScarUniforms;
  /** The baked static plan (planBake.ts); its texture is set once the renderer has baked it. */
  readonly plan: PlanUniforms;
  /** Winter (`?season=winter`, groundSnow.ts): the snow pass is compiled in; summer's shader is untouched. */
  readonly winter?: boolean;
  /** Winter: the baked snow map (groundSnowMap.ts); its texture is set once the plan is baked. */
  readonly snow?: SnowMapUniforms;
}

export interface PlanUniforms {
  readonly uPlan: { value: THREE.Texture };
  readonly uPlanXf: { value: THREE.Vector4 };
}

/** Plan uniforms with a 1 x 1 stand-in (base ground, no field) until the bake runs. */
export function makePlanUniforms(): PlanUniforms {
  const t = new THREE.DataTexture(new Uint8Array([255, 0, 255, 255]), 1, 1, THREE.RGBAFormat, THREE.UnsignedByteType);
  t.needsUpdate = true;
  return { uPlan: { value: t }, uPlanXf: { value: new THREE.Vector4(1, 1, 1e6, 0) } };
}

export interface GroundMaterial {
  readonly material: THREE.MeshStandardMaterial;
  readonly uniforms: TerrainUniforms;
  /**
   * Winter only (A/B and debugging): recompile without / with the snow pass on the same page.
   * A no-op on a summer material (it has no snow data).
   */
  readonly setSnow: (on: boolean) => void;
  /**
   * Winter only: the `lite` program (no textured near path; overview and mid zoom) or the `full`
   * one (close zoom). The renderer's zoom picks it every frame; a change recompiles once, then the
   * cached program is reused.
   */
  readonly setSnowVariant: (v: SnowVariant) => void;
  /**
   * Winter attribution only (scripts/ground-attrib.mjs): '' (normal), 'NO_MAP' (the snow map tap
   * replaced by a constant cover) or 'EMPTY' (the winter program with its uniforms but no snow code).
   */
  readonly setSnowDebug: (flags: SnowDebug) => void;
  /**
   * Ground cost attribution (groundDebug.ts): drop the named terms ([] = the normal program, byte
   * for byte). Summer and winter, every variant. A change recompiles once.
   */
  readonly setDebug: (flags: readonly GroundDebugFlag[]) => void;
  /** Override the far-path threshold (metres per pixel; null = GROUND_FAR_MPP). Recompiles once. */
  readonly setFarMpp: (mpp: number | null) => void;
  /** The flags and override in effect. */
  readonly debug: GroundDebug;
  /**
   * The default ground lighting since 2026-12-09 (perceptual item 2): the same ground program on
   * the matte Lambert path (hemisphere + both directional lights, shadows kept, glossy spots kept by
   * LAMBERT_GLOSS) instead of full PBR. Same uniforms and hooks; terrainView puts it on the tiles
   * (setGroundLighting; `?glight=pbr` keeps `material`).
   */
  readonly lambert: THREE.MeshLambertMaterial;
  /**
   * Lambert: brightness factor on the ground colour for parity with PBR (a uniform). Set per frame
   * from the day phase (lambertTintAt via terrainView.setGroundDayPhase); starts at the season's noon value.
   */
  readonly setLambertTint: (k: number) => void;
}

/**
 * Lambert parity tint over the day: PBR / Lambert linear luminance of the ground alone (everything
 * else hidden), mean of the close and mid views, measured 2026-12-09 at day phases 0 (dawn), 0.25,
 * 0.5 (noon), 0.8 (the knee), 0.9 and 1.0 (dusk; the war then holds at dusk, no night)
 * (.probe/ground/lambert-day/lambert-day.json). Keyed on the phase, not the sun elevation: dawn and
 * the 0.9 afternoon have about the same elevation (20.1 vs 21.6 deg) but ratios 1.049 and 1.096 -
 * PBR keeps more light under the low western sun (specular / Fresnel toward the view). At dusk the
 * view matters too (summer close 1.094, mid 1.128): the knots sit between them.
 */
export const LAMBERT_TINT_KNOTS: Readonly<Record<'summer' | 'winter', readonly (readonly [number, number])[]>> = {
  // Second pass: each first-pass knot times the mean verified ratio (close, mid) at that point - the
  // output is tone-mapped, so a tint is not an exact brightness factor; the first pass over-corrected
  // the low sun. Residual: half the close / mid spread, at most ~1.5 % (summer dusk).
  // Summer 0.9 and 1.0: centred on the second verify's close / mid spread (0.9922 / 1.0132 and
  // 0.9924 / 1.0226): dusk then sits at about -1.5 % close, +1.5 % mid (the view dependence remains).
  summer: [[0, 1.0374], [0.25, 1.0421], [0.5, 1.0502], [0.8, 1.0728], [0.9, 1.0806], [1, 1.0872]],
  winter: [[0, 1.0211], [0.25, 1.0233], [0.5, 1.0283], [0.8, 1.0599], [0.9, 1.0693], [1, 1.0735]],
};

/** The Lambert parity tint at a day phase (0 dawn .. 1 dusk): piecewise linear through the knots, clamped. */
export function lambertTintAt(season: 'summer' | 'winter', phase: number): number {
  const k = LAMBERT_TINT_KNOTS[season];
  const p = Number.isFinite(phase) ? Math.min(k[k.length - 1][0], Math.max(k[0][0], phase)) : 0.5;
  for (let i = 1; i < k.length; i++) {
    if (p <= k[i][0]) {
      const t = (p - k[i - 1][0]) / (k[i][0] - k[i - 1][0]);
      return k[i - 1][1] + (k[i][1] - k[i - 1][1]) * t;
    }
  }
  return k[k.length - 1][1];
}

export type SnowDebug = '' | 'NO_MAP' | 'EMPTY' | 'NO_RELIEF' | 'NO_LIGHT' | 'NO_MIXES' | 'NO_THAW' | 'NO_EARLY' | 'NO_DEAD' | 'MINIMAL';

/** Hooks that leave the ground body as in summer (the near path everywhere off the far path). */
const EMPTY_HOOKS = { early: 'float sAmt = 0.0, sRim = 0.0, sRut = 0.0;\n', nearIf: 'true', hidden: '' } as const;

/**
 * The 5.0 terrain material: the 4.x material's uniforms, town streets, territory wash and map
 * layer, with the ground itself (fields, roads, verges, forest floor, banks, rock and the scar
 * map) replaced by textured layers (groundShader.ts). `?ground=off` keeps terrainMaterial.ts.
 */
export function groundMaterial(i: GroundMaterialInputs): GroundMaterial {
  const base = terrainMaterial(i.overlay, i.width, i.depth, i.road, i.overlayRes);
  const material = base.material;
  const extra = { ...i.textures, ...i.scar, ...i.plan, ...i.snow, ...SHORE_UNIFORMS, uFineFade: GROUND_FINE_FADE, uFieldLayer: { value: [0, 1, 2, 3, 4, 5].map(fieldLayer) } };
  const winter = i.winter === true;
  let snowOn = winter;
  let variant: SnowVariant = 'full';
  let debug: SnowDebug = '';
  let gDebug: GroundDebug = NO_GROUND_DEBUG;
  material.onBeforeCompile = (shader) => {
    const define = debug !== '' && debug !== 'EMPTY' ? `\n#define SNOW_DBG_${debug}` : '';
    const snowPars = snowOn ? `${define}\n${SNOW_FRAG_PARS}` : '';
    const main = snowOn ? groundFragMain(debug === 'EMPTY' ? EMPTY_HOOKS : snowHooks(variant)) : GROUND_FRAG_MAIN;
    const snow = snowOn && debug !== 'EMPTY' ? `\n${snowFrag(variant)}` : '';
    Object.assign(shader.uniforms, base.uniforms, extra);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${VERT_PARS}\n${GROUND_VERT_PARS}\n${SHORE_VERT_PARS}`)
      .replace('#include <project_vertex>', `#include <project_vertex>\n${VERT_MAIN}\n${GROUND_VERT_MAIN}\n${SHORE_VERT_MAIN}`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${FRAG_PARS}\n${GROUND_FRAG_PARS}\n${SHORE_FRAG_PARS}${snowPars}`)
      .replace('#include <color_fragment>', `#include <color_fragment>\n${FRAG_PRELUDE}\n${main}\n${FRAG_TOWN}\n${GROUND_FRAG_SCAR}\n${SHORE_FRAG}${snow}\n${FRAG_OVERLAY}`)
      .replace('#include <roughnessmap_fragment>', `#include <roughnessmap_fragment>\n${GROUND_ROUGHNESS}`)
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>\n${GROUND_NORMAL}`);
    shader.fragmentShader = applyGroundDebug(shader.fragmentShader, gDebug);
  };
  material.customProgramCacheKey = () => (snowOn ? `ground-v2-winter-${variant}${debug}` : 'ground-v2') + groundDebugKey(gDebug);
  // Lambert lighting (the default since 2026-12-09, perceptual item 2): same hooks (the roughness
  // insert finds no chunk there and is skipped), the glossy spots kept (LAMBERT_GLOSS), and a
  // brightness factor on the finished ground colour for parity with PBR (lambertTintAt: by season and
  // day phase; the renderer sets it each frame through terrainView.setGroundDayPhase).
  const lambert = new THREE.MeshLambertMaterial({ vertexColors: true });
  const lambertTint: { value: number } = { value: lambertTintAt(winter ? 'winter' : 'summer', 0.5) };
  lambert.onBeforeCompile = (shader, r) => {
    material.onBeforeCompile(shader, r);
    shader.uniforms.uLambertTint = lambertTint;
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nuniform float uLambertTint;')
      .replace('#include <lights_lambert_fragment>', 'diffuseColor.rgb *= uLambertTint;\n#include <lights_lambert_fragment>')
      .replace('#include <lights_lambert_pars_fragment>', `#include <lights_lambert_pars_fragment>\n${LAMBERT_GLOSS}`);
  };
  lambert.customProgramCacheKey = () => `${material.customProgramCacheKey()}-lambert-gloss`;
  const dirty = (): void => {
    material.needsUpdate = true;
    lambert.needsUpdate = true;
  };
  const setSnow = (on: boolean): void => {
    if (!winter || on === snowOn) return;
    snowOn = on;
    dirty();
  };
  const setSnowVariant = (v: SnowVariant): void => {
    if (!winter || v === variant) return;
    variant = v;
    if (snowOn) dirty();
  };
  const setSnowDebug = (flags: SnowDebug): void => {
    if (!winter || flags === debug) return;
    debug = flags;
    if (snowOn) dirty();
  };
  const setGround = (next: GroundDebug): void => {
    if (groundDebugKey(next) === groundDebugKey(gDebug)) return;
    gDebug = next;
    dirty();
  };
  const setDebug = (flags: readonly GroundDebugFlag[]): void => {
    const known = flags.filter((f) => (GROUND_DEBUG_FLAGS as readonly string[]).includes(f));
    setGround({ ...gDebug, flags: [...new Set(known)] });
  };
  const setFarMpp = (mpp: number | null): void => {
    if (mpp !== null && !(Number.isFinite(mpp) && mpp > 0)) throw new Error(`setFarMpp: need a positive number or null, got ${mpp}`);
    setGround({ ...gDebug, farMpp: mpp });
  };
  const setLambertTint = (k: number): void => {
    if (!(Number.isFinite(k) && k > 0)) throw new Error(`setLambertTint: need a positive number, got ${k}`);
    lambertTint.value = k;
  };
  return { material, lambert, setLambertTint, uniforms: base.uniforms, setSnow, setSnowVariant, setSnowDebug, setDebug, setFarMpp, get debug() { return gDebug; } };
}
