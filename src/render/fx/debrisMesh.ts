import * as THREE from 'three';
import { GpuPool } from './gpuPool';
import type { FxUniforms } from './fxUniforms';
import type { BandSpec } from './ringPool';
import { MOTION_GLSL, RECORD_GLSL } from './shaders/common';

/**
 * Mesh debris: one lumpy low-poly chunk, stretched per instance into clods (round), planks
 * (long and flat) and metal bits (thin), thrown on analytic ballistic arcs with spin, resting
 * where the CPU-solved landing time puts them on the heightfield, shrinking away at the end of
 * their life. Lit by the scene lights (MeshStandardMaterial with the motion injected); casts
 * sun shadows on the high tier only.
 */

const DEBRIS_FUNCS = /* glsl */ `
${RECORD_GLSL}
${MOTION_GLSL}
mat3 fxRotAxis(vec3 a, float ang) {
  float c = cos(ang);
  float s = sin(ang);
  float t = 1.0 - c;
  return mat3(
    t * a.x * a.x + c, t * a.x * a.y + s * a.z, t * a.x * a.z - s * a.y,
    t * a.x * a.y - s * a.z, t * a.y * a.y + c, t * a.y * a.z + s * a.x,
    t * a.x * a.z + s * a.y, t * a.y * a.z - s * a.x, t * a.z * a.z + c);
}
void fxDebris(out mat3 R, out vec3 sc, out vec3 wp) {
  float age = uTime - iA.w;
  float life = iB.w;
  float alive = step(0.0, age) * step(age, life);
  float tm = clamp(age, 0.0, iG.x);
  wp = fxPos(iA.xyz, iB.xyz, iC.x, iC.y, iC.z, tm);
  float seed = fract(iG.w) * 6.2831853;
  vec3 ax = normalize(vec3(sin(seed * 3.1), cos(seed * 1.7) + 0.3, sin(seed * 5.3)));
  R = fxRotAxis(ax, iD.z + iD.w * tm);
  sc = vec3(iD.x, max(0.02, iH.y), iD.y) * alive * (1.0 - smoothstep(0.82 * life, life, age));
}
`;

function inject(shader: THREE.WebGLProgramParametersWithUniforms, u: FxUniforms, withNormal: boolean): void {
  shader.uniforms.uTime = u.uTime;
  shader.uniforms.uWind = u.uWind;
  shader.vertexShader = shader.vertexShader
    .replace('#include <common>', `#include <common>\n${DEBRIS_FUNCS}\nvarying vec3 vDebrisCol;`)
    .replace('#include <begin_vertex>', `
      mat3 fxR; vec3 fxSc; vec3 fxWp;
      fxDebris(fxR, fxSc, fxWp);
      vec3 transformed = fxR * (position * fxSc) + fxWp;
      vDebrisCol = iE.rgb;`);
  if (withNormal) {
    shader.vertexShader = shader.vertexShader.replace('#include <beginnormal_vertex>', `
      mat3 fxRn; vec3 fxScn; vec3 fxWpn;
      fxDebris(fxRn, fxScn, fxWpn);
      vec3 objectNormal = normalize(fxRn * (normal / max(fxScn, vec3(1e-4))));`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vDebrisCol;')
      .replace('#include <color_fragment>', '#include <color_fragment>\ndiffuseColor.rgb *= vDebrisCol;');
  }
}

/** A lumpy chunk (jittered icosahedron, unit size). */
function chunkGeometry(): THREE.BufferGeometry {
  const g = new THREE.IcosahedronGeometry(0.5, 0);
  const p = g.attributes.position as THREE.BufferAttribute;
  // Deterministic jitter per vertex position (shared corners stay welded).
  for (let i = 0; i < p.count; i++) {
    const x = p.getX(i);
    const y = p.getY(i);
    const z = p.getZ(i);
    const k = 0.75 + 0.5 * (0.5 + 0.5 * Math.sin(x * 12.9898 + y * 78.233 + z * 37.719));
    p.setXYZ(i, x * k, y * k, z * k);
  }
  g.computeVertexNormals();
  return g;
}

export class DebrisMesh {
  readonly pool: GpuPool;
  readonly mesh: THREE.Mesh;

  constructor(bands: readonly BandSpec[], u: FxUniforms) {
    this.pool = new GpuPool(bands, chunkGeometry());
    const mat = new THREE.MeshStandardMaterial({ color: '#ffffff', roughness: 0.95, metalness: 0, flatShading: true });
    mat.onBeforeCompile = (s) => inject(s, u, true);
    mat.customProgramCacheKey = () => 'fx-debris';
    const depth = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking });
    depth.onBeforeCompile = (s) => inject(s, u, false);
    depth.customProgramCacheKey = () => 'fx-debris-depth';
    this.mesh = new THREE.Mesh(this.pool.geometry, mat);
    this.mesh.customDepthMaterial = depth;
    this.mesh.frustumCulled = false;
    this.mesh.castShadow = true;
    this.mesh.receiveShadow = true;
  }

  /** Mesh-debris shadows are a high-tier luxury. */
  set shadows(on: boolean) {
    this.mesh.castShadow = on;
  }

  update(now: number): void {
    this.pool.flush();
    this.mesh.visible = this.pool.active(now);
  }

  dispose(): void {
    this.pool.dispose();
    (this.mesh.material as THREE.Material).dispose();
    this.mesh.customDepthMaterial?.dispose();
  }
}
