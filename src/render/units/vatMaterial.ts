import * as THREE from 'three';
import { SOLDIER_CLOTH } from '../palette';
import { FADE_S } from './animClips';

/**
 * Vertex-animation-texture soldier materials (5.0 Phase 4). The rest mesh only carries a column
 * index per vertex (`aVid`), UVs into the atlas and kit bits; its pose for any frame comes from
 * two textures: positions as RGB16UI quantized into the asset's bounds, normals octahedral in RG8,
 * one row per frame. The clip clocks run here from `uTime`; per instance:
 *
 *   iPlace = (x, y, z, facing angle)                      written every frame a soldier moves (stage 11)
 *   iAnimA = (first row, ±frames, clock start t0, rate)   current clip (negative frames: one-shot)
 *   iAnimB = (first row, ±frames, t0, rate)                previous clip, faded out over FADE_S
 *   iAnimC = (switch time, kit bits, sink start, 0)        a corpse pushed out by the cap sinks
 *   iTint  = faction colour (linear): mixed into field-grey cloth where the atlas alpha (the
 *            uniform mask) is 1, in full on the helmet (mask 0.25); palette.ts SOLDIER_CLOTH
 *   iVar   = (uniform shade, dirt amount, scale x build, scale x height): per-soldier variety;
 *            dirt goes where the dirt map says
 *
 * Stage 11 (slim record): the instance transform is composed here from iPlace and iVar.zw
 * (placeMatrix is its CPU reference) instead of a 16-float instance matrix written per soldier per
 * frame; three's instancing chunks are expanded with it (colour, depth and proxy passes alike).
 *
 * All times are relative to the art's clock base (see REBASE_S), so float32 stays fine-grained.
 *
 * Vertices whose kit bits miss the instance's collapse to a point (rifleman, gunner and leader
 * share one draw call). The depth material runs the same code so shadows are posed; a shadow
 * proxy shrinks along the normal (uShrink) so it never shadows the finer level it stands in for.
 */

export const SOLDIER_ATTRS = [{ name: 'iPlace', size: 4 }, { name: 'iAnimA', size: 4 }, { name: 'iAnimB', size: 4 }, { name: 'iAnimC', size: 4 }, { name: 'iTint', size: 3 }, { name: 'iVar', size: 4 }] as const;
/** Indices of the soldier attributes in an InstanceLayer's arrays (SOLDIER_ATTRS order). */
export const A_PLACE = 0;
export const A_CLOCK = 1;
export const A_TINT = 4;
export const A_VAR = 5;

/**
 * CPU reference of the shader's instance transform: T(x, y, z) · yaw(angle) · scale (sb across,
 * sh up), column-major like an instance matrix (same as writeSoldierMatrix with c, s = cos, sin).
 */
export function placeMatrix(x: number, y: number, z: number, angle: number, sb: number, sh: number, te: Float32Array, o = 0): void {
  const c = Math.cos(angle);
  const s = Math.sin(angle);
  te[o] = c * sb; te[o + 1] = 0; te[o + 2] = s * sb; te[o + 3] = 0;
  te[o + 4] = 0; te[o + 5] = sh; te[o + 6] = 0; te[o + 7] = 0;
  te[o + 8] = -s * sb; te[o + 9] = 0; te[o + 10] = c * sb; te[o + 11] = 0;
  te[o + 12] = x; te[o + 13] = y; te[o + 14] = z; te[o + 15] = 1;
}

/** GLSL of placeMatrix, from the slim record (iPlace, iVar.zw). */
const PLACE_GLSL = `
attribute vec4 iPlace;
mat4 unitMat;
mat4 placeMatrix(vec4 p, vec2 shape) {
  float c = cos(p.w);
  float s = sin(p.w);
  return mat4(c * shape.x, 0.0, s * shape.x, 0.0, 0.0, shape.y, 0.0, 0.0, -s * shape.x, 0.0, c * shape.x, 0.0, p.x, p.y, p.z, 1.0);
}
`;

/** three's chunks that apply the instance matrix, expanded with the composed one. */
function expandPlaced(vs: string): string {
  let out = vs;
  for (const chunk of ['project_vertex', 'worldpos_vertex', 'defaultnormal_vertex'] as const) {
    out = out.replace(`#include <${chunk}>`, THREE.ShaderChunk[chunk].replace(/\binstanceMatrix\b/g, 'unitMat'));
  }
  return out;
}

/** Shared clock and corpse sink (one object, referenced by every VAT material). */
export interface VatClock {
  /** Seconds since the clock base. */
  readonly uTime: { value: number };
  readonly uSinkS: { value: number };
  readonly uSinkM: { value: number };
  /**
   * 5.1 mid-zoom size boost (lodTable.ts boostAt, same formula): (k, factor - 1, log full-boost
   * ppm, log no-boost ppm), k = ppm x distance in perspective (the ppm itself in ortho).
   */
  readonly uBoost: { value: THREE.Vector4 };
  /** The main camera's position and 1 for perspective / 0 for ortho (not the light's: shadows match). */
  readonly uLodEye: { value: THREE.Vector4 };
}

/**
 * 6.0 soldier read: (ambient, rim) lift of live and fallen figures (lodTable.ts soldierLiftAt),
 * like the vehicles' TANK_MID_LIFT; one shared uniform object.
 */
export const SOLDIER_LIFT_U: { value: THREE.Vector2 } = { value: new THREE.Vector2(0, 0) };

const CLOTH_BASE = new THREE.Color(SOLDIER_CLOTH.base);
const v3 = (c: THREE.Color): string => `vec3(${c.r.toFixed(4)}, ${c.g.toFixed(4)}, ${c.b.toFixed(4)})`;

export function newVatClock(sinkS: number, sinkM: number): VatClock {
  return { uTime: { value: 0 }, uSinkS: { value: sinkS }, uSinkM: { value: sinkM }, uBoost: { value: new THREE.Vector4(1, 0, 0, 1) }, uLodEye: { value: new THREE.Vector4(0, 0, 0, 1) } };
}

export interface VatSource {
  readonly pos: THREE.Texture;
  readonly nrm: THREE.Texture;
  readonly min: readonly [number, number, number];
  readonly max: readonly [number, number, number];
  readonly fps: number;
}

const VAT_GLSL = (fps: number): string => `
attribute float aVid;
attribute float aVariant;
attribute vec4 iAnimA;
attribute vec4 iAnimB;
attribute vec4 iAnimC;
attribute vec4 iVar;
uniform highp usampler2D uVatPos;
uniform sampler2D uVatNrm;
uniform vec3 uVatMin;
uniform vec3 uVatStep;
uniform float uTime;
uniform float uSinkS;
uniform float uSinkM;
uniform float uShrink;
uniform float uStep;
uniform vec4 uBoost;
uniform vec4 uLodEye;
// 5.1: per-instance size factor from the instance's own pixels per metre (lodTable.ts boostAt).
float unitBoost(vec3 p) {
  if (uBoost.y == 0.0) return 1.0;
  float ppm = uLodEye.w > 0.5 ? uBoost.x / max(1e-3, distance(uLodEye.xyz, p)) : uBoost.x;
  float t = clamp((log(max(ppm, 1e-6)) - uBoost.z) / (uBoost.w - uBoost.z), 0.0, 1.0);
  return 1.0 + uBoost.y * (1.0 - t * t * (3.0 - 2.0 * t));
}
float vatFrame(vec4 c) {
  float n = abs(c.y);
  float f = (uTime - c.z) * c.w * ${fps.toFixed(1)};
  return c.y > 0.0 ? mod(f, n) : clamp(f, 0.0, n - 1.0);
}
vec3 octDecode(vec2 e) {
  e = e * 2.0 - 1.0;
  vec3 n = vec3(e, 1.0 - abs(e.x) - abs(e.y));
  float t = max(-n.z, 0.0);
  n.x += n.x >= 0.0 ? -t : t;
  n.y += n.y >= 0.0 ? -t : t;
  return normalize(n);
}
// The pose of clock c. One texel is enough where nothing moves between two frames (a body that has fallen) or where a
// frame's step is under a pixel (uStep: the far levels); \`wantN\`: the shadow pass has no use for normals.
vec3 vatSample(vec4 c, bool wantN, out vec3 nrm) {
  float frames = abs(c.y);
  float lf = vatFrame(c);
  float f0 = floor(lf);
  float k = lf - f0;
  int col = int(aVid + 0.5);
  ivec2 c0 = ivec2(col, int(c.x + f0 + 0.5));
  vec3 p0 = vec3(texelFetch(uVatPos, c0, 0).xyz);
  nrm = wantN ? octDecode(texelFetch(uVatNrm, c0, 0).xy) : vec3(0.0, 1.0, 0.0);
  if (k > 0.0 && uStep == 0.0) {
    float f1 = c.y > 0.0 ? mod(f0 + 1.0, frames) : min(f0 + 1.0, frames - 1.0);
    ivec2 c1 = ivec2(col, int(c.x + f1 + 0.5));
    p0 = mix(p0, vec3(texelFetch(uVatPos, c1, 0).xyz), k);
    if (wantN) nrm = mix(nrm, octDecode(texelFetch(uVatNrm, c1, 0).xy), k);
  }
  return uVatMin + p0 * uVatStep;
}
void vatPose(bool wantN, out vec3 p, out vec3 n) {
  // Kit this man does not carry collapses to a point: no pose to look up (half the vertices close in).
  p = vec3(0.0);
  n = vec3(0.0, 1.0, 0.0);
  if ((int(aVariant + 0.5) & int(iAnimC.y + 0.5)) == 0) return;
  p = vatSample(iAnimA, wantN, n);
  float w = clamp((uTime - iAnimC.x) / ${FADE_S.toFixed(3)}, 0.0, 1.0);
  if (w < 0.999) {
    vec3 nb;
    vec3 pb = vatSample(iAnimB, wantN, nb);
    p = mix(pb, p, w);
    n = mix(nb, n, w);
  }
  n = normalize(n);
  p.y -= clamp((uTime - iAnimC.z) / uSinkS, 0.0, 1.0) * uSinkM;
  p -= n * uShrink;
}
// Posed once per vertex (in beginnormal_vertex) and reused for the position.
vec3 vatP;
vec3 vatN;
`;

function patch(shader: THREE.WebGLProgramParametersWithUniforms, src: VatSource, clock: VatClock, step20: boolean, shrink: number, depth: boolean, dirt: THREE.Texture | null): void {
  const step = src.max.map((m, i) => (m - src.min[i]) / 65535);
  Object.assign(shader.uniforms, {
    uVatPos: { value: src.pos }, uVatNrm: { value: src.nrm },
    uVatMin: { value: new THREE.Vector3(...src.min) }, uVatStep: { value: new THREE.Vector3(step[0], step[1], step[2]) },
    uTime: clock.uTime, uSinkS: clock.uSinkS, uSinkM: clock.uSinkM, uBoost: clock.uBoost, uLodEye: clock.uLodEye, uShrink: { value: shrink }, uStep: { value: step20 ? 1 : 0 }, uDirtMap: { value: dirt },
  });
  if (!depth) shader.uniforms.uSoldierLift = SOLDIER_LIFT_U;
  shader.vertexShader = expandPlaced(shader.vertexShader
    .replace('#include <common>', `#include <common>\n${VAT_GLSL(src.fps)}${PLACE_GLSL}${depth ? '' : `
attribute vec3 iTint;
varying vec3 vFaction;
varying vec2 vVar;`}`));
  if (depth) {
    shader.vertexShader = shader.vertexShader.replace('#include <begin_vertex>', `unitMat = placeMatrix(iPlace, iVar.zw * unitBoost(iPlace.xyz));
vatPose(uShrink != 0.0, vatP, vatN);
vec3 transformed = vatP;`);
    return;
  }
  shader.vertexShader = shader.vertexShader
    .replace('#include <beginnormal_vertex>', `unitMat = placeMatrix(iPlace, iVar.zw * unitBoost(iPlace.xyz));
vatPose(true, vatP, vatN);
vec3 objectNormal = vatN;
vFaction = iTint;
vVar = iVar.xy;`)
    .replace('#include <begin_vertex>', 'vec3 transformed = vatP;');
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
uniform sampler2D uDirtMap;
uniform vec2 uSoldierLift;
varying vec3 vFaction;
varying vec2 vVar;`)
    .replace('#include <map_fragment>', `
// Atlas: rgb = albedo (uniform cloth painted light neutral grey with its folds), a = faction mask
// (cloth 1, helmet 0.25, kit and skin 0).
vec4 texel = texture2D(map, vMapUv);
float lum = dot(texel.rgb, vec3(0.299, 0.587, 0.114));
// 6.0: field-grey cloth carrying part of the faction colour; the helmet wears it in full.
float clothK = smoothstep(0.5, 0.8, texel.a);
float helmK = smoothstep(0.1, 0.2, texel.a) * (1.0 - clothK);
vec3 cloth = mix(${v3(CLOTH_BASE)}, vFaction, ${SOLDIER_CLOTH.mix.toFixed(3)}) * (${SOLDIER_CLOTH.gain.toFixed(3)} * (0.3 + 1.45 * lum) * vVar.x);
vec3 helm = vFaction * (${SOLDIER_CLOTH.helmet.toFixed(3)} * min(1.0, 0.72 + 5.0 * lum));
vec3 col = mix(mix(texel.rgb, cloth, clothK), helm, helmK * 0.9);
// Per-soldier dirt: mud on knees, elbows, boots and hems, grime on skin (the dirt map's red).
float dirt = texture2D(uDirtMap, vMapUv).r * (0.15 + 0.55 * vVar.y);
col = mix(col, vec3(0.13, 0.1, 0.065) * (0.7 + 0.6 * lum), dirt);
diffuseColor.rgb *= col;`)
    .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
{
  // Ambient and view-rim lift (lodTable.ts SOLDIER_LIFT): a figure reads against dark ground and its own squad.
  float rimK = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  totalEmissiveRadiance += diffuseColor.rgb * uSoldierLift.x + diffuseColor.rgb * (rimK * rimK * uSoldierLift.y * 2.5) + vec3(rimK * rimK * rimK) * uSoldierLift.y * 0.35;
}`);
}

export interface VatMaterials {
  readonly color: THREE.MeshStandardMaterial;
  readonly depth: THREE.MeshDepthMaterial;
}

/** Lit and shadow-depth materials for one level's VAT (`shrink` m inward for shadow proxies; `step20`: whole frames only, no blend between two). */
export function vatMaterials(key: string, src: VatSource, atlas: THREE.Texture, dirt: THREE.Texture, clock: VatClock, shrink = 0, step20 = false): VatMaterials {
  const color = new THREE.MeshStandardMaterial({ map: atlas, roughness: 0.86, metalness: 0.02 });
  color.onBeforeCompile = (shader) => patch(shader, src, clock, step20, 0, false, dirt);
  // Units stage 12: keyed on the code only (fps is the one number baked into it; bounds, textures
  // and the proxy shrink are uniforms): every level, proxy and soldier asset at one fps share a program.
  // `key` names the materials for debugging.
  color.name = `unit-vat-${key}`;
  color.customProgramCacheKey = () => `unit-vat-${src.fps.toFixed(1)}`;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => patch(shader, src, clock, step20, shrink, true, null);
  depth.name = `unit-vat-depth-${key}`;
  depth.customProgramCacheKey = () => `unit-vat-depth-${src.fps.toFixed(1)}`;
  return { color, depth };
}
