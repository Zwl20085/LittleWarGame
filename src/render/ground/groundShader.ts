import { GROUND_FAR_MPP, LAYER as L } from './groundShaderLib';

export { GROUND_FAR_MPP, GROUND_FRAG_PARS, GROUND_VERT_MAIN, GROUND_VERT_PARS } from './groundShaderLib';

/**
 * Main body of the 5.0 ground ("Scorched Ground"), injected after the vertex colour and before
 * the 4.x town streets and territory wash (terrainMaterial.ts). Needs `mpp`, `roadD`, `flatK`
 * from FRAG_PRELUDE.
 *
 * Near path: painter-style masks give a weight per layer (scar churn and wear, road, the baked
 * static pair of ground type and base ground, fields with crop, verge and hedge); the strongest
 * two layers are sampled (detail faded by pixel footprint, sampleLayer) and height-blended. Slopes
 * from the layers, road ruts and ditch, and the scar map tilt the shading normal.
 * Far path (overview): vertex colour, field tint, soft road and forest tints, one scar tap.
 */

const FAR = GROUND_FAR_MPP.toFixed(2);

/** The shared prologue: scar tap, noise and the scar's distance falloff. */
const PROLOGUE = /* glsl */ `
vec3 vcol = diffuseColor.rgb;
vec2 wp = vWPos.xz;
gMpp = mpp;
bool farG = mpp >= ${FAR};
vec2 scarGrad = vec2(0.0);
gScar = vec4(SCAR_FLAT, 0.0, 0.0, 0.0);
if (uScarOn > 0.5) {
  if (farG) gScar = textureLod(uScarC, wp * uScarCXf.xy, max(0.0, log2(mpp / uScarCXf.z)));
  else gScar = scarNear(wp, mpp, scarGrad);
}
// Ruts and worn ground fade with distance so the overview stays a readable map: the tracks of columns stay in sight up to
// the height battles are led from.
float scarFar = 1.0 - 0.6 * smoothstep(0.7, 2.0, mpp);
gScar.ba *= scarFar;
float hS = (gScar.r - SCAR_FLAT) * 2.0;
// Churned ground from afar: how much of the soil's own colour the ground takes (both paths). A rut is narrower than a texel
// there, so its share is lifted to keep the line.
float farChurn = clamp(gScar.b * 1.7, 0.0, 1.0) * 0.88;
// How fast the churn channel changes per pixel (outside all branches: defined derivatives).
float scarW = fwidth(gScar.b);
// Thrown subsoil on rims and aprons, damp dark earth down in the bowls.
// Where craters overlap (their wear adds up) the pale rims give way to mixed torn ground.
float rimPale = smoothstep(0.02, 0.25, hS) * (1.0 - smoothstep(0.3, 0.75, gScar.a));
// The bowl darkens toward its damp centre (deeper = darker).
vec3 churnTint = mix(mix(SCAR_APRON, SCAR_RIM, rimPale), SCAR_BOWL, max(smoothstep(0.0, 0.25, -hS) * 0.45, smoothstep(0.1, 1.1, -hS)));
churnTint *= 1.0 - 0.25 * smoothstep(0.4, 1.3, -hS);
// The lee wall of a bowl: cap the slope the scar map can give the shading normal (~30 deg).
scarGrad *= min(1.0, 0.6 / max(1e-4, length(scarGrad)));
float rd = roadD;
float rdAa = max(fwidth(rd), 0.02);
float nA = rnoise(wp * 0.31 + 3.1);
gNoise = nA;
float edgeN = (nA - 0.5) * 0.9;
float onRoad = 1.0 - smoothstep(3.75 + edgeN - rdAa, 3.75 + edgeN + rdAa, rd);
gScar.ba *= 1.0 - vec2(0.55, 0.4) * onRoad;
vec2 sdx = dFdx(wp), sdy = dFdy(wp);
float rdx = dFdx(rd), rdy = dFdy(rd);
gGrad = vec2(0.0);
gRough = 0.95;
`;

/** The static plan (planBake.ts): bilinear for the distance and balance fields, nearest for ids. */
const PLAN_READ = /* glsl */ `
vec4 planL = textureLod(uPlan, wp * uPlanXf.xy, 0.0);
vec4 planN = texelFetch(uPlan, clamp(ivec2(wp / uPlanXf.z), ivec2(0), textureSize(uPlan, 0) - 1), 0);
float dHedge = (planL.b - 0.5) * PLAN_DIST;
bool farmHere = vFarm > 0.02;
`;

/** Overview: no texture taps, no crisp borders. */
/**
 * The far path's ground colour (no texture taps): also the winter program's ground wherever the
 * near path is left out (groundFragMain hooks). FAR_PATH wraps it exactly as before.
 */
export const FAR_BODY_V1 = /* glsl */ `
  vec3 col = vcol;
  if (farmHere) {
    Field f = fieldFromPlan(planN.g, wp);
    float hedge = 1.0 - smoothstep(-0.5, 1.5, dHedge);
    float lum = dot(vcol, vec3(0.3, 0.59, 0.11)) / 0.32;
    col = mix(col, f.col * clamp(lum, 0.8, 1.12), vFarm * 0.8 * (1.0 - hedge));
    col = mix(col, mix(uHedge, vcol, 0.3), vFarm * 0.6 * hedge);
  }
  col = mix(col, mix(col, uLayerTint[${L.forest}], 0.65), vGA.x);
  col = mix(col, uLayerTint[${L.mud}], max(vGA.z, vGB.z) * 0.6);
  col = mix(col, uLayerTint[${L.road}], onRoad * 0.9);
  col = mix(col, churnTint, clamp(gScar.b * 1.2, 0.0, 1.0) * 0.8);
  col *= 1.0 - 0.12 * gScar.a;
  diffuseColor.rgb = col * (0.86 + 0.28 * vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 0.03 + 41.0));
`;

/**
 * The far path's colour, matched per field to the near path's mean (default since 2026-12-09;
 * FAR_BODY_V1 is the earlier one, `?gdbg=FAR_MATCH_OFF`): the crop at full strength over the near
 * path's farm mask (not vFarm x 0.8, which washed every field toward the pale vertex olive), the
 * near path's macro factor and flat-ground warm tint, and its meadow mottling on grass - meadow and
 * verges and green crop - on the plan's base-ground share only (as the near path: not on forest
 * floor, gravel, mud or rock). No texture taps. The ~10 m mottle is dropped at overview
 * (mpp > 0.75: under ~13 px a patch; it cost ~0.2 ms there). groundColor.ts mirrors this body.
 */
export const FAR_BODY = /* glsl */ `
  vec3 col = vcol;
  float farMeadow = 1.0;
  float farCrop = 0.0;
  if (farmHere) {
    Field f = fieldFromPlan(planN.g, wp);
    float hedge = 1.0 - smoothstep(-0.5, 1.5, dHedge);
    float lum = dot(vcol, vec3(0.3, 0.59, 0.11)) / 0.32;
    float mFar = smoothstep(0.35, 0.65, vFarm + (nA - 0.5) * 0.25);
    float cropFar = mFar * (1.0 - hedge);
    col = mix(col, f.col * clamp(lum, 0.8, 1.12), cropFar);
    col = mix(col, mix(uHedge, vcol, 0.3), vFarm * 0.6 * hedge);
    farMeadow = 1.0 - mFar;
    farCrop = f.layer == ${L.grass} ? cropFar : 0.0;
  }
  col = mix(col, mix(col, uLayerTint[${L.forest}], 0.65), vGA.x);
  col = mix(col, uLayerTint[${L.mud}], max(vGA.z, vGB.z) * 0.6);
  col = mix(col, uLayerTint[${L.road}], onRoad * 0.9);
  col = mix(col, churnTint, farChurn);
  col *= 1.0 - 0.22 * gScar.a;
  float macroF = vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 0.03 + 41.0) * 0.7 + nA * 0.3;
  col *= (0.84 + 0.32 * macroF) * mix(vec3(1.0), vec3(1.07, 1.03, 0.88), smoothstep(0.5, 0.85, macroF) * flatK);
  // Grass (and so its mottling) only on the plan's base-ground share, weighted as the near path
  // weighs it (WEIGHTS: wBase); typed ground - forest floor, gravel, mud, rock - takes the rest.
  int fmPair = int(planN.r * 255.0 + 0.5);
  int fmLo = fmPair - (fmPair / 16) * 16, fmHi = fmPair / 16;
  float fmEdge = 0.04 + mpp * 0.12;
  float fmK = fmLo == fmHi ? 1.0 : smoothstep(-fmEdge, fmEdge, (planL.a - 0.5) * 2.0 + (nA - 0.5) * 0.3);
  float fmBase = fmLo == PLAN_BASE ? fmK : fmHi == PLAN_BASE ? 1.0 - fmK : 0.0;
  float farGrass = clamp(farMeadow + farCrop, 0.0, 1.0) * fmBase;
  if (farGrass > 0.0) {
    float m1 = mpp < 0.75 ? vnoise(mat2(0.6, 0.8, -0.8, 0.6) * wp * 0.1 + 5.3) : 0.5;
    float m2 = vnoise(wp * 0.018 + 71.0);
    float dry = smoothstep(0.45, 0.85, m1 * 0.55 + m2 * 0.45);
    float damp = 1.0 - smoothstep(0.15, 0.55, m1 * 0.4 + m2 * 0.6);
    vec3 g = mix(col, col * vec3(1.22, 1.12, 0.72), dry);
    g = mix(g, g * vec3(0.68, 0.88, 0.66), damp);
    col = mix(col, g, farGrass);
  }
  diffuseColor.rgb = col;
`;

const FAR_PATH = `\nif (farG) {${FAR_BODY}}\n`;

/** Near path, part 1: layer weights (painter order, top first); static masks come from the plan. */
const WEIGHTS = /* glsl */ `
float nB = vnoise(mat2(0.866, -0.5, 0.5, 0.866) * wp * 1.37 + 7.7);
gNoise = nB;
float nE = nA * 0.6 + nB * 0.4;
float wGrass = 0.0, wStub = 0.0, wPlough = 0.0, wRoad = 0.0, wForest = 0.0, wGravel = 0.0, wMud = 0.0, wRock = 0.0, wChurn = 0.0;
float cover = 1.0;
vec2 extraGrad = vec2(0.0);
float extraDark = 1.0;
// Toward the far path churned and worn ground goes over to that path's soft tint (blend's last lines): ruts go on as lines, and no
// clump of them stands out where a slope still takes this path.
float farK = smoothstep(0.2, 0.4, mpp);
if (gScar.b + gScar.a > 0.004) {
  // Torn soil: solid where the scar is strong (bowls, grooves), a speckle of clods where it thins
  // out (crater aprons), so marks fade into the grass without an outline.
  float speck = vnoise(mat2(0.6, -0.8, 0.8, 0.6) * wp * 4.3 + 19.0);
  float cb = clamp(gScar.b * 1.15, 0.0, 1.0);
  // Edge widths follow the pixel footprint (scarW: the scar's change per pixel, from the prologue),
  // so thresholds never cut sharper than a pixel; the clod speckle (0.23 m cells) fades to its
  // mean coverage once a cell is under ~3 px, instead of aliasing into stipple.
  float solidW = max(0.09, scarW * 1.5);
  float solid = smoothstep(0.71 - solidW, 0.71 + solidW, cb + (nB - 0.5) * 0.15);
  float cellPx = 0.233 / max(mpp, 1e-4);
  float speckW = max(0.06, 0.25 * smoothstep(5.0, 2.0, cellPx));
  float speckle = smoothstep(speck - speckW, speck + speckW, cb * 0.95);
  float speckMean = smoothstep(0.05, 0.9, cb * 0.95);
  float mChurn = max(solid, mix(speckMean, speckle, smoothstep(2.0, 4.0, cellPx)) * smoothstep(0.05, 0.25, cb));
  mChurn *= 1.0 - farK;
  // Clods and a few pale stones in the bowls.
  if (hS < -0.08) {
    float st = vnoise(mat2(0.94, 0.34, -0.34, 0.94) * wp * 7.0 + 3.0);
    churnTint = mix(churnTint, vec3(0.42, 0.39, 0.34), smoothstep(0.8, 0.86, st) * 0.8 * smoothstep(2.0, 4.0, 0.143 / max(mpp, 1e-4)));
  }
  wChurn = mChurn; cover = 1.0 - mChurn;
  float mWear = crisp(clamp(gScar.a * 0.9, 0.0, 1.0), nB) * 0.85 * (1.0 - farK);
  wMud += mWear * cover; cover *= 1.0 - mWear;
  extraDark *= 1.0 - 0.24 * gScar.a;
}
float close = 1.0 - smoothstep(0.08, 0.25, mpp);
float roadCalm = 0.0;
if (rd < 12.0) {
  // 6.0: close in the road edge is a soft, ragged 0.5-1.5 m transition (the height blend breaks it
  // into grass and dirt), a grass strip grows down the middle, and the wheel ruts wander and
  // come and go along the road. Faded in from ~2.5 to ~6 px/m; the overview keeps the crisp band.
  float roadK = 1.0 - smoothstep(0.16, 0.4, mpp);
  float rEdge = 3.75 + edgeN + (nB - 0.5) * 0.8 * roadK;
  float rSoft = max(rdAa, (0.25 + 0.5 * nA) * roadK);
  float roadW = mix(onRoad, 1.0 - smoothstep(rEdge - rSoft, rEdge + rSoft, rd), roadK);
  float rAlong = rnoise(wp * 0.083 + 11.7);
  float strip = (1.0 - smoothstep(0.45, 1.3, rd + (nB - 0.5) * 0.9)) * smoothstep(0.2, 0.55, rAlong) * 0.85 * roadK;
  roadW *= 1.0 - strip;
  wRoad += roadW * cover; cover *= 1.0 - roadW;
  float det = sdx.x * sdy.y - sdx.y * sdy.x;
  vec2 gd = abs(det) > 1e-9 ? vec2(sdy.y * rdx - sdx.y * rdy, -sdy.x * rdx + sdx.x * rdy) / det : vec2(0.0);
  vec2 nd = gd / max(1e-4, length(gd));
  // Two worn wheel ruts on the carriageway (slopes, close only).
  float e = rd - 2.3 - (nA - 0.5) * 0.55;
  float rutK = 0.3 + 1.1 * smoothstep(0.2, 0.75, 1.0 - rAlong * 0.6 - nB * 0.4);
  float drut = 0.09 * 2.0 * e / 0.16 * exp(-e * e / 0.16) * rutK;
  // Ruts only: the old roadside ditch (a dark line ~6 m out) read as a drawn outline.
  extraGrad += nd * drut * roadW * close;
  extraDark *= 1.0 - 0.12 * rutK * exp(-e * e / 0.2) * roadW * close;
  // The stones lie loose between and beside the ruts; in them they are pressed into smooth earth.
  roadCalm = 0.3 + 0.55 * exp(-e * e / 0.5);
}
// Static pair: ground type against base ground, sharpened per pixel around the baked balance.
int pair = int(planN.r * 255.0 + 0.5);
int lo = pair - (pair / 16) * 16;
int hi = pair / 16;
float edgeW = 0.04 + mpp * 0.12;
float kLo = lo == hi ? 1.0 : smoothstep(-edgeW, edgeW, (planL.a - 0.5) * 2.0 + (nE - 0.5) * 0.3);
float wBase = lo == PLAN_BASE ? kLo : hi == PLAN_BASE ? 1.0 - kLo : 0.0;
float wType = 1.0 - wBase;
int typeId = lo == PLAN_BASE ? hi : lo;
float tw = wType * cover;
wForest += tw * float(typeId == ${L.forest});
wGravel += tw * float(typeId == ${L.gravel});
// Farm lanes (mud on worn ground: groundBlend.ts) are dry wheel tracks, not a strip of bog.
float laneK = smoothstep(0.2, 0.4, vGA.z) * smoothstep(0.1, 0.3, vGA.y) * 0.8;
float mudW = tw * float(typeId == ${L.mud});
wMud += mudW * (1.0 - laneK);
wRoad += mudW * laneK;
roadCalm = max(roadCalm, 0.45 * laneK);
wRock += tw * float(typeId == ${L.rock});
float mForest = tw * float(typeId == ${L.forest});
cover *= wBase;
vec2 fieldP = wp, fieldU = vec2(1.0, 0.0), fieldV = vec2(0.0, 1.0);
int fLayer = -1;
vec3 fieldTint = vec3(1.0);
vec3 hedgeTint = uHedge;
float useHedge = 0.0;
float mCrop = 0.0;
float vergeK = 0.0;
if (farmHere) {
  Field f = fieldFromPlan(planN.g, wp);
  fLayer = f.layer;
  fieldP = f.p; fieldU = f.u; fieldV = f.v;
  // Hedge and verge from the baked distance; ragged edges wander by up to ~0.6 m.
  float aE = 0.15 + mpp * 0.8;
  // The hedge band reaches ~0.35 m past the bushes: a rough bramble / grass skirt under them.
  float hedge = 1.0 - smoothstep(-aE, aE, dHedge - 0.35 + (nB - 0.5) * 1.2);
  float verge = (1.0 - smoothstep(0.85 - aE, 0.85 + aE, dHedge + (nA - 0.5) * 1.4)) * (1.0 - hedge);
  // The farm mask is a 4 m ramp: a soft, lightly broken edge (not paint splashes) into meadow.
  float mF = smoothstep(0.35, 0.65, vFarm + (nA - 0.5) * 0.25);
  mCrop = mF * (1.0 - hedge) * (1.0 - verge);
  float lum = dot(vcol, vec3(0.3, 0.59, 0.11)) / 0.32;
  // Harvester / drill swaths: broad light and dark bands along the rows (the direction hint).
  // Swath bands only on stubble and plough: on green crop (grass layer) they read as banding.
  // Swath bands only on straw-coloured stubble and on plough: never on green (grass-coloured) fields.
  bool greenField = f.layer == ${L.grass} || f.col.g > f.col.r * 1.02;
  float swathK = (greenField ? 0.0 : 0.04) * (1.0 - 0.6 * smoothstep(0.12, 0.45, mpp));
  float swath = 1.0 - swathK + swathK * smoothstep(-0.3, 0.3, sin(fieldP.y * 2.094 + 1.7 * vnoise(fieldP * 0.05)));
  fieldTint = f.col * clamp(lum, 0.8, 1.12) * swath;
  // Close in: ploughed ridges and stubble rows as relief along the field's rows (fieldV), faded
  // in from about 4 px per row so they never alias.
  bool ploughed = fLayer == ${L.plough};
  if ((ploughed || fLayer == ${L.stubble}) && mCrop > 0.0) {
    float period = ploughed ? 0.66 : 0.5;
    float kRows = smoothstep(4.0, 8.0, period / max(mpp, 1e-4)) * mCrop;
    if (kRows > 0.0) {
      float ph = fieldP.y * 6.2832 / period + 0.8 * vnoise(fieldP * 0.4);
      float amp = ploughed ? 0.06 : 0.02;
      extraGrad += fieldV * (amp * 6.2832 / period * cos(ph)) * kRows;
      extraDark *= 1.0 - (ploughed ? 0.1 : 0.06) * kRows * (0.5 - 0.5 * sin(ph));
    }
  }
  float cw = mCrop * cover;
  wGrass += cw * float(fLayer == ${L.grass});
  wStub += cw * float(fLayer == ${L.stubble});
  wPlough += cw * float(fLayer == ${L.plough});
  wForest += mF * hedge * cover;
  if (mF * hedge > mForest) { useHedge = 1.0; hedgeTint = mix(uHedge, vcol, 0.3) * (0.7 + 0.3 * nA); }
  // Verge: rank, slightly dry grass (the grass layer, a lighter tint) between hedge and crop.
  wGrass += mF * verge * cover;
  vergeK = mF * verge;
  extraDark *= 1.0 - mF * (1.0 - smoothstep(0.0, 3.5, dHedge)) * 0.1;
  cover *= 1.0 - mF;
}
wGrass += cover;
`;

/** Meadow flowers: white, yellow and red heads about 0.2 m wide, in drifts, on long grass off the crops and paths; close views only. */
const FLOWERS = /* glsl */ `
  float drift = smoothstep(0.5, 0.72, m1 * 0.6 + vnoise(wp * 0.21 + 33.0) * 0.4) * (1.0 - mCrop) * (1.0 - worn) * (1.0 - smoothstep(0.08, 0.17, mpp));
  if (drift > 0.01) {
    vec2 fc = floor(wp / 0.62);
    float fh = hash12(fc + 3.0);
    if (fh < 0.3 * drift) {
      vec2 at = (fc + 0.25 + 0.5 * vec2(hash12(fc + 11.0), hash12(fc + 23.0))) * 0.62;
      float kind = hash12(floor(wp * 0.05) + 9.0) + 0.35 * (fh / 0.3 - 0.5);
      vec3 petal = kind < 0.45 ? vec3(0.78, 0.76, 0.66) : kind < 0.8 ? vec3(0.8, 0.6, 0.12) : vec3(0.62, 0.12, 0.07);
      float r = 0.1 + 0.04 * hash12(fc + 5.0);
      groundCol = mix(groundCol, petal, (1.0 - smoothstep(r - mpp * 0.5, r + mpp * 0.7, distance(wp, at))) * grassShare * 0.85);
    }
  }
`;

/** Near path, part 2: the two strongest layers, sampled and height-blended. `leaf`: the season has flowers. */
const blend = (leaf: boolean): string => /* glsl */ `
float w1 = -1.0, w2 = -1.0;
int i1 = 0, i2 = 0;
top2(wGrass, ${L.grass}, w1, i1, w2, i2);
top2(wStub, ${L.stubble}, w1, i1, w2, i2);
top2(wPlough, ${L.plough}, w1, i1, w2, i2);
top2(wRoad, ${L.road}, w1, i1, w2, i2);
top2(wForest, ${L.forest}, w1, i1, w2, i2);
top2(wGravel, ${L.gravel}, w1, i1, w2, i2);
top2(wMud, ${L.mud}, w1, i1, w2, i2);
top2(wRock, ${L.rock}, w1, i1, w2, i2);
top2(wChurn, ${L.churn}, w1, i1, w2, i2);
w2 = max(w2, 0.0);
float useField = step(0.5, mCrop);
bool fa = i1 == fLayer && mCrop > 0.0;
bool fb = i2 == fLayer && mCrop > 0.0;
vec3 albA, albB;
vec2 gA, gB;
float hA, hB;
sampleLayer(i1, fa ? fieldP : wp, fa ? fieldU : vec2(1.0, 0.0), fa ? fieldV : vec2(0.0, 1.0), sdx, sdy, mpp, nA, albA, gA, hA);
albB = 1.0 / uLayerInvMean[i2]; gB = vec2(0.0); hB = 0.5;
if (w2 > 0.15 * w1) sampleLayer(i2, fb ? fieldP : wp, fb ? fieldU : vec2(1.0, 0.0), fb ? fieldV : vec2(0.0, 1.0), sdx, sdy, mpp, nA, albB, gB, hB);
if (i1 == ${L.road}) { albA = mix(albA, 1.0 / uLayerInvMean[i1], roadCalm); gA *= 1.0 - roadCalm; }
else if (i2 == ${L.road}) { albB = mix(albB, 1.0 / uLayerInvMean[i2], roadCalm); gB *= 1.0 - roadCalm; }
float sum = w1 + w2 + 1e-4;
float ta = w1 / sum + hA * 0.45, tb = w2 / sum + hB * 0.45;
float top = max(ta, tb) - 0.18;
float ba = max(ta - top, 0.0), bbw = max(tb - top, 0.0);
float kB = bbw / (ba + bbw + 1e-5);
vec3 vcolV = mix(vcol, vcol * vec3(1.1, 1.05, 0.85), vergeK);
vec3 colA = albA * tintOf(i1, vcolV, fLayer, fieldTint, useField, hedgeTint, useHedge, churnTint) * uLayerInvMean[i1];
vec3 colB = albB * tintOf(i2, vcolV, fLayer, fieldTint, useField, hedgeTint, useHedge, churnTint) * uLayerInvMean[i2];
vec3 groundCol = mix(colA, colB, kB);
float macro = vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 0.03 + 41.0) * 0.7 + nA * 0.3;
groundCol *= (0.84 + 0.32 * macro) * mix(vec3(1.0), vec3(1.07, 1.03, 0.88), smoothstep(0.5, 0.85, macro) * flatK);
// Meadow and green crop: large-scale mottling at two scales (~10 m and ~55 m) - dry, yellowed
// patches and deep damp green - over the photo detail, plus worn, dusty grass near hedges and roads.
float grassShare = (i1 == ${L.grass} ? 1.0 - kB : 0.0) + (i2 == ${L.grass} ? kB : 0.0);
if (grassShare > 0.0) {
  float m1 = vnoise(mat2(0.6, 0.8, -0.8, 0.6) * wp * 0.1 + 5.3);
  float m2 = vnoise(wp * 0.018 + 71.0);
  float dry = smoothstep(0.45, 0.85, m1 * 0.55 + m2 * 0.45);
  float damp = smoothstep(0.55, 0.15, m1 * 0.4 + m2 * 0.6);
  // Worn, thinning grass beside roads and hedges: strongest in the first 2-3 m, its outer edge
  // broken by noise so it never draws a line along the road.
  float wornEdge = (vnoise(wp * 0.45 + 3.7) - 0.5) * 3.0;
  float roadWorn = (1.0 - smoothstep(3.8, 7.5 + wornEdge, rd)) * (0.55 + 0.45 * vnoise(wp * 1.1 + 8.2));
  float worn = max(farmHere ? 1.0 - smoothstep(0.5, 4.0, dHedge) : 0.0, roadWorn) * 0.6;
  vec3 g = groundCol;
  g = mix(g, g * vec3(1.22, 1.12, 0.72), dry);
  g = mix(g, g * vec3(0.68, 0.88, 0.66), damp);
  g = mix(g, g * vec3(1.12, 1.05, 0.85), worn);
  g *= 0.84 + 0.32 * vnoise(wp * 0.33 + 9.1);
  // Close in the photo detail alone reads as a blur: blades lying in the wind's direction, in tussocks.
  float bladeK = 1.0 - smoothstep(0.07, 0.16, mpp);
  if (bladeK > 0.0) {
    float tuss = vnoise(wp * 1.7 + 27.0);
    float blade = vnoise(mat2(0.86, -0.51, 0.51, 0.86) * wp * vec2(9.5, 3.1) + tuss * 2.0);
    g *= 1.0 + bladeK * (1.0 - 0.6 * mCrop) * ((blade - 0.5) * 0.34 + (tuss - 0.5) * 0.24);
  }
  groundCol = mix(groundCol, g, grassShare);${leaf ? FLOWERS : ''}
}
diffuseColor.rgb = mix(groundCol, churnTint, farChurn * farK) * extraDark;
gGrad = mix(gA, gB, kB) + extraGrad + scarGrad * (1.0 - farK);
gRough = mix(uLayerRough[i1], uLayerRough[i2], kB);
`;

/**
 * Steep ground, over both paths (no texture taps, only where the slope shows rock): crags of three
 * sizes tilt the shading normal and darken the clefts between them, and stone breaks through the turf
 * by their relief instead of along the 4 m vertex grid. So a mountain side reads as rock from the
 * usual height, where the photo detail has faded. Each size fades out before it aliases.
 * Roads, tracks, thrown soil and stream beds stay as painted. In winter (`snow`) the same rock lies under
 * the snow: skipped where that covers it whole (groundSnowShader softens its tilt with the rest).
 * groundColor.ts leaves this out (nothing that asks it stands on cliffs).
 */
const crags = (snow: boolean): string => /* glsl */ `
float cragK = (1.0 - onRoad) * (1.0 - clamp(gScar.b * 1.2 + gScar.a, 0.0, 1.0)) * (1.0 - max(vGA.z, vGB.z));
if (vGB.x > 0.02 && cragK > 0.01${snow ? ' && sAmt < 0.985' : ''}) {
  float relief = 0.0;
  vec2 tilt = vec2(0.0);
  vec2 q = mat2(0.8, -0.6, 0.6, 0.8) * wp + 23.0;
  mat2 back = mat2(0.8, 0.6, -0.6, 0.8);
  float f = 0.034, amp = 2.6;
  for (int o = 0; o < 3; o++) {
    float k = 1.0 - smoothstep(0.12, 0.4, mpp * f);
    if (k > 0.0) {
      vec3 n = vnoiseD(q * f);
      // (0.36: the mean of the ridged noise, so rock keeps its share as the sizes fade out)
      relief += (0.36 - abs(2.0 * n.x - 1.0)) * k * (o == 0 ? 0.5 : 0.3);
      tilt -= back * n.yz * (sign(n.x - 0.5) * 2.0 * f * amp * k);
    }
    q = mat2(0.6, -0.8, 0.8, 0.6) * q + 11.0;
    back = back * mat2(0.6, 0.8, -0.8, 0.6);
    f *= 2.6;
    amp *= 0.4;
  }
  float broad = vnoise(wp * 0.011 + 5.5);
  float bare = smoothstep(0.14, 0.48, vGB.x + relief * 0.9 + (broad - 0.5) * 0.5);
  float lumA = clamp(dot(diffuseColor.rgb, vec3(0.3, 0.59, 0.11)) / max(0.02, dot(vcol, vec3(0.3, 0.59, 0.11))), 0.6, 1.4);
  vec3 stone = mix(vec3(0.175, 0.19, 0.185), vec3(0.255, 0.265, 0.24), broad) * (1.03 + 0.55 * relief);
  // Turf keeps the hollows and gentler ground; thin and dry where the rock is near.
  vec3 turf = mix(vec3(0.17, 0.225, 0.08), vec3(0.27, 0.27, 0.12), broad);
  diffuseColor.rgb = mix(diffuseColor.rgb, mix(mix(diffuseColor.rgb, turf * lumA, smoothstep(0.02, 0.2, vGB.x)), stone * lumA, bare), cragK);
  gGrad += tilt * (mix(0.35, 1.0, bare) * cragK);
}
`;

/**
 * Optional hooks into the main body (winter, groundSnowShader.ts): `early` runs after the plan read,
 * and `nearIf` gates the near path (pixels it leaves out take `hidden` instead: ground fully
 * under snow skips the layer weights and the blend). No hooks: the summer text, byte for byte.
 */
export interface GroundMainHooks {
  readonly early: string;
  readonly nearIf: string;
  readonly hidden: string;
}

export function groundFragMain(h?: GroundMainHooks): string {
  if (!h) return `${PROLOGUE}${PLAN_READ}${FAR_PATH}\nelse {\n${WEIGHTS}${blend(true)}}\n${crags(false)}`;
  return `${PROLOGUE}${PLAN_READ}${h.early}${FAR_PATH}\nelse if (${h.nearIf}) {\n${WEIGHTS}${blend(false)}}\nelse {\n${h.hidden}}\n${crags(true)}`;
}

export const GROUND_FRAG_MAIN = groundFragMain();

/** Scorch and crater shading over the finished ground colour (after the town streets). */
export const GROUND_FRAG_SCAR = /* glsl */ `
if (uScarOn > 0.5) {
  // Floor: no scar shading (soot, damp hollow) takes the ground below ~35 % of plain soil.
  float sootK = clamp(gScar.g * (0.75 + 0.5 * gNoise), 0.0, 1.0) * mix(1.0, 0.8, 1.0 - scarFar);
  diffuseColor.rgb *= mix(vec3(1.0), vec3(0.3, 0.27, 0.24), sootK * 0.8);
  // Damp, shaded hollows: rut grooves and crater bowls read darker than their rims.
  diffuseColor.rgb *= 1.0 - (0.08 * smoothstep(0.0, 0.12, -hS) + 0.12 * smoothstep(0.2, 1.0, -hS)) * scarFar;
  // Only where the war has marked the ground; the floor is 35 % of the thrown-soil (apron) tone.
  float floorLum = 0.35 * dot(SCAR_APRON, vec3(0.2126, 0.7152, 0.0722)) * smoothstep(0.0, 0.05, gScar.g + gScar.b + max(-hS, 0.0));
  float lumAfter = dot(diffuseColor.rgb, vec3(0.2126, 0.7152, 0.0722));
  if (lumAfter < floorLum && lumAfter > 1e-4) diffuseColor.rgb *= min(floorLum / lumAfter, 3.0);
  // Standing water in the deepest bowls: a little sheen (lower roughness), no extra darkening.
  float wet = smoothstep(0.9, 1.4, -hS);
  gRough = mix(min(1.0, gRough + 0.04 * sootK), 0.35, wet * 0.8);
}
`;

/** Detail slopes onto the shading normal (after normal_fragment_maps; `normal` is view space). */
export const GROUND_NORMAL = /* glsl */ `
{
  vec3 ng = normalize(vWNor);
  vec3 tx = normalize(vec3(1.0, 0.0, 0.0) - ng * ng.x);
  vec3 tz = cross(tx, ng);
  vec3 nw = normalize(ng - tx * gGrad.x - tz * gGrad.y);
  normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);
}
`;

export const GROUND_ROUGHNESS = /* glsl */ `
roughnessFactor = gRough;
`;

/**
 * The ground on the matte Lambert path keeps its glossy spots: standing water in crater bowls
 * (gRough 0.35), the wet shore film (0.36), snow crystal gloss (0.55-0.8). Where gRough < 0.7 each
 * direct light adds a normalised Blinn-Phong highlight with the dielectric F0 (0.04), its exponent
 * from the roughness as GGX would place it; dry ground (>= 0.7) skips it. Shadowed light arrives
 * already darkened (directLight.color), so the sheen stays out of shadow. Added after
 * lights_lambert_pars_fragment (Lambert's outgoing light omits directSpecular: added to diffuse).
 */
export const LAMBERT_GLOSS = /* glsl */ `
void RE_Direct_GroundGloss( const in IncidentLight directLight, const in vec3 geometryPosition, const in vec3 geometryNormal, const in vec3 geometryViewDir, const in vec3 geometryClearcoatNormal, const in LambertMaterial material, inout ReflectedLight reflectedLight ) {
  RE_Direct_Lambert( directLight, geometryPosition, geometryNormal, geometryViewDir, geometryClearcoatNormal, material, reflectedLight );
  if ( gRough < 0.7 ) {
    float a = gRough * gRough;
    float shin = 2.0 / max( a * a, 1e-4 ) - 2.0;
    vec3 h = normalize( directLight.direction + geometryViewDir );
    float nl = saturate( dot( geometryNormal, directLight.direction ) );
    float spec = 0.04 * ( shin + 8.0 ) / ( 8.0 * PI ) * pow( saturate( dot( geometryNormal, h ) ), shin );
    reflectedLight.directDiffuse += directLight.color * nl * spec * ( 1.0 - smoothstep( 0.6, 0.7, gRough ) );
  }
}
#undef RE_Direct
#define RE_Direct RE_Direct_GroundGloss
`;
