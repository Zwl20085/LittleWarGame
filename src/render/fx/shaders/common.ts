/**
 * GLSL shared by every effect shader: the spawn-record attributes (layout.ts), the analytic
 * motion (motion.ts), flipbook indexing (atlas.ts), the scene depth (soft particles) and the
 * minimum on-screen size. Particle state is a pure function of the record and `uTime`.
 */

/** The 32-float record as 8 vec4 instanced attributes (see layout.ts REC). */
export const RECORD_ATTRS = ['iA', 'iB', 'iC', 'iD', 'iE', 'iF', 'iG', 'iH'] as const;

export const RECORD_GLSL = /* glsl */ `
attribute vec4 iA; // p0.xyz, t0
attribute vec4 iB; // v0.xyz, life
attribute vec4 iC; // drag, gravity, wind coupling, turbulence
attribute vec4 iD; // size0, size1, rot0, spin
attribute vec4 iE; // colour0.rgb, alpha
attribute vec4 iF; // colour1.rgb, colour time
attribute vec4 iG; // land age, fade-in, fade-out exponent, frame
attribute vec4 iH; // heat, aux, grow exponent, additive
uniform float uTime;
uniform vec3 uWind;
`;

export const MOTION_GLSL = /* glsl */ `
vec3 fxPos(vec3 p0, vec3 v0, float k, float g, float c, float t) {
  if (k < 1e-3) return p0 + v0 * t - vec3(0.0, 0.5 * g * t * t, 0.0);
  vec3 vt = c * uWind - vec3(0.0, g / k, 0.0);
  float e = (1.0 - exp(-k * t)) / k;
  return p0 + vt * t + (v0 - vt) * e;
}
vec3 fxVel(vec3 v0, float k, float g, float c, float t) {
  if (k < 1e-3) return v0 - vec3(0.0, g * t, 0.0);
  vec3 vt = c * uWind - vec3(0.0, g / k, 0.0);
  return vt + (v0 - vt) * exp(-k * t);
}
// Slow wander that grows in over the first seconds (smoke curls instead of moving in straight lines).
vec3 fxTurb(float seed, float t, float amp) {
  if (amp <= 0.0) return vec3(0.0);
  float r = amp * (1.0 - exp(-0.6 * t));
  float s = seed * 6.2831853;
  return r * vec3(
    sin(0.83 * t + s) + 0.5 * sin(2.11 * t + s * 3.0),
    0.5 * sin(1.27 * t + s * 5.0),
    cos(0.71 * t + s * 2.0) + 0.5 * sin(1.93 * t + s * 7.0)) * 0.6;
}
float fxSize(float s0, float s1, float grow, float x) {
  return s0 + (s1 - s0) * (1.0 - pow(1.0 - clamp(x, 0.0, 1.0), max(0.05, grow)));
}
float fxFade(float age, float life, float fadeIn, float fadeOut) {
  float a = fadeIn > 0.0 ? min(1.0, age / fadeIn) : 1.0;
  return a * pow(max(0.0, 1.0 - age / life), fadeOut);
}
`;

/** Flipbook frame pair → two UVs and a blend (mirrors atlas.ts frameAt / frameUv). */
export const FLIPBOOK_GLSL = /* glsl */ `
uniform vec3 uFlip; // frames across, frames per variant, rows
vec2 fxFrameUv(float index, vec2 corner) {
  float col = mod(index, uFlip.x);
  float row = floor(index / uFlip.x);
  return (vec2(col, uFlip.z - 1.0 - row) + corner) / uFlip.xz;
}
// Returns (f0, f1, blend).
vec3 fxFrames(float frame, float age, float life, float fps) {
  float n = max(1.0, uFlip.y);
  float start = floor(frame) * n; // variant index × frames per variant
  float phase = fract(frame);
  if (fps > 0.0) {
    float f = max(0.0, age) * fps + phase * n;
    float b = floor(f);
    return vec3(start + mod(b, n), start + mod(b + 1.0, n), f - b);
  }
  float f = sqrt(clamp(age / life, 0.0, 1.0)) * (n - 1.0);
  float b = min(n - 1.0, floor(f));
  return vec3(start + b, start + min(n - 1.0, b + 1.0), f - b);
}
`;

/**
 * Scene depth for soft particles (same decoding as the post chain's DEPTH block). `SOFT` is
 * defined when the post pipeline runs; without it (`?post=off`) particles use the hardware test.
 */
export const SCENE_DEPTH_GLSL = /* glsl */ `
#ifdef SOFT
#include <packing>
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uOrtho;
uniform vec2 uRes;
float fxSceneDist(vec2 fragCoord) {
  float d = texture2D(tDepth, fragCoord / uRes).x;
  float vz = uOrtho > 0.5 ? orthographicDepthToViewZ(d, uNear, uFar) : perspectiveDepthToViewZ(d, uNear, uFar);
  return -vz;
}
#endif
`;

/**
 * Screen pixels per metre at a view-space depth: perspective falls off with distance, the
 * orthographic camera is constant. `uPxK` = half the drawing-buffer height × projection[1][1].
 */
export const PIXEL_GLSL = /* glsl */ `
uniform float uPxK;
uniform float uIsOrtho;
float fxPxPerM(float dist) { return uIsOrtho > 0.5 ? uPxK : uPxK / max(1e-3, dist); }
`;

/** Collapse a vertex off screen (dead or not yet born). */
export const CULL_GLSL = /* glsl */ `
#define FX_CULL { gl_Position = vec4(2.0, 2.0, 2.0, 1.0); return; }
`;

/** Black body-ish ramp: soot → deep red → orange → yellow-white, brightness rising with temperature. */
export const FIRE_RAMP_GLSL = /* glsl */ `
vec3 fireRamp(float t) {
  vec3 c = mix(vec3(0.02, 0.012, 0.008), vec3(0.55, 0.07, 0.015), smoothstep(0.0, 0.3, t));
  c = mix(c, vec3(1.0, 0.36, 0.06), smoothstep(0.25, 0.6, t));
  c = mix(c, vec3(1.0, 0.72, 0.34), smoothstep(0.55, 0.85, t));
  c = mix(c, vec3(1.0, 0.93, 0.78), smoothstep(0.85, 1.0, t));
  return c * (0.15 + 1.6 * t * t);
}
`;
