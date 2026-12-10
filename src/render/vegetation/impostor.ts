import * as THREE from 'three';
import type { VegMaps } from './assetLoader';
import { padAtlas } from './atlasPad';
import { IMPOSTOR } from './impostorConst';
import { twigTexture } from './twigTexture';
import { VEG_COLOR_GLSL, VEG_VERTEX_GLSL } from './vegMaterial';

/**
 * Overview level of the trees (5.0 vegetation, stage 1): impostors rendered at load from each
 * species' level-0 mesh (no file shipped), 8 azimuths at the game camera's typical 50 degree
 * elevation, alive and burnt, into two atlases: albedo (sRGB, alpha) and the bake camera's view
 * normal (so the billboard is lit by the scene's sun and sky like the meshes). One frame is
 * `FRAME_PX` square; species k uses rows 2k (alive) and 2k + 1 (burnt).
 */

export { IMPOSTOR } from './impostorConst';

export interface ImpostorSpecies {
  readonly geometry: THREE.BufferGeometry;
}

/** Per species: frame square side (m at scale 1), its centre height, and the depth push (m). */
export interface ImpostorFrame {
  readonly size: number;
  readonly centreY: number;
  readonly push: number;
}

export interface ImpostorAtlas {
  readonly albedo: THREE.Texture;
  readonly normal: THREE.Texture;
  readonly rows: number;
  readonly frames: readonly ImpostorFrame[];
  dispose(): void;
}

const BAKE_VERTEX = /* glsl */ `
#define VEG_NO_DRIFT
${VEG_VERTEX_GLSL}
uniform float uState;
varying vec2 vUv;
varying vec3 vN;
varying vec4 vVeg;
varying vec3 vObj;
varying vec3 vObjN;
void main() {
  vUv = uv;
  vVeg = aVeg;
  vN = normalize(normalMatrix * normal);
  vObjN = normal;
  vec3 p = vegRest(position, aVeg.z, uState);
  vObj = p;
  gl_Position = projectionMatrix * modelViewMatrix * vec4(p, 1.0);
}
`;

const BAKE_FRAGMENT = /* glsl */ `
uniform sampler2D uMap;
uniform sampler2D uNormal;
uniform float uSeason;
uniform float uState;
uniform float uMode;
varying vec2 vUv;
varying vec3 vN;
varying vec4 vVeg;
varying vec3 vObj;
varying vec3 vObjN;
${VEG_COLOR_GLSL}
void main() {
  // The same colour path as the meshes (vegMaterial.ts), so the level switch keeps its tone.
  bool twig = vegWinter() && abs(vVeg.z - 2.25) < 0.1;
  vec4 t = twig ? vegTwig(vObj, vObjN) : texture(uMap, vUv);
  // Frames are minified ~8x: keep twig cover at that scale (a bare crown keeps its haze alpha).
  if (t.a < (twig ? 0.06 : 0.25)) discard;
  if (twig && !gl_FrontFacing) discard;
  vec3 n = normalize(vN);
  if (uMode > 0.5) {
    gl_FragColor = vec4(n * 0.5 + 0.5, 1.0);
    return;
  }
  float up = normalize(vObjN).y;
  float variation = texture(uNormal, vUv).b;
  vec3 c;
  if (twig) c = vegBark(t.rgb, uState);
  else if (vVeg.z > 1.5) {
    vec2 ts = vUv * vec2(textureSize(uMap, 0));
    float mip = max(0.0, 0.5 * log2(max(dot(dFdx(ts), dFdx(ts)), dot(dFdy(ts), dFdy(ts)))));
    t.rgb = mix(t.rgb, textureLod(uMap, vUv, mip + 1.5).rgb, clamp((mip - 0.5) / 2.0, 0.5, 0.8));
    c = vegFoliage(t.rgb, vVeg.z, variation, vec2(0.0), uSeason) * vegTopShade(up);
  } else c = vegBark(t.rgb, uState);
  if (vegWinter()) c = mix(c, VEG_SNOW * (0.78 + 0.22 * vVeg.w), vegSnow(up, vVeg.z, twig, vegHashF(floor(vObj.xz * 3.0) + floor(vObj.y * 3.0)), 0.5, 0.0));
  gl_FragColor = vec4(c * (0.35 + 0.65 * vVeg.w), twig ? t.a : 1.0);
}
`;

/** Frame square of a species: the projected extent over all azimuths, around its middle. */
function frameOf(geo: THREE.BufferGeometry): ImpostorFrame {
  const p = geo.getAttribute('position');
  let lo = Infinity, hi = -Infinity, rxz = 0;
  for (let i = 0; i < p.count; i++) {
    lo = Math.min(lo, p.getY(i));
    hi = Math.max(hi, p.getY(i));
    rxz = Math.max(rxz, Math.hypot(p.getX(i), p.getZ(i)));
  }
  const centreY = (lo + hi) / 2;
  const e = IMPOSTOR.elevation;
  // Half extent of a cylinder (radius rxz, half height h) seen from elevation e: across rxz;
  // vertically h cos e + rxz sin e.
  const h = (hi - lo) / 2;
  const half = Math.max(rxz, h * Math.cos(e) + rxz * Math.sin(e)) * 1.03;
  return { size: half * 2, centreY, push: rxz };
}

function bakeMaterial(maps: VegMaps, season: number): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: BAKE_VERTEX,
    fragmentShader: BAKE_FRAGMENT,
    uniforms: {
      uMap: { value: maps.albedo }, uNormal: { value: maps.normal }, uSeason: { value: season }, uState: { value: 0 }, uMode: { value: 0 },
      uTime: { value: 0 }, uWind: { value: new THREE.Vector4() }, uTwig: { value: twigTexture() }, uVegKeep: { value: 0 },
    },
    side: THREE.DoubleSide,
  });
}

/** Render the impostor atlases (call once, after the assets load). */
export function bakeImpostors(renderer: THREE.WebGLRenderer, species: readonly ImpostorSpecies[], maps: VegMaps, season: number): ImpostorAtlas {
  const { frames: F, framePx: px, elevation: e } = IMPOSTOR;
  const rows = Math.max(1, species.length * 2);
  const w = F * px, h = rows * px;
  const mk = (srgb: boolean): THREE.WebGLRenderTarget => {
    const rt = new THREE.WebGLRenderTarget(w, h, { depthBuffer: true, generateMipmaps: true, minFilter: THREE.LinearMipmapLinearFilter, magFilter: THREE.LinearFilter });
    rt.texture.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace;
    return rt;
  };
  const albedo = mk(true), normal = mk(false);
  const mat = bakeMaterial(maps, season);
  const scene = new THREE.Scene();
  const cam = new THREE.OrthographicCamera(-1, 1, 1, -1, 0.1, 200);
  const prev = { target: renderer.getRenderTarget(), clear: renderer.getClearColor(new THREE.Color()), alpha: renderer.getClearAlpha(), auto: renderer.autoClear, xr: renderer.xr.enabled };
  const vp = new THREE.Vector4();
  renderer.getViewport(vp);
  const scissor = new THREE.Vector4();
  renderer.getScissor(scissor);
  const scissorTest = renderer.getScissorTest();
  renderer.autoClear = false;
  const framesOut: ImpostorFrame[] = [];
  for (const [rt, mode] of [[albedo, 0], [normal, 1]] as const) {
    renderer.setRenderTarget(rt);
    // Normal atlas: a linear (0.5, 0.5, 1) clear (a hex colour would be read as sRGB and bend the edge normals).
    renderer.setClearColor(mode === 0 ? new THREE.Color(0x4a5236) : new THREE.Color(0.5, 0.5, 1), 0);
    renderer.clear(true, true, true);
  }
  species.forEach((sp, k) => {
    const fr = frameOf(sp.geometry);
    framesOut.push(fr);
    const mesh = new THREE.Mesh(sp.geometry, mat);
    mesh.frustumCulled = false;
    scene.add(mesh);
    const half = fr.size / 2;
    cam.left = -half; cam.right = half; cam.top = half; cam.bottom = -half;
    cam.updateProjectionMatrix();
    for (let f = 0; f < F; f++) {
      const a = (f / F) * Math.PI * 2;
      // Object-space direction toward the camera: (cos a, sin a) on (x, z) (impostorMaterial matches).
      cam.position.set(Math.cos(a) * Math.cos(e) * 100, fr.centreY + Math.sin(e) * 100, Math.sin(a) * Math.cos(e) * 100);
      cam.lookAt(0, fr.centreY, 0);
      cam.updateMatrixWorld();
      for (const state of [0, 1]) {
        mat.uniforms.uState.value = state;
        const row = k * 2 + state;
        for (const [rt, mode] of [[albedo, 0], [normal, 1]] as const) {
          mat.uniforms.uMode.value = mode;
          rt.viewport.set(f * px, row * px, px, px);
          rt.scissor.set(f * px, row * px, px, px);
          rt.scissorTest = true;
          renderer.setRenderTarget(rt);
          renderer.render(scene, cam);
        }
      }
    }
    scene.remove(mesh);
  });
  for (const rt of [albedo, normal]) {
    rt.scissorTest = false;
    rt.viewport.set(0, 0, w, h);
  }
  // Edge padding (atlasPad.ts): the crown colour and normals reach past the cut edge, so filtering
  // at the silhouette never mixes in the clear colour (the stage-10 dark rim on level-1 crowns).
  padAtlas(renderer, albedo, px);
  padAtlas(renderer, normal, px);
  renderer.setRenderTarget(prev.target);
  renderer.setClearColor(prev.clear, prev.alpha);
  renderer.autoClear = prev.auto;
  renderer.setViewport(vp);
  renderer.setScissor(scissor);
  renderer.setScissorTest(scissorTest);
  // three regenerates a target's mipmaps after every render into it (generateMipmaps), so the
  // finished atlases are mipmapped.
  mat.dispose();
  return {
    albedo: albedo.texture, normal: normal.texture, rows, frames: framesOut,
    dispose: () => { albedo.dispose(); normal.dispose(); },
  };
}
