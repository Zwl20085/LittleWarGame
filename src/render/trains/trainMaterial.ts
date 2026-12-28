import * as THREE from 'three';
import type { TrainRig } from './manifest';

/**
 * Train materials (5.0). One mesh per car type and level; the vertex shader poses the running gear
 * from one per-instance float (distance run), mirroring kinematics.ts poseVertex line for line:
 *
 *   iTrain = (distance run m, cargo shown 0 / 1, -, -)
 *   iTint  = faction colour (linear RGB) through the per-vertex mask aTint (cab and tender bands,
 *            wagon bodies)
 *
 * Wrecks use the same atlas, static, burnt in the shader (soot over everything, rust and ash
 * blooms turned per wreck by iBurn = (rust share, pattern angle)). Depth materials run the same
 * vertex code so shadows show the rods where they are.
 */

export const TRAIN_ATTRS = [{ name: 'iTrain', size: 4 }, { name: 'iTint', size: 3 }] as const;
export const TRAIN_WRECK_ATTRS = [{ name: 'iBurn', size: 2 }] as const;

const f = (x: number): string => x.toFixed(5);

/** The pose function: GLSL twin of kinematics.ts poseVertex. */
export function poseGlsl(rig: TrainRig): string {
  return `
attribute float aPart;
attribute vec3 aAxle;
attribute vec4 iTrain;
vec2 tRot(vec2 v, float a) { float c = cos(a); float s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
void trainPose(inout vec3 p, inout vec3 n) {
  float part = aPart;
  if (part > 11.5) { if (iTrain.y < 0.5) p = vec3(0.0); return; }
  float d = iTrain.x;
  if (part > 3.5 && part < 4.5) {
    float a = -d / max(0.02, aAxle.z);
    p.xy = aAxle.xy + tRot(p.xy - aAxle.xy, a);
    n.xy = tRot(n.xy, a);
    return;
  }
  if (part < 7.5 || part > 10.5) return;
  float a = -d / ${f(rig.driverR)};
  float ph = aAxle.z;
  vec2 A = aAxle.xy;
  vec2 p0 = A + ${f(rig.crankR)} * vec2(cos(ph), sin(ph));
  vec2 p1 = A + ${f(rig.crankR)} * vec2(cos(ph + a), sin(ph + a));
  if (part < 8.5) { p.xy += p1 - p0; return; }
  float L2 = ${f(rig.rodL * rig.rodL)};
  float c0 = p0.x + sqrt(max(0.0, L2 - (p0.y - A.y) * (p0.y - A.y)));
  float c1 = p1.x + sqrt(max(0.0, L2 - (p1.y - A.y) * (p1.y - A.y)));
  if (part > 9.5) { p.x += c1 - c0; return; }
  float r = atan(A.y - p1.y, c1 - p1.x) - atan(A.y - p0.y, c0 - p0.x);
  p.xy = p1 + tRot(p.xy - p0, r);
  n.xy = tRot(n.xy, r);
}
`;
}

const WRECK_POSE = `
attribute vec2 iBurn;
void trainPose(inout vec3 p, inout vec3 n) {}
`;

const NOISE_GLSL = `
float tHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float tNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(tHash(i), tHash(i + vec3(1, 0, 0)), f.x), mix(tHash(i + vec3(0, 1, 0)), tHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(tHash(i + vec3(0, 0, 1)), tHash(i + vec3(1, 0, 1)), f.x), mix(tHash(i + vec3(0, 1, 1)), tHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/** Burnt: everything to soot, ash where the pattern allows, rust by the wreck's share. */
const BURN_GLSL = `
{
  float bl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float n1 = tNoise(vBurnP * 0.6);
  float n2 = tNoise(vBurnP * 1.9 + 11.0);
  vec3 soot = vec3(0.028, 0.025, 0.023) * (0.7 + 1.4 * bl);
  vec3 rust = vec3(0.19, 0.075, 0.03) * (0.6 + bl * 1.8);
  vec3 ash = vec3(0.21, 0.2, 0.19);
  vec3 c = mix(soot, rust, smoothstep(0.45, 0.8, n2) * vRust);
  c = mix(c, ash, smoothstep(0.62, 0.8, n1) * 0.6);
  diffuseColor.rgb = c;
}`;

function patchVertex(shader: THREE.WebGLProgramParametersWithUniforms, rig: TrainRig, wreck: boolean, depth: boolean): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>
${wreck ? WRECK_POSE : poseGlsl(rig)}${depth ? '' : `
attribute float aTint;
attribute vec3 iTint;
varying float vTintK;
varying vec3 vFaction;
${wreck ? 'varying vec3 vBurnP;\nvarying float vRust;' : ''}`}`)
    .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);
{ vec3 nn = vec3(0.0, 1.0, 0.0); trainPose(transformed, nn); }`);
  if (depth) return;
  shader.vertexShader = shader.vertexShader
    .replace('#include <beginnormal_vertex>', `vec3 objectNormal = vec3(normal);
{ vec3 pp = vec3(position); trainPose(pp, objectNormal); }`)
    .replace('#include <uv_vertex>', `#include <uv_vertex>
${wreck ? `vTintK = 0.0; vFaction = vec3(0.0);
vRust = iBurn.x;
float bc = cos(iBurn.y); float bs = sin(iBurn.y);
vBurnP = vec3(bc * position.x - bs * position.z, position.y, bs * position.x + bc * position.z);` : 'vTintK = aTint; vFaction = iTint;'}`);
}

function patchFragment(shader: THREE.WebGLProgramParametersWithUniforms, wreck: boolean): void {
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
varying float vTintK;
varying vec3 vFaction;
${wreck ? `varying vec3 vBurnP;\nvarying float vRust;\n${NOISE_GLSL}` : ''}`)
    .replace('#include <map_fragment>', `#include <map_fragment>
${wreck ? BURN_GLSL : `{
  // Near black from the camera's height as baked: iron and planks lighter, the livery strong enough to tell whose train it is.
  diffuseColor.rgb = diffuseColor.rgb * 1.35 + 0.014;
  float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  diffuseColor.rgb = mix(diffuseColor.rgb, vFaction * (lum * 2.6 + 0.05), vTintK * step(0.001, dot(vFaction, vec3(1.0))));
}`}`)
    .replace('#include <roughnessmap_fragment>', `float roughnessFactor = roughness * texture2D(roughnessMap, vRoughnessMapUv).g${wreck ? ' * 0.0 + 0.95' : ''};`)
    .replace('#include <metalnessmap_fragment>', `float metalnessFactor = metalness * texture2D(metalnessMap, vMetalnessMapUv).b${wreck ? ' * 0.2' : ''};`);
}

export interface TrainMaps {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly orm: THREE.Texture;
}

export interface TrainMaterials {
  readonly color: THREE.MeshStandardMaterial;
  readonly depth: THREE.MeshDepthMaterial;
}

/** Lit and shadow-depth materials of the consist (`wreck`: static, burnt). */
export function trainMaterials(rig: TrainRig, maps: TrainMaps, wreck: boolean): TrainMaterials {
  const color = new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: 1,
    // Blender bakes OpenGL normals against its own UVs; glTF export flips V, so green flips too.
    normalScale: new THREE.Vector2(1, -1),
  });
  color.onBeforeCompile = (shader) => {
    patchVertex(shader, rig, wreck, false);
    patchFragment(shader, wreck);
  };
  color.customProgramCacheKey = () => `train-${wreck ? 'w' : 'a'}-${rig.driverR}-${rig.crankR}-${rig.rodL}`;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => patchVertex(shader, rig, wreck, true);
  depth.customProgramCacheKey = () => `train-depth-${wreck ? 'w' : 'a'}-${rig.driverR}-${rig.crankR}-${rig.rodL}`;
  return { color, depth };
}
