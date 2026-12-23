/**
 * GLSL of the Phase 1 post chain (postPipeline.ts). Every pass is a full-screen quad drawn with a
 * ShaderMaterial into a render target, except the composite, which writes the canvas. The scene
 * target holds linear HDR colour (three.js skips tone mapping and sRGB encoding when it renders
 * into a target), so tone mapping and encoding happen exactly once, in the composite.
 */

export const QUAD_VERT = /* glsl */ `
varying vec2 vUv;
void main() {
  vUv = uv;
  gl_Position = vec4(position.xy, 0.0, 1.0);
}`;

/** View-space depth and position from the scene depth texture (perspective or orthographic). */
const DEPTH = /* glsl */ `
#include <packing>
uniform sampler2D tDepth;
uniform float uNear;
uniform float uFar;
uniform float uOrtho;
uniform vec2 uProj;
float viewZAt(vec2 uv) {
  float d = texture2DLodEXT(tDepth, uv, 0.0).x; // explicit LOD: also sampled inside loops
  return uOrtho > 0.5 ? orthographicDepthToViewZ(d, uNear, uFar) : perspectiveDepthToViewZ(d, uNear, uFar);
}
vec3 viewPosAt(vec2 uv, float vz) {
  vec2 ndc = uv * 2.0 - 1.0;
  return uOrtho > 0.5 ? vec3(ndc / uProj, vz) : vec3(ndc * -vz / uProj, vz);
}
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}`;

/**
 * Circle of confusion (full-resolution px) at a view depth; mirrors `cocPx` in postSettings.ts.
 * `uDepthOffset` maps the orthographic camera's depths onto the perspective rig's distance.
 */
const COC = /* glsl */ `
uniform float uFocus;
uniform float uDepthOffset;
uniform float uFocusBand;
uniform float uCocScale;
uniform float uMaxCoc;
uniform float uDofK;
float cocAt(float vz) {
  float z = max(1e-3, -vz + uDepthOffset);
  return min(uMaxCoc, max(0.0, abs(1.0 - uFocus / z) - uFocusBand) * uCocScale * uDofK);
}`;

/**
 * Ambient occlusion at half resolution: normals rebuilt from depth, a spiral of up to 12 taps
 * (`uTaps`, per tier) of world radius `uRadius` projected to the screen, cosine-weighted occlusion
 * with distance falloff. 6.0: every third tap is a contact tap at the small radius `uContact.x`
 * (strength `uContact.y`): the dark line where feet, wheels and walls meet the ground, at no extra
 * depth fetch. Output: r = visibility (1 = open), g = linear depth (for the depth-aware blur).
 */
export const AO_FRAG = /* glsl */ `
${DEPTH}
uniform vec2 uTexel;
uniform vec2 uRes;
uniform float uRadius;
uniform float uRadiusPxK;
uniform float uMaxPx;
uniform float uIntensity;
uniform float uBias;
uniform int uTaps;
uniform vec2 uContact;
varying vec2 vUv;
const int SAMPLES = 12;
void main() {
  float vz = viewZAt(vUv);
  if (-vz >= uFar * 0.999) { gl_FragColor = vec4(1.0, -vz, 0.0, 1.0); return; }
  vec3 P = viewPosAt(vUv, vz);
  vec2 ox = vec2(uTexel.x, 0.0);
  vec2 oy = vec2(0.0, uTexel.y);
  vec3 pr = viewPosAt(vUv + ox, viewZAt(vUv + ox));
  vec3 pl = viewPosAt(vUv - ox, viewZAt(vUv - ox));
  vec3 pu = viewPosAt(vUv + oy, viewZAt(vUv + oy));
  vec3 pd = viewPosAt(vUv - oy, viewZAt(vUv - oy));
  vec3 dx = abs(pr.z - P.z) < abs(P.z - pl.z) ? pr - P : P - pl;
  vec3 dy = abs(pu.z - P.z) < abs(P.z - pd.z) ? pu - P : P - pd;
  vec3 N = normalize(cross(dx, dy));
  vec3 toCam = uOrtho > 0.5 ? vec3(0.0, 0.0, 1.0) : -P;
  if (dot(N, toCam) < 0.0) N = -N;
  float pxPerM = uOrtho > 0.5 ? uRadiusPxK : uRadiusPxK / -vz;
  float rPx = min(uMaxPx, uRadius * pxPerM);
  if (rPx < 1.0) { gl_FragColor = vec4(1.0, -vz, 0.0, 1.0); return; }
  // Contact taps only once their radius spans a couple of pixels (else they are wide taps).
  float cPx = uContact.x * pxPerM;
  bool contact = cPx >= 2.0 && uContact.y > 0.0;
  float rot = ign(gl_FragCoord.xy) * 6.2831853;
  float occ = 0.0, occC = 0.0, nW = 0.0, nC = 0.0;
  for (int i = 0; i < SAMPLES; i++) {
    if (i >= uTaps) break;
    float t = (float(i) + 0.5) / float(uTaps);
    float a = float(i) * 2.3999632 + rot;
    bool c = contact && i - (i / 3) * 3 == 2;
    float rad = c ? uContact.x : uRadius;
    vec2 suv = vUv + vec2(cos(a), sin(a)) * (sqrt(t) * (c ? cPx : rPx)) / uRes;
    vec3 S = viewPosAt(suv, viewZAt(suv));
    vec3 v = S - P;
    float len = length(v);
    float fall = 1.0 - min(1.0, len / rad);
    float o = max(0.0, dot(v, N) / max(len, 1e-4) - uBias) * fall * fall;
    if (c) { occC += o; nC += 1.0; } else { occ += o; nW += 1.0; }
  }
  float vis = max(0.0, 1.0 - uIntensity * occ / max(nW, 1.0) - uContact.y * occC / max(nC, 1.0));
  gl_FragColor = vec4(vis, -vz, 0.0, 1.0);
}`;

/** Separable depth-aware blur of the AO term (7 taps). */
export const AO_BLUR_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uStep;
uniform float uDepthK;
varying vec2 vUv;
void main() {
  vec4 c = texture2D(tSrc, vUv);
  float d0 = c.g;
  float sum = c.r * 0.3;
  float wsum = 0.3;
  for (int i = 1; i <= 3; i++) {
    float g = i == 1 ? 0.22 : i == 2 ? 0.1 : 0.03;
    for (int s = -1; s <= 1; s += 2) {
      vec4 q = texture2DLodEXT(tSrc, vUv + uStep * float(i * s), 0.0);
      float w = g * max(0.0, 1.0 - abs(q.g - d0) / max(1e-3, d0 * uDepthK));
      sum += q.r * w;
      wsum += w;
    }
  }
  gl_FragColor = vec4(sum / wsum, d0, 0.0, 1.0);
}`;

/**
 * Translucent effects (premultiplied, full resolution) over the scene colour: fx/translucentPass.ts.
 * `uFxK` 0 = no effects this frame.
 */
const FX_MERGE = /* glsl */ `
uniform sampler2D tFx;
uniform float uFxK;
vec3 withFx(vec3 c, vec2 uv) {
  if (uFxK < 0.5) return c;
  vec4 f = texture2D(tFx, uv);
  return c * (1.0 - f.a) + f.rgb;
}`;

/** Bloom prefilter: scene (full) → half resolution, 4x4 box with Karis weights, soft HDR threshold. */
export const BLOOM_PREFILTER_FRAG = /* glsl */ `
${FX_MERGE}
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uThreshold;
uniform float uKnee;
varying vec2 vUv;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 karis(vec3 c) { return c / (1.0 + luma(c)); }
vec3 tap(vec2 uv) { return withFx(texture2D(tSrc, uv).rgb, uv); }
void main() {
  vec3 a = tap(vUv + uTexel * vec2(-1.0, -1.0));
  vec3 b = tap(vUv + uTexel * vec2(1.0, -1.0));
  vec3 c = tap(vUv + uTexel * vec2(-1.0, 1.0));
  vec3 d = tap(vUv + uTexel * vec2(1.0, 1.0));
  float wa = 1.0 / (1.0 + luma(a));
  float wb = 1.0 / (1.0 + luma(b));
  float wc = 1.0 / (1.0 + luma(c));
  float wd = 1.0 / (1.0 + luma(d));
  vec3 col = (a * wa + b * wb + c * wc + d * wd) / (wa + wb + wc + wd);
  float br = max(col.r, max(col.g, col.b));
  float rq = clamp(br - uThreshold + uKnee, 0.0, 2.0 * uKnee);
  rq = rq * rq / (4.0 * uKnee + 1e-4);
  col *= max(rq, br - uThreshold) / max(br, 1e-4);
  gl_FragColor = vec4(max(col, vec3(0.0)), 1.0);
}`;

/** Bloom downsample: 5 bilinear taps (centre weighted). */
export const BLOOM_DOWN_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tSrc, vUv).rgb * 4.0;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(1.0, -1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(-1.0, 1.0)).rgb;
  c += texture2D(tSrc, vUv + uTexel * vec2(1.0, 1.0)).rgb;
  gl_FragColor = vec4(c / 8.0, 1.0);
}`;

/** Bloom upsample: 9-tap tent of the lower level added to this level. */
export const BLOOM_UP_FRAG = /* glsl */ `
uniform sampler2D tLow;
uniform sampler2D tHigh;
uniform vec2 uTexel;
varying vec2 vUv;
void main() {
  vec3 c = texture2D(tLow, vUv).rgb * 4.0;
  c += (texture2D(tLow, vUv + vec2(uTexel.x, 0.0)).rgb + texture2D(tLow, vUv - vec2(uTexel.x, 0.0)).rgb
      + texture2D(tLow, vUv + vec2(0.0, uTexel.y)).rgb + texture2D(tLow, vUv - vec2(0.0, uTexel.y)).rgb) * 2.0;
  c += texture2D(tLow, vUv + uTexel).rgb + texture2D(tLow, vUv - uTexel).rgb
     + texture2D(tLow, vUv + vec2(uTexel.x, -uTexel.y)).rgb + texture2D(tLow, vUv - vec2(uTexel.x, -uTexel.y)).rgb;
  gl_FragColor = vec4(c / 16.0 + texture2D(tHigh, vUv).rgb, 1.0);
}`;

/** Depth of field prefilter: half-resolution colour, circle of confusion in alpha (full-res px). */
export const DOF_PREFILTER_FRAG = /* glsl */ `
${DEPTH}
${COC}
uniform sampler2D tSrc;
varying vec2 vUv;
void main() {
  gl_FragColor = vec4(texture2D(tSrc, vUv).rgb, cocAt(viewZAt(vUv)));
}`;

/**
 * Depth of field gather at half resolution: a 22-tap disc of the largest CoC; a tap counts when
 * its own CoC reaches it (scatter-as-gather), so sharp objects do not smear into the blur.
 */
export const DOF_GATHER_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform vec2 uTexel;
uniform float uMaxCoc;
varying vec2 vUv;
const int TAPS = 22;
void main() {
  vec4 c0 = texture2D(tSrc, vUv);
  vec3 acc = c0.rgb;
  float wsum = 1.0;
  float rHalf = uMaxCoc * 0.5;
  for (int i = 0; i < TAPS; i++) {
    float t = (float(i) + 0.5) / float(TAPS);
    float a = float(i) * 2.3999632;
    vec2 o = vec2(cos(a), sin(a)) * sqrt(t) * rHalf;
    vec4 s = texture2DLodEXT(tSrc, vUv + o * uTexel, 0.0);
    float w = clamp(s.a * 0.5 - length(o) + 1.0, 0.0, 1.0);
    acc += s.rgb * w;
    wsum += w;
  }
  gl_FragColor = vec4(acc / wsum, c0.a);
}`;

/**
 * Composite: depth of field mix, ambient occlusion, bloom, white balance and saturation (linear),
 * ACES filmic tone mapping (three.js's ACESFilmicToneMapping, same exposure meaning), sRGB
 * encoding, lift / gamma / gain, vignette and a 1-LSB dither. Writes the scene depth too, so the
 * map ink drawn afterwards straight onto the canvas is depth-tested against the scene.
 */
export const COMPOSITE_FRAG = /* glsl */ `
${DEPTH}
${COC}
${FX_MERGE}
uniform sampler2D tScene;
uniform sampler2D tAO;
uniform sampler2D tBloom;
uniform sampler2D tDof;
uniform float uAOK;
uniform float uBloomK;
uniform float uExposure;
uniform vec3 uWB;
uniform float uSat;
uniform vec3 uLift;
uniform vec3 uGamma;
uniform vec3 uGain;
uniform float uVignette;
uniform float uAspect;
varying vec2 vUv;
float luma(vec3 c) { return dot(c, vec3(0.2126, 0.7152, 0.0722)); }
vec3 RRTAndODTFit(vec3 v) {
  vec3 a = v * (v + 0.0245786) - 0.000090537;
  vec3 b = v * (0.983729 * v + 0.4329510) + 0.238081;
  return a / b;
}
vec3 acesFilmic(vec3 color) {
  const mat3 ACESInputMat = mat3(vec3(0.59719, 0.07600, 0.02840), vec3(0.35458, 0.90834, 0.13383), vec3(0.04823, 0.01566, 0.83777));
  const mat3 ACESOutputMat = mat3(vec3(1.60475, -0.10208, -0.00327), vec3(-0.53108, 1.10813, -0.07276), vec3(-0.07367, -0.00605, 1.07602));
  color *= uExposure / 0.6;
  color = ACESInputMat * color;
  color = RRTAndODTFit(color);
  color = ACESOutputMat * color;
  return clamp(color, 0.0, 1.0);
}
void main() {
  float depth = texture2D(tDepth, vUv).x;
  vec3 hdr = texture2D(tScene, vUv).rgb;
  if (uDofK > 0.0) {
    float coc = cocAt(viewZAt(vUv));
    hdr = mix(hdr, texture2D(tDof, vUv).rgb, smoothstep(0.6, 2.0, coc));
  }
  if (uAOK > 0.0) {
    float vis = texture2D(tAO, vUv).r;
    vis = mix(vis, 1.0, smoothstep(0.9, 1.6, luma(hdr)));
    hdr *= mix(1.0, vis, uAOK);
  }
  // Effects over the (occluded, focused) scene: smoke is not darkened by AO; bloom already saw it.
  hdr = withFx(hdr, vUv);
  if (uBloomK > 0.0) hdr += texture2D(tBloom, vUv).rgb * uBloomK;
  hdr *= uWB;
  float l = luma(hdr);
  hdr = max(vec3(0.0), mix(vec3(l), hdr, mix(uSat, 1.0, smoothstep(1.0, 2.5, l))));
  vec3 c = sRGBTransferOETF(vec4(acesFilmic(hdr), 1.0)).rgb;
  c = c * uGain + uLift * (1.0 - c);
  c = pow(max(c, vec3(0.0)), 1.0 / uGamma);
  // Radial distance from the centre, 1 at the corners whatever the aspect.
  vec2 q = (vUv - 0.5) * vec2(uAspect, 1.0) / (0.5 * sqrt(uAspect * uAspect + 1.0));
  c *= 1.0 - uVignette * smoothstep(0.45, 1.0, length(q));
  c += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
  gl_FragDepthEXT = depth;
}`;
