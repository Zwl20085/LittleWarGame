import { GROUND_LAYER_COUNT, layerIndex } from './groundLayers';
import { GLSL_PLAN } from './planLayout';
import { MAX_SLOTS } from './scarMap';

/**
 * Declarations and helper functions of the 5.0 ground shader (groundShader.ts has the main body).
 * No local arrays with dynamic indices: weights, tints and the top-two layers live in scalars and
 * uniform arrays only, so the fragment stays in registers.
 */

export const LAYER = {
  grass: layerIndex('grass'), stubble: layerIndex('stubble'), plough: layerIndex('plough'), road: layerIndex('road'),
  forest: layerIndex('forest'), gravel: layerIndex('gravel'), mud: layerIndex('mud'), rock: layerIndex('rock'), churn: layerIndex('churn'),
} as const;

const N = GROUND_LAYER_COUNT;

/**
 * Metres per pixel from which the ground draws the cheap far path (ppm < ~1.8). Below that the
 * near path's detail has faded to the layer means anyway (sampleLayer), so the switch is quiet.
 */
// 0.45 since 2026-12-09 (was 0.55): with the far path matching the near path's per-field colour,
// the near path's detail is dropped a little sooner (-0.22 ms at mid measured with the match on).
// `?gfar=0.55` (terrainView) restores the old threshold.
export const GROUND_FAR_MPP = 0.45;

/** Linear colours of a crater's pale dry rim, its thrown-subsoil apron and its damp, dark bowl. */
export const SCAR_TINTS = { rim: [0.36, 0.285, 0.195], apron: [0.27, 0.2, 0.135], bowl: [0.12, 0.086, 0.058] } as const;

const v3 = (c: readonly number[]): string => `vec3(${c.map((x) => x.toFixed(4)).join(', ')})`;

export const GROUND_VERT_PARS = /* glsl */ `
attribute vec4 aGroundA;
attribute vec4 aGroundB;
varying vec4 vGA;
varying vec4 vGB;
`;

export const GROUND_VERT_MAIN = /* glsl */ `
vGA = aGroundA;
vGB = aGroundB;
`;

export const GROUND_FRAG_PARS = /* glsl */ `
uniform vec2 uFineFade;
uniform sampler2DArray uGAlb;
uniform sampler2DArray uGNor;
uniform vec3 uLayerTint[${N}];
uniform vec3 uLayerInvMean[${N}];
uniform float uLayerScale[${N}];
uniform float uLayerBump[${N}];
uniform float uLayerRough[${N}];
uniform float uLayerContrast[${N}];
uniform float uLayerDir[${N}];
uniform float uFieldLayer[6];
uniform float uScarOn;
uniform sampler2D uScarC;
uniform vec4 uScarCXf;
uniform sampler2D uScarF;
uniform vec4 uScarFXf;
uniform vec2 uScarFTexel;
uniform vec2 uSlotTile[${MAX_SLOTS}];
uniform sampler2D uPlan;
/** 1 / (plan width in metres), 1 / (plan depth in metres), texel (m), 0. */
uniform vec4 uPlanXf;
varying vec4 vGA;
varying vec4 vGB;
vec2 gGrad;
float gRough;
vec4 gScar;
float gNoise;

const vec3 SCAR_RIM = ${v3(SCAR_TINTS.rim)};
const vec3 SCAR_APRON = ${v3(SCAR_TINTS.apron)};
const vec3 SCAR_BOWL = ${v3(SCAR_TINTS.bowl)};
const float SCAR_FLAT = 128.0 / 255.0;
${GLSL_PLAN}

// Value noise on two rotated lattices: no axis-aligned blocks when thresholded.
float rnoise(vec2 p) {
  return vnoise(mat2(0.866, -0.5, 0.5, 0.866) * p) * 0.6 + vnoise(mat2(0.342, 0.94, -0.94, 0.342) * p * 1.93 + 7.1) * 0.4;
}

// Value noise with its slope: (value, d/dx, d/dy). vnoise's lattice, no more hashes than one vnoise.
vec3 vnoiseD(vec2 p) {
  vec2 i = floor(p), f = fract(p);
  vec2 u = f * f * (3.0 - 2.0 * f), du = 6.0 * f * (1.0 - f);
  float a = hash12(i), b = hash12(i + vec2(1.0, 0.0)), c = hash12(i + vec2(0.0, 1.0)), d = hash12(i + vec2(1.0, 1.0));
  float k = a - b - c + d;
  return vec3(a + (b - a) * u.x + (c - a) * u.y + k * u.x * u.y, du * vec2(b - a + k * u.y, c - a + k * u.x));
}

// Crisp, irregular threshold of a smooth 0..1 weight; n is breakup noise.
// The edge width follows the pixel footprint (no derivatives: the masks sit in branches).
float gMpp;
float crisp(float v, float n) {
  float x = v + (n - 0.5) * 0.6 * min(1.0, v * 4.0) * min(1.0, (1.0 - v) * 4.0 + 0.25);
  float w = 0.04 + gMpp * 0.12;
  return smoothstep(0.5 - w, 0.5 + w, x);
}

// Scar map tap with forward-difference slope (R: SCAR_FLAT = undisturbed, 1 unit = 2 m).
vec4 scarTap(sampler2D t, vec2 uv, float texelUv, float texelM, float lod, out vec2 grad) {
  vec4 c = textureLod(t, uv, lod);
  float s = texelUv * exp2(lod);
  float hx = textureLod(t, uv + vec2(s, 0.0), lod).r;
  float hz = textureLod(t, uv + vec2(0.0, s), lod).r;
  grad = (vec2(hx, hz) - c.r) * 2.0 / (texelM * exp2(lod));
  return c;
}

vec4 scarNear(vec2 wp, float mpp, out vec2 grad) {
  float fk = uScarFXf.w;
  bool fine = false;
  if (fk > 0.0) {
    vec2 tile = floor(wp / uScarFXf.y);
    float n = uScarFXf.z;
    int slot = int(mod(tile.y, n) * n + mod(tile.x, n));
    fine = all(equal(uSlotTile[slot], tile));
  }
  vec4 s = vec4(SCAR_FLAT, 0.0, 0.0, 0.0);
  grad = vec2(0.0);
  // Most ground is untouched: one tap of a coarse mip (~14 m footprint) says so and skips the
  // three detailed taps. The mips trail new marks by up to 0.5 s (hidden under the blast).
  vec4 probe = textureLod(uScarC, wp * uScarCXf.xy, 4.0);
  if (probe.g + probe.b + probe.a < 0.002 && abs(probe.r - SCAR_FLAT) < 0.004) return s;
  if (fine && fk >= 1.0) {
    // Fully on the fine level: the coarse taps would be mixed away.
    s = scarTap(uScarF, wp * uScarFXf.x, uScarFTexel.y, uScarFTexel.x, 0.0, grad);
  } else {
    float lodC = max(0.0, log2(mpp / uScarCXf.z));
    s = scarTap(uScarC, wp * uScarCXf.xy, uScarCXf.w, uScarCXf.z, lodC, grad);
    if (fine) {
      vec2 gf;
      vec4 f = scarTap(uScarF, wp * uScarFXf.x, uScarFTexel.y, uScarFTexel.x, 0.0, gf);
      s = mix(s, f, fk);
      grad = mix(grad, gf, fk);
    }
  }
  return s;
}

// Detail slope (dh/dx, dh/dz in world axes) from a packed normal texel sampled along axes au, av.
vec2 layerGrad(vec3 nh, vec2 au, vec2 av, float bump) {
  vec2 n = nh.rg * 2.0 - 1.0;
  float ny = sqrt(max(0.05, 1.0 - dot(n, n)));
  vec2 g = -n / ny * bump;
  return au * g.x + av * g.y;
}

// Keep the strongest two of the layer weights (w1 >= w2).
void top2(float w, int i, inout float w1, inout int i1, inout float w2, inout int i2) {
  if (w > w1) { w2 = w1; i2 = i1; w1 = w; i1 = i; }
  else if (w > w2) { w2 = w; i2 = i; }
}

// A field as the ground shader needs it, from the plan's field info byte (texelFetch).
struct Field { vec3 col; int layer; vec2 p; vec2 u; vec2 v; };
Field fieldFromPlan(float info, vec2 wp) {
  Field f;
  int b = int(info * 255.0 + 0.5);
  int ci = b - (b / 8) * 8;
  bool across = (b / 8) - ((b / 8) / 2) * 2 == 1;
  float ang = planAngle(float(b / 16));
  f.col = uFieldCols[0];
  float fl = uFieldLayer[0];
  for (int i = 1; i < 6; i++) if (i == ci) { f.col = uFieldCols[i]; fl = uFieldLayer[i]; }
  f.layer = int(fl + 0.5);
  float ca = cos(ang), sa = sin(ang);
  vec2 p = vec2(ca * wp.x + sa * wp.y, -sa * wp.x + ca * wp.y);
  vec2 ax = vec2(ca, sa), az = vec2(-sa, ca);
  f.p = across ? p : p.yx;
  f.u = across ? ax : az;
  f.v = across ? az : ax;
  return f;
}

// Albedo and slope of layer i at q (axes au, av; world derivatives sdx, sdy), faded to the
// layer mean by pixel footprint: fine detail while a tile spans enough pixels, a larger rotated
// sample for mid-distance breakup (not for row layers), the mean beyond.
void sampleLayer(int i, vec2 q, vec2 au, vec2 av, vec2 sdx, vec2 sdy, float mpp, float nA, out vec3 alb, out vec2 grad, out float h) {
  float sc = uLayerScale[i];
  vec3 mean = 1.0 / uLayerInvMean[i];
  float ppt = 1.0 / (sc * mpp);
  bool rows = uLayerDir[i] > 0.5;
  // Fine detail close in; the large sample carries mid range. 6.0: the fade band is a uniform
  // (uFineFade, px/m: groundTiers.ts fineFadePpm; 4-8 on high and medium, 5.0's 9-14 on low).
  // Fades by absolute zoom (ppm), not by tile size: photographic tiles are 1.3-3 m, procedural 4-10 m.
  float ppm = 1.0 / max(mpp, 1e-4);
  float kFine = rows ? smoothstep(70.0, 130.0, ppt) : smoothstep(uFineFade.x, uFineFade.y, ppm);
  // Close in, the fine detail carries the variation itself: the large sample is skipped.
  float kLarge = rows ? 0.0 : smoothstep(1.5, 3.7, ppm) * (1.0 - smoothstep(0.6, 0.95, kFine));
  float c = uLayerContrast[i];
  alb = mean;
  grad = vec2(0.0);
  h = 0.5;
  vec2 gx = vec2(dot(au, sdx), dot(av, sdx)) * sc;
  vec2 gy = vec2(dot(au, sdy), dot(av, sdy)) * sc;
  if (kFine > 0.0) {
    vec3 uv = vec3(q * sc, float(i));
    // Row layers: a little extra blur (mip bias) so rows never alias.
    float b = rows ? 1.6 : 1.0;
    vec3 a = textureGrad(uGAlb, uv, gx * b, gy * b).rgb;
    vec3 nh = textureGrad(uGNor, uv, gx * b, gy * b).rgb;
    alb += (a - mean) * c * kFine;
    grad = layerGrad(nh, au, av, uLayerBump[i]) * kFine;
    h = mix(0.5, nh.b, kFine);
  }
  if (kLarge > 0.0) {
    vec2 qr = mat2(0.8, -0.6, 0.6, 0.8) * q * 0.137 + 17.3;
    vec3 a2 = textureGrad(uGAlb, vec3(qr * sc, float(i)), gx * 0.137, gy * 0.137).rgb;
    alb += (a2 - mean) * c * 0.55 * kLarge * (0.6 + 0.8 * nA);
  }
}

// Tint of layer i: the table tint, the terrain vertex colour (grass, rock), or overrides.
vec3 tintOf(int i, vec3 vcol, int fieldL, vec3 fieldTint, float useField, vec3 hedgeTint, float useHedge, vec3 churnTint) {
  vec3 t = uLayerTint[i].r < 0.0 ? vcol : uLayerTint[i];
  if (i == ${LAYER.forest}) t = mix(mix(t, vcol, 0.35), hedgeTint, useHedge);
  if (i == ${LAYER.churn}) t = churnTint;
  if (i == fieldL) t = mix(t, fieldTint, useField);
  return t;
}
`;

/** The bake's field cell function (needs th() from terrainMaterial FRAG_PARS and GLSL_PLAN). */
export const GLSL_FIELD_CELL = /* glsl */ `
// Field patchwork (the bake's view): farm blocks (~260 m) keep one orientation (quantised to the
// plan's steps); per field a colour index, the row direction and the distances to the field edge
// and to the block edge. Shared by planBake.ts; the ground shader reads the result from the plan.
struct FieldCell { int ci; bool across; float q; float edge; float blockEdge; };
FieldCell fieldCell(vec2 wp) {
  FieldCell f;
  vec2 wq = wp + vec2(sin(wp.y / 230.0) * 9.0, sin(wp.x / 260.0) * 9.0);
  vec2 blk = floor(wq / 260.0);
  vec2 bf = fract(wq / 260.0) * 260.0;
  f.blockEdge = min(min(bf.x, 260.0 - bf.x), min(bf.y, 260.0 - bf.y));
  f.q = planQuant((th(blk + 17.0) - 0.5) * 1.6);
  float ang = planAngle(f.q);
  float ca = cos(ang), sa = sin(ang);
  vec2 p = vec2(ca * wp.x + sa * wp.y, -sa * wp.x + ca * wp.y);
  float row = floor(p.y / 48.0);
  vec2 size = vec2(60.0 + 70.0 * th(vec2(row, 3.0) + blk), 48.0);
  p.x += th(vec2(row, 7.0) + blk) * size.x;
  vec2 cellId = floor(p / size);
  float hsh = th(cellId + blk * 7.0);
  f.ci = int(floor(hsh * 5.999));
  vec2 c = fract(p / size) * size;
  f.edge = min(min(c.x, size.x - c.x), min(c.y, size.y - c.y));
  f.across = hsh > 0.5;
  return f;
}

`;
