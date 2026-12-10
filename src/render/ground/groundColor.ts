import * as THREE from 'three';
import { PAL } from '../palette';
import type { PlanBytes } from './cover/coverPlace';
import { fieldLayer, GROUND_LAYERS, layerIndex } from './groundLayers';
import { groundPackedAt, groundSnowAt, smoothstep, type SnowField } from './groundSnow';
import { snowTone } from './groundSnowMap';
import { SNOW_TINTS } from './groundSnowShader';
import { BASE_ID, decodeDist } from './planLayout';

/**
 * The ground's own colour at a point on the CPU: the far path of the 5.0 ground shader
 * (groundShader.ts FAR_BODY) and, in winter, the `far` snow program over it (groundSnowShader.ts
 * FAR_SHADE). For props that must blend into the ground they stand on (rail bank toes), evaluated at
 * build time from data baked at load; correctness over speed. Linear RGB, before lighting.
 *
 * Left out (by design): town street paving, the river shore band, war marks (craters, trails) and
 * the territory wash; the textured near-path detail (it averages to this colour).
 */

export interface GroundColorSource {
  readonly nx: number;
  readonly nz: number;
  readonly cell: number;
  /** Terrain vertex colour per node (terrainColor.ts computeTerrainAttribs), 3 floats. */
  readonly color: ArrayLike<number>;
  /** Farm mask per node. */
  readonly farm: ArrayLike<number>;
  /** groundBlend.ts weights per node, 4 floats each: a = (forest, town, mud, ford), b = (rock, bank, river bed, 0). */
  readonly ga: ArrayLike<number>;
  readonly gb: ArrayLike<number>;
  /** Road distance (m) per node. */
  readonly roadD: ArrayLike<number>;
  /** The baked plan (field crops and hedges); null before it is baked (no fields then). */
  readonly plan: PlanBytes | null;
  /** The snow field (winter); null or not winter: summer colour. */
  readonly snow: SnowField | null;
  /** Terrain normal per node, 3 floats (flat-ground warm tint); absent: treated as flat. */
  readonly normal?: ArrayLike<number>;
}

/**
 * The footprint the CPU colour stands for (metres per pixel): a far-path pixel at mid zoom, so the
 * ~10 m mottle is in (the shader drops it past 0.75) and the base-share edge width is the mid one.
 */
export const GROUND_COLOR_MPP = 0.6;

type Rgb = readonly [number, number, number];
const rgb = (c: THREE.Color): Rgb => [c.r, c.g, c.b];
const tintOf = (name: string): Rgb => rgb(new THREE.Color(GROUND_LAYERS.find((l) => l.name === name)?.tint ?? '#808080'));

/** The colours the far path reads (linear, as the uniforms hold them). */
const COLORS = {
  fields: PAL.fields.slice(0, 6).map(rgb),
  hedge: rgb(PAL.hedge),
  forest: tintOf('forest'),
  mud: tintOf('mud'),
  road: tintOf('road'),
};

/** glslNoise.ts hash12, in float64 (matches the GPU to well under the colour tolerance). */
function hash12(x: number, y: number): number {
  const fr = (v: number): number => v - Math.floor(v);
  let a = fr(x * 0.1031);
  let b = fr(y * 0.1031);
  let c = fr(x * 0.1031);
  // p3 += dot(p3, p3.yzx + 33.33)
  const dot = a * (b + 33.33) + b * (c + 33.33) + c * (a + 33.33);
  a += dot;
  b += dot;
  c += dot;
  return fr((a + b) * c);
}

/** glslNoise.ts vnoise. */
export function vnoise(x: number, y: number): number {
  const ix = Math.floor(x);
  const iy = Math.floor(y);
  const s = (t: number): number => t * t * (3 - 2 * t);
  const fx = s(x - ix);
  const fy = s(y - iy);
  const top = hash12(ix, iy) + (hash12(ix + 1, iy) - hash12(ix, iy)) * fx;
  const bot = hash12(ix, iy + 1) + (hash12(ix + 1, iy + 1) - hash12(ix, iy + 1)) * fx;
  return top + (bot - top) * fy;
}

function nodeLerp(s: GroundColorSource, a: ArrayLike<number>, stride: number, ch: number, x: number, z: number): number {
  const fx = Math.min(Math.max(x / s.cell, 0), s.nx - 1.0001);
  const fz = Math.min(Math.max(z / s.cell, 0), s.nz - 1.0001);
  const i = Math.floor(fx);
  const j = Math.floor(fz);
  const tx = fx - i;
  const tz = fz - j;
  const at = (ii: number, jj: number): number => a[(jj * s.nx + ii) * stride + ch];
  const top = at(i, j) + (at(i + 1, j) - at(i, j)) * tx;
  const bot = at(i, j + 1) + (at(i + 1, j + 1) - at(i, j + 1)) * tx;
  return top + (bot - top) * tz;
}

const mix3 = (a: Rgb, b: Rgb, t: number): Rgb => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const scale3 = (a: Rgb, k: number): Rgb => [a[0] * k, a[1] * k, a[2] * k];
const mul3 = (a: Rgb, b: Rgb): Rgb => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const GRASS_LAYER = layerIndex('grass');

/** glslNoise / groundShaderLib rnoise: two rotated value-noise octaves. */
function rnoise(px: number, pz: number): number {
  return vnoise(0.866 * px + 0.5 * pz, -0.5 * px + 0.866 * pz) * 0.6
    + vnoise((0.342 * px - 0.94 * pz) * 1.93 + 7.1, (0.94 * px + 0.342 * pz) * 1.93 + 7.1) * 0.4;
}

/** The plan texel under (x, z) (nearest; the shader reads the balance bilinear), or null before the bake. */
function planAt(p: PlanBytes | null, x: number, z: number): { pair: number; info: number; dist: number; balance: number } | null {
  if (!p) return null;
  const i = Math.min(p.w - 1, Math.max(0, Math.floor(x / p.texel)));
  const j = Math.min(p.h - 1, Math.max(0, Math.floor(z / p.texel)));
  const o = (j * p.w + i) * 4;
  return { pair: p.data[o], info: p.data[o + 1], dist: decodeDist(p.data[o + 2]), balance: p.data[o + 3] / 255 };
}

interface FarmPart { readonly col: Rgb; readonly meadow: number; readonly crop: number }

/** FAR_BODY's farm block: crop over the farm mask, hedge tint; the meadow and green-crop shares. */
function farmColor(vcol: Rgb, farm: number, plan: ReturnType<typeof planAt>, nA: number): FarmPart {
  if (!plan || farm <= 0.02) return { col: vcol, meadow: 1, crop: 0 };
  const ci = plan.info & 7;
  const fcol = COLORS.fields[ci] ?? COLORS.fields[0];
  const hedge = 1 - smoothstep(-0.5, 1.5, plan.dist);
  const lum = (vcol[0] * 0.3 + vcol[1] * 0.59 + vcol[2] * 0.11) / 0.32;
  const mFar = smoothstep(0.35, 0.65, farm + (nA - 0.5) * 0.25);
  const cropFar = mFar * (1 - hedge);
  let col = mix3(vcol, scale3(fcol, Math.min(1.12, Math.max(0.8, lum))), cropFar);
  col = mix3(col, mix3(COLORS.hedge, vcol, 0.3), farm * 0.6 * hedge);
  return { col, meadow: 1 - mFar, crop: fieldLayer(ci) === GRASS_LAYER ? cropFar : 0 };
}

/** FAR_BODY's base-ground share of the plan pair (typed ground - forest, gravel, mud, rock - takes the rest). */
function baseShare(plan: ReturnType<typeof planAt>, nA: number): number {
  if (!plan) return 1;
  const lo = plan.pair & 15;
  const hi = plan.pair >> 4;
  const edge = 0.04 + GROUND_COLOR_MPP * 0.12;
  const k = lo === hi ? 1 : smoothstep(-edge, edge, (plan.balance - 0.5) * 2 + (nA - 0.5) * 0.3);
  return lo === BASE_ID ? k : hi === BASE_ID ? 1 - k : 0;
}

/** FAR_BODY's meadow / green-crop mottling (dry and damp patches at ~10 m and ~55 m). */
function grassMottle(col: Rgb, share: number, x: number, z: number): Rgb {
  if (!(share > 0)) return col;
  const m1 = GROUND_COLOR_MPP < 0.75 ? vnoise((0.6 * x - 0.8 * z) * 0.1 + 5.3, (0.8 * x + 0.6 * z) * 0.1 + 5.3) : 0.5;
  const m2 = vnoise(x * 0.018 + 71, z * 0.018 + 71);
  const dry = smoothstep(0.45, 0.85, m1 * 0.55 + m2 * 0.45);
  const damp = 1 - smoothstep(0.15, 0.55, m1 * 0.4 + m2 * 0.6);
  let g = mix3(col, mul3(col, [1.28, 1.12, 0.66]), dry);
  g = mix3(g, mul3(g, [0.72, 0.86, 0.72]), damp);
  return mix3(col, g, share);
}

/** groundSnowShader.ts snowDead: only green turns to straw. */
function snowDead(c: Rgb): Rgb {
  const l = c[0] * 0.2126 + c[1] * 0.7152 + c[2] * 0.0722;
  const green = Math.min(1, Math.max(0, (c[1] - Math.max(c[0], c[2])) * 12));
  const a = mix3([l, l, l], c, 0.7);
  const b = mix3([l, l, l], c, 0.4);
  const bw: Rgb = [b[0] * 1.1, b[1], b[2] * 0.82];
  return mix3(a, bw, green);
}

/** The far snow program over the ground colour (FAR_SHADE), from the same baked values. */
function winterColor(snow: SnowField, col: Rgb, x: number, z: number): Rgb {
  const tone = snowTone(x, z);
  const packed = smoothstep(0.25, 0.75, groundPackedAt(snow, x, z));
  const sCol = mix3(scale3(SNOW_TINTS.snow, 0.84 + 0.2 * tone), scale3(SNOW_TINTS.packed, 0.92 + 0.14 * tone), packed);
  const amt = Math.max(groundSnowAt(snow, x, z), packed * 0.92);
  return mix3(snowDead(col), sCol, amt);
}

/**
 * Linear RGB of the ground at world (x, z), before lighting: what the far path draws (summer) or the
 * far snow program over it (winter). Writes into `out` when given. Deterministic.
 */
export function groundColorAt(s: GroundColorSource, x: number, z: number, out: THREE.Color = new THREE.Color()): THREE.Color {
  const vcol: Rgb = [nodeLerp(s, s.color, 3, 0, x, z), nodeLerp(s, s.color, 3, 1, x, z), nodeLerp(s, s.color, 3, 2, x, z)];
  const farm = nodeLerp(s, s.farm, 1, 0, x, z);
  const nA = rnoise(x * 0.31 + 3.1, z * 0.31 + 3.1);
  const plan = planAt(s.plan, x, z);
  const fp = farmColor(vcol, farm, plan, nA);
  let col = fp.col;
  col = mix3(col, mix3(col, COLORS.forest, 0.65), nodeLerp(s, s.ga, 4, 0, x, z));
  col = mix3(col, COLORS.mud, Math.max(nodeLerp(s, s.ga, 4, 2, x, z), nodeLerp(s, s.gb, 4, 2, x, z)) * 0.6);
  const edgeN = (nA - 0.5) * 0.9;
  const onRoad = 1 - smoothstep(3.75 + edgeN - 0.02, 3.75 + edgeN + 0.02, nodeLerp(s, s.roadD, 1, 0, x, z));
  col = mix3(col, COLORS.road, onRoad * 0.9);
  // Macro factor and the flat-ground warm tint: vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 0.03 + 41.0).
  const macro = vnoise((0.8 * x + 0.6 * z) * 0.03 + 41, (-0.6 * x + 0.8 * z) * 0.03 + 41) * 0.7 + nA * 0.3;
  const flatK = s.normal ? smoothstep(0.55, 0.85, nodeLerp(s, s.normal, 3, 1, x, z)) : 1;
  const warm = smoothstep(0.5, 0.85, macro) * flatK;
  col = scale3(mix3(col, mul3(col, [1.07, 1.03, 0.88]), warm), 0.84 + 0.32 * macro);
  col = grassMottle(col, Math.min(1, Math.max(0, fp.meadow + fp.crop)) * baseShare(plan, nA), x, z);
  if (s.snow?.winter) col = winterColor(s.snow, col, x, z);
  return out.setRGB(col[0], col[1], col[2], THREE.LinearSRGBColorSpace);
}
