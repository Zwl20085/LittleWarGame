import * as THREE from 'three';
import type { FxUniforms } from './fxUniforms';
import { RingPool } from './ringPool';
import { SCENE_DEPTH_GLSL } from './shaders/common';

/**
 * Smoke trails behind shells and rockets: a continuous, puffy grey ribbon. Each time a shell has
 * flown `spacing` metres (or `maxGap` seconds) one segment is spawned between its last two
 * points; segments then widen, drift with the wind and thin out on the GPU, so the CPU only
 * appends (no per-frame rebuild). Segments are billboarded in the vertex shader. Drawn in the
 * half-resolution smoke pass, soft against the scene.
 */

export interface TrailLook {
  /** Width at birth (m) and growth (m/s). */
  readonly width: number;
  readonly grow: number;
  /** Seconds a segment lives. */
  readonly life: number;
  readonly alpha: number;
  /** Metres between recorded points, and the longest time between them (s). */
  readonly spacing: number;
  readonly maxGap: number;
  /** Rise (m/s) and wind coupling of the trail smoke. */
  readonly rise: number;
  readonly wind: number;
  /** Seconds the smoke behind a burning motor glows. */
  readonly glow?: number;
  /** 0: powder smoke, 1: black (burning oil). In steps of a tenth. */
  readonly dark?: number;
}

const FLOATS = 16;

const VERT = /* glsl */ `
attribute vec4 rA; // point A, birth time A
attribute vec4 rB; // point B, birth time B
attribute vec4 rS; // width, growth (m/s), life, alpha
attribute vec4 rD; // distance along trail at A and B, seed (under 100) + 1000 * dark, rise
uniform float uTime;
uniform vec3 uWind;
uniform float uWindK;
varying float vAcross;
varying float vAlong;
varying float vAlpha;
varying float vDist;
varying float vWidth;
varying float vSeed;
varying float vGlow;
varying float vDark;
void main() {
  float atB = position.y + 0.5;
  vec4 P = mix(rA, rB, atB);
  float age = uTime - P.w;
  float life = rS.z;
  if (uTime - rB.w < 0.0 || uTime - rB.w >= life) { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
  vec3 drift = uWind * uWindK * age + vec3(0.0, rD.w * age, 0.0);
  vec3 a = rA.xyz + uWind * uWindK * (uTime - rA.w) + vec3(0.0, rD.w * (uTime - rA.w), 0.0);
  vec3 b = rB.xyz + uWind * uWindK * (uTime - rB.w) + vec3(0.0, rD.w * (uTime - rB.w), 0.0);
  vec3 p = P.xyz + drift;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 tv = (modelViewMatrix * vec4(b - a, 0.0)).xyz;
  vec2 dir = length(tv.xy) > 1e-4 ? normalize(tv.xy) : vec2(1.0, 0.0);
  vec2 side = vec2(dir.y, -dir.x);
  float w = rS.x + rS.y * age;
  // Overlap the joints a little: neighbouring segments are billboarded separately.
  mv.xy += side * position.x * w + dir * (position.y) * w * 0.35;
  gl_Position = projectionMatrix * mv;
  float x = clamp(age / life, 0.0, 1.0);
  vGlow = rS.w > 1.0 ? exp(-age * 300.0 / floor(rS.w)) : 0.0;
  vAlpha = fract(rS.w) * pow(1.0 - x, 1.4) * min(1.0, age / 0.08 + 0.2);
  vAcross = position.x * 2.0;
  vAlong = mix(rD.x, rD.y, atB);
  vDist = -mv.z;
  vWidth = w;
  vSeed = mod(rD.z, 100.0);
  vDark = floor(rD.z / 100.0) * 0.1;
}`;

const FRAG = /* glsl */ `
${SCENE_DEPTH_GLSL}
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uTrailCol;
uniform float uSunUp;
varying float vAcross;
varying float vAlong;
varying float vAlpha;
varying float vDist;
varying float vWidth;
varying float vSeed;
varying float vGlow;
varying float vDark;
float h1(float n) { return fract(sin(n) * 43758.5453); }
float n1(float x) {
  float i = floor(x);
  float f = fract(x);
  return mix(h1(i + vSeed), h1(i + 1.0 + vSeed), f * f * (3.0 - 2.0 * f));
}
void main() {
  // Puffy: the edge breathes along the trail, and the core is lumpy.
  float lump = n1(vAlong * 0.13) * 0.55 + n1(vAlong * 0.41 + 7.0 + vAcross * 1.7) * 0.45;
  float edge = 0.55 + 0.45 * lump;
  float a = (1.0 - smoothstep(edge * 0.3, edge, abs(vAcross))) * vAlpha * (0.6 + 0.4 * lump);
#ifdef SOFT
  a *= clamp((fxSceneDist(gl_FragCoord.xy) - vDist) / max(0.3, vWidth), 0.0, 1.0);
#endif
  if (a < 0.003) discard;
  float lit = 0.75 + 0.25 * (vAcross * 0.5 + 0.5);
  vec3 col = uTrailCol * (uSunCol * (0.4 + 0.6 * uSunUp) * lit + uSkyCol * 0.75) * (1.0 - 0.88 * vDark);
  col += vec3(3.4, 1.35, 0.35) * vGlow * (1.0 - 0.6 * abs(vAcross));
  gl_FragColor = vec4(col, a);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
}`;

/** One shell being followed: its last recorded point. */
interface Track {
  x: number;
  y: number;
  z: number;
  t: number;
  dist: number;
  seen: number;
  look: TrailLook;
  seed: number;
}

export class Ribbons {
  readonly mesh: THREE.Mesh;
  private readonly ring: RingPool;
  private readonly data: Float32Array;
  private readonly buffer: THREE.InstancedInterleavedBuffer;
  private readonly geo: THREE.InstancedBufferGeometry;
  private readonly tracks = new Map<number, Track>();
  private readonly spare: Track[] = [];
  private frame = 0;
  private highWater = 0;
  private lastDeath = -Infinity;
  readonly material: THREE.ShaderMaterial;

  constructor(cap: number, private readonly u: FxUniforms, soft: boolean, extra: Record<string, THREE.IUniform>) {
    this.ring = new RingPool([{ name: 'trail', cap, policy: 'overwrite' }]);
    this.data = new Float32Array(Math.max(1, cap) * FLOATS);
    for (let i = 0; i < cap; i++) this.data[i * FLOATS + 3] = this.data[i * FLOATS + 7] = -1e9;
    this.buffer = new THREE.InstancedInterleavedBuffer(this.data, FLOATS, 1).setUsage(THREE.DynamicDrawUsage);
    const g = new THREE.InstancedBufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, -0.5, 0, 0.5, -0.5, 0, 0.5, 0.5, 0, -0.5, 0.5, 0], 3));
    g.setIndex([0, 1, 2, 0, 2, 3]);
    ['rA', 'rB', 'rS', 'rD'].forEach((n, k) => g.setAttribute(n, new THREE.InterleavedBufferAttribute(this.buffer, 4, k * 4)));
    g.instanceCount = 0;
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e7);
    this.geo = g;
    this.material = new THREE.ShaderMaterial({
      vertexShader: VERT,
      fragmentShader: FRAG,
      defines: soft ? { SOFT: '' } : {},
      uniforms: {
        uTime: u.uTime, uWind: u.uWind, uWindK: { value: 0.6 }, uSunCol: u.uSunCol, uSkyCol: u.uSkyCol,
        uTrailCol: { value: new THREE.Color(0.5, 0.49, 0.47) }, uSunUp: { value: 0.5 }, ...extra,
      },
      transparent: true,
      depthWrite: false,
      side: THREE.DoubleSide,
      blending: THREE.CustomBlending,
      blendSrc: THREE.OneFactor,
      blendDst: THREE.OneMinusSrcAlphaFactor,
      blendSrcAlpha: THREE.OneFactor,
      blendDstAlpha: THREE.OneMinusSrcAlphaFactor,
    });
    this.mesh = new THREE.Mesh(g, this.material);
    this.mesh.frustumCulled = false;
    this.mesh.renderOrder = 3;
  }

  begin(): void {
    this.frame++;
  }

  /** Follow shell `id` at (x, y, z) this frame. */
  track(id: number, x: number, y: number, z: number, look: TrailLook, seed: number): void {
    const now = this.u.uTime.value;
    let t = this.tracks.get(id);
    if (!t) {
      t = this.spare.pop() ?? { x: 0, y: 0, z: 0, t: 0, dist: 0, seen: 0, look, seed: 0 };
      t.x = x; t.y = y; t.z = z; t.t = now; t.dist = 0; t.look = look; t.seed = seed % 97;
      this.tracks.set(id, t);
    }
    t.seen = this.frame;
    const d = Math.hypot(x - t.x, y - t.y, z - t.z);
    if (d >= look.spacing || (now - t.t >= look.maxGap && d > 0.05)) {
      this.segment(t, x, y, z, now, d);
    }
    t.look = look; // (a motor that burns out: from the next segment on)
  }

  private segment(t: Track, x: number, y: number, z: number, now: number, d: number): void {
    const L = t.look;
    const slot = this.ring.alloc(0, now, now + L.life);
    if (slot >= 0) {
      const o = slot * FLOATS;
      const a = this.data;
      a[o] = t.x; a[o + 1] = t.y; a[o + 2] = t.z; a[o + 3] = t.t;
      a[o + 4] = x; a[o + 5] = y; a[o + 6] = z; a[o + 7] = now;
      a[o + 8] = L.width; a[o + 9] = L.grow; a[o + 10] = L.life; a[o + 11] = Math.min(0.99, L.alpha) + Math.round((L.glow ?? 0) * 100);
      a[o + 12] = t.dist; a[o + 13] = t.dist + d; a[o + 14] = t.seed + Math.round((L.dark ?? 0) * 10) * 100; a[o + 15] = L.rise;
      if (slot + 1 > this.highWater) this.highWater = slot + 1;
      this.lastDeath = Math.max(this.lastDeath, t.t + L.life);
    }
    t.x = x; t.y = y; t.z = z; t.t = now; t.dist += d;
  }

  /** Drop shells no longer reported and upload the new segments. */
  end(): void {
    for (const [id, t] of this.tracks) {
      if (t.seen === this.frame) continue;
      this.tracks.delete(id);
      this.spare.push(t);
    }
    const ranges = this.ring.takeDirty();
    this.geo.instanceCount = this.highWater;
    if (ranges.length > 0) {
      // Ranges accumulate until three.js uploads (and clears) them: a frame in which the mesh is
      // hidden does not upload, and clearing here would lose that frame's writes (stale particles).
      for (const r of ranges) this.buffer.addUpdateRange(r.start * FLOATS, (r.end - r.start) * FLOATS);
      this.buffer.needsUpdate = true;
    }
    this.mesh.visible = this.lastDeath > this.u.uTime.value;
  }

  active(): boolean {
    return this.lastDeath > this.u.uTime.value;
  }

  setSunUp(v: number): void {
    this.material.uniforms.uSunUp.value = v;
  }

  clear(): void {
    this.tracks.clear();
    this.ring.clear();
    for (let i = 0; i < this.ring.capacity; i++) this.data[i * FLOATS + 3] = this.data[i * FLOATS + 7] = -1e9;
    this.lastDeath = -Infinity;
  }

  dispose(): void {
    this.geo.dispose();
    this.material.dispose();
  }
}
