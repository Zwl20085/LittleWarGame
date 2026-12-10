import * as THREE from 'three';
import { IMPOSTOR, type ImpostorAtlas } from './impostor';
import { INTERIOR_SCALE, VEG_LOD } from './lod';
import { REVEAL_GLSL } from './reveal';
import { VEG_FADE_GLSL, type VegUniforms } from './vegMaterial';

/**
 * The overview level of every tree (5.0 vegetation, stage 1): one camera-facing quad per tree in a
 * single draw call (and one in the shadow pass, where it faces the sun). A quad shows the impostor
 * frame for the camera's azimuth relative to the tree; it is hidden where the tree's map cell draws
 * meshes (the cell level texture, written by vegField.ts) and for blown-down trees; burnt trees use
 * the burnt row. The quad is centred on the crown and pushed toward the eye by the crown radius so
 * slopes facing the camera do not cut its lower half.
 *
 * Instance attributes: iPos = (x, y, z, rotation), iBb = (scale, species + 32 if interior, state,
 * tint). The quad cross-fades with the low mesh by the same dithered weight (vegMaterial.ts).
 */

const MAX_SPECIES = 16;

export interface CellLevels {
  readonly texture: THREE.DataTexture;
  /** (cell size m, cells x, cells z, 0). */
  readonly grid: THREE.Vector4;
}

const BB_VERTEX_DECL = /* glsl */ `
attribute vec4 iPos;
attribute vec4 iBb;
uniform vec4 uImpSpecies[${MAX_SPECIES}];
uniform vec2 uImpGrid;
uniform sampler2D uCellLevel;
uniform vec4 uCellGrid;
uniform float uWindTime;
uniform vec3 uVegThr;
varying vec2 vImpUv;
varying vec2 vImpTint;
varying float vFade;
uniform vec4 uMainCam;
`;

const BB_BEGIN_VERTEX = /* glsl */ `
float bbInterior = step(31.5, iBb.y);
float bbSpecies = iBb.y - 32.0 * bbInterior;
vec4 bbSp = uImpSpecies[int(bbSpecies + 0.5)];
float bbS = iBb.x;
vec2 bbCellUv = (floor(iPos.xz / uCellGrid.x) + 0.5) / uCellGrid.yz;
float bbLevel = texture2D(uCellLevel, bbCellUv).r * 255.0;
vec3 bbCentre = iPos.xyz + vec3(0.0, bbSp.y * bbS, 0.0);
// Gentle sway of the whole crown (the meshes bend the same way).
bbCentre.xz += uWind.xy * uWind.z * 0.12 * bbS * sin(uWindTime * 1.3 + iPos.x * 0.07 + iPos.z * 0.05);
vec3 bbRight = vec3(viewMatrix[0][0], viewMatrix[1][0], viewMatrix[2][0]);
vec3 bbUp = vec3(viewMatrix[0][1], viewMatrix[1][1], viewMatrix[2][1]);
vec3 bbToEye = normalize(cameraPosition - bbCentre);
#ifdef VEG_BB_SHADOW
// Shadow pass: the quad sits behind the crown as seen from the sun (the ground shadow is the same,
// the light is parallel), so a crown is not shaded by its own quad; slightly shrunk with a stricter
// cut-out (gaps let sun patches through to the floor).
vec3 transformed = bbCentre + (bbRight * position.x + bbUp * position.y) * bbSp.x * bbS * 0.92 - bbToEye * bbSp.z * bbS;
vFade = 1.0;
#else
vec3 transformed = bbCentre + (bbRight * position.x + bbUp * position.y) * bbSp.x * bbS + bbToEye * bbSp.z * bbS;
vFade = vegFade(2.0, uVegThr, mix(1.0, ${INTERIOR_SCALE.toFixed(2)}, bbInterior), iPos.xyz, vegSeed(iPos.xz));
if (vFade < 0.002) transformed = vec3(0.0);
#endif
// Colour pass: hidden where the cell draws meshes. Shadow pass (VEG_BB_SHADOW): standing trees cast
// through their quad (the meshes cast nothing), but only nearer than uMainCam.w to the main camera
// (the near part of the shadow box; farther shadows are small on screen and cost the most fill).
// Trees in a clearing over a unit neither draw nor cast (the unit stands in sunlight).
#ifdef VEG_BB_SHADOW
if (iBb.z > 1.5 || distance(uMainCam.xyz, iPos.xyz) > uMainCam.w) transformed = vec3(0.0);
#else
if (bbLevel < 1.5 || iBb.z > 1.5) transformed = vec3(0.0);
#endif
// Frame: the eye's azimuth in the tree's own frame (rotation iPos.w about +y).
vec2 bbWd = cameraPosition.xz - iPos.xz;
float bbC = cos(iPos.w), bbSn = sin(iPos.w);
vec2 bbOd = vec2(bbWd.x * bbC - bbWd.y * bbSn, bbWd.x * bbSn + bbWd.y * bbC);
float bbAz = atan(bbOd.y, bbOd.x);
float bbF = mod(floor(bbAz / 6.2831853 * uImpGrid.x + 0.5), uImpGrid.x);
float bbRow = bbSpecies * 2.0 + step(0.5, iBb.z);
vImpUv = (vec2(bbF, bbRow) + uv) / uImpGrid;
if (vegRevealed(iPos.xz)) transformed = vec3(0.0);
vImpTint = vec2(iBb.w, fract(sin(dot(iPos.xz, vec2(12.9898, 78.233))) * 43758.5453) * 2.0 - 1.0);
`;

/** Atlas tap with the alpha raised by the mip level, so crowns keep their cover far away. */
const IMP_SAMPLE = /* glsl */ `
vec4 impSample(sampler2D t, vec2 uv) {
  vec4 c = texture2D(t, uv);
  vec2 ts = uv * vec2(textureSize(t, 0));
  float mip = max(0.0, 0.5 * log2(max(dot(dFdx(ts), dFdx(ts)), dot(dFdy(ts), dFdy(ts)))));
  c.a = min(1.0, c.a * (1.0 + 0.4 * mip));
  return c;
}
`;

/**
 * A field's cell levels as uniform objects a material keeps for life: a rebuilt field re-points them
 * (bindCells) instead of making new materials (stage 10: a new material pair per town-field rebuild
 * released and relinked three's programs, a slow frame each time).
 */
export interface CellBinding {
  readonly uCellLevel: { value: THREE.Texture };
  readonly uCellGrid: { value: THREE.Vector4 };
}

export function cellBinding(cells: CellLevels): CellBinding {
  return { uCellLevel: { value: cells.texture }, uCellGrid: { value: cells.grid } };
}

export function bindCells(b: CellBinding, cells: CellLevels): void {
  b.uCellLevel.value = cells.texture;
  b.uCellGrid.value = cells.grid;
}

/** Colour and shadow materials of one field role's impostors, kept across that field's rebuilds. */
export interface BillboardSet {
  readonly color: THREE.MeshStandardMaterial;
  readonly depth: THREE.MeshDepthMaterial;
  readonly cells: CellBinding;
}

export function billboardSet(atlas: ImpostorAtlas, u: VegUniforms, cells: CellLevels): BillboardSet {
  const b = cellBinding(cells);
  return { color: billboardMaterial(atlas, u, b), depth: billboardDepthMaterial(atlas, u, b), cells: b };
}

const asBinding = (c: CellLevels | CellBinding): CellBinding => ('uCellLevel' in c ? c : cellBinding(c));

function speciesUniform(atlas: ImpostorAtlas): THREE.Vector4[] {
  const out: THREE.Vector4[] = [];
  for (let k = 0; k < MAX_SPECIES; k++) {
    const f = atlas.frames[k];
    out.push(f ? new THREE.Vector4(f.size, f.centreY, f.push, 0) : new THREE.Vector4());
  }
  return out;
}

function inject(shader: THREE.WebGLProgramParametersWithUniforms, atlas: ImpostorAtlas, u: VegUniforms, cells: CellBinding, shadow = false): void {
  Object.assign(shader.uniforms, cells, {
    uImpSpecies: { value: speciesUniform(atlas) },
    uImpGrid: { value: new THREE.Vector2(IMPOSTOR.frames, atlas.rows) },
    uWind: u.uWind,
    uWindTime: u.uTime,
    uLodK: u.uLodK,
    uLodOrtho: u.uLodOrtho,
    uVegForce: u.uVegForce,
    uReveal: u.uReveal,
    uRevealXf: u.uRevealXf,
    uMainCam: u.uMainCam,
    uVegThr: { value: new THREE.Vector3(VEG_LOD.tree[0], VEG_LOD.tree[1], VEG_LOD.tree.length) },
  });
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `${shadow ? '#define VEG_BB_SHADOW\n' : ''}#include <common>\n${BB_VERTEX_DECL}\nuniform vec4 uWind;\n${VEG_FADE_GLSL}\n${REVEAL_GLSL}`)
    .replace('#include <begin_vertex>', BB_BEGIN_VERTEX)
    .replace('#include <beginnormal_vertex>', 'vec3 objectNormal = vec3(0.0, 0.0, 1.0);');
}

/** Colour material: albedo and view normal from the impostor atlases. */
export function billboardMaterial(atlas: ImpostorAtlas, u: VegUniforms, cellsIn: CellLevels | CellBinding): THREE.MeshStandardMaterial {
  const cells = asBinding(cellsIn);
  const m = new THREE.MeshStandardMaterial({ roughness: 0.85, metalness: 0, alphaTest: 0.5, alphaToCoverage: true });
  // Winter: bare crowns are baked as a twig haze (alpha < 1): drawn see-through by alpha-to-coverage.
  const soft = u.uSeason.value > 1.5 && u.uSeason.value < 2.5;
  // three r169's shadow map draws the depth material with shadowSide[material.side]: FrontSide
  // becomes BackSide, which culls a quad facing the sun. Both sides cast.
  m.shadowSide = THREE.DoubleSide;
  m.onBeforeCompile = (shader) => {
    inject(shader, atlas, u, cells);
    shader.uniforms.uImpAlbedo = { value: atlas.albedo };
    shader.uniforms.uImpNormal = { value: atlas.normal };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D uImpAlbedo;\nuniform sampler2D uImpNormal;\nvarying vec2 vImpUv;\nvarying vec2 vImpTint;\nvarying float vFade;\n${IMP_SAMPLE}\n${VEG_FADE_GLSL}`)
      .replace('#include <map_fragment>', `
if (vFade < 0.999 && vFade < vegDither(gl_FragCoord.xy)) discard;
vec4 impT = impSample(uImpAlbedo, vImpUv);
// Value and hue per tree, as the meshes (vegMaterial.ts vegFoliage; the atlas is baked neutral).
vec3 impC = impT.rgb * (1.0 + 0.22 * vImpTint.x);
impC *= mix(vec3(1.0), vImpTint.y > 0.0 ? vec3(1.12, 1.05, 0.72) : vec3(0.86, 0.98, 1.06), abs(vImpTint.y) * 0.5);
diffuseColor *= vec4(impC, impT.a);`)
      .replace('#include <normal_fragment_begin>', `
float faceDirection = 1.0;
vec3 normal = normalize(texture2D(uImpNormal, vImpUv).xyz * 2.0 - 1.0);
vec3 nonPerturbedNormal = normal;`)
      .replace('#include <normal_fragment_maps>', '')
      .replace('#include <emissivemap_fragment>', `#include <emissivemap_fragment>
totalEmissiveRadiance += diffuseColor.rgb * (0.22 + 0.2 * clamp(normal.y * 0.5 + 0.5, 0.0, 1.0));`);
    if (soft) shader.fragmentShader = shader.fragmentShader.replace('#include <alphatest_fragment>', 'if (diffuseColor.a < 0.04) discard;');
  };
  m.customProgramCacheKey = () => (soft ? 'veg-billboard-soft-3' : 'veg-billboard-3');
  return m;
}

/** Shadow depth: the quad facing the sun, behind its crown, with a stricter cut-out (sun gaps). */
export function billboardDepthMaterial(atlas: ImpostorAtlas, u: VegUniforms, cellsIn: CellLevels | CellBinding): THREE.MeshDepthMaterial {
  const cells = asBinding(cellsIn);
  const m = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
  m.onBeforeCompile = (shader) => {
    inject(shader, atlas, u, cells, true);
    shader.uniforms.uImpAlbedo = { value: atlas.albedo };
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\nuniform sampler2D uImpAlbedo;\nvarying vec2 vImpUv;\n${IMP_SAMPLE}`)
      .replace('#include <alphatest_fragment>', 'if (impSample(uImpAlbedo, vImpUv).a < 0.65) discard;');
  };
  m.customProgramCacheKey = () => 'veg-billboard-depth-3';
  return m;
}

/** Instanced quad geometry: iPos / iBb arrays are owned by the caller (vegField.ts). */
export function billboardGeometry(iPos: Float32Array, iBb: Float32Array): THREE.InstancedBufferGeometry {
  const g = new THREE.InstancedBufferGeometry();
  const quad = new THREE.PlaneGeometry(1, 1);
  g.index = quad.index;
  g.setAttribute('position', quad.getAttribute('position'));
  g.setAttribute('normal', quad.getAttribute('normal'));
  g.setAttribute('uv', quad.getAttribute('uv'));
  g.setAttribute('iPos', new THREE.InstancedBufferAttribute(iPos, 4));
  g.setAttribute('iBb', new THREE.InstancedBufferAttribute(iBb, 4));
  g.instanceCount = iPos.length / 4;
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e6);
  return g;
}

/** The per-cell level texture (one byte per cell; 2 = draw impostors). */
export function cellLevels(nx: number, nz: number, cell: number): CellLevels {
  const data = new Uint8Array(nx * nz).fill(2);
  const texture = new THREE.DataTexture(data, nx, nz, THREE.RedFormat, THREE.UnsignedByteType);
  texture.minFilter = THREE.NearestFilter;
  texture.magFilter = THREE.NearestFilter;
  texture.needsUpdate = true;
  return { texture, grid: new THREE.Vector4(cell, nx, nz, 0) };
}
