import { FAR_BODY } from './groundShader';
import { LAYER as L } from './groundShaderLib';
import { STREET_SCALE } from '../townPlan';

/**
 * Winter pass of the 5.0 ground shader. Compiled in only when the page's season is winter
 * (groundMaterial.ts; in summer the program is the summer text, byte for byte).
 *
 * The undisturbed cover and the packed share come from one bilinear tap of the baked snow map
 * (groundSnowMap.ts: `groundSnowAt` / `groundPackedAt` per 2.5 m texel, so shader and CPU accessor
 * agree by construction). Open ground is continuous snow; ground shows only where the map says the
 * cover is thin, and each cause breaks it in its own shape: soft canopy-sized patches under forest,
 * streaks down steep slopes, irregular furrow-top lines along field rows, fine ragged patches
 * elsewhere (hedge bases, banks). Edges are soft (1-3 m), with a thin wet rim only up close.
 * Packed ground (roads, town streets, around buildings) is grey-brown trodden snow with darker
 * wheel ruts. The war: crater bowls and trails are bare; thrown soil and soot darken the snow over
 * the ejecta, linearly in the scar data (no thresholds, so its texels never show as polygons).
 *
 * Kept lean: the near path's layer work is skipped where the snow hides the ground fully
 * (SNOW_HOOKS), and only three values stay alive across it (registers).
 */

const f = (v: number): string => v.toFixed(4);
const v3 = (c: readonly number[]): string => `vec3(${c.map(f).join(', ')})`;

/** Linear albedos: snow (kept under ~0.85 so the tonemapper holds detail), packed snow, slush, thrown soil. */
export const SNOW_TINTS = { snow: [0.74, 0.76, 0.8], packed: [0.36, 0.365, 0.375], slush: [0.2, 0.175, 0.15], ejecta: [0.2, 0.15, 0.1] } as const;

export const SNOW_FRAG_PARS = /* glsl */ `
uniform sampler2D uSnowMap;
uniform vec4 uSnowXf;
uniform sampler2D uSnowNoise;
const vec2 SNOW_WIND = vec2(0.864, 0.503);
const vec3 SNOW_ALB = ${v3(SNOW_TINTS.snow)};
const vec3 SNOW_PACKED = ${v3(SNOW_TINTS.packed)};
const vec3 SNOW_SLUSH = ${v3(SNOW_TINTS.slush)};
const vec3 SNOW_EJECTA = ${v3(SNOW_TINTS.ejecta)};
// Winter ground showing through: dead, straw-coloured grass and dull earth (no summer green).
vec3 snowDead(vec3 c) {
  float l = dot(c, vec3(0.2126, 0.7152, 0.0722));
  float green = clamp((c.g - max(c.r, c.b)) * 12.0, 0.0, 1.0);
  return mix(mix(vec3(l), c, 0.7), mix(vec3(l), c, 0.4) * vec3(1.1, 1.0, 0.82), green);
}
// The snow map at an explicit level of detail from the pixel footprint (texel in uSnowXf.z).
vec4 snowMapAt(vec2 p, float mpp) {
#ifdef SNOW_DBG_NO_MAP
  return vec4(0.9, 0.0, 0.5, 1.0);
#else
  return textureLod(uSnowMap, p * uSnowXf.xy, max(0.0, log2(mpp / uSnowXf.z)));
#endif
}
// The snow noise with an explicit level of detail from the pixel footprint (safe inside branches).
vec4 snowN(vec2 uv, float tileM, float mpp) {
  return textureLod(uSnowNoise, uv, max(0.0, log2(mpp * 256.0 / tileM)));
}
// Close in: irregular furrow-top / stubble lines along the field's rows (plan direction), as a
// noise value 0..1 to threshold against; 0.5 (neutral) off plough and stubble.
float snowRowNoise(vec2 p, float m) {
  vec4 pn = texelFetch(uPlan, clamp(ivec2(p / uPlanXf.z), ivec2(0), textureSize(uPlan, 0) - 1), 0);
  int info = int(pn.g * 255.0 + 0.5);
  int ci = info - (info / 8) * 8;
  float fl = uFieldLayer[0];
  for (int i = 1; i < 6; i++) if (i == ci) fl = uFieldLayer[i];
  int layer = int(fl + 0.5);
  if (layer != ${L.plough} && layer != ${L.stubble}) return 0.5;
  Field fd = fieldFromPlan(pn.g, p);
  float per = layer == ${L.plough} ? 0.66 : 0.5;
  // 16 noise cells per tile: lines one row apart across, broken every ~10 m along.
  float n = textureLod(uSnowNoise, vec2(fd.p.x / 160.0, fd.p.y / (16.0 * per)) + 0.61, 0.0).r;
  return mix(0.5, n, smoothstep(4.0, 8.0, per / max(m, 1e-4)));
}
`;

/** Cover (baked), the waterline, the bare war ground (bowls and trails). */
const COVER = /* glsl */ `
vec2 sP = vWPos.xz;
float sM = gMpp;
// Far path (overview): the map's mean cover only. Near: one tileable noise (16 cells per tile):
// fine patches ~3.4 m, ragged edges ~0.8 m; the map read at a point jittered by up to ~1.5 m so
// thresholds never trace its 2.5 m grid.
vec2 sNa = vec2(0.5);
float sNf = 0.5;
float sCov;
if (farG) sCov = snowMapAt(sP, sM).r;
else {
  sNa = snowN(sP / 55.0, 55.0, sM).rg;
  sNf = snowN(mat2(0.6, -0.8, 0.8, 0.6) * sP / 13.0 + 0.37, 13.0, sM).r;
  sCov = snowMapAt(sP + (vec2(sNf, sNa.r) - 0.5) * 3.0, sM).r;
}
#if !defined(SNOW_DBG_NO_EARLY) && !defined(SNOW_DBG_MINIMAL)
if (uShoreOn > 0.5 && vShore.x > -500.0) {
  float sDh = vWPos.y - vShore.x;
  sCov *= smoothstep(0.1, 0.45, sDh);
  // The lip: snow overhangs the top of the bank as a pale rim.
  sCov = min(1.0, sCov + 0.22 * smoothstep(0.35, 0.6, sDh) * (1.0 - smoothstep(0.8, 1.5, sDh)) * step(0.25, sCov));
}
// Crater bowls and vehicle / foot trails are bare (linear in the scar data: soft, no polygons).
// The bowl edge is jittered by the fine noise so it never follows the coarse scar texels.
sCov *= 1.0 - clamp(smoothstep(0.0, 0.35, -hS + (sNf - 0.5) * 0.25) + gScar.a * 1.1, 0.0, 1.0);
#endif
`;

/** Thaw shaped by its cause: canopy patches, slope streaks, row lines, fine patches elsewhere. */
const BREAKUP = /* glsl */ `
sAmt = sCov;
sRim = 0.0;
sRut = 0.0;
#if !defined(SNOW_DBG_NO_THAW) && !defined(SNOW_DBG_MINIMAL)
float sFarmK = smoothstep(0.35, 0.65, vFarm) * (1.0 - vGA.x);
// Patterns fade to the mean cover with distance; field rows sooner (they are fine).
// They are gone by mpp 0.5 (ppm 2): the overview's far program draws the mean cover, so the zoom
// across that threshold shows no step.
float sPatchK = 1.0 - mix(smoothstep(0.35, 0.5, sM), smoothstep(0.12, 0.3, sM), sFarmK);
if (!farG && sCov < 0.9 && sPatchK > 0.0) {
  float sCanopy = mix(snowN(sP / 110.0 + 0.71, 110.0, sM).g, snowN(sP / 190.0 + 0.43, 190.0, sM).r, sNa.r);
  vec2 sDn = normalize(vWNor.xz + vec2(1e-4, 0.0));
  // (streaks run down the wind, not down each pixel's own slope: metres from the map's corner times a direction that turns drew rings)
  float sStreak = snowN(vec2(dot(sP, SNOW_WIND) / 420.0, dot(sP, vec2(-SNOW_WIND.y, SNOW_WIND.x)) / 64.0) + 0.29, 64.0, sM).r;
  float sN = mix(sNa.g * 0.75 + sNf * 0.25, sCanopy * 0.8 + sNf * 0.2, vGA.x);
  float sWindward = smoothstep(0.1, -0.4, dot(sDn, SNOW_WIND));
  float sSteep = (1.0 - smoothstep(0.62, 0.82, vWNor.y)) * sWindward;
  // Sparse: a streak only where its noise is high (pushes the threshold up there, down elsewhere).
  sN = mix(sN, 0.25 + 0.75 * smoothstep(0.55, 0.8, sStreak), sSteep);
  if (sM < 0.16 && sFarmK > 0.0) sN = mix(sN, snowRowNoise(sP, sM), sFarmK);
  // Threshold spread so open cover (>= ~0.85) never breaks; mean bare share ~ 1 - cover.
  float sT = 0.45 + (sN - 0.5) * 0.8;
  float sPw = 0.08 + sM * 0.2;
  float sPatch = smoothstep(sT - sPw, sT + sPw, sCov);
  sRim = smoothstep(sT - sPw * 2.5, sT - sPw, sCov) * (1.0 - smoothstep(sT - sPw * 0.5, sT + sPw, sCov)) * (1.0 - smoothstep(0.05, 0.14, sM));
  sAmt = mix(sCov, sPatch, sPatchK);
}
if (!farG) {
  float sE = roadD - 2.3;
  sRut = exp(-sE * sE / 0.3) * (1.0 - smoothstep(3.5, 4.0, roadD)) * (1.0 - smoothstep(0.4, 0.9, sM));
  sAmt *= 1.0 - 0.45 * sRut;
}
#endif
`;

/** Snow colour over the dead winter ground: wind-formed tone, grain close in, warm sun, cool shade. */
const SHADE = /* glsl */ `
// Recomputed here rather than kept alive across the near path (registers).
vec2 sP = vWPos.xz;
float sM = gMpp;
vec4 sMapS = snowMapAt(sP, sM);
// The wind-formed tone is baked into the map (B: snowTone, ~55 m along the wind, ~16 m across).
float sTone = sMapS.b;
float sNf2 = farG ? 0.5 : snowN(mat2(0.6, -0.8, 0.8, 0.6) * sP / 13.0 + 0.37, 13.0, sM).r;
// Packed ground (roads, streets, around buildings) is packed snow, its edge broken over ~0.5-1.5 m.
float sPacked = smoothstep(0.25, 0.75, sMapS.g + (sNf2 - 0.5) * 0.45);
float sLines = 0.0, sJunc = 0.0;
if (!farG && vTown.z > 0.5) {
  // Town streets (FRAG_TOWN's distances): wheel and foot lines along the middle, slush at junctions.
  vec2 sQ = abs(fract(vTown.xy / vTown.z + 0.5) - 0.5) * vTown.z;
  float sD = min(sQ.x, sQ.y);
  sLines = (exp(-(sD - 0.9) * (sD - 0.9) / 0.06) + exp(-(sD - 2.3) * (sD - 2.3) / 0.06)) * (0.5 + 0.5 * sNf2) * (1.0 - smoothstep(0.25, 0.6, sM));
  sJunc = (1.0 - smoothstep(3.0, 8.0, max(sQ.x, sQ.y) * ${STREET_SCALE.toFixed(2)})) * smoothstep(-10.0, 0.0, vTown.w);
}
vec3 sCol = SNOW_ALB * (0.84 + 0.2 * sTone);
float sGrain = 0.0;
#if !defined(SNOW_DBG_NO_LIGHT) && !defined(SNOW_DBG_MINIMAL)
if (sM < 0.09) {
  // Fine grain (crystal sparkle as albedo and gloss jitter), faded before it can alias.
  sGrain = (textureLod(uSnowNoise, sP / 1.7 + 0.53, 0.0).r - 0.5) * (1.0 - smoothstep(0.03, 0.09, sM));
  sCol *= 1.0 + 0.08 * sGrain;
}
#if NUM_DIR_LIGHTS > 0
// Sun side slightly warm, faces turned away blue-grey (lights are sorted shadow casters first: [0] is the sun).
float sSun = dot(normalize((viewMatrix * vec4(vWNor, 0.0)).xyz), directionalLights[0].direction);
sCol *= mix(vec3(0.95, 0.97, 1.03), vec3(1.03, 1.0, 0.95), smoothstep(0.15, 0.85, sSun));
#endif
#endif
#if !defined(SNOW_DBG_NO_MIXES) && !defined(SNOW_DBG_MINIMAL)
vec3 sPk = SNOW_PACKED * (0.92 + 0.14 * sTone);
sPk = mix(sPk, SNOW_SLUSH * 1.6, sJunc * 0.55);
sPk = mix(sPk, SNOW_PACKED * 0.62, clamp(sLines, 0.0, 1.0) * 0.7);
sCol = mix(sCol, sPk, sPacked);
// The war over the snow: thrown soil and soot, broken by the fine noise; trodden slush on trails.
float sThrown = clamp(gScar.b * 1.1, 0.0, 1.0) * (0.55 + 0.45 * (farG ? 0.5 : snowN(sP / 9.0 + 0.2, 9.0, sM).r));
sCol = mix(sCol, mix(SNOW_EJECTA, SNOW_EJECTA * 1.7, smoothstep(0.02, 0.25, hS)), sThrown * 0.85);
sCol = mix(sCol, vec3(0.07, 0.065, 0.06), clamp(gScar.g, 0.0, 1.0) * 0.7);
sCol = mix(sCol, SNOW_SLUSH, max(sRut * 0.6, smoothstep(0.02, 0.4, gScar.a) * 0.6));
sCol = min(sCol, vec3(0.85));
float sBowl = smoothstep(0.1, 0.9, -hS + (sNf2 - 0.5) * 0.2);
#else
float sBowl = 0.0;
#endif
#if !defined(SNOW_DBG_NO_DEAD) && !defined(SNOW_DBG_MINIMAL)
vec3 sGround = snowDead(diffuseColor.rgb) * (1.0 - 0.3 * sRim) * (1.0 - 0.45 * sBowl);
#else
vec3 sGround = diffuseColor.rgb;
#endif
// Packed snow covers the street paving and kerbs (no summer setts or outlines under it).
float sAmtF = max(sAmt, sPacked * 0.92);
diffuseColor.rgb = mix(sGround, sCol, sAmtF);
// Snow buries the relief below it (layers and scar rays): only a tenth of its slope shows through.
#if !defined(SNOW_DBG_NO_RELIEF) && !defined(SNOW_DBG_MINIMAL)
gGrad *= 1.0 - 0.9 * sAmtF;
gRough = mix(gRough, 0.8 - 0.25 * max(sGrain, 0.0), sAmtF);
#endif
`;

/**
 * Winter hooks into the ground body (groundShader.ts groundFragMain). The winter ground replaces
 * the summer near path instead of adding to it: cover and thaw are worked out first; ground the
 * snow does not hide fully takes the far path's colour (no layer taps), and only the `full` variant
 * (close zoom) keeps the textured near path, for pixels the snow leaves partly bare. The `lite`
 * variant (overview and mid zoom) has no near path at all (dead code, compiled out). Only sAmt,
 * sRim and sRut stay alive across the body.
 */
export type SnowVariant = 'far' | 'lite' | 'full';

/**
 * The program a camera zoom asks for: `far` below `farPpm`, `full` from `fullPpm`, `lite` between;
 * each threshold has a band of hysteresis (+/- 0.25 ppm at `farPpm`, +/- 0.5 at `fullPpm`) so a
 * zoom resting on it does not flip programs.
 */
export function nextSnowVariant(cur: SnowVariant, ppm: number, farPpm: number, fullPpm: number): SnowVariant {
  if (ppm >= fullPpm + 0.5) return 'full';
  if (ppm <= farPpm - 0.25) return 'far';
  if (ppm >= farPpm + 0.25 && ppm <= fullPpm - 0.5) return 'lite';
  return cur;
}

/**
 * The `far` variant (overview zoom, round 5): every pixel takes the summer body's far path (the hook
 * sets `farG`), so the snow pass is one map tap and one mix: cover (minus bowls and trails), packed
 * share and the baked tone, over the far ground made winter-dead. The thaw breakup, the sun tint, the
 * war mixes and grain are left out: at about one pixel per metre they are invisible, and they were
 * what the overview paid for.
 */
const FAR_EARLY = /* glsl */ `float sAmt, sRim = 0.0, sRut = 0.0;
farG = true;
sAmt = snowMapAt(vWPos.xz, gMpp).r * (1.0 - clamp(smoothstep(0.0, 0.35, -hS) + gScar.a * 1.1, 0.0, 1.0));
`;

const FAR_SHADE = /* glsl */ `
vec4 sMapS = snowMapAt(vWPos.xz, gMpp);
float sPacked = smoothstep(0.25, 0.75, sMapS.g);
vec3 sCol = mix(SNOW_ALB * (0.84 + 0.2 * sMapS.b), SNOW_PACKED * (0.92 + 0.14 * sMapS.b), sPacked);
float sAmtF = max(sAmt, sPacked * 0.92);
diffuseColor.rgb = mix(snowDead(diffuseColor.rgb), sCol, sAmtF);
gGrad *= 1.0 - 0.9 * sAmtF; // (as SHADE: a snowy crag is as smooth from afar as from near)
gRough = mix(gRough, 0.8, sAmtF);
`;

export function snowHooks(v: SnowVariant): { readonly early: string; readonly nearIf: string; readonly hidden: string } {
  if (v === 'far') return { early: FAR_EARLY, nearIf: 'false', hidden: '' };
  return {
    early: `float sAmt, sRim, sRut;\n{\n${COVER}${BREAKUP}}\n`,
    nearIf: v === 'full' ? 'sAmt < 0.985' : 'false',
    hidden: `${FAR_BODY}gGrad = vec2(0.0);\ngRough = 0.95;\n`,
  };
}

/** The shading half of a variant, after the shore term (cover and thaw came from its early hook). */
export function snowFrag(v: SnowVariant): string {
  return `{\n${v === 'far' ? FAR_SHADE : SHADE}}\n`;
}

/** The shading half of the lite and full variants. */
export const SNOW_FRAG = snowFrag('full');
