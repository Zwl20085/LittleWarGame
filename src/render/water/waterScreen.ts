/**
 * Screen-space helpers of the river shader (water stage 2), used when the scene copy is there
 * (screenCopy.ts): view depth from the copied depth buffer, and a short reflection march that
 * finds the banks, trees and bridges a reflected ray passes behind. Five taps, doubling steps
 * (1.5 m to 24 m), no refinement: the reflections are a few percent of the colour and
 * break up with the ripples anyway.
 */
export const WATER_SCREEN_PARS = /* glsl */ `
uniform float uScreen;
uniform mat4 projectionMatrix;
uniform sampler2D tSceneColor;
uniform sampler2D tSceneDepth;
uniform vec2 uRes;
uniform float uCamNear;
uniform float uCamFar;
varying vec3 vViewPos;

float sceneViewZ(vec2 uv) {
  float d = texture2D(tSceneDepth, uv).r;
  if (isOrthographic) return uCamNear + d * (uCamFar - uCamNear);
  float z = d * 2.0 - 1.0;
  return 2.0 * uCamNear * uCamFar / (uCamFar + uCamNear - z * (uCamFar - uCamNear));
}

// Reflected scene colour along Rv from the view-space point Pv; .a = hit weight (0: nothing).
vec4 reflectScene(vec3 Pv, vec3 Rv) {
  float t = 1.5;
  for (int i = 0; i < 5; i++) {
    vec3 Q = Pv + Rv * t;
    vec4 c = projectionMatrix * vec4(Q, 1.0);
    vec2 q = c.xy / c.w * 0.5 + 0.5;
    if (q.x < 0.0 || q.x > 1.0 || q.y < 0.0 || q.y > 1.0) break;
    float sz = sceneViewZ(q);
    float qz = -Q.z;
    if (qz > sz + 0.05 && qz < sz + 1.5 + t * 0.3) {
      float fade = 1.0 - smoothstep(0.8, 1.0, max(abs(q.x - 0.5), abs(q.y - 0.5)) * 2.0);
      return vec4(texture2D(tSceneColor, q).rgb, fade);
    }
    t *= 2.0;
  }
  return vec4(0.0);
}
`;
