import { SNOW_TINTS } from '../ground/groundSnowShader';
import { FLOW } from './waterField';

/**
 * Winter ice (water stage 6): where the frozen river is snow, dusted, grey-white ice or dark clear
 * ice, as weights of the distance to the bank, the flow speed (fraction of FLOW.speed: FLOW.bankK
 * at a bank and all over a lake, up to 1 in the middle of a river) and the snow on the bank (the
 * ground's snow accessor). `iceWeights` is the CPU twin of the GLSL in ICE_GLSL (same constants).
 */
export const ICE = {
  /** Snow lip from the bank over the ice: full at the bank, gone past lip[1] m (noise shifts it). */
  lip: [0.4, 2.0],
  /** Bank-snow dusting on the ice, fading out over this distance from the bank (m). */
  dustReach: [0.8, 3.0],
  dustK: 0.75,
  /** Wind-blown drift streaks across the ice: share of the surface they may cover, at most. */
  driftCover: 0.33,
  /** Wind (toward x, z; the vegetation's gust direction): drifts run along it, within driftTurn. */
  wind: [0.864, 0.503],
  driftTurn: (25 * Math.PI) / 180,
  /** Wind-scoured bare ice against thin dusted snow: luminance contrast of the 5-30 m patches. */
  scourContrast: 0.07,
  /** Fine 0.3-1 m grain: amplitude, faded out between these pixel footprints (m per pixel). */
  grainK: 0.05,
  grainFade: [0.06, 0.25],
  /** Open-water leads: edge softness and the thin-ice rim outside them (m). */
  leadEdgeM: [0.3, 0.6],
  leadRimM: [1, 2],
  leadRim: [0.6, 0.65, 0.7],
  /** Share of the rim tone laid over the ice (half the pass-5 contrast). */
  leadRimK: 0.4,
  /** Wind streaks of dusted snow: cover, and the pixel footprints (m per pixel) they fade out over. */
  streakK: 0.35,
  streakFade: [0.05, 0.18],
  /** Dark clear ice: fast water (speed fraction) far enough from the bank (m). */
  clearSpeed: [0.85, 1.0],
  clearShore: [8, 18],
  /** Lakes: slow water (speed fraction at most about bankK) away from the bank (m). */
  lakeSpeed: [FLOW.bankK + 0.02, FLOW.bankK + 0.1],
  lakeShore: [3, 8],
  /** Snow cover over a lake before the wind sweeps patches bare. */
  lakeSnow: 0.85,
  /** Bank snow until the ground's accessor is known (its open-meadow cover). */
  fallbackBankSnow: 0.92,
  /** Ice body: blue-grey, 25-35 % darker in luminance than the snow beside it. */
  ice: [0.44, 0.51, 0.58],
  iceLight: [0.48, 0.55, 0.61],
  clearIce: [0.22, 0.28, 0.33],
  openWater: [0.04, 0.06, 0.07],
  crack: [0.8, 0.83, 0.87],
  snow: SNOW_TINTS.snow,
} as const;

function smooth(a: number, b: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - a) / (b - a)));
  return t * t * (3 - 2 * t);
}

export interface IceWeights {
  readonly lip: number;
  readonly dust: number;
  readonly clear: number;
  readonly lake: number;
}

/** Weights without the shader's noise (shoreD in m, speed as a fraction of FLOW.speed, bank snow 0..1). */
export function iceWeights(shoreD: number, speedFrac: number, bankSnow: number): IceWeights {
  const lake = (1 - smooth(ICE.lakeSpeed[0], ICE.lakeSpeed[1], speedFrac)) * smooth(ICE.lakeShore[0], ICE.lakeShore[1], shoreD);
  return {
    lip: 1 - smooth(ICE.lip[0], ICE.lip[1], shoreD),
    dust: bankSnow * ICE.dustK * (1 - smooth(ICE.dustReach[0], ICE.dustReach[1], shoreD)),
    clear: smooth(ICE.clearSpeed[0], ICE.clearSpeed[1], speedFrac) * smooth(ICE.clearShore[0], ICE.clearShore[1], shoreD) * (1 - lake),
    lake,
  };
}

/**
 * How much a bank is the lee bank for drifts (0..1): (gx, gz) points from the bank into the river;
 * full when the wind blows off the bank across the channel, none when it blows onto it or along.
 */
export function leeWeight(gx: number, gz: number): number {
  const l = Math.hypot(gx, gz);
  if (l < 1e-6) return 0;
  return smooth(0, 0.6, (gx * ICE.wind[0] + gz * ICE.wind[1]) / l);
}

/** Wind-streak weight at a pixel footprint of mpp metres: on at close and bank zoom, off at river-mid. */
export function streakFade(mpp: number): number {
  return 1 - smooth(ICE.streakFade[0], ICE.streakFade[1], mpp);
}

/** Fine grain weight at a pixel footprint of mpp metres: 1 close up, 0 where it would shimmer. */
export function grainFade(mpp: number): number {
  return 1 - smooth(ICE.grainFade[0], ICE.grainFade[1], mpp);
}

/** Drift streak direction (rad) for a slow noise value n in 0..1: the wind turned by up to driftTurn. */
export function driftAngle(n: number): number {
  return Math.atan2(ICE.wind[1], ICE.wind[0]) + (Math.min(1, Math.max(0, n)) - 0.5) * 2 * ICE.driftTurn;
}

/**
 * Mean ground snow on the bank: the river sheet's dry edge vertices (depth < 0 lie on the bank just
 * past the waterline) sampled through `snowAt`; the open-meadow fallback if there are none.
 */
export function bankSnowFrom(depths: ArrayLike<number>, xAt: (i: number) => number, zAt: (i: number) => number, snowAt: (x: number, z: number) => number, stride = 1): number {
  let s = 0;
  let n = 0;
  for (let i = 0; i < depths.length; i += stride) {
    if (depths[i] >= 0) continue;
    s += snowAt(xAt(i), zAt(i));
    n++;
  }
  return n ? s / n : ICE.fallbackBankSnow;
}

const f = (x: number): string => x.toFixed(4);
const v3 = (c: readonly number[]): string => `vec3(${c.map(f).join(', ')})`;

/** Value noise and fbm for the ice (world metres in, 0..1 out); no texture, so nothing repeats. */
export const ICE_GLSL_PARS = /* glsl */ `
uniform float uBankSnow;
float iceHash(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float iceNoise(vec2 p) {
  vec2 i = floor(p); vec2 u = fract(p); u = u * u * (3.0 - 2.0 * u);
  return mix(mix(iceHash(i), iceHash(i + vec2(1.0, 0.0)), u.x), mix(iceHash(i + vec2(0.0, 1.0)), iceHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
float iceFbm(vec2 p) {
  // Each octave turned (about 37 and 74 degrees) so the value-noise grid leaves no straight edges.
  return iceNoise(p) * 0.55 + iceNoise(mat2(0.8, 0.6, -0.6, 0.8) * p * 2.07 + 3.1) * 0.3 + iceNoise(mat2(0.28, 0.96, -0.96, 0.28) * p * 4.11 + 7.7) * 0.15;
}
// Bilinear without the smooth fade: piecewise-linear, so a crack warped by it bends at kinks.
float iceNoiseLin(vec2 p) {
  vec2 i = floor(p); vec2 u = fract(p);
  return mix(mix(iceHash(i), iceHash(i + vec2(1.0, 0.0)), u.x), mix(iceHash(i + vec2(0.0, 1.0)), iceHash(i + vec2(1.0, 1.0)), u.x), u.y);
}
`;

/**
 * Ice colour (vec3 iceCol) and snow cover (float iceCover, 0..1) at world p, from shoreD, speed
 * (m/s), the pixel footprint mpp and the detail fade; ICE weights as iceWeights plus noise.
 */
export const ICE_GLSL = /* glsl */ `
float sf = speed / ${f(FLOW.speed)};
float nBig = iceFbm(p * 0.045);
float nSmall = iceNoise(p * 0.31);
vec2 fperp = vec2(-fdir.y, fdir.x);
// Snow at the bank: a 1-3 m irregular lip and the bank's dusting just past it.
float lipD = shoreD + (iceNoise(p * 0.6) - 0.5) * 1.4;
float lip = 1.0 - smoothstep(${f(ICE.lip[0])}, ${f(ICE.lip[1])}, lipD);
float dust = uBankSnow * ${f(ICE.dustK)} * (1.0 - smoothstep(${f(ICE.dustReach[0])}, ${f(ICE.dustReach[1])}, lipD)) * smoothstep(0.3, 0.6, nSmall);
float lake = (1.0 - smoothstep(${f(ICE.lakeSpeed[0])}, ${f(ICE.lakeSpeed[1])}, sf)) * smoothstep(${f(ICE.lakeShore[0])}, ${f(ICE.lakeShore[1])}, shoreD);
float clear = smoothstep(${f(ICE.clearSpeed[0])}, ${f(ICE.clearSpeed[1])}, sf) * smoothstep(${f(ICE.clearShore[0])}, ${f(ICE.clearShore[1])}, shoreD) * (1.0 - lake);
// Ice body: blue-grey, clearly darker than snow.
vec3 iceCol = mix(${v3(ICE.ice)}, ${v3(ICE.iceLight)}, nBig);
// Bank direction (into the river) from the world gradient of shoreD, for the lee bank and relief.
vec2 dpx = dFdx(p);
vec2 dpy = dFdy(p);
float dsx = dFdx(shoreD);
float dsy = dFdy(shoreD);
float det = dpx.x * dpy.y - dpy.x * dpx.y;
vec2 gS = abs(det) > 1e-8 ? vec2(dsx * dpy.y - dsy * dpx.y, dpx.x * dsy - dpy.x * dsx) / det : vec2(0.0);
vec2 gN = length(gS) > 1e-4 ? normalize(gS) : vec2(0.0);
// Wind-blown drifts: noise smeared along a wind direction turned up to 25 degrees by a slow
// noise (no global projection, so no ladder), irregular in width and spacing, gathering on the
// lee bank and merging into patches; out in the channel only a few faint ones.
float dTurn = iceNoise(p * 0.004 + 1.3);
float ang = ${f(Math.atan2(ICE.wind[1], ICE.wind[0]))} + (dTurn - 0.5) * ${f(2 * ICE.driftTurn)};
vec2 dw = vec2(cos(ang), sin(ang));
vec2 dp0 = p * 0.07 + vec2(iceNoise(p * 0.02), iceNoise(p * 0.02 + 4.1)) * 1.3;
float dField = (iceNoise(dp0) + iceNoise(dp0 + dw * 0.6) + iceNoise(dp0 - dw * 0.6) + iceNoise(dp0 + dw * 1.2) + iceNoise(dp0 - dw * 1.2)) * 0.2;
float dTh = 0.56 + 0.08 * iceNoise(p * 0.012 + 7.0);
float lee = dot(gN, gN) > 0.5 ? smoothstep(0.0, 0.6, dot(gN, vec2(${f(ICE.wind[0])}, ${f(ICE.wind[1])}))) : 0.0;
float nearLee = lee * (1.0 - smoothstep(3.0, 14.0, shoreD));
float drift = smoothstep(dTh, dTh + 0.07, dField) * (0.12 + 0.88 * nearLee) * 0.85 * (0.5 + 0.5 * uBankSnow);
// Surface character from the same smeared field: wind-scoured bare ice (darker) against thin
// dusted snow, 5-30 m patches with soft but defined edges, a few per cent in luminance; and a
// fine 0.3-1 m grain close up, faded out with distance so it does not shimmer.
float scour = smoothstep(0.43, 0.5, dField);
iceCol *= 1.0 + (scour - 0.5) * ${f(ICE.scourContrast)};
float grain = iceNoise(p * 1.6) * 0.6 + iceNoise(p * 3.7 + 2.0) * 0.4;
iceCol *= 1.0 + (grain - 0.5) * ${f(ICE.grainK * 2)} * (1.0 - smoothstep(${f(ICE.grainFade[0])}, ${f(ICE.grainFade[1])}, mpp));
// Wide rivers: a few open-water leads, curved with the channel (noise smeared along the local
// flow), tapered, 2-6 m wide: dark water with a slight tone change, a crisp irregular edge
// (about 0.3-0.6 m soft), a 1-2 m rim of thin grey ice outside it, then the ice.
vec2 lp = p * 0.09 + 9.1;
vec2 ls = fdir * 0.55;
float leadN = (iceNoise(lp) + iceNoise(lp + ls) + iceNoise(lp - ls) + iceNoise(lp + ls * 2.0) + iceNoise(lp - ls * 2.0)) * 0.2;
// Irregular outline from fields already at hand (no new noise): the 22 m field tilts the
// threshold along a lead (one end blunt, the other long and narrow), the 3 m field wobbles the
// edge and sometimes pinches a lead into a chain of two or three, the fine grain adds a small
// second wobble only where the drift field says so (uneven, some straight-ish stretches).
leadN += (nBig - 0.5) * 0.05 + (nSmall - 0.5) * 0.045 + (grain - 0.5) * 0.014 * smoothstep(0.4, 0.7, dField);
// Where leads may be (sparse clusters in fast, wide water) only raises the threshold, so their
// edges stay crisp; multiplying the mask in drew soft smears and a pale wedge of rim tone.
float few = smoothstep(0.45, 0.62, iceNoise(p * 0.007 + 3.3)) * clear;
leadN -= (1.0 - few) * 0.25;
// Edge about 0.3-0.6 m soft (the smeared field changes only about 0.01 per metre across a lead).
float lw = max(fwidth(leadN) * 0.8, 0.0025);
float lead = smoothstep(0.665 - lw, 0.665 + lw, leadN);
// Thin-ice rim 0.3-2.5 m wide (its threshold wanders with the 3 m field), missing along about
// 30 % of the edge, in a tone only a little paler than the ice.
float rimT = 0.665 - 0.004 - 0.03 * nSmall;
float clearShape = smoothstep(rimT - lw, rimT + lw, leadN) * (1.0 - lead) * smoothstep(0.36, 0.44, dField);
iceCol = mix(iceCol, ${v3(ICE.leadRim)} * (0.95 + 0.1 * nSmall), clearShape * ${f(ICE.leadRimK)});
iceCol = mix(iceCol, ${v3(ICE.openWater)} * (0.8 + 0.4 * grain), lead);
// Pressure cracks on wide ice: about 2-3 per 100 m where shown, white-ish, at least about 2 px
// wide; each with one short branch (a second field's isoline kept only near the first crack).
// Warped by piecewise-linear noise: short segments that bend at kinks, not compass arcs.
vec2 cw = p * 0.016 + vec2(iceNoiseLin(p * 0.05), iceNoiseLin(p * 0.05 + 5.3)) * 0.9;
float cField = iceNoise(cw) * 0.7 + iceNoise(cw * 2.3) * 0.3;
float cfw = fwidth(cField);
float cHalf = max(1.1 * cfw, 0.0024);
float crackMask = smoothstep(0.42, 0.55, iceNoise(p * 0.005 + 2.0)) * smoothstep(4.0, 10.0, shoreD);
float crack = (1.0 - smoothstep(cHalf, cHalf + cfw, abs(cField - 0.5))) * crackMask;
float bField = iceNoise(cw * 1.7 + 11.0);
float bfw = fwidth(bField);
float bHalf = max(1.1 * bfw, 0.0024);
float branch = (1.0 - smoothstep(bHalf, bHalf + bfw, abs(bField - 0.5))) * (1.0 - smoothstep(0.03, 0.09, abs(cField - 0.5))) * crackMask;
// Broken into 8-25 m runs with gaps, brightness varying along each.
float seg = smoothstep(0.36, 0.46, iceNoise(p * 0.07 + 1.7));
crack = max(crack, branch) * (1.0 - lead) * seg * (0.55 + 0.45 * iceNoise(p * 0.12 + 8.0));
iceCol = mix(iceCol, ${v3(ICE.crack)}, crack * 0.85);
// Lakes: snow over the ice, swept bare in patches stretched along the wind.
float swept = 0.0;
if (lake > 0.01) swept = smoothstep(0.55, 0.72, iceFbm(vec2(dot(p, vec2(0.864, 0.503)) * 0.025, dot(p, vec2(-0.503, 0.864)) * 0.17)));
float iceCover = clamp(max(lip, max(max(dust, drift) * (1.0 - lead), lake * ${f(ICE.lakeSnow)} * (1.0 - 0.85 * swept))), 0.0, 1.0);
// Sparse long wind streaks of dusted snow, close up only: thin isolines of the wind-smeared drift
// field (30-80 m along the wind, 1-3 m wide), kept where the 22 m field is high; faded out by the
// pixel footprint so the river-mid view stays clean.
float sw = max(fwidth(dField), 0.004);
float streak = (1.0 - smoothstep(sw, sw * 2.5, abs(dField - 0.6))) * smoothstep(0.55, 0.7, nBig) * (1.0 - smoothstep(${f(ICE.streakFade[0])}, ${f(ICE.streakFade[1])}, mpp));
iceCover = max(iceCover, streak * ${f(ICE.streakK)} * (1.0 - lead));
// Bank relief: a thin dark line tight under the snow lip, low and broken (about 60 % of the bank),
// deeper on the bank away from the sun, so the channel reads lower than the banks.
vec2 sunXZ = sunDir.xz;
float back = dot(gN, gN) > 0.5 && length(sunXZ) > 1e-3 ? smoothstep(0.0, 0.6, -dot(gN, normalize(sunXZ))) : 0.0;
float lipR = shoreD + (iceNoise(p * 0.15) - 0.5) * 0.4;
float relief = smoothstep(${f(ICE.lip[1] - 0.15)}, ${f(ICE.lip[1] + 0.05)}, lipR) * (1.0 - smoothstep(${f(ICE.lip[1] + 0.25)}, ${f(ICE.lip[1] + 0.7)}, lipR)) * smoothstep(0.38, 0.5, iceNoise(p * 0.04 + 6.0));
float iceShade = 1.0 - relief * (0.1 + 0.28 * back);
`;

export const ICE_SNOW_RGB = v3(ICE.snow);
