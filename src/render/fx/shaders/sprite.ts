import { CULL_GLSL, FIRE_RAMP_GLSL, FLIPBOOK_GLSL, MOTION_GLSL, PIXEL_GLSL, RECORD_GLSL, SCENE_DEPTH_GLSL } from './common';

/**
 * Camera-facing flipbook sprites. Smoke and dust are lit with a six-way light map (how bright
 * each texel is when lit from right / top / front and left / bottom / back, density in alpha),
 * so a puff has a sunlit side, a shaded side and a dark dense core. Fire is emissive: the atlas
 * holds temperature and density, coloured through a fire ramp and an HDR tint that cools over
 * the particle's life into soot. Both write premultiplied colour: `add` 0 is ordinary alpha
 * blending, 1 is purely additive.
 */

const SPRITE_VERT = /* glsl */ `
${RECORD_GLSL}
${MOTION_GLSL}
${FLIPBOOK_GLSL}
${PIXEL_GLSL}
${CULL_GLSL}
uniform float uMinPx;
uniform float uTowardCam;
// Size of the drawn cloud's quad per unit of the recipes' size (the pictures fill their cells).
uniform float uFill;
uniform vec3 uUpV;
// Overview readability of lasting smoke (wreck columns, town fires, haze, lingering dust):
// particles living longer than uLongLife grow by uFarBoost (1 at close and mid zoom) and never
// drop below uLongMinPx on screen, keeping their opacity. Short-lived parts stay as they are.
uniform float uFarBoost;
uniform float uLongLife;
// Near-only smoke (battle columns) is written with a negative growth exponent: no far boost.
uniform float uNearOnly;
// Full-resolution buffer size (fxUniforms): a sprite closer than ~25 m to the camera, or one covering more
// than ~8 % of the frame on its own, fades out, so smoke in front of the lens never becomes a screen filter.
uniform vec2 uFullRes;
uniform float uLongMinPx;
// Motion stretch: a fast puff is drawn longer along its screen velocity (k per m/s per m of size),
// so a rising plume reads as columns that round off into billows as it slows.
uniform float uStretch;
uniform float uStretchMax;
#ifdef LAYER_ZOOM
// Ambient smoke layers (chimneys): the whole layer grows and fades with the zoom (chimneyLooks.ts).
uniform float uLayerSize;
uniform float uLayerAlpha;
#endif
varying vec2 vUv0;
varying vec2 vUv1;
varying float vBlend;
varying vec4 vCol;
varying float vHeat;
varying vec3 vRot; // cos, sin, mirror
varying float vDist;
varying float vSize;
varying float vAdd;
varying float vWear;
varying vec2 vQuad;
varying float vFoot;
void main() {
  float age = uTime - iA.w;
  float life = iB.w;
  if (age < 0.0 || age >= life) FX_CULL
  float tm = min(age, iG.x);
  vec3 p = fxPos(iA.xyz, iB.xyz, iC.x, iC.y, iC.z, tm) + fxTurb(fract(iG.w), age, iC.w);
  float x = age / life;
  float size = fxSize(iD.x, iD.y, abs(iH.z), x) * uFill;
  vec4 mv = modelViewMatrix * vec4(p, 1.0);
  float dist = -mv.z;
  // (the fade at the end of the life is left to the fragments: smoke wears away from its thin parts)
  float a = iE.w * fxFade(age, life, iG.y, 0.0);
  vWear = 1.0 - pow(1.0 - clamp(x, 0.0, 1.0), iG.z);
#ifdef LAYER_ZOOM
  size *= uLayerSize;
  a = min(1.0, a * uLayerAlpha);
#endif
  bool lasting = life > uLongLife && (iH.z >= 0.0 || uNearOnly < 0.5);
  if (lasting) {
    size *= uFarBoost;
    // Thin smoke spread over a bigger sprite keeps its weight from above: a little more opaque.
    a = min(1.0, a * (1.0 + (uFarBoost - 1.0) * 0.4));
  }
  float px = fxPxPerM(dist) * size;
  if (lasting && px < uLongMinPx) {
    size = uLongMinPx / fxPxPerM(dist);
  } else if (px < uMinPx) {
    // Sub-pixel: keep the sprite at the minimum size and fade it by the lost area (no shimmer).
    a *= px * px / (uMinPx * uMinPx);
    size = uMinPx / fxPxPerM(dist);
  }
  a *= smoothstep(15.0, 25.0, dist);
  if (uFullRes.y > 2.0) {
    // (an upright picture is mostly empty; what is far off is a great cloud, not something in front of the lens)
    float share = (px * px) / (uFullRes.x * uFullRes.y) * (iD.z > 50.0 ? 0.35 : 1.0);
    a *= 1.0 - smoothstep(0.08, 0.16, share * (1.0 - 0.75 * smoothstep(40.0, 90.0, dist)));
  }
  // Spin that slows as the puff opens.
  float rot = iD.z + iD.w * (1.0 - exp(-0.35 * age)) / 0.35;
  float c = cos(rot);
  float s = sin(rot);
  float mirror = 1.0;
  vec2 q;
  vec2 at = position.xy;
  if (iD.z > 50.0) {
    // (the jet grows out of the middle of its lower edge: no more of the quad than it has reached by now; a looping flame fills its own)
    float open = sqrt(x) + 0.035;
    if (iH.y <= 0.0) at = vec2(at.x * min(1.0, 0.28 + 1.7 * max(0.0, open - 0.2)), (at.y + 0.5) * min(0.92, 0.2 + 1.5 * max(0.0, open - 0.06)) - 0.5);
    // Upright: along the world's up as the camera sees it, shorter from above, its foot where it was.
    float seen = length(uUpV.xy);
    vec2 up = seen > 1e-3 ? uUpV.xy / seen : vec2(0.0, 1.0);
    float high = max(0.55, seen);
    mirror = iD.z > 100.5 ? -1.0 : 1.0;
    c = up.y;
    s = -up.x;
    q = (vec2(up.y, -up.x) * at.x * mirror + up * (at.y * high + (high - seen) * 0.47)) * size;
  } else {
    q = vec2(c * at.x - s * at.y, s * at.x + c * at.y) * size;
  }
  if (uStretch > 0.0 && age < iG.x && iD.z < 50.0) {
    vec2 vv = (modelViewMatrix * vec4(fxVel(iB.xyz, iC.x, iC.y, iC.z, age), 0.0)).xy;
    float sp = length(vv);
    if (sp > 0.05) {
      vec2 d = vv / sp;
      q += d * dot(q, d) * min(uStretchMax, uStretch * sp / max(0.1, size));
    }
  }
  mv.xy += q;
  // Pull the quad toward the camera by part of its size: less of it cuts into the ground.
  // (along its own ray, which in the orthographic view is z: it stays where it is on the screen)
  if (uIsOrtho > 0.5) mv.z += uTowardCam * size;
  else mv.xyz *= max(0.3, 1.0 - uTowardCam * size / max(1.0, dist));
  gl_Position = projectionMatrix * mv;
  vec3 fr = fxFrames(iG.w, age, life, iH.y);
  vUv0 = fxFrameUv(fr.x, at + 0.5);
  vUv1 = fxFrameUv(fr.y, at + 0.5);
  vBlend = fr.z;
  vCol = vec4(mix(iE.rgb, iF.rgb, clamp(age / iF.w, 0.0, 1.0)), a);
  vHeat = mod(iH.x, 10.0) * exp(-age * 4.0 / max(0.1, floor(iH.x / 10.0) * 0.1));
  vRot = vec3(c, s, mirror);
  vDist = -mv.z;
  vSize = size;
  vAdd = iH.w;
  vQuad = at;
  vFoot = iD.z > 50.0 ? at.y + 0.47 : 1.0;
}`;

/** Lit smoke / dust (six-way light map). */
export const SMOKE_VERT = SPRITE_VERT;

export const SMOKE_FRAG = /* glsl */ `
${SCENE_DEPTH_GLSL}
${FIRE_RAMP_GLSL}
uniform sampler2D tP;
uniform sampler2D tN;
uniform vec3 uSunV;
uniform vec3 uUpV;
uniform vec3 uSunCol;
uniform vec3 uSkyCol;
uniform vec3 uGroundCol;
uniform float uSoftK;
uniform float uSoftMax;
uniform vec3 uHeatCol;
varying vec2 vUv0;
varying vec2 vUv1;
varying float vBlend;
varying vec4 vCol;
varying float vHeat;
varying vec3 vRot; // cos, sin, mirror
varying float vDist;
varying float vSize;
varying float vAdd;
varying float vWear;
varying vec2 vQuad;
varying float vFoot;
vec3 toSprite(vec3 v) {
  return vec3((vRot.x * v.x + vRot.y * v.y) * vRot.z, -vRot.y * v.x + vRot.x * v.y, v.z);
}
void main() {
  vec4 P = mix(texture2D(tP, vUv0), texture2D(tP, vUv1), vBlend);
  float dens = P.a;
  // It does not fade like a ghost: it frays, the thin parts first, the dense heart last.
  float cut = vWear * vWear * 0.6;
  float worn = clamp((dens - cut) / (1.0 - cut), 0.0, 1.0);
  float alpha = worn * (1.0 - vWear * vWear) * vCol.a * smoothstep(0.0, 0.03 + 0.45 * vWear, vFoot);
  // Frames are authored inside the cell; this only guards the quad border against bleeding.
  alpha *= 1.0 - smoothstep(0.46, 0.5, max(abs(vQuad.x), abs(vQuad.y)));
#ifdef SOFT
  float scene = fxSceneDist(gl_FragCoord.xy);
  alpha *= clamp((scene - vDist) / clamp(uSoftK * vSize, 0.05, uSoftMax), 0.0, 1.0);
#endif
  if (alpha < 0.004) discard;
  vec4 N = mix(texture2D(tN, vUv0), texture2D(tN, vUv1), vBlend);
  // Light maps are stored square-root encoded (precision in the shadows).
  P.rgb *= P.rgb;
  N.rgb *= N.rgb;
  vec3 L = toSprite(uSunV);
  vec3 U = toSprite(uUpV);
  float sun = dot(P.rgb, max(L, 0.0)) + dot(N.rgb, max(-L, 0.0));
  float sky = dot(P.rgb, max(U, 0.0)) + dot(N.rgb, max(-U, 0.0));
  float gnd = dot(P.rgb, max(-U, 0.0)) + dot(N.rgb, max(U, 0.0));
  float amb = (P.r + P.g + P.b + N.r + N.g + N.b) / 6.0;
  // Strong sun / shade contrast: the shaded side gets only the cool sky, little flat ambient.
  vec3 light = uSunCol * sun + uSkyCol * (0.75 * sky + 0.25 * amb) + uGroundCol * gnd;
  vec3 col = vCol.rgb * light;
  // Fire inside the plume lights its thin parts most (the base of a fresh burst glows orange).
  col += uHeatCol * vHeat * 0.35 * (0.3 + 0.7 * (1.0 - dens));
  // What is still hot in the picture burns, brightest in the folds, and goes out as the smoke cools.
  if (vHeat > 0.02) col += fireRamp(clamp(N.a * min(1.6, 0.6 + vHeat * 0.3), 0.0, 1.0)) * vHeat * N.a;
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
  gl_FragColor.a *= 1.0 - vAdd;
}`;

/** Emissive fire (temperature × density atlas, HDR tint). */
export const FIRE_VERT = SPRITE_VERT;

export const FIRE_FRAG = /* glsl */ `
${SCENE_DEPTH_GLSL}
${FIRE_RAMP_GLSL}
uniform sampler2D tFire;
uniform float uSoftK;
uniform float uSmokeDim;
#ifdef SOFT
uniform sampler2D tSmoke;
uniform vec2 uFullRes;
#endif
varying vec2 vUv0;
varying vec2 vUv1;
varying float vBlend;
varying vec4 vCol;
varying float vHeat;
varying vec3 vRot; // cos, sin, mirror
varying float vDist;
varying float vSize;
varying float vAdd;
varying float vWear;
varying vec2 vQuad;
void main() {
  vec4 F = mix(texture2D(tFire, vUv0), texture2D(tFire, vUv1), vBlend);
  float alpha = F.a * vCol.a * (1.0 - vWear);
  alpha *= 1.0 - smoothstep(0.46, 0.5, max(abs(vQuad.x), abs(vQuad.y)));
#ifdef SOFT
  float scene = fxSceneDist(gl_FragCoord.xy);
  alpha *= clamp((scene - vDist) / max(0.05, uSoftK * vSize), 0.0, 1.0);
#endif
  if (alpha < 0.002) discard;
  // vCol carries the HDR strength (white-hot at birth, cooling to soot): temperature is scaled by it.
  float k = max(vCol.r, max(vCol.g, vCol.b));
  vec3 tint = vCol.rgb / max(1e-3, k);
  vec3 col = fireRamp(clamp(F.r * min(1.0, k), 0.0, 1.0)) * tint * max(1.0, k);
#ifdef SOFT
  // Thick smoke in front of the fire (approximately: smoke drawn anywhere on this pixel) dims it.
  col *= 1.0 - uSmokeDim * texture2D(tSmoke, gl_FragCoord.xy / uFullRes).a;
#endif
  gl_FragColor = vec4(col, alpha);
  #include <tonemapping_fragment>
  #include <colorspace_fragment>
  gl_FragColor.rgb *= gl_FragColor.a;
  gl_FragColor.a *= 1.0 - vAdd;
}`;
