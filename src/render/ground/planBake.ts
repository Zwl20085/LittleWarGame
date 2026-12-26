import * as THREE from 'three';
import { GLSL_NOISE } from '../glslNoise';
import { GLSL_FIELD_CELL, LAYER } from './groundShaderLib';
import { BASE_ID, GLSL_PLAN, planSize, type PlanSize } from './planLayout';

/**
 * Bakes the static ground plan (planLayout.ts) once at load: the terrain tiles are drawn top-down
 * into an RGBA8 target with a shader that evaluates, without per-pixel noise, what the ground
 * shader used to work out every frame: the two strongest static layers and their balance (ground
 * types against base ground), the field cell (colour, rows, block angle) and the signed distance
 * to the hedge edge. Distances and balances are linear ramps, so bilinear reads keep the edges
 * sub-texel; the ground shader adds its noise offset and sharpens them per pixel.
 */

const VERT = /* glsl */ `
attribute float aFarm;
attribute vec4 aGroundA;
attribute vec4 aGroundB;
uniform vec2 uInvSize;
varying vec2 vXZ;
varying float vFarm;
varying vec4 vGA;
varying vec4 vGB;
void main() {
  vXZ = position.xz;
  vFarm = aFarm;
  vGA = aGroundA;
  vGB = aGroundB;
  gl_Position = vec4(position.xz * uInvSize * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
varying vec2 vXZ;
varying float vFarm;
varying vec4 vGA;
varying vec4 vGB;
${GLSL_NOISE}
float th(vec2 p) { return hash12(p); }
${GLSL_PLAN}
${GLSL_FIELD_CELL}
void keep(float w, int i, inout float w1, inout int i1, inout float w2, inout int i2) {
  if (w > w1) { w2 = w1; i2 = i1; w1 = w; i1 = i; }
  else if (w > w2) { w2 = w; i2 = i; }
}
void main() {
  vec2 wp = vXZ;
  // Static layer strengths (the ground shader's former per-pixel masks, before noise).
  float bank = vGB.y * 0.75;
  float shingle = step(0.6, vnoise(wp * 0.7 + 7.7));
  float rock = clamp(vGB.x * 1.1, 0.0, 1.0);
  float mud = max(max(vGB.z, vGA.z), bank * (1.0 - shingle));
  // A farm lane is worn ground and mud at once (groundBlend.ts): it is drawn as an earth track, so it gives up the yard's gravel. With both
  // above the base strength the pair held no grass, and the lane was slabs of gravel cut off at the plan's texels.
  float gravel = max(max(vGA.w, vGA.y * 0.7 * (1.0 - clamp(vGA.z / 0.6, 0.0, 1.0))), bank * shingle);
  float forest = vGA.x;
  float w1 = 0.5, w2 = -1.0;
  int i1 = ${BASE_ID}, i2 = ${BASE_ID};
  keep(rock, ${LAYER.rock}, w1, i1, w2, i2);
  keep(mud, ${LAYER.mud}, w1, i1, w2, i2);
  keep(gravel, ${LAYER.gravel}, w1, i1, w2, i2);
  keep(forest, ${LAYER.forest}, w1, i1, w2, i2);
  w2 = max(w2, 0.0);
  int lo = min(i1, i2), hi = max(i1, i2);
  float wLo = i1 == lo ? w1 : w2;
  float wHi = i1 == lo ? w2 : w1;
  if (lo == hi) { wLo = 1.0; wHi = 0.0; }
  // Fields: colour, rows, angle and the hedge distance (far away = clamped).
  float info = 0.0;
  float dH = 99.0;
  // 5.1: no fields or hedges on countryside yards and lanes (worn ground rides in the town share).
  if (vFarm > 0.02 && vGA.y < 0.24) {
    FieldCell f = fieldCell(wp);
    float bushN = vnoise(wp * 0.42 + 5.0);
    float hw = 0.6 + 0.9 * bushN;
    float bw = 1.3 + 1.2 * bushN;
    dH = min(f.edge - hw, f.blockEdge - bw);
    info = float(f.ci + (f.across ? 8 : 0) + int(f.q) * 16);
  }
  gl_FragColor = vec4(float(lo + hi * 16) / 255.0, info / 255.0, clamp(0.5 + dH / PLAN_DIST, 0.0, 1.0), clamp(0.5 + 0.5 * (wLo - wHi), 0.0, 1.0));
}`;

export interface GroundPlan {
  readonly texture: THREE.Texture;
  readonly size: PlanSize;
  /** 1 / plan width (m), 1 / plan depth (m), texel (m), 0. */
  readonly xf: THREE.Vector4;
  /** Read the plan back to the CPU once (ground cover placement). */
  readBytes(renderer: THREE.WebGLRenderer): Uint8Array;
  dispose(): void;
}

/** Bake the plan from the terrain tile meshes (their geometries carry the ground attributes). */
export function bakeGroundPlan(renderer: THREE.WebGLRenderer, tiles: THREE.Object3D, mapW: number, mapD: number): GroundPlan {
  const size = planSize(mapW, mapD);
  const spanW = size.w * size.texel;
  const spanD = size.h * size.texel;
  const rt = new THREE.WebGLRenderTarget(size.w, size.h, {
    type: THREE.UnsignedByteType, format: THREE.RGBAFormat, depthBuffer: false, stencilBuffer: false,
    generateMipmaps: false, minFilter: THREE.LinearFilter, magFilter: THREE.LinearFilter,
    wrapS: THREE.ClampToEdgeWrapping, wrapT: THREE.ClampToEdgeWrapping,
  });
  rt.texture.colorSpace = THREE.NoColorSpace;
  const material = new THREE.ShaderMaterial({
    vertexShader: VERT, fragmentShader: FRAG, uniforms: { uInvSize: { value: new THREE.Vector2(1 / spanW, 1 / spanD) } },
    side: THREE.DoubleSide, depthTest: false, depthWrite: false, blending: THREE.NoBlending, toneMapped: false,
  });
  const scene = new THREE.Scene();
  tiles.traverse((o) => {
    const m = o as THREE.Mesh;
    if (m.isMesh && m.geometry.getAttribute('aGroundA')) {
      const copy = new THREE.Mesh(m.geometry, material);
      copy.frustumCulled = false;
      scene.add(copy);
    }
  });
  const prev = renderer.getRenderTarget();
  const autoClear = renderer.autoClear;
  renderer.autoClear = true;
  rt.viewport.set(0, 0, size.w, size.h);
  renderer.setRenderTarget(rt);
  renderer.render(scene, new THREE.Camera());
  renderer.setRenderTarget(prev);
  renderer.autoClear = autoClear;
  material.dispose();
  return {
    texture: rt.texture,
    size,
    xf: new THREE.Vector4(1 / spanW, 1 / spanD, size.texel, 0),
    readBytes: (r) => {
      const out = new Uint8Array(size.w * size.h * 4);
      r.readRenderTargetPixels(rt, 0, 0, size.w, size.h, out);
      return out;
    },
    dispose: () => rt.dispose(),
  };
}
