import { ORTHO } from './camera';

/**
 * GLSL `biasedClip(mv, ndcBias)`: clip position of view-space point `mv`, pulled toward the
 * camera in depth only (screen position unchanged), so map ink rides over trees and low rises.
 * Orthographic: the 4.x constant NDC offset (`clip.z -= ndcBias * clip.w`), i.e. a fixed
 * ndcBias × (far − near) / 2 metres. Perspective: NDC depth is not linear in distance, so the same
 * offset in NDC would pull by metres at close zoom and by kilometres near the far plane; the same
 * metres as the orthographic offset are applied in view space instead, never past halfway to the
 * near plane.
 */
export const GLSL_DEPTH_BIAS = /* glsl */ `
vec4 biasedClip(vec4 mv, float ndcBias) {
  vec4 clip = projectionMatrix * mv;
  if (isOrthographic) {
    clip.z -= ndcBias * clip.w;
    return clip;
  }
  float metres = ndcBias * ${((ORTHO.far - ORTHO.near) / 2).toFixed(1)};
  float near = projectionMatrix[3][2] / (projectionMatrix[2][2] - 1.0);
  float d = -mv.z;
  float db = max(d - metres, mix(near, d, 0.5));
  vec4 cb = projectionMatrix * vec4(mv.xy, -db, 1.0);
  clip.z = cb.z / cb.w * clip.w;
  return clip;
}`;
