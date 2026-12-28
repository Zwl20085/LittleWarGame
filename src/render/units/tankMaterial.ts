import * as THREE from 'three';
import type { TankMaps } from './assetLoader';
import type { TankAsset } from './manifest';

/**
 * Articulated tank materials (5.0 Phase 4). One mesh per level of detail carries every part;
 * the vertex attribute `aPart` says which (0 hull, 1 turret, 2 gun, 3 track belt, 4 wheel,
 * 5 unsprung running gear, 6 / 7 left / right gun trail) and the vertex shader poses it from
 * per-instance floats:
 *
 *   iArt0 = (turret yaw rel. to hull, gun elevation, recoil 0..1, setup 0..1 or upgrade mask)
 *   iArt1 = (left track distance, right track distance, bob pitch, bob heave)   [m, rad]
 *   iTint = faction colour (linear RGB), applied through the per-vertex mask `aTint`
 *
 * Wheels turn about their own axle (`aAxle` = x, y, rolling radius) by the track distance of
 * their side; the belts scroll their texture by it; hull, turret and gun ride the suspension
 * bob; turret and gun traverse about the ring; the gun elevates about its trunnion and recoils
 * (by the rig's travel); a crew gun's trails swing open about their hinges by its setup amount.
 * Surface: baked albedo x AO, a tangent-space normal map (welds, seams, bolts, cast texture) and
 * a roughness / metalness map. Wrecks are static and sink away when pushed out by the cap
 * (`iFade` = time the sinking started); each one's soot, rust and ash vary with `iBurn`. Depth
 * materials run the same code so shadows match.
 */

/** Per-instance attributes of a tank layer. */
export const TANK_ATTRS = [{ name: 'iArt0', size: 4 }, { name: 'iArt1', size: 4 }, { name: 'iTint', size: 3 }] as const;
/**
 * Per-instance attributes of a wreck: the time it started sinking away (1e9: not sinking), and
 * its burn (rust share 0..1, angle of its soot / ash pattern) so a field of wrecks is not stamped.
 */
export const WRECK_ATTRS = [{ name: 'iFade', size: 1 }, { name: 'iBurn', size: 2 }] as const;
/** Overall faction tint everywhere (the mask adds the painted patches on top). */
const BODY_TINT = 0.25;
/** Depth a fading wreck sinks to (model m). */
const WRECK_SINK_M = 1.6;

/** Shared clock of a tank asset's materials (wreck fades run in the shader). */
export interface TankClock {
  readonly uTime: { value: number };
  readonly uSinkS: { value: number };
}

export function newTankClock(sinkS: number): TankClock {
  return { uTime: { value: 0 }, uSinkS: { value: sinkS } };
}

const f = (x: number): string => x.toFixed(4);

/**
 * 5.1: the mid-zoom lift of every live vehicle material, (ambient, rim) (lodTable.ts MID_LIFT; set
 * once a frame by UnitArt.setView). One shared uniform: no program or per-material change.
 */
export const TANK_MID_LIFT: { value: THREE.Vector2 } = { value: new THREE.Vector2(0, 0) };

/** Its uniform's declaration (live vehicles' fragment). */
export const LIFT_UNIFORM = 'uniform vec2 uMidLift;';
/** Ambient + view-rim lift (live vehicles): lighting-independent, so a dark hull reads on a dark road. */
export const LIFT_GLSL = `#include <emissivemap_fragment>
{
  float rimK = 1.0 - clamp(dot(normal, normalize(vViewPosition)), 0.0, 1.0);
  totalEmissiveRadiance += diffuseColor.rgb * uMidLift.x + vec3(rimK * rimK * rimK) * uMidLift.y * (0.35 + lum);
}`;

const WRECK_GLSL = `
attribute float aPart;
attribute float iFade;
attribute vec2 iBurn;
uniform float uTime;
uniform float uSinkS;
void articulate(inout vec3 p, inout vec3 n) { p.y -= clamp((uTime - iFade) / uSinkS, 0.0, 1.0) * ${f(WRECK_SINK_M)}; }
`;

const BURN_VARYINGS = `
varying vec3 vBurnP;
varying float vRust;
`;
/** The burn pattern is fixed to the wreck (model space), turned by its own angle. */
const BURN_VERTEX = `
vRust = iBurn.x;
float bc = cos(iBurn.y); float bs = sin(iBurn.y);
vBurnP = vec3(bc * position.x - bs * position.z, position.y, bs * position.x + bc * position.z);
`;

/** Cheap 3D value noise for the wreck burn pattern. */
export const NOISE_GLSL = `
float wHash(vec3 p) { p = fract(p * 0.3183099 + 0.1); p *= 17.0; return fract(p.x * p.y * p.z * (p.x + p.y + p.z)); }
float wNoise(vec3 x) {
  vec3 i = floor(x); vec3 f = fract(x); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(mix(wHash(i), wHash(i + vec3(1, 0, 0)), f.x), mix(wHash(i + vec3(0, 1, 0)), wHash(i + vec3(1, 1, 0)), f.x), f.y),
             mix(mix(wHash(i + vec3(0, 0, 1)), wHash(i + vec3(1, 0, 1)), f.x), mix(wHash(i + vec3(0, 1, 1)), wHash(i + vec3(1, 1, 1)), f.x), f.y), f.z);
}`;

/**
 * Per-wreck burn: the baked ash blotches survive only where this wreck's (rotated) noise allows,
 * the rest burns to soot; rust creeps in by the wreck's rust share, soot deepens where it lacks.
 */
const BURN_GLSL = `
if (vTrack < 0.5) {
  float bl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  float n1 = wNoise(vBurnP * 0.75);
  float n2 = wNoise(vBurnP * 2.1 + 17.0);
  float ash = smoothstep(0.16, 0.34, bl) * (1.0 - smoothstep(0.42, 0.68, n1));
  diffuseColor.rgb = mix(diffuseColor.rgb, diffuseColor.rgb * 0.3, ash);
  float rust = smoothstep(0.35, 0.75, n2) * vRust;
  diffuseColor.rgb = mix(diffuseColor.rgb, vec3(0.2, 0.085, 0.035) * (0.55 + bl * 2.2), rust * 0.75);
  diffuseColor.rgb *= 1.0 - 0.45 * (1.0 - vRust) * smoothstep(0.45, 0.85, 1.0 - n2);
}`;

/**
 * Paint of live vehicles and guns: the baked albedo is one drab tone, so the hull read as one brown lump. Two tones in broad blotches
 * (fixed to the model, a turret takes its own along), and more light and dark in what is baked. Rubber, steel and glass are too dark for it.
 */
export const PAINT_VARYING = 'varying vec3 vPaintP;';
export const PAINT_VERTEX = 'vPaintP = position;';
export const PAINT_GLSL = `
if (vTrack < 0.5) {
  float pl = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
  // (not the map table's paper either)
  float paintK = smoothstep(0.035, 0.09, pl) * (1.0 - smoothstep(0.34, 0.46, pl));
  float blot = smoothstep(0.46, 0.54, wNoise(vPaintP * 0.95) * 0.75 + wNoise(vPaintP * 2.7 + 9.0) * 0.25);
  vec3 tone = mix(vec3(1.34, 1.2, 0.88), vec3(0.68, 0.86, 0.57), blot);
  diffuseColor.rgb *= mix(vec3(0.8), tone * mix(0.85, 1.3, smoothstep(0.05, 0.22, pl)), paintK);
}`;

/** Upgrade parts whose bit is not in the instance's mask (iArt0.w) collapse to a point. */
const UPGRADE_GLSL = `
  if (aUpg > 0.5 && (int(aUpg + 0.5) & int(iArt0.w + 0.5)) == 0) { p = vec3(0.0); return; }`;

/**
 * Trails (parts 6 left / 7 right) swing about their hinges (uRigB.zw) by setup x spread
 * (uRigSpread); they rest on the ground.
 */
const TRAIL_GLSL = `
  if (part > 5.5) {
    float side = part < 6.5 ? -1.0 : 1.0;
    float ang = side * iArt0.w * uRigSpread;
    float c = cos(ang); float s = sin(ang);
    vec2 q = vec2(p.x - uRigB.z, p.z - side * uRigB.w);
    p.x = uRigB.z + c * q.x + s * q.y;
    p.z = side * uRigB.w - s * q.x + c * q.y;
    n.xz = vec2(c * n.x + s * n.z, -s * n.x + c * n.z);
    return;
  }`;

/**
 * Units stage 12: the rig's numbers are uniforms, not constants in the code, so every asset with
 * the same rig features (upgrade parts, gun trails) shares one program; a new vehicle type no
 * longer compiles its own on first appearance.
 *   uRigA = (turret pivot x, gun pivot x, gun pivot y, recoil travel)
 *   uRigB = (bob axis y, track scroll per m, trail hinge x, trail hinge |z|);  uRigSpread = trail spread
 */
export interface TankRigUniforms {
  readonly uRigA: { value: THREE.Vector4 };
  readonly uRigB: { value: THREE.Vector4 };
  readonly uRigSpread: { value: number };
}

export function tankRigUniforms(a: TankAsset): TankRigUniforms {
  const r = a.rig;
  const t = r.trail ?? [0, 0, 0];
  return {
    uRigA: { value: new THREE.Vector4(r.turretPivot[0], r.gunPivot[0], r.gunPivot[1], r.recoil) },
    uRigB: { value: new THREE.Vector4(r.bobY, r.trackDir / r.link, t[0], t[1]) },
    uRigSpread: { value: t[2] },
  };
}

/** What changes the vehicle code itself (the program cache key): upgrade parts and gun trails. */
function rigFeatures(a: TankAsset): string {
  return `${a.rig.upgrades ? 'u' : ''}${a.rig.trail ? 't' : ''}`;
}

function articulateGlsl(a: TankAsset): string {
  return `
uniform vec4 uRigA;
uniform vec4 uRigB;
uniform float uRigSpread;
attribute float aPart;
attribute vec3 aAxle;
attribute float aUpg;
attribute vec4 iArt0;
attribute vec4 iArt1;
vec2 rot2(vec2 v, float a) { float c = cos(a); float s = sin(a); return vec2(c * v.x - s * v.y, s * v.x + c * v.y); }
void articulate(inout vec3 p, inout vec3 n) {
  float part = aPart;${a.rig.upgrades ? UPGRADE_GLSL : ''}${a.rig.trail ? TRAIL_GLSL : ''}
  if (part > 3.5 && part < 4.5) {
    // Wheel: roll about its axle (z axis) by the distance its side's track has run.
    float d = p.z > 0.0 ? iArt1.y : iArt1.x;
    float ang = -d / max(0.02, aAxle.z);
    vec2 c = aAxle.xy;
    p.xy = c + rot2(p.xy - c, ang);
    n.xy = rot2(n.xy, ang);
    return;
  }
  if (part > 2.5) return; // belts (texture scroll) and unsprung gear stay put
  if (part > 1.5) {
    // Gun: recoil along the barrel, then elevate about the trunnion.
    p.x -= iArt0.z * uRigA.w;
    vec2 g = uRigA.yz;
    p.xy = g + rot2(p.xy - g, iArt0.y);
    n.xy = rot2(n.xy, iArt0.y);
  }
  if (part > 0.5) {
    // Turret and gun traverse about the ring (y axis).
    float c = cos(iArt0.x); float s = sin(iArt0.x);
    vec2 q = vec2(p.x - uRigA.x, p.z);
    p.x = uRigA.x + c * q.x + s * q.y;
    p.z = -s * q.x + c * q.y;
    n.xz = vec2(c * n.x + s * n.z, -s * n.x + c * n.z);
  }
  // Sprung mass: suspension pitch about the hull's centre and heave.
  vec2 b = vec2(0.0, uRigB.x);
  p.xy = b + rot2(p.xy - b, iArt1.z);
  n.xy = rot2(n.xy, iArt1.z);
  p.y += iArt1.w;
}
`;
}

function patchVertex(shader: THREE.WebGLProgramParametersWithUniforms, a: TankAsset, wreck: boolean, depth: boolean): void {
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${wreck ? WRECK_GLSL : articulateGlsl(a)}${depth ? '' : `
attribute float aTint;
attribute vec3 iTint;
varying float vTintK;
varying vec3 vFaction;
varying float vTrack;
${wreck ? BURN_VARYINGS : PAINT_VARYING}
`}`)
    .replace('#include <begin_vertex>', `vec3 transformed = vec3(position);
{ vec3 nn = vec3(0.0, 1.0, 0.0); articulate(transformed, nn); }`);
  if (depth) return;
  shader.vertexShader = shader.vertexShader
    .replace('#include <beginnormal_vertex>', `vec3 objectNormal = vec3(normal);
{ vec3 pp = vec3(position); articulate(pp, objectNormal); }`)
    .replace('#include <uv_vertex>', `#include <uv_vertex>
vTrack = aPart > 2.5 && aPart < 3.5 ? 1.0 : 0.0;
${wreck ? '' : `vMapUv.y += vTrack * (position.z > 0.0 ? iArt1.y : iArt1.x) * uRigB.y;`}
vTintK = ${wreck ? '0.0' : 'aTint'};
vFaction = ${wreck ? 'vec3(0.0)' : 'iTint'};
${wreck ? BURN_VERTEX : PAINT_VERTEX}`);
}

function patchFragment(shader: THREE.WebGLProgramParametersWithUniforms, wreck: boolean): void {
  if (!wreck) shader.fragmentShader = shader.fragmentShader.replace('#include <emissivemap_fragment>', () => LIFT_GLSL);
  shader.fragmentShader = shader.fragmentShader
    .replace('#include <common>', `#include <common>
${wreck ? BURN_VARYINGS : `${PAINT_VARYING}\n${LIFT_UNIFORM}`}${NOISE_GLSL}
uniform sampler2D trackMap;
varying float vTintK;
varying vec3 vFaction;
varying float vTrack;`)
    .replace('#include <map_fragment>', `
vec4 texel = vTrack > 0.5 ? texture2D(trackMap, vMapUv) : texture2D(map, vMapUv);
${wreck ? 'texel.rgb *= vTrack > 0.5 ? 0.4 : 1.0;' : ''}
diffuseColor *= texel;
${wreck ? BURN_GLSL : PAINT_GLSL}
float lum = dot(diffuseColor.rgb, vec3(0.299, 0.587, 0.114));
vec3 painted = vFaction * (lum * 1.5 + 0.03);
float body = ${BODY_TINT.toFixed(2)} * (1.0 - vTrack) * step(0.001, dot(vFaction, vec3(1.0)));
diffuseColor.rgb = mix(diffuseColor.rgb, vFaction * (lum * 1.9 + 0.01), body);
diffuseColor.rgb = mix(diffuseColor.rgb, painted, vTintK);`)
    // The belts carry tiling track UVs: no atlas normal / roughness there.
    .replace('#include <roughnessmap_fragment>', `float roughnessFactor = roughness;
if (vTrack < 0.5) roughnessFactor *= texture2D(roughnessMap, vRoughnessMapUv).g;
else roughnessFactor = 0.7;`)
    .replace('#include <metalnessmap_fragment>', `float metalnessFactor = metalness;
if (vTrack < 0.5) metalnessFactor *= texture2D(metalnessMap, vMetalnessMapUv).b;
else metalnessFactor = 0.35;`)
    .replace('#include <normal_fragment_maps>', `if (vTrack < 0.5) {
#include <normal_fragment_maps>
}`);
}

export interface TankMaterials {
  readonly color: THREE.MeshStandardMaterial;
  readonly depth: THREE.MeshDepthMaterial;
}

/** Lit and shadow-depth materials for an asset (`wreck`: static, burnt, untinted, sinks when capped). */
export function tankMaterials(a: TankAsset, maps: TankMaps, track: THREE.Texture, wreck: boolean, clock: TankClock): TankMaterials {
  const color = new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, roughnessMap: maps.orm, metalnessMap: maps.orm, roughness: 1, metalness: 1,
    // Blender bakes OpenGL normals against its own UVs; glTF export flips V, so green flips too.
    normalScale: new THREE.Vector2(1, -1),
  });
  // Wrecks are static: their code has no rig numbers at all (one program for every type).
  const rig = tankRigUniforms(a);
  const feat = wreck ? 'w' : `a${rigFeatures(a)}`;
  color.onBeforeCompile = (shader) => {
    shader.uniforms.trackMap = { value: track };
    if (wreck) Object.assign(shader.uniforms, { uTime: clock.uTime, uSinkS: clock.uSinkS });
    else Object.assign(shader.uniforms, rig, { uMidLift: TANK_MID_LIFT });
    patchVertex(shader, a, wreck, false);
    patchFragment(shader, wreck);
  };
  color.customProgramCacheKey = () => `unit-tank-${feat}`;
  const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  depth.onBeforeCompile = (shader) => {
    if (wreck) Object.assign(shader.uniforms, { uTime: clock.uTime, uSinkS: clock.uSinkS });
    else Object.assign(shader.uniforms, rig);
    patchVertex(shader, a, wreck, true);
  };
  depth.customProgramCacheKey = () => `unit-tank-depth-${feat}`;
  return { color, depth };
}
