/**
 * Upscale pass of the render-scale prototype (renderScale.ts): the composited, tone-mapped and
 * sRGB-encoded picture at the internal resolution → the canvas at native resolution.
 * 1. Catmull-Rom bicubic, as 9 bilinear taps (the inner pair of each axis merged into one tap at
 *    the weighted offset), clamped to the 2x2 source texels around the pixel (no ringing).
 * 2. Contrast-adaptive sharpen on the 4 cross neighbours one source texel away (`casLobe`).
 * 3. A 1-LSB dither at native resolution, and the scene depth written for the ink pass that is
 *    drawn on the canvas afterwards (as the composite does without a render scale).
 */

export const UPSCALE_FRAG = /* glsl */ `
uniform sampler2D tSrc;
uniform sampler2D tDepth;
uniform vec2 uSrcSize;
uniform float uSharpen;
varying vec2 vUv;
vec4 crWeights(float t) {
  float t2 = t * t;
  float t3 = t2 * t;
  return vec4(-0.5 * t3 + t2 - 0.5 * t, 1.5 * t3 - 2.5 * t2 + 1.0, -1.5 * t3 + 2.0 * t2 + 0.5 * t, 0.5 * t3 - 0.5 * t2);
}
vec3 tap(vec2 texel) { return texture2D(tSrc, texel / uSrcSize).rgb; }
vec3 catmullRom(vec2 p, out vec3 lo, out vec3 hi) {
  vec2 c1 = floor(p - 0.5) + 0.5;
  vec2 f = p - c1;
  vec4 wx = crWeights(f.x);
  vec4 wy = crWeights(f.y);
  vec2 w12 = vec2(wx.y + wx.z, wy.y + wy.z);
  vec2 o12 = c1 + vec2(wx.z, wy.z) / w12;
  vec3 xs = vec3(c1.x - 1.0, o12.x, c1.x + 2.0);
  vec3 ys = vec3(c1.y - 1.0, o12.y, c1.y + 2.0);
  vec3 kx = vec3(wx.x, w12.x, wx.w);
  vec3 ky = vec3(wy.x, w12.y, wy.w);
  vec3 c = vec3(0.0);
  for (int j = 0; j < 3; j++) {
    for (int i = 0; i < 3; i++) c += tap(vec2(xs[i], ys[j])) * kx[i] * ky[j];
  }
  vec3 a = tap(c1);
  vec3 b = tap(c1 + vec2(1.0, 0.0));
  vec3 d = tap(c1 + vec2(0.0, 1.0));
  vec3 e = tap(c1 + vec2(1.0, 1.0));
  lo = min(min(a, b), min(d, e));
  hi = max(max(a, b), max(d, e));
  return clamp(c, lo, hi);
}
float ign(vec2 p) {
  return fract(52.9829189 * fract(dot(p, vec2(0.06711056, 0.00583715))));
}
void main() {
  vec2 p = vUv * uSrcSize;
  vec3 lo;
  vec3 hi;
  vec3 c = catmullRom(p, lo, hi);
  if (uSharpen > 0.0) {
    vec3 n = tap(p + vec2(0.0, 1.0));
    vec3 s = tap(p - vec2(0.0, 1.0));
    vec3 e = tap(p + vec2(1.0, 0.0));
    vec3 w = tap(p - vec2(1.0, 0.0));
    vec3 mn = min(c, min(min(n, s), min(e, w)));
    vec3 mx = max(c, max(max(n, s), max(e, w)));
    vec3 amp = sqrt(clamp(min(mn, 1.0 - mx) / max(mx, vec3(1e-4)), 0.0, 1.0));
    vec3 k = -amp * uSharpen / 5.0;
    c = clamp((c + k * (n + s + e + w)) / (1.0 + 4.0 * k), 0.0, 1.0);
  }
  c += (ign(gl_FragCoord.xy) - 0.5) / 255.0;
  gl_FragColor = vec4(c, 1.0);
  gl_FragDepthEXT = texture2D(tDepth, vUv).x;
}`;
