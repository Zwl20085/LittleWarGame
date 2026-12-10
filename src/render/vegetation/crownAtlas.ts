import * as THREE from 'three';
import type { ImpostorAtlas } from './impostor';
import { IMPOSTOR } from './impostorConst';

/**
 * Level-1 crowns dressed in level 0's own look (5.0 vegetation, stage 10). The level-1 crown is an
 * opaque hull derived from the level-0 crown (assets-src/vegetation/vegderive.py); here its foliage
 * takes colour and coverage from the impostor atlas (impostor.ts: the level-0 tree rendered from 8
 * azimuths, alive and burnt, in this season, with snow and bare twigs baked in winter), projected
 * from the atlas frame of the eye's azimuth. Leaf clumps, gaps and shading survive the swap, and the
 * hull's rim is cut to the impostor silhouette (alpha-to-coverage), so it is not a smooth blob.
 * The level-1 -> impostor swap matches by construction (same atlas).
 */

/** Atlas frame (0..frames-1) for the eye direction (x, z) in the tree's own frame. */
export function crownFrame(x: number, z: number, frames: number): number {
  const az = Math.atan2(z, x);
  return ((Math.floor((az / (2 * Math.PI)) * frames + 0.5) % frames) + frames) % frames;
}

/**
 * Frame coordinates (0..1) of local point `p` (y up) in frame `f`: the impostor bake's orthographic
 * camera at azimuth 2*pi*f/frames and elevation `elev`, looking at (0, centreY, 0), square `size`.
 */
export function crownUv(p: readonly [number, number, number], f: number, frames: number, size: number, centreY: number, elev: number): [number, number] {
  const a = (f / frames) * 2 * Math.PI;
  const d = [Math.cos(a) * Math.cos(elev), Math.sin(elev), Math.sin(a) * Math.cos(elev)];
  // three's lookAt: x = up x d, y = d x x.
  const xl = Math.hypot(d[2], d[0]);
  const x = [d[2] / xl, 0, -d[0] / xl];
  const y = [d[1] * x[2] - d[2] * x[1], d[2] * x[0] - d[0] * x[2], d[0] * x[1] - d[1] * x[0]];
  const q = [p[0], p[1] - centreY, p[2]];
  return [(q[0] * x[0] + q[1] * x[1] + q[2] * x[2]) / size + 0.5, (q[0] * y[0] + q[1] * y[1] + q[2] * y[2]) / size + 0.5];
}

/** GLSL twin of crownFrame / crownUv (vertex stage). */
export const CROWN_PROJ_GLSL = /* glsl */ `
uniform vec2 uImpGrid;
uniform vec3 uCrownFrame;
varying vec2 vCrownUv;
float crownFrame(vec2 xz, float frames) {
  float az = atan(xz.y, xz.x);
  return mod(floor(az / 6.2831853 * frames + 0.5), frames);
}
vec2 crownUv(vec3 p, float f, float frames, float size, float centreY, float elev) {
  float a = f / frames * 6.2831853;
  vec3 d = vec3(cos(a) * cos(elev), sin(elev), sin(a) * cos(elev));
  vec3 x = normalize(cross(vec3(0.0, 1.0, 0.0), d));
  vec3 y = cross(d, x);
  vec3 q = p - vec3(0.0, centreY, 0.0);
  return vec2(dot(q, x), dot(q, y)) / size + 0.5;
}
`;

/** Broadleaf level-1 hull growth (radial, from the frame centre) under the atlas cut-out. */
export const CROWN_INFLATE = 1.12;
/** Atlas alpha below which a broadleaf crown fragment is cut (in leaf). */
export const CROWN_LEAF_CUT = 0.5;
/** Winter bare crowns: haze coverage = baked twig alpha x this (alpha-to-coverage). */
export const CROWN_HAZE = 0.65;
/**
 * Winter bare crowns: the haze colour taken this far toward the snow-dusted twig grey, per species
 * (hold 5: birch's pale twigs read 14.6 % too light at 0.4; hold 7: +9.9 % at 0, so -0.15).
 */
export const CROWN_TWIG_LIGHT: Readonly<Record<string, number>> & { readonly default: number } = { default: 0.4, birch: -0.15 };

/**
 * Per-species level-1 gain in leaf. Birch: level 1 was 8.1 % darker in mean and 9.3 % at p10 than level 0
 * at the same pose once lit by the baked normals (hold 1, 2026-12-09); the others are within 3 %.
 */
export const CROWN_GAIN: Readonly<Record<string, number>> = { birch: 1.09 };

/** Shared atlas uniforms (filled once the impostors are baked). */
export interface CrownAtlasShared {
  readonly uImpAlbedo: { value: THREE.Texture | null };
  readonly uImpGrid: { value: THREE.Vector2 };
  /** Baked normals of level 0 (bake view space): the crown is lit as level 0 is. */
  readonly uImpNormal: { value: THREE.Texture | null };
  /** 1 = level-1 crowns dressed from the atlas, 0 = stage-9 look (debug A/B in one page). */
  readonly uCrownOn: { value: number };
}

export function newCrownShared(): CrownAtlasShared {
  return { uImpAlbedo: { value: null }, uImpGrid: { value: new THREE.Vector2(IMPOSTOR.frames, 1) }, uImpNormal: { value: null }, uCrownOn: { value: 1 } };
}

/** Per-species uniforms of a level-1 tree material: atlas row (species) and frame (size, centreY). */
export interface CrownAtlasSpecies {
  readonly uCrownRow: { value: number };
  /** Level-1 crown gain in leaf (linear), matching level 0's tone at the same pose (stage 10 tone table). */
  readonly uCrownGain: { value: number };
  /** Winter bare crowns: how far the twig haze colour goes toward the snow-dusted grey (CROWN_TWIG_LIGHT). */
  readonly uCrownTwigLight: { value: number };
  readonly uCrownFrame: { value: THREE.Vector3 };
}

export function newCrownSpecies(row: number, gain = 1, twigLight = CROWN_TWIG_LIGHT.default): CrownAtlasSpecies {
  return { uCrownRow: { value: row }, uCrownGain: { value: gain }, uCrownTwigLight: { value: twigLight }, uCrownFrame: { value: new THREE.Vector3(1, 0, 0) } };
}

/** After the bake: the atlas and each species' frame. */
export function fillCrownAtlas(shared: CrownAtlasShared, species: readonly CrownAtlasSpecies[], atlas: ImpostorAtlas): void {
  shared.uImpAlbedo.value = atlas.albedo;
  shared.uImpNormal.value = atlas.normal;
  shared.uImpGrid.value.set(IMPOSTOR.frames, atlas.rows);
  for (const s of species) {
    const f = atlas.frames[s.uCrownRow.value];
    if (f) s.uCrownFrame.value.set(f.size, f.centreY, f.push);
  }
}

/** Anchors in vegMaterial.ts's injected source this edits. */
const ANCHORS = {
  vDecl: 'uniform float uVegLevel;',
  vBegin: 'if (dot(transformed, transformed) > 0.0) {\n  mat3 im = mat3(instanceMatrix);',
  fDecl: 'varying float vVegR;',
  fMap: 'vec3 vegC = vegTexel.rgb;',
  fAlpha: 'if (vegTw) { if (diffuseColor.a < 0.04) discard; } else {',
} as const;

function swap(src: string, from: string, to: string): string {
  if (!src.includes(from)) throw new Error(`crownAtlas: shader anchor not found: ${from.slice(0, 60)}`);
  return src.replace(from, to);
}

/** Edit a level-1 tree program (vegMaterial.ts, after its own injection): crown foliage from the atlas. */
export function applyCrownAtlas(shader: { vertexShader: string; fragmentShader: string }): void {
  // Read at call time (impostor.ts imports vegMaterial.ts, which imports this module).
  const ELEV = IMPOSTOR.elevation.toFixed(6);
  let v = shader.vertexShader;
  v = swap(v, ANCHORS.vDecl, `${CROWN_PROJ_GLSL}\nuniform float uCrownRow;\nuniform float uCrownOn;\nvarying vec3 vCrownBX;\nvarying vec3 vCrownBY;\nvarying vec3 vCrownBD;\nconst float CROWN_INFLATE = ${CROWN_INFLATE.toFixed(3)};\n${ANCHORS.vDecl}`);
  v = swap(v, ANCHORS.vBegin, `{
  // The eye in the tree's own frame picks the atlas frame (as billboards.ts); the rest position is projected.
  vec3 crownEye = transpose(mat3(instanceMatrix)) * (cameraPosition - instanceMatrix[3].xyz);
  float crownF = crownFrame(crownEye.xz, uImpGrid.x);
  // Broadleaf: the hull grown a little so the atlas cut-out, not the hull, makes the outline.
  if (aVeg.z > 1.5 && aVeg.z < 3.0 && uCrownOn > 0.5 && !(uSeason > 1.5 && uSeason < 2.5) && dot(transformed, transformed) > 0.0) {
    vec3 cc = vec3(0.0, uCrownFrame.y, 0.0);
    transformed = cc + (transformed - cc) * CROWN_INFLATE;
  }
  // This frame's bake camera basis (as crownUv) in world space: the frame of the baked normals.
  float crownA = crownF / uImpGrid.x * 6.2831853;
  vec3 crownD = vec3(cos(crownA) * cos(${ELEV}), sin(${ELEV}), sin(crownA) * cos(${ELEV}));
  vec3 crownX = normalize(cross(vec3(0.0, 1.0, 0.0), crownD));
  mat3 crownM = mat3(instanceMatrix);
  vCrownBX = normalize(crownM * crownX);
  vCrownBY = normalize(crownM * cross(crownD, crownX));
  vCrownBD = normalize(crownM * crownD);
  vec2 crownQ = crownUv(transformed, crownF, uImpGrid.x, uCrownFrame.x, uCrownFrame.y, ${ELEV});
  vCrownUv = (vec2(crownF, uCrownRow * 2.0 + step(0.5, aTree.y)) + clamp(crownQ, 0.0, 1.0)) / uImpGrid;
}
${ANCHORS.vBegin}`);
  let f = shader.fragmentShader;
  f = swap(f, ANCHORS.fDecl, `${ANCHORS.fDecl}\nuniform sampler2D uImpAlbedo;\nvarying vec2 vCrownUv;\nuniform vec2 uImpGrid;
uniform float uCrownOn;
uniform sampler2D uImpNormal;
uniform float uCrownGain;
varying vec3 vCrownBX;
varying vec3 vCrownBY;
varying vec3 vCrownBD;
const float CROWN_LEAF_CUT = ${CROWN_LEAF_CUT.toFixed(3)};
const float CROWN_HAZE = ${CROWN_HAZE.toFixed(3)};
uniform float uCrownTwigLight;
// Consts, not #defines, and the chunk ends on a new line: the winter seat (winterSeat.ts) appends its
// declarations right after this text, so a trailing #define or // comment would swallow them.
`);
  f = swap(f, ANCHORS.fMap, `${ANCHORS.fMap}
bool crownOn = vPart > 1.5 && uCrownOn > 0.5;
if (crownOn) {
  // Front faces only (the projection is the eye's view); colour and cover from the atlas.
  if (!gl_FrontFacing) discard;
  vec4 crownT = texture2D(uImpAlbedo, vCrownUv);
  vec2 crownTs = vCrownUv * vec2(textureSize(uImpAlbedo, 0));
  float crownMip = max(0.0, 0.5 * log2(max(dot(dFdx(crownTs), dFdx(crownTs)), dot(dFdy(crownTs), dFdy(crownTs)))));
  vegTexel = vec4(crownT.rgb, min(1.0, crownT.a * (1.0 + 0.4 * crownMip)));
  // Winter broadleaf (bare crown), Lead method: the twig haze is a smooth, pale, low coverage: alpha =
  // baked twig alpha x CROWN_HAZE through alpha-to-coverage (MSAA, as level 0's own twig haze), colour
  // taken toward the snow-dusted twig grey. The limbs are the level-1 mesh's own (3 primaries + the 8
  // largest secondaries, vegspecies.py LEVEL1_EXTRA_LIMBS); opaque atlas texels are dropped (they gave
  // no lines and left dark specks). No shell fill, no hull growth.
  // Tries: haze at full alpha = puffball; hard cut 0.3 = blobs; per-texel speckle = pepper dots.
  if (vegWinter() && vPart < 3.0) {
    if (crownT.a < 0.98) {
      crownT.rgb = mix(crownT.rgb, VEG_SNOW * 0.8, uCrownTwigLight);
      // Fades out before the shell's silhouette (no pale disc outline): as level 0's twig cards fade edge-on.
      vegTexel.a = crownT.a * CROWN_HAZE * smoothstep(0.15, 0.6, abs(dot(normalize(vNormal), normalize(vViewPosition))));
    } else discard; // opaque atlas texels (trunk, limbs): the level-1 mesh draws its own skeleton
  }
  // Broadleaf in leaf: the atlas alpha cuts the grown hull, so the outline is level 0's ragged one.
  else if (vPart < 3.0) { if (crownT.a < CROWN_LEAF_CUT) discard; vegTexel.a = 1.0; }
  // Per-plant value and hue as the impostors (billboards.ts).
  vegC = crownT.rgb * (1.0 + 0.22 * vTint.x);
  vegC *= mix(vec3(1.0), vTint.y > 0.0 ? vec3(1.12, 1.05, 0.72) : vec3(0.86, 0.98, 1.06), abs(vTint.y) * 0.5);
  if (!vegWinter()) vegC *= uCrownGain;
}`);
  // The atlas already holds level 0's foliage colour, AO, top shading, snow and twigs: skip those paths.
  f = swap(f, 'if (vegDrift) vegC = VEG_SNOW;\nelse if (vegTw)', 'if (crownOn) {}\nelse if (vegDrift) vegC = VEG_SNOW;\nelse if (vegTw)');
  f = swap(f, 'diffuseColor *= vec4(vegC * (0.35 + 0.65 * vAo), vegTexel.a);', 'diffuseColor *= vec4(crownOn ? vegC : vegC * (0.35 + 0.65 * vAo), vegTexel.a);');
  f = swap(f, 'if ( vPart > 1.5 && !vegTw ) diffuseColor.rgb *= vegTopShade( vegUp );', 'if ( vPart > 1.5 && !vegTw && !crownOn ) diffuseColor.rgb *= vegTopShade( vegUp );');
  f = swap(f, 'if ( vegWinter() ) {', 'if ( vegWinter() && !crownOn ) {');
  // Lit by level 0's baked normals (as the billboards are): clumps keep their shadow side and pockets.
  f = swap(f, 'vec3 nonPerturbedNormal = normal;', 'vec3 nonPerturbedNormal = normal;\nif (crownOn) { vec3 cn = texture2D(uImpNormal, vCrownUv).xyz * 2.0 - 1.0; normal = normalize((viewMatrix * vec4(cn.x * vCrownBX + cn.y * vCrownBY + cn.z * vCrownBD, 0.0)).xyz); }');
  f = swap(f, ANCHORS.fAlpha, 'if (vegTw || crownOn) { if (diffuseColor.a < 0.04) discard; } else {');
  shader.vertexShader = v;
  shader.fragmentShader = f;
}
