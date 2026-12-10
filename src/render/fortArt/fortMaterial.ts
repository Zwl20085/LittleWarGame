import * as THREE from 'three';
import { groundSeason, isWinter, SNOW } from '../ground/groundSnow';
import { SNOW_TINTS } from '../ground/groundSnowShader';

/**
 * Structure materials (5.0 fortifications and economy structures). One mesh per kind and level
 * carries the structure (aPart 0), its dressing (1: sandbags, earth cover, yard; shown once
 * complete), its construction site (2: formwork, rebar, props; shown while building) and authored
 * damage (3: craters and torn cover once damaged; 4: more, and exposed concrete, when heavy).
 *
 *   iState = (clip height in model m, complete 0 / 1, damage 0..2, seed 0..1)
 *   iTint  = faction colour (linear RGB) through the per-vertex mask aTint
 *
 * While building, everything of the structure above the clip height is discarded and the cut is
 * closed by drawing the back faces as a flat, fresh top (the `site` materials are double-sided).
 * Damage darkens with soot blooms and pale spalled patches in model space, so every structure
 * wears its own pattern (seed). Depth materials collapse and clip the same way.
 */

export const FORT_ATTRS = [{ name: 'iState', size: 4 }, { name: 'iTint', size: 3 }] as const;

/**
 * Thin parts (5: structure, 6: dressing; the minefield's posts, strands, flags and signs) are held
 * to about `minPx` pixels across when the view is far: each face moves out along its normal, fully
 * below `fullPpm`, fading to nothing at `fadePpm` (no change at close zoom). The GLSL below mirrors
 * thinGrowth(); the view's pixels per metre arrive in FORT_VIEW.ppm (FortArt.setView).
 */
export const THIN = { minPx: 2.2, authoredHalfM: 0.03, fullPpm: 6, fadePpm: 9 } as const;
export const FORT_VIEW = { ppm: { value: 8 }, snow: { value: 0 } };

/**
 * Winter cover on the structures' up faces (earth covers, roofs, sandbag tops, dug strips): the
 * open ground's (SNOW.open) in winter, from the page's season as the ground reads it; 0 otherwise.
 * One value for every structure (the ground's per-place cover is not wired to the structures).
 */
export function fortSnowCover(search: string): number {
  return isWinter(groundSeason(search)) ? SNOW.open : 0;
}

/** The part a thin part draws as (5 -> 0, 6 -> 1); others unchanged. */
export function basePart(part: number): number {
  return part > 4.5 ? part - 5 : part;
}

/** Outward growth (m) of a thin part's faces at `ppm` pixels per metre. */
export function thinGrowth(ppm: number): number {
  const u = Math.max(0, Math.min(1, (THIN.fadePpm - ppm) / (THIN.fadePpm - THIN.fullPpm)));
  const fade = u * u * (3 - 2 * u);
  return Math.max(0, THIN.minPx / (2 * Math.max(0.05, ppm)) - THIN.authoredHalfM) * fade;
}

const VERTEX_HEAD = `
attribute float aPart;
attribute vec4 iState;
uniform float uFortPpm;
varying float vFortNy;
varying vec3 vFortP;
varying float vClip;
`;

const VERTEX_BODY = /* glsl */ `
vec3 transformed = vec3(position);
float fPart = aPart > 4.5 ? aPart - 5.0 : aPart;
if (aPart > 4.5) {
  float fu = clamp((${THIN.fadePpm.toFixed(2)} - uFortPpm) / ${(THIN.fadePpm - THIN.fullPpm).toFixed(2)}, 0.0, 1.0);
  transformed += normal * max(0.0, ${THIN.minPx.toFixed(2)} / (2.0 * max(0.05, uFortPpm)) - ${THIN.authoredHalfM.toFixed(3)}) * fu * fu * (3.0 - 2.0 * fu);
}
vFortP = position;
vFortNy = normal.y;
vClip = iState.x;
// 1 dressing: complete only; 2 site: building only; 3 / 4 authored damage (craters, torn cover,
// exposed concrete): complete and damaged (3) or heavily damaged (4).
if ((fPart > 0.5 && fPart < 1.5 && iState.y < 0.5) || (fPart > 1.5 && fPart < 2.5 && iState.y > 0.5) || (fPart > 2.5 && (iState.y < 0.5 || iState.z < fPart - 2.5))) transformed = vec3(0.0);
if (fPart > 0.5) vClip = 1e4;
`;

const NOISE_GLSL = `
float fHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float fNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(fHash(i), fHash(i + vec3(1, 0, 0)), f.x), mix(fHash(i + vec3(0, 1, 0)), fHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(fHash(i + vec3(0, 0, 1)), fHash(i + vec3(1, 0, 1)), f.x), mix(fHash(i + vec3(0, 1, 1)), fHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}
// Turf (the baked grass cover): low blue, green close to red. Concrete, timber, loam and hessian are not.
float fVeg(vec3 c) {
  return smoothstep(0.55, 0.42, c.b / max(0.01, c.g)) * smoothstep(0.88, 0.95, c.g / max(0.01, c.r));
}`;

/** Soot and spall by damage step (vDamage), turned per structure by its seed. */
const DAMAGE_GLSL = `
if (vDamage > 0.5) {
  vec3 q = vFortP + vec3(vSeed * 37.0, 0.0, vSeed * 53.0);
  float k = vDamage > 1.5 ? 1.0 : 0.5;
  float soot = smoothstep(0.5 - 0.15 * k, 0.95 - 0.15 * k, fNoise(q * 0.55) * 0.7 + fNoise(q * 2.3) * 0.3);
  float spall = smoothstep(0.78 - 0.12 * k, 0.84 - 0.12 * k, fNoise(q * 3.1 + 5.0));
  float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  // Spall chips only pale (concrete, masonry) surfaces: earth and turf read as pale camouflage blots.
  float veg = fVeg(diffuseColor.rgb);
  spall *= smoothstep(0.17, 0.3, lum) * (1.0 - veg);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.5, 0.49, 0.46) * (0.7 + lum), spall * 0.8);
  // Torn turf: green cover (low blue, green close to red) blown open to brown earth in patches.
  float torn = smoothstep(0.62 - 0.14 * k, 0.7 - 0.14 * k, fNoise(q * 0.7 + 11.0)) * veg;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.15, 0.1) * (0.75 + 0.5 * fNoise(q * 4.0)), torn);
  // Soot greys and browns the surface rather than inking it (stage 1 read as black blots).
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.3 + vec3(0.012, 0.01, 0.008), soot * (0.45 + 0.25 * k));
  diffuseColor.rgb *= 1.0 - 0.18 * k;
}`;

function patchVertex(shader: THREE.WebGLProgramParametersWithUniforms, depth: boolean): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VERTEX_HEAD}${depth ? '' : `
attribute float aTint;
attribute vec3 iTint;
varying float vTintK;
varying vec3 vFaction;
varying float vDamage;
varying float vSeed;`}`)
    .replace('#include <begin_vertex>', VERTEX_BODY);
  if (depth) return;
  shader.vertexShader = shader.vertexShader.replace('#include <uv_vertex>', `#include <uv_vertex>
vTintK = aTint; vFaction = iTint; vDamage = iState.z; vSeed = iState.w;`);
}

const CLIP_FRAG = `
varying vec3 vFortP;
varying float vClip;
varying float vFortNy;
uniform float uFortSnow;`;

/** Winter: snow on up faces, broken by noise, as the ground beside them (uFortSnow 0 in summer). */
const SNOW_GLSL = `
if (uFortSnow > 0.0) {
  float sUp = smoothstep(0.45, 0.85, vFortNy);
  float sN = fNoise(vFortP * 1.3) * 0.6 + fNoise(vFortP * 4.0) * 0.4;
  float sK = clamp(uFortSnow * sUp * 1.25 - (1.0 - sN) * 0.5, 0.0, 1.0);
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(${SNOW_TINTS.snow.map((v) => v.toFixed(3)).join(', ')}) * (0.94 + 0.06 * sN), sK);
}`;

function patchFragment(shader: THREE.WebGLProgramParametersWithUniforms, site: boolean): void {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
${CLIP_FRAG}
varying float vTintK;
varying vec3 vFaction;
varying float vDamage;
varying float vSeed;
${NOISE_GLSL}`)
    .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (vFortP.y > vClip) discard;`)
    .replace('#include <map_fragment>', `#include <map_fragment>
${site ? `if (!gl_FrontFacing) diffuseColor.rgb = vec3(0.42, 0.41, 0.38) * (0.85 + 0.3 * fNoise(vFortP * 6.0));` : ''}
{
  float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  diffuseColor.rgb = mix(diffuseColor.rgb, vFaction * (lum * 1.6 + 0.02), vTintK * step(0.001, dot(vFaction, vec3(1.0))));
}
// Ragged turf foot: the cover's last 0.2 m dissolves into the ground along a noisy line (no edge).
if (vFortP.y < 0.2 && fVeg(diffuseColor.rgb) > 0.5 && vFortP.y < 0.22 * (fNoise(vFortP * 1.7 + 3.0) * 0.7 + fNoise(vFortP * 5.0) * 0.3) - 0.02) discard;
${DAMAGE_GLSL}
${SNOW_GLSL}`)
    // Floor at 0.5: baked glossy patches (glass, sheet metal) flared into white glints under the sun.
    .replace('#include <roughnessmap_fragment>', `float roughnessFactor = max(0.5, roughness * texture2D(roughnessMap, vRoughnessMapUv).g);`)
    .replace('#include <metalnessmap_fragment>', `float metalnessFactor = metalness * texture2D(metalnessMap, vMetalnessMapUv).b;`);
  if (site) {
    // The cut: back faces stand for the fresh top of the pour, lit as a level surface.
    shader.fragmentShader = shader.fragmentShader.replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (!gl_FrontFacing) normal = normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz);`);
  }
}

export interface FortMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly orm: THREE.Texture;
}

export interface FortMaterials {
  readonly color: THREE.MeshStandardMaterial;
  readonly depth: THREE.MeshDepthMaterial;
}

/** Lit and depth materials of an asset (`_id` names it; the program is shared by all assets); `site` = double-sided with the cut closed. */
export function fortMaterials(_id: string, maps: FortMaps, site: boolean): FortMaterials {
  const color = new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: 1,
    normalScale: new THREE.Vector2(1, -1), side: site ? THREE.DoubleSide : THREE.FrontSide,
  });
  color.onBeforeCompile = (shader) => {
    shader.uniforms.uFortPpm = FORT_VIEW.ppm;
    shader.uniforms.uFortSnow = FORT_VIEW.snow;
    patchVertex(shader, false);
    patchFragment(shader, site);
  };
  // One program per state for every asset: the patched GLSL depends only on `site` (tests check the
  // text is equal across assets); each asset keeps its own material, maps and uniforms.
  color.customProgramCacheKey = () => `fort-${site ? 's' : 'c'}`;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: site ? THREE.DoubleSide : THREE.FrontSide });
  depth.onBeforeCompile = (shader) => {
    shader.uniforms.uFortPpm = FORT_VIEW.ppm;
    shader.uniforms.uFortSnow = FORT_VIEW.snow;
    patchVertex(shader, true);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>${CLIP_FRAG}`)
      .replace('#include <clipping_planes_fragment>', `#include <clipping_planes_fragment>
if (vFortP.y > vClip) discard;`);
  };
  depth.customProgramCacheKey = () => `fort-depth-${site ? 's' : 'c'}`;
  return { color, depth };
}
