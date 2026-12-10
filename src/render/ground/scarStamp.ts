import * as THREE from 'three';
import { GLSL_NOISE } from '../glslNoise';
import { MARK_FLOATS, MARK_SHAPE, MarkKind } from './scarMarks';

/**
 * The stamp shader: draws scar marks (scarMarks.ts layout, one instance each) into a scar
 * render target. Channels: R height (0.5 = undisturbed, 1 unit = 2 m), G soot, B churned
 * (torn, exposed) soil, A wear (flattened, compacted ground).
 *
 * Height is signed but the target is 8-bit (128/255 = undisturbed): every mark is drawn three
 * times, adding soot / churn / wear, taking the MAX with its raised parts (rims, berms, clods)
 * and the MIN with its dug parts (crater bowls, rut grooves), so overlapping craters stay
 * separate bowls instead of summing into one flat pit. Everything a stamp writes depends only on the mark's eight
 * floats and the world position, so redrawing a tile from the log reproduces it exactly.
 */

const f = (v: number): string => v.toFixed(4);

const VERT = /* glsl */ `
attribute vec4 mA; // kind, x0, z0, x1 (radius)
attribute vec4 mB; // z1, p0, p1, seed
uniform vec4 uTarget; // world origin x, z; 1 / span x, z
varying vec2 vLocal;
varying vec2 vWorld;
varying vec4 vA;
varying vec4 vB;
varying float vLen;
float halfWidth(float kind, float w) {
  if (kind > ${f(MarkKind.Trample - 0.5)}) return w * 0.5;
  float tread = kind < ${f(MarkKind.RutTracked + 0.5)} ? ${f(MARK_SHAPE.trackWidth)} : ${f(MARK_SHAPE.tyreWidth)};
  return w * 0.5 + tread * 0.5 + ${f(MARK_SHAPE.rutMargin)};
}
void main() {
  float kind = mA.x;
  vec2 c = position.xz;
  vec2 w;
  vLen = 0.0;
  if (kind < 0.5 || abs(kind - ${f(MarkKind.Scorch)}) < 0.5) {
    float reach = kind < 0.5 ? ${f(MARK_SHAPE.craterReach)} : ${f(MARK_SHAPE.scorchReach)};
    w = mA.yz + c * mA.w * reach;
    vLocal = c * reach;
  } else {
    vec2 p0 = mA.yz;
    vec2 d = vec2(mA.w, mB.x) - p0;
    float L = max(length(d), 1e-3);
    vec2 dir = d / L;
    vec2 nrm = vec2(-dir.y, dir.x);
    float hw = halfWidth(kind, mB.y);
    float along = (c.x * 0.5 + 0.5) * (L + ${f(2 * MARK_SHAPE.rutOverlap)}) - ${f(MARK_SHAPE.rutOverlap)};
    w = p0 + dir * along + nrm * c.y * hw;
    vLocal = vec2(along, c.y * hw);
    vLen = L;
  }
  vWorld = w;
  vA = mA;
  vB = mB;
  gl_Position = vec4((w - uTarget.xy) * uTarget.zw * 2.0 - 1.0, 0.0, 1.0);
}`;

const FRAG = /* glsl */ `
uniform float uTexelM;
varying vec2 vLocal;
varying vec2 vWorld;
varying vec4 vA;
varying vec4 vB;
varying float vLen;
${GLSL_NOISE}
float sd(float seed, float k) { return fract(sin(seed * 0.0001231 + k * 12.9898) * 43758.5453); }
// Value noise on rotated lattices: two octaves at different angles hide the square cells.
float rnoise(vec2 p) {
  return vnoise(mat2(0.866, -0.5, 0.5, 0.866) * p) * 0.6 + vnoise(mat2(0.342, 0.94, -0.94, 0.342) * p * 1.9 + 7.1) * 0.4;
}

// h (m), soot, churn, wear
vec4 crater() {
  float seed = vB.w;
  float r = vA.w;
  vec2 q = vLocal;
  float rho = length(q);
  float th = atan(q.y, q.x);
  float wob = 0.10 * sin(3.0 * th + 6.2832 * sd(seed, 1.0)) + 0.06 * sin(5.0 * th + 6.2832 * sd(seed, 2.0)) + 0.04 * sin(11.0 * th + 6.2832 * sd(seed, 3.0));
  float rn = rho / (1.0 + wob);
  float depth = min(1.6, 0.22 * r + 0.1);
  float u = rn / 0.8;
  float bowl = -depth * max(0.0, 1.0 - u * u);
  // Thrown soil: a few dominant rays plus clumps, densest just outside the rim.
  float k1 = 5.0 + floor(sd(seed, 4.0) * 5.0);
  float rays = pow(0.5 + 0.5 * sin(th * k1 + 6.2832 * sd(seed, 5.0)), 2.0) * 0.6 + pow(0.5 + 0.5 * sin(th * (k1 * 2.0 + 3.0) + 6.2832 * sd(seed, 6.0)), 3.0) * 0.4;
  float clump = rnoise(vWorld * 2.2 + sd(seed, 7.0) * 97.0) * 0.65 + rnoise(vWorld * 5.0 + 13.0) * 0.35;
  // Thrown soil goes further on one side (shell direction, slope): a seeded throw direction.
  float throwDir = 6.2832 * sd(seed, 8.0);
  float side = cos(th - throwDir);
  float lop = 1.0 + 0.45 * side;
  // Rim: heavy and wide on the throw side, almost absent opposite, broken up by clumps.
  float rimK = mix(0.12, 1.3, smoothstep(-0.8, 0.9, side)) * (0.55 + 0.45 * clump);
  float rq = (rn - 0.93 - 0.06 * side) / (0.12 + 0.08 * max(side, 0.0));
  float rim = depth * 0.45 * rimK * exp(-rq * rq);
  float reach = mix(1.4, 2.3, rays) * lop;
  float ej = smoothstep(reach, 0.95, rn) * vB.z;
  // Apron: dense next to the rim, thinning out into scattered specks (the ground shader turns
  // low churn into a sparse speckle, so there is no continuous outline).
  float thrown = ej * (0.35 + 0.65 * clump) * (0.55 + 0.45 * rays);
  float churn = max(smoothstep(1.02 + 0.1 * side, 0.84, rn + (clump - 0.5) * 0.12), thrown);
  float h = bowl + rim + thrown * 0.09 * clump * min(1.0, r / 3.0);
  // Soot only in the blast centre; the colour of the rest is subsoil (apron) and damp bowl.
  float soot = vB.y * 0.35 * smoothstep(0.75, 0.15, rn + (clump - 0.5) * 0.4) * (0.6 + 0.4 * rays);
  // A little wear inside the throw: where craters overlap it adds up and the rims merge into
  // torn ground (the ground shader drops the pale rim tint there).
  return vec4(h, soot, churn, 0.22 * smoothstep(1.7, 0.9, rn));
}

vec4 scorch() {
  float rn = length(vLocal) + (rnoise(vWorld * 1.3 + vB.w * 0.001) - 0.5) * 0.5;
  float k = smoothstep(1.2, 0.3, rn);
  return vec4(0.0, vB.y * k, vB.z * k * smoothstep(0.4, 0.7, rnoise(vWorld * 2.0)), k * 0.3);
}

vec4 rut(bool tracked) {
  float along = vLocal.x;
  // Ragged groove edges and a depth that varies along the track (soft and hard ground).
  float a = vLocal.y + (rnoise(vWorld * 2.4 + 3.0) - 0.5) * 0.22;
  float alongN = rnoise(vWorld * 0.35 + 11.0);
  float ov = ${f(MARK_SHAPE.rutOverlap)};
  float ramp = clamp((along + ov) / (2.0 * ov), 0.0, 1.0) * clamp((vLen + ov - along) / (2.0 * ov), 0.0, 1.0);
  float gauge = vB.y;
  float tw = tracked ? ${f(MARK_SHAPE.trackWidth)} : ${f(MARK_SHAPE.tyreWidth)};
  // A groove narrower than a texel is widened to one and made shallower (same volume).
  float ew = max(tw, uTexelM * 1.5);
  float amp = (tracked ? 0.08 : 0.05) * tw / ew;
  // Distance to each tread's centre line as a segment (not an infinite line): past the segment
  // ends the groove narrows to a rounded tip, so the last segment of a trail ends tapered. At a
  // joint the next segment carries the groove on, and the MIN blend keeps the join seamless.
  float pastEnd = max(0.0, max(-along, along - vLen));
  float e = length(vec2(pastEnd * 2.5, abs(abs(a) - gauge * 0.5)));
  float groove = 1.0 - smoothstep(ew * 0.35, ew * 0.5 + uTexelM * 0.5, e);
  float bq = (e - ew * 0.5 - 0.12) / max(0.1, uTexelM * 0.6);
  float berm = exp(-bq * bq);
  float s = vB.z * ramp;
  float depthK = 0.55 + 0.8 * alongN;
  float h = (-amp * groove * depthK + amp * 0.35 * berm) * s;
  float churn = groove * (tracked ? 0.75 : 0.4) * (0.6 + 0.6 * alongN) * s;
  // Pressed-down strip between and just beside the grooves (flattened grass, compacted soil).
  float strip = 1.0 - smoothstep(gauge * 0.5 + tw * 0.4, gauge * 0.5 + tw * 0.9, abs(a));
  float wear = max(groove, (tracked ? 0.38 : 0.22) * strip) * s;
  return vec4(h, 0.0, churn, wear);
}

vec4 trample() {
  float along = vLocal.x;
  float ov = ${f(MARK_SHAPE.rutOverlap)};
  float ramp = clamp((along + ov) / (2.0 * ov), 0.0, 1.0) * clamp((vLen + ov - along) / (2.0 * ov), 0.0, 1.0);
  float hw = vB.y * 0.5;
  float k = (1.0 - smoothstep(hw * 0.3, hw, abs(vLocal.y))) * ramp * vB.z;
  return vec4(0.0, 0.0, k * 0.15 * smoothstep(0.5, 0.8, rnoise(vWorld * 3.0)), k * (0.6 + 0.4 * rnoise(vWorld * 1.7)));
}

void main() {
  float kind = vA.x;
  vec4 m;
  if (kind < 0.5) m = crater();
  else if (kind < 1.5) m = rut(true);
  else if (kind < 2.5) m = rut(false);
  else if (kind < 3.5) m = scorch();
  else m = trample();
  const float FLAT = 128.0 / 255.0;
#if defined(PASS_RAISE)
  // MAX blend: raised ground (rims, berms, clods) never piles up past one mark's height.
  gl_FragColor = vec4(m.x > 0.0 ? FLAT + m.x * 0.5 : 0.0, 0.0, 0.0, 0.0);
#elif defined(PASS_DIG)
  // MIN blend: overlapping bowls and grooves cut into each other instead of digging deeper.
  gl_FragColor = vec4(m.x < 0.0 ? FLAT + m.x * 0.5 : 1.0, 1.0, 1.0, 1.0);
#else
  // ADD blend: soot, churn and wear accumulate; height untouched.
  gl_FragColor = vec4(0.0, clamp(m.yzw, 0.0, 1.0));
#endif
}`;

/** Instance capacity of one stamp draw. */
export const STAMP_BATCH = 16384;

export interface StampKit {
  readonly scene: THREE.Scene;
  readonly camera: THREE.Camera;
  readonly geometry: THREE.InstancedBufferGeometry;
  readonly data: Float32Array;
  readonly buffer: THREE.InstancedInterleavedBuffer;
  /** The three passes of every mark: soot / churn / wear, raised ground, dug ground. */
  readonly passes: readonly THREE.ShaderMaterial[];
  readonly clear: THREE.ShaderMaterial;
  /** Scene of one quad covering the whole viewport, drawn with `clear`. */
  readonly clearScene: THREE.Scene;
  readonly mesh: THREE.Mesh;
  readonly target: THREE.Vector4;
  readonly texel: { value: number };
}

type StampPass = 'add' | 'raise' | 'dig';

const PASS_EQUATION: Record<StampPass, THREE.BlendingEquation> = { add: THREE.AddEquation, raise: THREE.MaxEquation, dig: THREE.MinEquation };

function stampMaterial(target: THREE.Vector4, texel: { value: number }, pass: StampPass): THREE.ShaderMaterial {
  const eq = PASS_EQUATION[pass];
  return new THREE.ShaderMaterial({
    vertexShader: VERT,
    fragmentShader: FRAG,
    defines: pass === 'raise' ? { PASS_RAISE: '' } : pass === 'dig' ? { PASS_DIG: '' } : {},
    uniforms: { uTarget: { value: target }, uTexelM: texel },
    depthTest: false,
    depthWrite: false,
    // The quads are mapped xz -> clip xy, which mirrors their winding: draw both faces.
    side: THREE.DoubleSide,
    transparent: true,
    toneMapped: false,
    blending: THREE.CustomBlending,
    blendEquation: eq,
    blendSrc: THREE.OneFactor,
    blendDst: THREE.OneFactor,
    blendEquationAlpha: eq,
    blendSrcAlpha: THREE.OneFactor,
    blendDstAlpha: THREE.OneFactor,
  });
}

/** A full-target quad that resets a region to undisturbed ground (height 0.5, nothing else). */
function clearMaterial(): THREE.ShaderMaterial {
  return new THREE.ShaderMaterial({
    vertexShader: 'void main() { gl_Position = vec4(position.xz, 0.0, 1.0); }',
    fragmentShader: 'void main() { gl_FragColor = vec4(128.0 / 255.0, 0.0, 0.0, 0.0); }',
    depthTest: false,
    depthWrite: false,
    side: THREE.DoubleSide,
    toneMapped: false,
    blending: THREE.NoBlending,
  });
}

export function makeStampKit(): StampKit {
  const data = new Float32Array(STAMP_BATCH * MARK_FLOATS);
  const buffer = new THREE.InstancedInterleavedBuffer(data, MARK_FLOATS, 1).setUsage(THREE.DynamicDrawUsage);
  const plane = new THREE.PlaneGeometry(2, 2).rotateX(-Math.PI / 2);
  const geometry = new THREE.InstancedBufferGeometry();
  geometry.index = plane.index;
  geometry.setAttribute('position', plane.attributes.position);
  geometry.setAttribute('mA', new THREE.InterleavedBufferAttribute(buffer, 4, 0));
  geometry.setAttribute('mB', new THREE.InterleavedBufferAttribute(buffer, 4, 4));
  geometry.instanceCount = 0;
  geometry.boundingSphere = new THREE.Sphere(new THREE.Vector3(), 1e9);
  const target = new THREE.Vector4();
  const texel = { value: 1 };
  const passes = (['add', 'raise', 'dig'] as const).map((p) => stampMaterial(target, texel, p));
  const mesh = new THREE.Mesh(geometry, passes[0]);
  mesh.frustumCulled = false;
  const scene = new THREE.Scene();
  scene.add(mesh);
  scene.matrixWorldAutoUpdate = false;
  const clear = clearMaterial();
  const clearMesh = new THREE.Mesh(plane, clear);
  clearMesh.frustumCulled = false;
  const clearScene = new THREE.Scene();
  clearScene.add(clearMesh);
  clearScene.matrixWorldAutoUpdate = false;
  return { scene, camera: new THREE.Camera(), geometry, data, buffer, passes, clear, clearScene, mesh, target, texel };
}

export function disposeStampKit(k: StampKit): void {
  k.geometry.dispose();
  (k.clearScene.children[0] as THREE.Mesh).geometry.dispose();
  for (const p of k.passes) p.dispose();
  k.clear.dispose();
}
