import * as THREE from 'three';
import { SNOW_TINTS } from '../ground/groundSnowShader';
import { BED_HALF_FOOT, BED_HALF_TOP, GAUGE_M, SLEEPER, SLEEPER_PITCH, TRACK_SCALE } from './trackGeometry';

/**
 * Railway track material (5.0): one lit material for the ballast bed, the sleepers and the rails
 * (vertex attribute aKind), everything procedural from the metre UVs:
 *   bed      crushed-stone ballast (two octaves of cell noise for stones and their shading), an
 *            oil-darkened strip between the rails, dusty shoulders; the sleepers and rails painted
 *            at their real pitch and fading to their average with distance (derivatives), so the
 *            bed reads as track where the modelled sleepers and rails are not drawn. A cut line
 *            (aSeed = 1) is rust-red, as the 4.x bed.
 *   bank     the earth bank under a raised bed (trackBank.ts), smooth-shaded: trodden earth in the
 *            top third, grass below, blending smoothly toward its toe into the ground's own colour
 *            (aGround, from RailField.setGroundColorAt; the summer meadow without it), lit more
 *            and more as level ground toward the toe so it meets the field without an edge.
 * Winter (aSnow, the ground's own cover at each vertex): snow on the bank and the up faces of the
 * ballast and sleepers as the ground beside them, stones and sleeper edges showing through; the
 * rails stay dark with clean heads.
 *   sleeper  creosoted timber: grain along the sleeper, per-sleeper tone, darker ends.
 *   rail     rusty brown sides, a bright worn running surface on the head.
 */

const f = (x: number): string => x.toFixed(4);

const COMMON = `
varying vec2 vTrackUv;
varying float vKind;
varying float vSeed;
varying float vLift;
varying float vSnow;
varying float vNy;
varying float vBankT;
varying vec3 vGround;
varying float vWet;
const vec3 K_SNOW = vec3(${SNOW_TINTS.snow.map(f).join(', ')});
float kHash(vec2 p) { p = fract(p * vec2(123.34, 456.21)); p += dot(p, p + 45.32); return fract(p.x * p.y); }
float kNoise(vec2 p) {
  vec2 i = floor(p); vec2 f = fract(p); f = f * f * (3.0 - 2.0 * f);
  return mix(mix(kHash(i), kHash(i + vec2(1, 0)), f.x), mix(kHash(i + vec2(0, 1)), kHash(i + vec2(1, 1)), f.x), f.y);
}
// Cell noise: distance to the nearest stone centre and the stone's own random value.
vec2 kCells(vec2 p) {
  vec2 i = floor(p); vec2 fp = fract(p); float d = 8.0; float id = 0.0;
  for (int y = -1; y <= 1; y++) for (int x = -1; x <= 1; x++) {
    vec2 g = vec2(float(x), float(y));
    vec2 o = vec2(kHash(i + g), kHash(i + g + 17.1));
    vec2 r = g + o - fp; float dd = dot(r, r);
    if (dd < d) { d = dd; id = kHash(i + g + 3.7); }
  }
  return vec2(sqrt(d), id);
}`;

const BED = `
{
  vec2 uv = vTrackUv;
  float fw = max(fwidth(uv.x), fwidth(uv.y));
  // Stones: about 6 cm cells, each its own tone, darker in the gaps; fades out as they shrink below a pixel.
  vec2 c1 = kCells(uv * 16.0);
  vec2 c2 = kCells(uv * 5.0 + 3.1);
  float stoneK = 1.0 - smoothstep(0.02, 0.06, fw);
  float stone = mix(0.86, 0.72 + 0.5 * c1.y - 0.35 * smoothstep(0.35, 0.7, c1.x), stoneK);
  stone *= 0.88 + 0.24 * c2.y;
  vec3 ballast = vec3(0.30, 0.285, 0.26) * stone;
  float au = abs(uv.x);
  // Oil and rust between and beside the rails, dust and earth on the shoulders.
  ballast *= mix(0.7, 1.0, smoothstep(${f(GAUGE_M * 0.35)}, ${f(GAUGE_M * 0.7)}, au));
  ballast = mix(ballast, vec3(0.27, 0.23, 0.17) * (0.8 + 0.4 * kNoise(uv * 1.3)), smoothstep(${f(BED_HALF_TOP - 0.3)}, ${f(BED_HALF_FOOT)}, au) * 0.75);
  // Winter: the ground's cover on the level top, crushed-stone tops showing through; thinner on the shoulders.
  float bedSnow = vSnow * smoothstep(0.55, 0.85, vNy) * (1.0 - 0.35 * smoothstep(${f(BED_HALF_TOP - 0.3)}, ${f(BED_HALF_FOOT)}, au));
  bedSnow = clamp(bedSnow * 1.25 - 0.45 * smoothstep(0.32, 0.05, c1.x) * c1.y - 0.25 * (1.0 - kNoise(uv * 1.9)), 0.0, 1.0);
  ballast = mix(ballast, K_SNOW * (0.92 + 0.08 * kNoise(uv * 6.0)), bedSnow);
  // Painted sleepers and rails, faded to their average where they are smaller than a pixel.
  float sp = fract(uv.y / ${f(SLEEPER_PITCH)});
  float sh = ${f(SLEEPER.w / SLEEPER_PITCH / 2)};
  float slp = (1.0 - smoothstep(sh - 0.02, sh + 0.02, abs(sp - 0.5))) * (1.0 - smoothstep(${f(SLEEPER.len / 2 - 0.05)}, ${f(SLEEPER.len / 2 + 0.02)}, au));
  float avgS = ${f(SLEEPER.w / SLEEPER_PITCH)} * (1.0 - smoothstep(${f(SLEEPER.len / 2 - 0.1)}, ${f(SLEEPER.len / 2 + 0.1)}, au));
  slp = mix(slp, avgS, smoothstep(0.08, 0.3, fwidth(uv.y)));
  vec3 wood = vec3(0.13, 0.095, 0.07) * (0.85 + 0.3 * kNoise(vec2(uv.x * 3.0, floor(uv.y / ${f(SLEEPER_PITCH)}))));
  wood = mix(wood, K_SNOW, bedSnow * 0.7);
  ballast = mix(ballast, wood, slp * 0.9);
  float rd = abs(au - ${f(GAUGE_M / 2)});
  float rail = 1.0 - smoothstep(${f(0.04 * TRACK_SCALE)}, ${f(0.04 * TRACK_SCALE)} + max(fw, 0.01), rd);
  rail = mix(rail, ${f(0.07 * TRACK_SCALE)} / max(${f(0.07 * TRACK_SCALE)}, fw * 2.0) * (1.0 - smoothstep(0.0, 0.3 + fw, rd)), smoothstep(0.05, 0.2, fw));
  ballast = mix(ballast, vec3(0.2, 0.15, 0.12), clamp(rail, 0.0, 1.0) * 0.85);
  // A cut line: bed burnt rust-red where the track was torn up.
  ballast = mix(ballast, vec3(0.36, 0.17, 0.11) * (0.7 + 0.5 * kNoise(uv * 2.0)), vSeed * 0.8);
  diffuseColor.rgb = ballast;
}`;

const SLEEPER_FRAG = `
{
  vec2 uv = vTrackUv;
  float grain = kNoise(vec2(uv.x * 2.0, uv.y * 40.0 + vSeed * 50.0)) * 0.5 + kNoise(vec2(uv.x * 9.0, uv.y * 90.0)) * 0.5;
  vec3 wood = vec3(0.14, 0.1, 0.072) * (0.75 + 0.45 * vSeed) * (0.8 + 0.35 * grain);
  wood *= 0.8 + 0.2 * smoothstep(${f(SLEEPER.len / 2)}, ${f(SLEEPER.len / 2 - 0.4)}, abs(uv.x));
  // Winter: a crust on the top, thinner toward the rails' seats and the ends.
  float sn = vSnow * smoothstep(0.7, 0.95, vNy) * (0.75 + 0.25 * kNoise(uv * vec2(6.0, 1.0) + vSeed * 9.0));
  wood = mix(wood, K_SNOW, clamp(sn * 1.1 - 0.25 * smoothstep(${f(GAUGE_M / 2 + 0.25)}, ${f(GAUGE_M / 2)}, abs(abs(uv.x) - 0.0)), 0.0, 1.0));
  diffuseColor.rgb = wood;
}`;

const BANK_FRAG = `
{
  vec2 uv = vTrackUv;
  // Across the bank (vBankT 0 at the ballast foot, 1 at the toe): trodden earth in the top third,
  // grass below, and over the lower part a smooth blend (by position on the slope, not by cutting
  // triangles) into the ground's own colour at the toe (aGround; the summer meadow without one).
  vec3 earth = vec3(0.27, 0.22, 0.15) * (0.8 + 0.4 * kNoise(uv * 0.9));
  vec3 grass = vec3(0.34, 0.33, 0.13) * (0.86 + 0.18 * kNoise(uv * 0.35 + 7.0) + 0.1 * kNoise(uv * 3.1 + 1.0));
  vec3 ground = dot(vGround, vec3(1.0)) > 0.001 ? vGround : vec3(0.34, 0.33, 0.13);
  vec3 c = mix(earth, grass, smoothstep(0.12, 0.33, vBankT));
  c = mix(c, ground * (0.94 + 0.12 * kNoise(uv * 0.5 + 2.0)), smoothstep(0.5, 0.95, vBankT) * (1.0 - vWet));
  // At the waterline the bank is dark wet earth: a defined toe line where it enters the river.
  c = mix(c, vec3(0.11, 0.09, 0.065) * (0.85 + 0.3 * kNoise(uv * 2.5)), smoothstep(0.35, 0.6, vWet));
  // Winter: the ground's own cover, broken where the bank is steep.
  float sn = clamp(vSnow * (0.75 + 0.25 * smoothstep(0.55, 0.85, vNy)) * 1.15 - 0.3 * (1.0 - kNoise(uv * 2.2 + 3.0)), 0.0, 1.0);
  diffuseColor.rgb = mix(c, K_SNOW * (0.93 + 0.07 * kNoise(uv * 7.0)), sn);
}`;

const RAIL_FRAG = `
{
  float n = kNoise(vTrackUv * vec2(40.0, 3.0));
  vec3 rust = vec3(0.21, 0.11, 0.06) * (0.75 + 0.5 * n);
  vec3 bright = vec3(0.55, 0.55, 0.56);
  diffuseColor.rgb = mix(rust, bright, vSeed);
}`;

export function trackMaterial(): THREE.MeshStandardMaterial {
  const m = new THREE.MeshStandardMaterial({ roughness: 0.95, metalness: 0, side: THREE.DoubleSide });
  m.onBeforeCompile = (shader) => {
    shader.vertexShader = shader.vertexShader
      .replace('#include <common>', `#include <common>
attribute float aKind;
attribute float aSeed;
attribute vec2 aUv;
attribute float aLift;
attribute float aSnow;
attribute float aBankT;
attribute vec3 aGround;
attribute float aWet;
${COMMON.split('\n').filter((l) => l.startsWith('varying')).join('\n')}`)
      .replace('#include <uv_vertex>', `#include <uv_vertex>
vTrackUv = aUv; vKind = aKind; vSeed = aSeed; vLift = aLift; vSnow = aSnow; vNy = normal.y; vBankT = aBankT; vGround = aGround; vWet = aWet;`);
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <common>', `#include <common>\n${COMMON}`)
      .replace('#include <map_fragment>', `#include <map_fragment>
if (vKind < 0.5) ${BED}
else if (vKind < 1.5) ${SLEEPER_FRAG}
else if (vKind < 2.5) ${RAIL_FRAG}
else ${BANK_FRAG}`)
      // The bank is lit nearly as the field around it (normal bent toward up): its side does not
      // fall into a grey-lavender band of shade where it turns from the sun.
      .replace('#include <normal_fragment_maps>', `#include <normal_fragment_maps>
if (vKind > 2.5) normal = normalize(mix(normal, normalize((viewMatrix * vec4(0.0, 1.0, 0.0, 0.0)).xyz), 0.5 + 0.45 * smoothstep(0.3, 1.0, vBankT)));`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = abs(vKind - 2.0) < 0.5 ? mix(0.55, 0.28, vSeed) : roughness;`)
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = abs(vKind - 2.0) < 0.5 ? mix(0.3, 0.85, vSeed) : 0.0;`);
  };
  m.customProgramCacheKey = () => 'track-5.0-s5';
  return m;
}
