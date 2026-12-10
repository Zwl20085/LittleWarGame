import { GLSL_DEPTH_BIAS } from '../depthBias';
import { GLSL_STROKE_MATH } from './strokeMath';

/**
 * Shaders of the map ink (render/overlay/inkStroke.ts). Two kinds of stroke share them:
 *  - ink (aStyle.w = 0): sizes in screen pixels (x uPx), solid core with analytic 1 px edges and a
 *    soft rim of its own colour outside the core;
 *  - wash (aStyle.w > 0): sizes in metres, drawn at the ground scale but never thinner than
 *    aStyle.w px per metre (x uPx); a light translucent fill that deepens gently toward its edge
 *    (no outline), for the broad operation arrows.
 * Up to MAX_TOWNS town circles (uTowns: x, z, radius) fade the stroke over built-up ground, and an
 * optional screen mask (uMask, render/overlay/counterMask.ts) fades it under the unit counters.
 */

export const MAX_TOWNS = 48;

export const INK_VERT = /* glsl */ `
${GLSL_DEPTH_BIAS}
${GLSL_STROKE_MATH}
attribute vec2 aDir;
attribute vec4 aSeg;   // along, shift, side (+-1), core half (px for ink, m for wash)
attribute vec2 aU;     // metres from the stroke start, metres to its end
attribute vec4 aCol;   // core rgb, core alpha
attribute vec4 aRim;   // rim rgb, rim strength
attribute vec4 aStyle; // dash code, taper px, head length (px for ink, m for wash), wash min px/m
uniform vec2 uRes;
uniform float uPx;
uniform float uRimPx;
uniform float uBias;
varying vec4 vCol;
varying vec4 vRim;
varying float vDist;
varying float vHalf;
varying float vUpx;
varying float vRemPx;
varying vec3 vStyle;
varying vec2 vWorld;

vec2 toScreen(vec4 c) { return c.xy / max(1e-6, c.w) * 0.5 * uRes; }

void main() {
  vec4 mv = viewMatrix * vec4(position, 1.0);
  vec4 c0 = biasedClip(mv, uBias);
  vec2 s0 = toScreen(projectionMatrix * mv);
  vec2 d = toScreen(projectionMatrix * viewMatrix * vec4(position + vec3(aDir.x, 0.0, aDir.y), 1.0)) - s0;
  float ppm = length(d);
  vec2 t = ppm > 1e-4 ? d / ppm : vec2(1.0, 0.0);
  vec2 n = vec2(-t.y, t.x);
  // Screen normal on the world-left of the direction (world left = (-dir.z, dir.x)).
  vec2 l = toScreen(projectionMatrix * viewMatrix * vec4(position + vec3(-aDir.y, 0.0, aDir.x), 1.0)) - s0;
  if (dot(l, n) < 0.0) n = -n;
  bool wash = aStyle.w > 0.0;
  // Pixels per unit of aSeg: screen pixels for ink, metres at the ground scale (with a floor) for washes.
  float k = wash ? max(length(l), uPx * aStyle.w) : uPx;
  float distEnd = min(aU.x, aU.y) * ppm;
  float hw = aSeg.w * k * inkTaper(distEnd, aStyle.y * uPx, 0.3);
  float outer = hw + (wash ? 0.0 : uRimPx * aRim.a) + 1.0;
  vec2 off = t * (aSeg.x * k) + n * (aSeg.y * k + aSeg.z * outer);
  c0.xy += off / (0.5 * uRes) * c0.w;
  gl_Position = c0;
  vCol = aCol;
  vRim = aRim;
  vDist = aSeg.z * outer;
  vHalf = hw;
  vUpx = aU.x * ppm;
  vRemPx = aU.y * ppm;
  vStyle = vec3(aStyle.x, aStyle.z * k, wash ? 1.0 : 0.0);
  vWorld = position.xz;
}`;

export const INK_FRAG = /* glsl */ `
${GLSL_STROKE_MATH}
uniform float uAlpha;
uniform float uRimPx;
uniform float uPx;
uniform vec3 uTowns[${MAX_TOWNS}];
uniform int uTownN;
uniform float uTownFloor;
uniform float uWashK;
uniform sampler2D uMask;
uniform float uMaskK;
uniform vec2 uRes;
varying vec4 vCol;
varying vec4 vRim;
varying float vDist;
varying float vHalf;
varying float vUpx;
varying float vRemPx;
varying vec3 vStyle;
varying vec2 vWorld;

float pattern(float code, float u) {
  if (code < 0.5) return 1.0;
  if (code < 1.5) return inkDash(u, 15.0 * uPx, 0.58);
  if (code < 2.5) return inkDash(u, 7.0 * uPx, 0.42);
  return inkDash(u, 26.0 * uPx, 0.7);
}

float townFade() {
  float f = 1.0;
  for (int i = 0; i < ${MAX_TOWNS}; i++) {
    if (i >= uTownN) break;
    vec3 c = uTowns[i];
    f = min(f, mix(uTownFloor, 1.0, smoothstep(c.z * 0.55, c.z * 1.1, distance(vWorld, c.xy))));
  }
  return f;
}

void main() {
  float d = abs(vDist);
  float core = clamp(vHalf + 0.5 - d, 0.0, 1.0);
  float on = pattern(vStyle.x, vUpx);
  // The body ends under its arrowhead (drawn on top); a translucent wash ends at the head's base.
  float hf = vStyle.z > 0.5 ? 1.0 : 0.9;
  if (vStyle.y > 0.0) on *= smoothstep(vStyle.y * hf - 1.0, vStyle.y * hf, vRemPx);
  // Uneven ink: density drifts slowly along the stroke like a pen on paper.
  float ink = 0.93 + 0.07 * sin(vUpx * 0.043) * sin(vUpx * 0.011 + 1.3);
  float ca;
  float ra;
  vec3 coreCol = vCol.rgb * ink;
  if (vStyle.z > 0.5) {
    // Wash: light fill that deepens gently toward the edge (no outline, so never a double line), with
    // a feathered rim a few pixels wide instead of a hard polygon edge.
    float e = smoothstep(0.15 * vHalf, vHalf, d);
    float feather = 1.0 - smoothstep(vHalf - min(3.5 * uPx, vHalf * 0.4), vHalf + 0.5, d);
    ca = on * vCol.a * (1.0 + 0.55 * e) * uWashK * feather;
    coreCol = mix(coreCol, vRim.rgb, e * 0.3);
    ra = 0.0;
  } else {
    // Ink: the rim only outside the core (a pale or dashed core is not dirtied by it), none in gaps.
    float rimW = uRimPx * vRim.a;
    float rim = rimW > 0.0 ? (1.0 - smoothstep(vHalf, vHalf + rimW + 0.75, d)) * 0.62 * vRim.a : 0.0;
    ca = core * vCol.a * on;
    ra = rim * (1.0 - core) * on;
  }
  float a = ca + ra;
  if (a < 0.004) discard;
  vec3 col = (coreCol * ca + vRim.rgb * ra) / a;
  float town = uTownN > 0 ? townFade() : 1.0;
  // Under the unit counters (2D overlay, last frame's mask) the ink steps back.
  float under = uMaskK > 0.0 ? texture2D(uMask, gl_FragCoord.xy / uRes).r : 0.0;
  gl_FragColor = vec4(col, a * uAlpha * town * (1.0 - uMaskK * under));
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
}`;
