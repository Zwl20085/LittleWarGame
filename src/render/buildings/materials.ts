import * as THREE from 'three';
import type { AtlasMaps, LoadedCards } from './assetLoader';
import { HITS_GLSL } from './hitsGlsl';
import { BAKE_PAINT, BAKE_RENDER, BAKE_TILE, PAINT_COLORS, ROOF_COLORS, tintOf, WALL_COLORS } from './look';
import { CARD_FALLBACK, CARD_NAMES, DITHER_GLSL, SHELL_SELECT, SHELL_VERTEX } from './shellShader';

/**
 * Materials of the authored buildings (5.0 Phase 5).
 *
 * Modules (level 0): standard PBR on the kit atlas (albedo x AO, tangent normal, mask with
 * roughness in G); the mask's R tints wall render (or, on roof modules, the tiles) and B the
 * shutter / door paint with the building's palette colours; a variant set per vertex (`aSet`) is
 * collapsed unless the instance's `aVar` shows it (open or closed shutters, balconies); damaged
 * buildings get soot blooms from a world-space noise.
 *
 * Shells (levels 1 and 2): the instance's footprint, heights, rows and bays place a unit shell
 * (shells.ts) and pick a facade card per fragment, sampled with explicit gradients so tiling by
 * bay and storey shows no seams; level 2 skips the normal map.
 */

const NOISE_GLSL = /* glsl */ `
float bHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float bNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(bHash(i), bHash(i + vec3(1, 0, 0)), f.x), mix(bHash(i + vec3(0, 1, 0)), bHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(bHash(i + vec3(0, 0, 1)), bHash(i + vec3(1, 0, 1)), f.x), mix(bHash(i + vec3(0, 1, 1)), bHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
`;

/**
 * Building tone, dirt and (damaged) soot, shared by modules and shells so the levels match:
 * a dirt band under the eaves (`eaveDist` metres below them), soot climbing from the openings on
 * damaged buildings, heavier on the side the last hit came from (`hit`: world angle atan2(dx, dz),
 * > 50 when unknown). 6.0 grounding: damp, splashed dirt on the lowest metre of a wall, darkest at
 * its foot (`baseDist` metres above the building's base; below -50: none, e.g. street props).
 */
const WEATHER_GLSL = /* glsl */ `
vec3 bWeather(vec3 col, vec3 world, vec3 wn, float lookW, float hit, float eaveDist, float baseDist) {
  float st = floor(lookW + 1e-3);
  float seed = lookW - st;
  col *= 0.92 + 0.16 * seed;
  col *= 0.9 + 0.2 * bNoise(world * 0.06);
  float wall = 1.0 - smoothstep(0.15, 0.4, abs(wn.y));
  float nw = bNoise(world * vec3(1.5, 0.3, 1.5));
  col *= 1.0 - wall * 0.22 * (1.0 - smoothstep(0.0, 1.4, eaveDist)) * (0.6 + 0.4 * nw);
  if (baseDist > -50.0) {
    float foot = wall * (1.0 - smoothstep(0.05, 0.75 + 0.7 * nw, baseDist));
    col = mix(col, col * vec3(0.6, 0.56, 0.5), foot * 0.7);
  }
  if (st > 0.5) {
    float side = hit > 50.0 ? 1.0 : mix(0.45, 1.5, smoothstep(-0.3, 0.7, dot(wn.xz, vec2(sin(hit), cos(hit)))));
    float n = bNoise(world * vec3(0.3, 0.07, 0.3)) * 0.6 + bNoise(world * 0.9) * 0.4;
    float soot = smoothstep(0.62 - 0.12 * side, 0.82 - 0.1 * side, n) * min(1.0, side);
    soot *= mix(1.0, 0.15, smoothstep(0.3, 0.7, wn.y));
    // Paint stays visible low on the wall: the soot of a damaged building climbs from the upper floors.
    soot *= 1.0 - smoothstep(3.0, 6.5, eaveDist) * 0.6;
    col *= mix(0.9, 0.3, soot);
  }
  return col;
}

/** Window glass (roughness < 0.2 in the mask): a dull sky reflection, some panes curtained. */
vec3 bGlass(vec3 col, float rough, vec3 world) {
  float g = 1.0 - smoothstep(0.12, 0.22, rough);
  float k = bHash(floor(world * 0.7));
  vec3 sky = mix(vec3(0.05, 0.055, 0.06), vec3(0.2, 0.22, 0.24), k);
  return mix(col, sky, g * 0.75);
}
`;

export interface Palettes {
  readonly uWall: { value: THREE.Vector3[] };
  readonly uRoof: { value: THREE.Vector3[] };
  readonly uPaint: { value: THREE.Vector3[] };
  /** Hit table of every building (hitSlots.ts), shared by modules and shells. */
  readonly uHits: { value: THREE.Texture };
  /** Seconds, for the slow flicker of fire glow (BuildingArt.frame sets it). */
  readonly uTime: { value: number };
}

/** An empty hit table (until the buildings' own is attached). */
function noHits(): THREE.DataTexture {
  const t = new THREE.DataTexture(new Float32Array([0, 99, 0, 0]), 1, 1, THREE.RGBAFormat, THREE.FloatType);
  t.needsUpdate = true;
  return t;
}

/** Palette colours as multipliers of the neutral bake tones (shared uniform objects). */
export function palettes(): Palettes {
  const v = (list: readonly string[], base: readonly number[]): THREE.Vector3[] => list.map((h) => new THREE.Vector3(...tintOf(h, base)));
  return { uWall: { value: v(WALL_COLORS, BAKE_RENDER) }, uRoof: { value: v(ROOF_COLORS, BAKE_TILE) }, uPaint: { value: v(PAINT_COLORS, BAKE_PAINT) }, uHits: { value: noHits() }, uTime: { value: 0 } };
}

const PALETTE_DECL = `uniform vec3 uWall[${WALL_COLORS.length}];\nuniform vec3 uRoof[${ROOF_COLORS.length}];\nuniform vec3 uPaint[${PAINT_COLORS.length}];\n`;

/**
 * Level-0 module material. The mask's R tints with the roof colour on sloped surfaces and with
 * the wall colour on walls (by the surface normal), B with the paint colour. `dither`: the
 * cross-fade variant; a shader with a discard loses the early depth test on every fragment, so
 * buildings drawn whole use the variant without it.
 */
export function moduleMaterial(maps: AtlasMaps, pal: Palettes, dither: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, roughnessMap: maps.mask, roughness: 1, metalness: 0,
    // Blender bakes OpenGL normals against its own UVs; the glTF export flips V, so green flips too.
    normalScale: new THREE.Vector2(1, -1),
  });
  if (!dither) m.defines = { B_NO_DITHER: 1 };
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, pal);
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute vec4 aLook;
attribute float aSet;
attribute vec4 aVar;
attribute float aLick;
varying vec4 vLook;
varying vec4 vVar;
varying float vLickX;
varying vec3 vWorldB;
varying vec3 vWorldN;`)
      .replace('#include <begin_vertex>', `#include <begin_vertex>
// Variant sets: set A (1) only for aVar.x 0, set B (2) only for aVar.x 1; 2 shows neither.
// aVar.x = variant set + 8 x (wall height in quarter metres; 0: no wall foot, artLayers.ts moduleVar).
float bVarSet = mod(aVar.x, 8.0);
bool hideA = aSet > 0.5 && aSet < 1.5 && bVarSet > 0.5;
bool hideB = aSet > 1.5 && abs(bVarSet - 1.0) > 0.5;
if (hideA || hideB) transformed = vec3(0.0);
vLook = aLook;
vVar = aVar;
// To the fragment: metres from the eaves down to the building's base (-1: unknown).
vVar.x = aVar.x >= 8.0 ? floor(aVar.x / 8.0) * 0.25 : -1.0;
// Window bays: 2 + x across the bay (artLayers addLickColumn); other modules read 0: no column.
vLickX = aLick > 0.5 ? aLick - 2.0 : 9.0;
vWorldB = (modelMatrix * instanceMatrix * vec4(transformed, 1.0)).xyz;
vWorldN = normalize(mat3(modelMatrix) * (mat3(instanceMatrix) * objectNormal));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>
${PALETTE_DECL}varying vec4 vLook;
varying vec4 vVar;
varying float vLickX;
varying vec3 vWorldB;
varying vec3 vWorldN;
${NOISE_GLSL}${WEATHER_GLSL}${DITHER_GLSL}${HITS_GLSL}`)
      .replace('#include <map_fragment>', `#ifndef B_NO_DITHER
if (bDitherOut(vVar.y)) discard;
#endif
#include <map_fragment>
vec3 bMask = texture2D(roughnessMap, vRoughnessMapUv).rgb;
vec3 tintR = vWorldN.y > 0.2 ? uRoof[int(vLook.y + 0.5)] : uWall[int(vLook.x + 0.5)];
diffuseColor.rgb *= mix(vec3(1.0), tintR, bMask.r) * mix(vec3(1.0), uPaint[int(vLook.z + 0.5)], bMask.b);
diffuseColor.rgb = bWeather(bGlass(diffuseColor.rgb, bMask.g, vWorldB), vWorldB, vWorldN, vLook.w, bHitSide(vVar.z), vVar.w - vWorldB.y, vVar.x < 0.0 ? -99.0 : vWorldB.y - (vVar.w - vVar.x));
diffuseColor.rgb = bHitFx(diffuseColor.rgb, vWorldB, vWorldN, 1.0 - smoothstep(0.12, 0.22, bMask.g), vVar.z, vVar.w - vWorldB.y, vLickX);`)
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += bGlow;');
  };
  m.customProgramCacheKey = () => (dither ? 'bmodule-9d' : 'bmodule-9');
  return m;
}

/** Nominal dimensions the cards were baked at (the shells scale the cards from them). */
export interface ShellKit {
  /** House ground storey with plinth, block ground storey with plinth, factory wall. */
  readonly groundNom: number;
  readonly blockGroundNom: number;
  readonly factoryNom: number;
  readonly sideNom: number;
  readonly stackNom: number;
  readonly roofDepth: number;
  readonly roofRise: number;
  readonly overhang: number;
  readonly verge: number;
  readonly skirt: number;
  readonly ruinMax: number;
  /** Roof segment pitch along the ridge (the town bay; dormer placement as in level 0). */
  readonly roofBay: number;
}

/** Approximate metres a card spans (mip selection only). */
const CARD_METRES: Readonly<Record<string, readonly [number, number]>> = {
  h_ground: [2.9, 4.05], h_door: [2.9, 4.05], h_upper: [2.9, 3], h_side_g: [2.9, 4.05], h_side_u: [2.9, 3], h_band: [2.9, 1], h_gable: [8, 3.6],
  h_roof: [2.9, 6], h_roof_d: [2.9, 6], m_lower_p: [2.9, 2.6], chimney: [0.96, 3.15], b_ground: [3.2, 5.1], b_door: [3.2, 5.1], b_upper: [3.2, 3.2], b_cornice: [3.2, 1], r_wall: [2.9, 4.7],
  r_rubble: [11.5, 11.5], f_bay: [3.84, 11], f_door: [3.84, 11], f_saw_glass: [15, 3], f_saw_roof: [15, 7], f_saw_end: [6.4, 3], f_chimney: [3.2, 27.9],
  m_lower: [2.9, 2.6], m_upper: [2.9, 3.3], flat: [10, 10], b_parapet: [3.2, 1.1], c_bay: [3.6, 9.5], c_tower: [5, 8.5], c_belfry: [5, 5],
  c_spire: [5, 14], barn_bay: [3, 5], barn_door: [3, 5], barn_gable: [8, 3.6],
};

export interface ShellUniforms {
  readonly [k: string]: { value: unknown };
}

/** Uniforms shared by a shell material and its depth material. */
export function shellUniforms(cards: LoadedCards, k: ShellKit, pal: Palettes): ShellUniforms {
  const [W, H] = cards.asset.size;
  const rects = CARD_NAMES.map((n) => {
    const r = cards.asset.cards[n] ?? (CARD_FALLBACK[n] ? cards.asset.cards[CARD_FALLBACK[n]!] : undefined);
    if (!r) throw new Error(`facade card ${n} missing`);
    // Blender UV (v up) -> texture coordinates (flipY false: t = 1 - v).
    return new THREE.Vector4(r[0], 1 - r[1], r[2] - r[0], -(r[3] - r[1]));
  });
  return {
    ...pal,
    uAlb: { value: cards.maps.albedo }, uNrm: { value: cards.maps.normal }, uMsk: { value: cards.maps.mask },
    uCard: { value: rects }, uCardM: { value: CARD_NAMES.map((n) => new THREE.Vector2(...(CARD_METRES[n] ?? [3, 3]))) },
    uCardPx: { value: new THREE.Vector2(W, H) }, uGroundNom: { value: k.groundNom }, uBlockGroundNom: { value: k.blockGroundNom }, uFactoryNom: { value: k.factoryNom }, uSideNom: { value: k.sideNom },
    uStackNom: { value: k.stackNom }, uRoofDepth: { value: k.roofDepth }, uRoofRise: { value: k.roofRise }, uOverhang: { value: k.overhang },
    uVerge: { value: k.verge }, uSkirt: { value: k.skirt }, uRuinMax: { value: k.ruinMax }, uRoofBay: { value: k.roofBay },
  };
}

/** Level-1 (`far` false) or level-2 shell material. */
export function shellMaterial(u: ShellUniforms, far: boolean): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    if (far) shader.fragmentShader = `#define SHELL_FAR\n${shader.fragmentShader}`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${NOISE_GLSL}${SHELL_VERTEX}`)
      .replace('#include <beginnormal_vertex>', `vec3 shellP; vec3 objectNormal;\nshellXform(shellP, objectNormal);\nshellVaryings(shellP, objectNormal);`)
      .replace('#include <begin_vertex>', `vec3 transformed = shellP;\nvWorldB = (modelMatrix * instanceMatrix * vec4(shellP, 1.0)).xyz;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${PALETTE_DECL}${NOISE_GLSL}${WEATHER_GLSL}${DITHER_GLSL}${HITS_GLSL}${SHELL_SELECT}`)
      .replace('#include <map_fragment>', 'shellSample(diffuseColor);')
      .replace('#include <emissivemap_fragment>', '#include <emissivemap_fragment>\ntotalEmissiveRadiance += bGlow;')
      .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = clamp(bMsk.g, 0.04, 1.0);')
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
#ifndef SHELL_FAR
vec3 bN = textureGrad(uNrm, bUv, bDx, bDy).xyz * 2.0 - 1.0;
normal = normalize(mat3(normalize(vTv), normalize(vBv), normal) * bN);
#endif`);
  };
  m.customProgramCacheKey = () => (far ? 'bshell-far-9' : 'bshell-9');
  return m;
}

/** Shadow depth material placing the shell vertices like the colour pass. */
export function shellDepthMaterial(u: ShellUniforms): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader) => {
    Object.assign(shader.uniforms, u);
    shader.vertexShader = `#define SHELL_DEPTH\n${shader.vertexShader}`;
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>\n${NOISE_GLSL}${SHELL_VERTEX}`)
      .replace('#include <begin_vertex>', 'vec3 transformed; vec3 shN;\nshellXform(transformed, shN);');
  };
  m.customProgramCacheKey = () => 'bshell-depth-2';
  return m;
}
