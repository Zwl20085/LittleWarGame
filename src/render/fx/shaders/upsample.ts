/**
 * Depth-aware upsample of the half-resolution smoke buffer into the full-resolution effects
 * target. Each half-res texel was shaded against the scene depth at its centre; a full-res pixel
 * takes the four nearest texels, weighted bilinearly and by how close each texel's depth is to
 * its own, so smoke stops cleanly at a wall or a tank instead of bleeding a half-res fringe.
 */
export const UPSAMPLE_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

export const UPSAMPLE_FRAG = /* glsl */ `
#include <packing>
uniform sampler2D tSmoke;
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uOrtho;
uniform vec2 uHalfRes;
uniform float uDepthRel;
varying vec2 vUv;
float distAt(vec2 uv) {
  float d = texture2D(tDepth, uv).x;
  float vz = uOrtho > 0.5 ? orthographicDepthToViewZ(d, uNear, uFar) : perspectiveDepthToViewZ(d, uNear, uFar);
  return -vz;
}
void main() {
  float z0 = distAt(vUv);
  vec2 hp = vUv * uHalfRes - 0.5;
  vec2 b = floor(hp);
  vec2 f = hp - b;
  vec4 acc = vec4(0.0);
  float wsum = 0.0;
  float tol = max(0.05, z0 * uDepthRel);
  for (int j = 0; j < 2; j++) {
    for (int i = 0; i < 2; i++) {
      vec2 t = (b + vec2(float(i), float(j)) + 0.5) / uHalfRes;
      float wb = (i == 0 ? 1.0 - f.x : f.x) * (j == 0 ? 1.0 - f.y : f.y);
      float wd = 1.0 / (1.0 + abs(distAt(t) - z0) / tol);
      float w = max(1e-4, wb) * wd * wd;
      acc += texture2D(tSmoke, t) * w;
      wsum += w;
    }
  }
  gl_FragColor = acc / max(1e-5, wsum);
}`;
