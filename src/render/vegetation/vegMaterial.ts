import * as THREE from 'three';
import type { VegMaps } from './assetLoader';
import { REVEAL, REVEAL_GLSL } from './reveal';
import { FADE_BAND, FADE_BAND_FAR, ROCK_CAST_MIN } from './lod';
import { twigTexture } from './twigTexture';
import { seatWinterShader } from './winterSeat';
import { applyCrownAtlas, type CrownAtlasShared, type CrownAtlasSpecies } from './crownAtlas';

/**
 * Vegetation mesh materials (5.0 vegetation, stage 1): MeshStandardMaterial with injected GLSL.
 *
 * Per vertex (`aVeg`, from the GLB): flex (wind bend weight), phase, part (0 trunk, 0.25 field stone, 1 branch,
 * 2 deciduous foliage, 3 evergreen foliage), ambient occlusion.
 * Per instance (`aTree`): tint (-1..1), state (0 alive, 1 burnt, 2 blown down), phase seed, 0.
 *
 * Vertex: winter drops deciduous leaf cards (leaf-mass hulls stay as bare twig crowns, ferns stay
 * as dead bracken, snow drifts appear at trunk bases); a burnt plant loses its foliage; a blown-down tree keeps
 * a splintered stump (trunk cut at a ragged 0.9-1.6 m, limbs and leaves gone). Wind: the whole
 * plant bends with flex² under gusts that travel across the map, limbs sway on their own phase,
 * leaves flutter. Collapsed parts become zero-area triangles (no fragments).
 * Fragment: alpha cut-out with alpha-to-coverage (soft edges under the MSAA target) and mip-level
 * alpha compensation (thin twigs do not vanish in the distance); foliage normals are not flipped
 * on back faces (the GLB normals point out of the crown); season and instance tint from the
 * per-leaf variation in the normal map's blue channel; charred bark for burnt and blown plants.
 * The depth material runs the same vertex code, so shadows sway and lose their leaves too.
 */

export interface VegUniforms {
  readonly uTime: { value: number };
  /** (dir x, dir z, strength, 0); strength 1 = a fresh breeze. */
  readonly uWind: { value: THREE.Vector4 };
  /** 0 summer, 1 autumn, 2 winter, 3 spring. */
  readonly uSeason: { value: number };
  /** Level fade: ppm x distance (perspective) or the ppm (orthographic), set every frame. */
  readonly uLodK: { value: number };
  readonly uLodOrtho: { value: number };
  /** Canopy reveal over infantry (reveal.ts). */
  readonly uReveal: { value: THREE.Texture | null };
  readonly uRevealXf: { value: THREE.Vector4 };
  /** Main camera position and the reach (m) of tree shadow casting from it (the shadow pass sees the light's camera). */
  readonly uMainCam: { value: THREE.Vector4 };
  /** Debug (swap measures): force mesh level 0 or 1 for every plant; -1 off. */
  readonly uVegForce: { value: number };
}

export function newVegUniforms(season: number): VegUniforms {
  return { uTime: { value: 0 }, uWind: { value: new THREE.Vector4(0.86, 0.5, 0.7, 0) }, uSeason: { value: season }, uLodK: { value: 1 }, uLodOrtho: { value: 0 }, uReveal: { value: null }, uRevealXf: { value: new THREE.Vector4(0, 0, 1, 0) }, uMainCam: { value: new THREE.Vector4(0, 0, 0, 1e6) }, uVegForce: { value: -1 } };
}

export const TREE_ATTRS = [{ name: 'aTree', size: 4 }] as const;

/** Shared by the colour and depth materials (and the impostor bake, without the wind). */
export const VEG_VERTEX_GLSL = /* glsl */ `
attribute vec4 aVeg;
uniform float uTime;
uniform vec4 uWind;
uniform float uSeason;
/** 1 for ferns: they stay through winter as dead bracken (0 for every other layer). */
uniform float uVegKeep;
float vegHash(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
bool vegWinterV() { return uSeason > 1.5 && uSeason < 2.5; }
/** Damage and season: the rest position, or the origin for a part that is gone. */
vec3 vegRest(vec3 p, float part, float state) {
  bool winter = vegWinterV();
  // Winter: leaf cards fall; leaf-mass hulls (2.25) stay as bare twig crowns; ferns stay as bracken.
  bool winterBare = part > 1.5 && part < 2.2 && winter && uVegKeep < 0.5;
  if (winterBare || (part > 1.5 && state > 0.5)) return vec3(0.0);
  bool drift = part > 0.5 && part < 0.7;
#if defined(VEG_DEPTH) || defined(VEG_NO_DRIFT)
  if (drift) return vec3(0.0);
#endif
#ifdef VEG_DEPTH
  // Bare twig crowns cast no solid shadow.
  if (winter && abs(part - 2.25) < 0.1) return vec3(0.0);
#endif
  if (drift && (!winter || state > 0.5)) return vec3(0.0);
  if (state > 1.5) {
    if (part > 0.5) return vec3(0.0);
    p.y = min(p.y, 0.9 + 0.7 * vegHash(floor(p.xz * 40.0)));
  }
  if (winter && uVegKeep > 0.5) p.y *= 0.6;
  return p;
}
`;

const VEG_WIND_GLSL = /* glsl */ `
attribute vec4 aTree;
/** World-space wind offset (m) of a vertex of an instance at iPos. */
vec3 vegWind(vec3 iPos, float flex, float part, float ph) {
  vec2 d = uWind.xy;
  float s = uWind.z;
  float gust = 0.55 + 0.45 * sin(dot(iPos.xz, d) * 0.045 - uTime * 1.7) * sin(dot(iPos.xz, vec2(-d.y, d.x)) * 0.021 + uTime * 0.37);
  float sway = s * gust * (0.65 + 0.35 * sin(uTime * 1.3 + aTree.z * 6.2832));
  vec3 off = vec3(d.x, 0.0, d.y) * sway * flex * flex * 0.32;
  float limb = step(0.5, part) * s * 0.09 * flex * gust;
  off += limb * vec3(sin(uTime * 2.3 + ph * 6.2832), 0.0, cos(uTime * 1.9 + ph * 6.2832));
  float leaf = step(1.5, part) * s * 0.045 * (0.5 + gust);
  off += leaf * vec3(sin(uTime * 7.1 + ph * 31.0), 0.6 * sin(uTime * 8.3 + ph * 17.0), cos(uTime * 6.7 + ph * 23.0));
  return off;
}
`;

/**
 * Level cross-fade, mirrored from lod.ts fadeAt: the weight of `level` for an instance at `ppm`
 * with thresholds `thr` (x = level 0, y = level 1, z = count) scaled by `scale`.
 */
export const VEG_FADE_GLSL = /* glsl */ `
uniform float uLodK;
uniform float uLodOrtho;
float vegAbove(float i, vec3 thr, float scale, float ppm) {
  if (i < 0.0) return 0.0;
  if (i >= thr.z) return 1.0;
  float t = (i < 0.5 ? thr.x : thr.y) * scale;
  float b = i < 0.5 ? ${FADE_BAND.toFixed(2)} : ${FADE_BAND_FAR.toFixed(2)};
  return smoothstep(t * (1.0 - b), t * (1.0 + b), ppm);
}
/**
 * A plant switches level whole, at its own point inside the band (\`h\` in [0, 1) per instance):
 * the band's share of plants per level follows the smooth weight, with no screen-door stipple.
 */
uniform float uVegForce;
float vegFade(float level, vec3 thr, float scale, vec3 at, float h) {
  // Debug: a forced mesh level (swap measures); impostors (level 2) keep their own fade.
  if (uVegForce > -0.5 && level < 1.5) return abs(level - uVegForce) < 0.5 ? 1.0 : 0.0;
  float ppm = uLodOrtho > 0.5 ? uLodK : uLodK / max(1e-3, distance(cameraPosition, at));
  float hh = clamp(h, 0.001, 0.999);
  return step(hh, vegAbove(level, thr, scale, ppm)) - step(hh, vegAbove(level - 1.0, thr, scale, ppm));
}
/** Per-plant number from its position: the same for its meshes and its impostor. */
float vegSeed(vec2 p) { return fract(sin(dot(floor(p * 8.0), vec2(12.9898, 78.233))) * 43758.5453); }
/** Interleaved gradient noise: the screen-door pattern of the cross-fade. */
float vegDither(vec2 p) { return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715)))); }
`;

const REVEAL_ABOVE = REVEAL.above.toFixed(1);

const VEG_BEGIN_VERTEX = /* glsl */ `
vec3 transformed = vegRest(position, aVeg.z, aTree.y);
#ifdef VEG_SOLID
// Opaque shadow pass: keep trunks, limbs and the solid leaf mass (part 2.25); drop alpha cards.
if (aVeg.z > 1.5 && abs(aVeg.z - 2.25) > 0.1) transformed = vec3(0.0);
#endif
#ifdef VEG_REVEAL
// A unit stands in the clearing: this plant's crown is removed whole (trunk and low growth stay).
if (aVeg.z > 1.5 && position.y * length(instanceMatrix[1].xyz) > ${REVEAL_ABOVE} && vegRevealed(instanceMatrix[3].xz)) transformed = vec3(0.0);
#endif
#ifdef VEG_FADE
vFade = vegFade(uVegLevel, uVegThr, aTree.w, instanceMatrix[3].xyz, vegSeed(instanceMatrix[3].xz));
if (vFade < 0.002) transformed = vec3(0.0);
#endif
if (dot(transformed, transformed) > 0.0) {
  mat3 im = mat3(instanceMatrix);
  vec3 off = vegWind(instanceMatrix[3].xyz, aVeg.x, aVeg.z, aVeg.y + aTree.z);
  transformed += transpose(im) * off / max(1e-4, dot(im[0], im[0]));
}
`;

/**
 * Stage 8d: level-1 foliage (opaque crown masses) brought to the level-0 tone at the swap, measured
 * on the named tree of the confirmed-centre swap clips (stage8c/8d, green crown pixels): broadleaf
 * level 0 was ~13 % brighter at the same hue; the spruce had the same brightness but level 0 was
 * bluer (sRGB 85,100,65 against 86,103,57). Linear-light gains; level 0 is the reference.
 */
// Stage 9 (derived, fuller level-1 crowns; measured at the named tree of the stage-9 clips): broadleaf
// level 0 was a further ~16 % brighter and a little less saturated; the pine pads were tinted as
// spruce and read ~30 % too dark: they now have their own part code (3.4) and match.
export const LEVEL1_MATCH = { broadleaf: [1.62, 1.45, 1.58], conifer: [0.98, 0.94, 1.33], pine: [1.0, 1.12, 1.8] } as const;

/** Season, per-plant value and hue, and brightness of foliage (shared with the impostor bake). */
export const VEG_COLOR_GLSL = /* glsl */ `
#ifdef VEG_LOW
vec3 vegLevelMatch(vec3 c, float part) { return c * (part > 3.3 ? vec3(${LEVEL1_MATCH.pine.map((v) => v.toFixed(2)).join(', ')}) : part > 3.1 ? vec3(${LEVEL1_MATCH.conifer.map((v) => v.toFixed(2)).join(', ')}) : vec3(${LEVEL1_MATCH.broadleaf.map((v) => v.toFixed(2)).join(', ')})); }
#endif
uniform float uVegKeep;
uniform sampler2D uTwig;
// Snow albedo held near 0.85 (sRGB): caps keep some of the crown's colour, nothing reads pure white.
const vec3 VEG_SNOW = vec3(0.66, 0.68, 0.72);
float vegHashF(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233))) * 43758.5453); }
bool vegWinter() { return uSeason > 1.5 && uSeason < 2.5; }
/** Winter twig crown: the twig tangle projected on the leaf-mass hull (object space, ~2.4 m tiles). */
vec4 vegTwig(vec3 p, vec3 n) {
  vec3 w = pow(abs(normalize(n)), vec3(4.0));
  w /= max(1e-4, w.x + w.y + w.z);
  const float s = 0.65;
  vec4 t = texture2D(uTwig, p.zy * s) * w.x + texture2D(uTwig, p.xz * s) * w.y + texture2D(uTwig, p.xy * s) * w.z;
  // As the tangle shrinks on screen its mip-averaged cover becomes a see-through haze (drawn by
  // alpha-to-coverage, not cut out), lifted a little so the crown still reads at mid zoom.
  float m = max(0.0, log2(max(length(dFdx(p)), length(dFdy(p))) * s * 256.0));
  t.a = min(1.0, t.a * (1.0 + 0.12 * m)) * 0.55;
  return t;
}
/**
 * Snow on a surface facing \`up\` (world normal . up). Evergreens: half-covered caps, biased to the
 * top and the windward side (\`wind\`: normal . into-the-wind, -1..1); \`tree\` (0..1, per plant)
 * varies how much each tree holds, so a stand is not capped alike. Stones capped, limbs dusted.
 */
float vegSnow(float up, float part, bool twig, float h, float tree, float wind) {
  float amount = 0.4 + 1.2 * tree;
  // Needle cards face up-and-out everywhere: only their most level parts hold snow.
  if (part > 2.5 && part < 3.1) return min(1.0, 0.45 * amount) * smoothstep(0.74, 0.9, up + 0.22 * wind + 0.3 * (h - 0.5));
  if (part > 3.1) return min(1.0, 0.42 * amount) * smoothstep(0.5, 0.8, up + 0.22 * wind + 0.2 * (h - 0.5));
  float k = twig ? 0.12 : (part > 0.1 && part < 0.4) ? 0.92 : (part > 0.5 && part < 0.7) ? 1.0 : part > 1.5 ? 0.15 : 0.45;
  return k * smoothstep(0.3, 0.62, up + 0.2 * (h - 0.5));
}
/** Foliage: light crown tops, shaded undersides (clumps read as masses; baked into the impostors too). */
float vegTopShade(float up) { return mix(0.64, 1.15, smoothstep(-0.55, 0.75, up)); }
vec3 vegFoliage(vec3 c, float part, float variation, vec2 tint, float season) {
  c *= 1.25 * (1.0 + 0.22 * tint.x);
  vec3 warm = vec3(1.12, 1.05, 0.72), cool = vec3(0.86, 0.98, 1.06);
  c *= mix(vec3(1.0), tint.y > 0.0 ? warm : cool, abs(tint.y) * 0.5);
  // Opaque evergreen mass (level-1 conifers) carries the broadleaf mass texture: make it needle blue-green.
  // Spruce / fir masses (3.25) blue-green; pine pads (3.4) keep the pine needle colour.
  if (part > 3.1) c *= part > 3.3 ? vec3(1.0) : vec3(0.55, 0.74, 0.78);
  float deciduous = step(part, 2.5);
  float l = dot(c, vec3(0.3, 0.55, 0.15));
  if (season > 0.5 && season < 1.5) {
    vec3 a = mix(vec3(0.55, 0.25, 0.07), vec3(0.62, 0.48, 0.12), variation);
    a = mix(a, vec3(0.36, 0.17, 0.08), step(0.82, variation));
    c = mix(c, a * l * 2.6, deciduous * 0.88);
    c = mix(c, c * vec3(0.95, 0.92, 0.8), 1.0 - deciduous);
  } else if (season > 2.5) {
    c = mix(c, c * vec3(1.18, 1.22, 0.85) + vec3(0.02, 0.025, 0.0), deciduous);
  } else if (season > 1.5 && uVegKeep > 0.5) {
    // Dead bracken through the snow.
    c = mix(vec3(0.2, 0.095, 0.03), vec3(0.3, 0.19, 0.07), variation) * (0.7 + 3.0 * l);
  }
  return c;
}
vec3 vegBark(vec3 c, float state) {
  return state > 0.5 ? c * vec3(0.2, 0.18, 0.17) : c * 1.35;
}
`;

const VEG_MAP_FRAGMENT = /* glsl */ `
#ifdef VEG_FADE
if (vFade < 0.999 && vFade < vegDither(gl_FragCoord.xy)) discard;
#endif
vec4 vegTexel = texture2D(map, vMapUv);
vec2 vegTs = vMapUv * vec2(textureSize(map, 0));
float vegMip = max(0.0, 0.5 * log2(max(dot(dFdx(vegTs), dFdx(vegTs)), dot(dFdy(vegTs), dFdy(vegTs)))));
vegTexel.a = min(1.0, vegTexel.a * (1.0 + 0.28 * vegMip));
bool vegTw = vegWinter() && abs(vPart - 2.25) < 0.1;
bool vegDrift = vPart > 0.5 && vPart < 0.7;
if (vPart > 1.5 && !vegTw) {
  // Leaf speckle calms as the crown shrinks on screen: clumps read as masses (the impostor bake matches).
  float vegCalm = clamp((vegMip - 0.5) / 2.0, 0.0, 0.8);
#ifdef VEG_LOW
  vegCalm = max(vegCalm, 0.35);
#endif
  vegTexel.rgb = mix(vegTexel.rgb, textureLod(map, vMapUv, vegMip + 1.5).rgb, vegCalm);
}
// Bare crowns: the hull's outer side only (its inner side doubled the tangle into a solid ball).
if (vegTw && !gl_FrontFacing) discard;
if (vegTw) vegTexel = vegTwig(vVegObj, vVegObjN);
if (vegDrift) vegTexel = vec4(VEG_SNOW, 1.0 - smoothstep(0.55, 1.0, vVegR + 0.3 * (vegHashF(floor(vVegObj.xz * 9.0)) - 0.5)));
#ifdef VEG_LOW
float vegVar = fract(vTint.y * 7.31 + 0.5);
#else
float vegVar = texture2D(normalMap, vNormalMapUv).b;
#endif
vec3 vegC = vegTexel.rgb;
if (vegDrift) vegC = VEG_SNOW;
else if (vegTw) vegC = vegBark(vegC, vState);
else if (vPart > 1.5) {
  vegC = vegFoliage(vegC, vPart, vegVar, vTint, uSeason);
#ifdef VEG_LOW
  vegC = vegLevelMatch(vegC, vPart);
#endif
}
else vegC = vegBark(vegC, vState);
// Field stone (part 0.25): each stone a little lighter or darker, warmer or greyer.
if (vPart > 0.1 && vPart < 0.4) vegC *= (1.0 + 0.24 * vTint.x) * mix(vec3(1.0), vTint.y > 0.0 ? vec3(1.06, 1.0, 0.9) : vec3(0.94, 0.97, 1.02), abs(vTint.y));
diffuseColor *= vec4(vegC * (0.35 + 0.65 * vAo), vegTexel.a);
`;

const VEG_NORMAL_BEGIN = /* glsl */ `
float faceDirection = gl_FrontFacing ? 1.0 : - 1.0;
vec3 normal = normalize( vNormal );
#ifndef VEG_LOW
mat3 tbn = getTangentFrame( - vViewPosition, normal, vNormalMapUv );
#endif
vec3 nonPerturbedNormal = normal;
`;

const VEG_NORMAL_MAPS = /* glsl */ `
#ifndef VEG_LOW
vec2 vegN = texture2D( normalMap, vNormalMapUv ).xy * 2.0 - 1.0;
vegN *= normalScale * faceDirection;
normal = normalize( tbn * vec3( vegN, sqrt( max( 0.0, 1.0 - dot( vegN, vegN ) ) ) ) );
#endif
vec3 vegUpV = normalize( ( viewMatrix * vec4( 0.0, 1.0, 0.0, 0.0 ) ).xyz );
float vegUp = dot( normal, vegUpV );
if ( vPart > 1.5 && !vegTw ) diffuseColor.rgb *= vegTopShade( vegUp );
// Winter: snow on boughs, crowns, stones and limbs by how much they face up, broken up a little.
if ( vegWinter() ) {
  vec3 vegWindV = normalize( ( viewMatrix * vec4( - uWind.x, 0.0, - uWind.y, 0.0 ) ).xyz );
  float snow = vegSnow( vegUp, vPart, vegTw, vegHashF( floor( vVegObj.xz * 3.0 ) + floor( vVegObj.y * 3.0 ) ), vTint.y * 0.5 + 0.5, dot( normal, vegWindV ) );
  diffuseColor.rgb = mix( diffuseColor.rgb, VEG_SNOW * ( 0.78 + 0.22 * vAo ), snow );
}
`;

/**
 * Light the crowns carry without a light: sky through the leaves and sun scattered inside the
 * crown (foliage glows a little, more on top), and bounce on trunks. Keeps forests readable where
 * the shadow map darkens whole stands.
 */
const VEG_EMISSIVE = /* glsl */ `
#include <emissivemap_fragment>
float vegTop = clamp( dot( normal, vegUpV ) * 0.5 + 0.5, 0.0, 1.0 );
totalEmissiveRadiance += diffuseColor.rgb * ( vPart > 1.5 && !vegTw ? 0.22 + 0.2 * vegTop : 0.12 );
`;

const VARYINGS = 'varying float vAo; varying float vPart; varying vec2 vTint; varying float vState; varying float vFade; varying vec3 vVegObj; varying vec3 vVegObjN; varying float vVegR;';

function injectVertex(shader: THREE.WebGLProgramParametersWithUniforms, u: VegUniforms, varyings: boolean, defines: string): void {
  Object.assign(shader.uniforms, u);
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `${defines}#include <common>\n${VEG_VERTEX_GLSL}\n${VEG_WIND_GLSL}\n${VEG_FADE_GLSL}\n${REVEAL_GLSL}\nuniform float uVegLevel;\nuniform vec3 uVegThr;\n${varyings ? VARYINGS : 'varying float vFade;'}`)
    .replace('#include <begin_vertex>', VEG_BEGIN_VERTEX + (varyings ? 'vAo = aVeg.w; vPart = aVeg.z; vTint = vec2(aTree.x, fract(aTree.z * 7.13) * 2.0 - 1.0); vState = aTree.y; vVegObj = transformed; vVegObjN = objectNormal; vVegR = aVeg.y;\n' : ''));
}

/** One mesh layer's fade: its level and its group's thresholds (count = levels incl. impostor / none). */
export interface VegLayerFade {
  readonly level: number;
  readonly thresholds: readonly number[];
  /** Ferns: kept through winter as dead bracken. */
  readonly keepWinter?: boolean;
}

function fadeUniforms(f: VegLayerFade): Record<string, THREE.IUniform> {
  const t = f.thresholds;
  return { uVegLevel: { value: f.level }, uVegThr: { value: new THREE.Vector3(t[0] ?? 1e9, t[1] ?? 1e9, t.length) }, uVegKeep: { value: f.keepWinter ? 1 : 0 }, uTwig: { value: twigTexture() } };
}

/**
 * The colour material of one level layer (species of a group share it: one program for all; the
 * fade uniforms are the material's own). `low`: no normal-map tangent frame (level 1 and below).
 */
/**
 * Per-species level-1 shrub gain in leaf (linear), level 0 the reference at the same pose. Stage 10 hold 3,
 * a real hedgerow stretch (every clump in the box, area ratio 0.88): level 1 was 7.9 % darker in mean and
 * 7.3 % at p10. Single line-up plants were not usable (the thinned level-1 share may not hold them).
 */
export const SHRUB_GAIN: Readonly<Record<string, number>> = { hedge_a: 1.08, hedge_b: 1.08 };

/** `gain`: an in-leaf colour gain on this layer (SHRUB_GAIN), or none. */
export function vegMaterial(maps: VegMaps, u: VegUniforms, fade: VegLayerFade, low = false, crown?: { shared: CrownAtlasShared; species: CrownAtlasSpecies }, gain?: number): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({
    map: maps.albedo, normalMap: maps.normal, normalScale: new THREE.Vector2(0.8, 0.8),
    roughness: 0.82, metalness: 0, side: THREE.DoubleSide, alphaTest: 0.5, alphaToCoverage: true,
  });
  const own = fadeUniforms(fade);
  const defines = `#define VEG_FADE\n#define VEG_REVEAL\n${low ? '#define VEG_LOW\n' : ''}`;
  // Winter seating (winterSeat.ts) edits the winter program only: other seasons keep this source.
  const winter = u.uSeason.value > 1.5 && u.uSeason.value < 2.5;
  m.onBeforeCompile = (shader) => {
    injectVertex(shader, u, true, defines);
    Object.assign(shader.uniforms, own);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `${defines}#include <common>\nuniform float uSeason;\nuniform vec4 uWind;\n${VARYINGS}\n${VEG_COLOR_GLSL}\n${VEG_FADE_GLSL}`)
      .replace('#include <map_fragment>', VEG_MAP_FRAGMENT)
      .replace('#include <normal_fragment_begin>', VEG_NORMAL_BEGIN)
      .replace('#include <normal_fragment_maps>', VEG_NORMAL_MAPS)
      .replace('#include <emissivemap_fragment>', VEG_EMISSIVE)
      // Twig haze goes to alpha-to-coverage as it is (a see-through crown); the rest is cut out as usual.
      .replace('#include <alphatest_fragment>', `#ifdef USE_ALPHATEST
if (vegTw) { if (diffuseColor.a < 0.04) discard; } else {
${THREE.ShaderChunk.alphatest_fragment}
}
#endif`);
    if (winter) seatWinterShader(shader);
    // Stage 10: a level-1 tree crown dressed from the impostor atlas (crownAtlas.ts).
    if (crown) {
      Object.assign(shader.uniforms, crown.shared, crown.species);
      applyCrownAtlas(shader);
    }
    // Stage 10: a per-species colour gain in leaf (SHRUB_GAIN); the same program for every gain.
    if (gain !== undefined) {
      shader.uniforms.uVegGain = { value: gain };
      shader.fragmentShader = shader.fragmentShader
        .replace('uniform float uSeason;', 'uniform float uSeason;\nuniform float uVegGain;')
        .replace('diffuseColor *= vec4(vegC * (0.35 + 0.65 * vAo), vegTexel.a);', 'diffuseColor *= vec4(vegC * (0.35 + 0.65 * vAo) * (vegWinter() ? 1.0 : uVegGain), vegTexel.a);');
    }
  };
  m.customProgramCacheKey = () => (low ? 'veg-mesh-low-4' : 'veg-mesh-4') + (winter ? '-seat7' : '') + (crown ? '-crown10' : '') + (gain !== undefined ? '-gain10' : '');
  return m;
}

/**
 * Opaque shadow depth for tree meshes: no texture, no cut-out (early depth), only trunks, limbs
 * and the crowns' solid sub-crowns cast. Beyond the mesh range trees cast through their impostor.
 */
export function vegSolidDepthMaterial(u: VegUniforms): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  const own = fadeUniforms({ level: 0, thresholds: [] });
  m.onBeforeCompile = (shader) => {
    injectVertex(shader, u, false, '#define VEG_SOLID\n#define VEG_DEPTH\n');
    Object.assign(shader.uniforms, own);
  };
  m.customProgramCacheKey = () => 'veg-depth-solid-2';
  return m;
}

/** Shadow depth material (bush level 0 only cast): same vertex code without the fade. */
export function vegDepthMaterial(maps: VegMaps, u: VegUniforms): THREE.MeshDepthMaterial {
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, map: maps.albedo, alphaTest: 0.5, side: THREE.DoubleSide });
  const own = fadeUniforms({ level: 0, thresholds: [] });
  m.onBeforeCompile = (shader) => {
    injectVertex(shader, u, false, '#define VEG_DEPTH\n');
    // Small stones (part 0.25) cast no shadow at any level: no shadow pop at their level switch.
    shader.vertexShader = shader.vertexShader.replace('vec3 transformed = vegRest(position, aVeg.z, aTree.y);',
      `vec3 transformed = vegRest(position, aVeg.z, aTree.y);
if (abs(aVeg.z - 0.25) < 0.05 && length(instanceMatrix[0].xyz) < ${ROCK_CAST_MIN.toFixed(2)}) transformed = vec3(0.0);`);
    Object.assign(shader.uniforms, own);
  };
  m.customProgramCacheKey = () => 'veg-depth-4';
  return m;
}
