import * as THREE from 'three';
import { ORTHO } from '../camera';
import { GLSL_DEPTH_BIAS } from '../depthBias';
import type { FxUniforms } from './fxUniforms';

/**
 * Where an impact leaves a mark on the ground. The decal layer below implements it today; the
 * Phase 2 persistent scar map is meant to take the same calls over (terrain-space textures that
 * never run out), so recipes and the event router stay as they are.
 */
export interface ScarSink {
  /**
   * Mark the ground at (x, z): `radius` (m), `soot` 0..1 (burnt darkness), `earth` 0..1 (thrown
   * dirt), `seed` picks the shape and rotation.
   */
  stamp(x: number, z: number, radius: number, soot: number, earth: number, seed: number): void;
}

/** Scorch colour (multiplied into the ground) and thrown-earth tint. */
export const DECAL_LOOK = {
  soot: new THREE.Color(0.11, 0.095, 0.085),
  earth: new THREE.Color(0.42, 0.37, 0.31),
  /** Seconds the mark takes to appear (as the fireball clears). */
  fadeIn: 0.35,
  /** Height above the ground (m), plus a depth pull toward the camera (m) so the flat quad is not
   * cut by the 4 m terrain cells' undulation (it would z-fight into a dotted pattern). */
  lift: 0.12,
  depthPullM: 1.2,
  /** Cast shadows of plumes and smoke columns: cool shade multiplied into the ground. */
  shade: new THREE.Color(0.42, 0.45, 0.52),
  /** A shadow blob grows from this fraction of its radius to 1 over its life. */
  shadeGrowFrom: 0.6,
} as const;

/**
 * 'scar': persistent scorch marks (atlas). 'shadow': soft cast-shadow blobs of plumes and smoke
 * columns (procedural), which grow and fade over `stamp`'s `earth` argument read as a life in s.
 */
export type DecalMode = 'scar' | 'shadow';

const FLOATS = 12;

const VERT = /* glsl */ `
attribute vec4 dA; // centre, birth time
attribute vec4 dB; // ground normal, radius
attribute vec4 dC; // rotation, variant, soot, earth
uniform float uTime;
uniform float uLift;
${GLSL_DEPTH_BIAS}
varying vec2 vUv;
varying vec4 vC;
varying float vK;
void main() {
  vec3 n = normalize(dB.xyz);
  // Tangent frame that keeps the template quad's winding (x → east, z → south on flat ground).
  vec3 t = normalize(cross(n, vec3(0.0, 0.0, 1.0)));
  vec3 b = cross(t, n);
  float c = cos(dC.x);
  float s = sin(dC.x);
  vec2 q = vec2(c * position.x - s * position.z, s * position.x + c * position.z);
  vec3 p = dA.xyz + (t * q.x + b * q.y) * dB.w + n * uLift;
  gl_Position = biasedClip(viewMatrix * vec4(p, 1.0), DEPTH_PULL);
  vUv = vec2(position.x, position.z) * 0.5 + 0.5;
  vC = dC;
  vK = clamp((uTime - dA.w) / ${DECAL_LOOK.fadeIn.toFixed(3)}, 0.0, 1.0);
#ifdef SHADOW
  // Shadow blobs: dC.w is the life (s); they grow while the plume spreads, then fade.
  float age = uTime - dA.w;
  float x = clamp(age / max(0.1, dC.w), 0.0, 1.0);
  vK *= 1.0 - smoothstep(0.45, 1.0, x);
  p = dA.xyz + (t * q.x + b * q.y) * dB.w * mix(${DECAL_LOOK.shadeGrowFrom.toFixed(2)}, 1.0, sqrt(x)) + n * uLift;
  gl_Position = biasedClip(viewMatrix * vec4(p, 1.0), DEPTH_PULL);
#endif
}`;

const FRAG = /* glsl */ `
uniform sampler2D tDecal;
uniform vec3 uSoot;
uniform vec3 uEarth;
varying vec2 vUv;
varying vec4 vC;
varying float vK;
void main() {
#ifdef SHADOW
  float r = length(vUv * 2.0 - 1.0);
  float a = (1.0 - smoothstep(0.25, 1.0, r)) * vC.z * vK;
  gl_FragColor = vec4(mix(vec3(1.0), uSoot, a), 1.0);
  return;
#endif
  float v = vC.y;
  vec2 cell = vec2(mod(v, 2.0), 1.0 - floor(v / 2.0));
  vec4 d = texture2D(tDecal, (cell + vUv) * 0.5);
  float soot = min(1.0, d.r * d.a * vC.z * 1.35) * vK;
  float earth = d.g * d.a * vC.w * vK;
  vec3 m = mix(vec3(1.0), uSoot, soot) * mix(vec3(1.0), uEarth, earth);
  gl_FragColor = vec4(m, 1.0);
}`;

/** Pooled ground decals (ring buffer; the oldest mark is replaced). Multiplied into the ground. */
export class DecalLayer implements ScarSink {
  readonly mesh: THREE.Mesh;
  private readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly geo: THREE.InstancedBufferGeometry;
  private head = 0;
  private count = 0;
  private dirtyLo = Infinity;
  private dirtyHi = -1;

  constructor(readonly cap: number, private readonly u: FxUniforms, texture: THREE.IUniform<THREE.Texture>, private readonly heightAt: (x: number, z: number) => number, mode: DecalMode = 'scar') {
    this.data = new Float32Array(Math.max(1, cap) * FLOATS);
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, FLOATS, 1).setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    const plane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
    g.index = plane.index;
    g.setAttribute('position', plane.attributes.position);
    g.setAttribute('dA', new THREE.InterleavedBufferAttribute(this.buffer, 4, 0));
    g.setAttribute('dB', new THREE.InterleavedBufferAttribute(this.buffer, 4, 4));
    g.setAttribute('dC', new THREE.InterleavedBufferAttribute(this.buffer, 4, 8));
    g.instanceCount = 0;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.geo = g;
    const mat = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: { ...(mode === 'shadow' ? { SHADOW: '' } : {}), DEPTH_PULL: (DECAL_LOOK.depthPullM / ((ORTHO.far - ORTHO.near) / 2)).toExponential(4) },
      uniforms: {
        uTime: u.uTime, uLift: { value: DECAL_LOOK.lift + (mode === 'shadow' ? 0.02 : 0) }, tDecal: texture,
        uSoot: { value: mode === 'shadow' ? DECAL_LOOK.shade : DECAL_LOOK.soot }, uEarth: { value: DECAL_LOOK.earth },
      },
      transparent: true,
      depthWrite: false,
      toneMapped: false,
      blending: THREE.CustomBlending,
      blendEquation: THREE.AddEquation,
      blendSrc: THREE.ZeroFactor,
      blendDst: THREE.SrcColorFactor,
      polygonOffset: true,
      polygonOffsetFactor: -4,
      polygonOffsetUnits: -4,
    });
    this.mesh = new THREE.Mesh(g, mat);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 1;
    this.mesh.visible = false;
  }

  stamp(x: number, z: number, radius: number, soot: number, earth: number, seed: number): void {
    if (this.cap <= 0 || !(radius > 0)) return;
    const slot = this.head;
    this.head = (this.head + 1) % this.cap;
    this.count = Math.min(this.cap, this.count + 1);
    const e = Math.max(1, radius * 0.5);
    const h = this.heightAt;
    let nx = h(x - e, z) - h(x + e, z);
    let ny = 2 * e;
    let nz = h(x, z - e) - h(x, z + e);
    const l = Math.hypot(nx, ny, nz);
    nx /= l; ny /= l; nz /= l;
    const o = slot * FLOATS;
    const d = this.data;
    d[o] = x; d[o + 1] = h(x, z); d[o + 2] = z; d[o + 3] = this.u.uTime.value;
    d[o + 4] = nx; d[o + 5] = ny; d[o + 6] = nz; d[o + 7] = radius;
    d[o + 8] = ((seed % 6283) / 1000); d[o + 9] = (seed >>> 8) % 4; d[o + 10] = soot; d[o + 11] = earth;
    if (slot < this.dirtyLo) this.dirtyLo = slot;
    if (slot > this.dirtyHi) this.dirtyHi = slot;
  }

  update(): void {
    this.geo.instanceCount = this.count;
    this.mesh.visible = this.count > 0;
    if (this.dirtyHi < 0) return;
    // Ranges accumulate until three.js uploads (and clears) them: a frame in which the mesh is
    // hidden does not upload, and clearing here would lose that frame's writes (stale particles).
    this.buffer.addUpdateRange(this.dirtyLo * FLOATS, (this.dirtyHi - this.dirtyLo + 1) * FLOATS);
    this.buffer.needsUpdate = true;
    this.dirtyLo = Infinity;
    this.dirtyHi = -1;
  }

  clear(): void {
    this.head = 0;
    this.count = 0;
  }

  dispose(): void {
    this.geo.dispose();
    (this.mesh.material as THREE.Material).dispose();
  }
}
