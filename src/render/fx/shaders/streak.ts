import { CULL_GLSL, MOTION_GLSL, PIXEL_GLSL, RECORD_GLSL, SCENE_DEPTH_GLSL } from './common';

/**
 * Velocity-stretched streaks: ejecta spikes, sparks, tracers, shell heads, embers. The quad is
 * laid along the particle's screen-space velocity, head at the particle, tail behind it by
 * speed × `aux` seconds. Emissive streaks (`add` > 0.5) are bright at the head and fade to the
 * tail; dirt streaks are lit and taper to a point at the head (a spike thrown out of the crater).
 */
export const STREAK_VERT = /* glsl */ `
${RECORD_GLSL}
${MOTION_GLSL}
${PIXEL_GLSL}
${CULL_GLSL}
uniform float uMinPx;
varying vec4 vCol;
varying vec2 vQ;
varying float vAdd;
varying float vDist;
varying float vLandK;
varying float vSeed;
varying float vHeat;
void main() {
  float age = uTime - iA.w;
  float life = iB.w;
  if (age < 0.0 || age >= life) FX_CULL
  float land = iG.x;
  float tm = min(age, land);
  vec3 p = fxPos(iA.xyz, iB.xyz, iC.x, iC.y, iC.z, tm) + fxTurb(fract(iG.w), age, iC.w);
  vec3 vel = age < land ? fxVel(iB.xyz, iC.x, iC.y, iC.z, age) : vec3(0.0);
  float x = age / life;
  float width = fxSize(iD.x, iD.y, iH.z, x);
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  vec3 vv = (modelViewMatrix * vec4(vel, 0.0)).xyz;
  float dist = -mv.z;
  float a = iE.w * fxFade(age, life, iG.y, iG.z);
  float ppm = fxPxPerM(dist);
  if (width * ppm < uMinPx) {
    a *= width * ppm / uMinPx;
    width = uMinPx / ppm;
  }
  float sp = length(vv.xy);
  vec2 dir = sp > 1e-3 ? vv.xy / sp : vec2(0.0, 1.0);
  float len = max(width * 1.2, sp * iH.y);
  // Very long thin streaks fade a little so they do not read as lines.
  vec2 side = vec2(dir.y, -dir.x); // (side, dir) keeps the template quad's winding
  float along = position.y + 0.5; // 0 tail … 1 head
  mv.xy += dir * (along - 1.0) * len + side * position.x * width;
  gl_Position = projectionMatrix * mv;
  vCol = vec4(mix(iE.rgb, iF.rgb, clamp(age / iF.w, 0.0, 1.0)), a);
  vQ = vec2(position.x * 2.0, along);
  vAdd = iH.w;
  vDist = -mv.z;
  vLandK = age < land ? 0.0 : 1.0;
  vSeed = fract(iG.w);
  vHeat = iH.x * exp(-age * 5.0);
}`;

export const STREAK_FRAG = /* glsl */ `
${SCENE_DEPTH_GLSL}
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform float uSunUp;
uniform float uSoftM;
uniform vec3 uHeatCol;
varying vec4 vCol;
varying vec2 vQ;
varying float vAdd;
varying float vDist;
varying float vLandK;
varying float vSeed;
varying float vHeat;
float fxH(float n) { return fract(sin(n) * 43758.5453); }
float fxN(float x) {
  float i = floor(x);
  float f = fract(x);
  return mix(fxH(i + vSeed * 97.0), fxH(i + 1.0 + vSeed * 97.0), f * f * (3.0 - 2.0 * f));
}
void main() {
  float across = abs(vQ.x);
  float along = vQ.y;
  float prof;
  vec3 col;
  if (vAdd > 0.5) {
    // Spark / tracer: hot round head, fading tail.
    prof = (1.0 - across * across) * pow(along, 1.6);
    prof *= (1.0 - smoothstep(0.92, 1.0, along)) * 0.6 + 0.4;
    col = vCol.rgb;
  } else {
    // Dirt spike: full width at the tail, a ragged point at the head (a brushstroke of earth
    // thrown out of the crater); a landed clod is a round blob.
    float rag = fxN(along * 7.0) * 0.6 + fxN(along * 17.0 + 5.0) * 0.4;
    float w = mix(mix(1.0, 0.22, along), 1.0, vLandK) * (0.7 + 0.45 * rag);
    prof = (1.0 - smoothstep(w * 0.45, w, across)) * smoothstep(0.0, 0.15, along) * (0.75 + 0.25 * rag);
    // The tips catch the sun, the dense root is in its own shade; fire lights the root at birth.
    float shade = mix(0.6, 1.15, along) * (0.85 + 0.3 * (1.0 - across));
    col = vCol.rgb * (uSunCol * (0.45 + 0.55 * uSunUp) + uSkyCol * 0.8) * shade + uHeatCol * vHeat * (1.0 - along);
  }
  float alpha = prof * vCol.a;
#ifdef SOFT
  alpha *= clamp((fxSceneDist(gl_FragCoord.xy) - vDist) / uSoftM, 0.0, 1.0);
#endif
  if (alpha < 0.003) discard;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
  gl_FragColor.a *= 1.0 - vAdd;
}`;
