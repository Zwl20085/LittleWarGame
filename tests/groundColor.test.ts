import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { GROUND_COLOR_MPP, groundColorAt, vnoise, type GroundColorSource } from '../src/render/ground/groundColor';
import { fieldLayer, GROUND_LAYERS, layerIndex } from '../src/render/ground/groundLayers';
import { FAR_BODY } from '../src/render/ground/groundShader';
import { BASE_ID, encodeDist, encodeFieldInfo, encodePair } from '../src/render/ground/planLayout';
import { PAL } from '../src/render/palette';
import { buildSnowField, type SnowGrid } from '../src/render/ground/groundSnow';

/**
 * 5.0 ground: the far-path ground colour on the CPU (rail bank toes blend into the ground). The
 * expected colours below are FAR_BODY (groundShader.ts) written out independently; the shader-text
 * test pins the terms they mirror, so a change to the far body fails here until the CPU copy follows.
 */

const N = 32;
type V3 = [number, number, number];
const lin = (hex: string): V3 => { const c = new THREE.Color(hex); return [c.r, c.g, c.b]; };
const GRASS: V3 = [0.12, 0.16, 0.05];
const FOREST_ID = layerIndex('forest');

interface Opts { farm?: number; fieldColour?: number; roadD?: number; forest?: number; winter?: boolean; normalY?: number; pair?: [number, number]; balance?: number }

function source(opts: Opts = {}): GroundColorSource {
  const n = N * N;
  const color = new Float32Array(n * 3);
  for (let k = 0; k < n; k++) color.set(GRASS, k * 3);
  const ga = new Float32Array(n * 4);
  for (let k = 0; k < n; k++) ga[k * 4] = opts.forest ?? 0;
  const normal = new Float32Array(n * 3);
  const ny = opts.normalY ?? 1;
  for (let k = 0; k < n; k++) normal.set([Math.sqrt(1 - ny * ny), ny, 0], k * 3);
  const w = 100;
  const data = new Uint8Array(w * w * 4);
  const [lo, hi] = opts.pair ?? [BASE_ID, BASE_ID];
  for (let k = 0; k < w * w; k++) {
    data[k * 4] = encodePair(lo, hi);
    data[k * 4 + 1] = encodeFieldInfo(opts.fieldColour ?? 0, false, 7);
    data[k * 4 + 2] = encodeDist(5); // well away from any hedge
    data[k * 4 + 3] = Math.round((opts.balance ?? 1) * 255);
  }
  const grid: SnowGrid = { nx: N, nz: N, cell: 4, ground: new Uint8Array(n), waterSurface: new Float32Array(n).fill(NaN), maxHeight: 40 };
  const roadD = new Float32Array(n).fill(opts.roadD ?? 60);
  const farm = new Float32Array(n).fill(opts.farm ?? 0);
  const snow = opts.winter ? buildSnowField({ season: 'winter', grid, heights: new Float32Array(n).fill(10), roadD, farm, shoreLevel: null, plan: null }) : null;
  return { nx: N, nz: N, cell: 4, color, farm, ga, gb: new Float32Array(n * 4), roadD, plan: { data, w, h: w, texel: 1.4 }, snow, normal };
}

// ---- FAR_BODY, written out (linear RGB) ----
const ss = (a: number, b: number, x: number): number => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t); };
const mix = (a: V3, b: V3, t: number): V3 => [a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t, a[2] + (b[2] - a[2]) * t];
const mul = (a: V3, b: V3): V3 => [a[0] * b[0], a[1] * b[1], a[2] * b[2]];
const sc = (a: V3, k: number): V3 => [a[0] * k, a[1] * k, a[2] * k];
/** rnoise(wp * 0.31 + 3.1). */
const noiseA = (x: number, z: number): number => {
  const px = x * 0.31 + 3.1, pz = z * 0.31 + 3.1;
  return vnoise(0.866 * px + 0.5 * pz, -0.5 * px + 0.866 * pz) * 0.6 + vnoise((0.342 * px - 0.94 * pz) * 1.93 + 7.1, (0.94 * px + 0.342 * pz) * 1.93 + 7.1) * 0.4;
};

/** Ground without fields; `base` is the colour after the farm block and the forest / mud / road tints. */
function expected(base: V3, x: number, z: number, o: { grass: number; flatK?: number; baseShare?: number }): V3 {
  const nA = noiseA(x, z);
  const macro = vnoise((0.8 * x + 0.6 * z) * 0.03 + 41, (-0.6 * x + 0.8 * z) * 0.03 + 41) * 0.7 + nA * 0.3;
  let col = sc(mix(base, mul(base, [1.07, 1.03, 0.88]), ss(0.5, 0.85, macro) * (o.flatK ?? 1)), 0.84 + 0.32 * macro);
  const share = o.grass * (o.baseShare ?? 1);
  if (share > 0) {
    const m1 = GROUND_COLOR_MPP < 0.75 ? vnoise((0.6 * x - 0.8 * z) * 0.1 + 5.3, (0.8 * x + 0.6 * z) * 0.1 + 5.3) : 0.5;
    const m2 = vnoise(x * 0.018 + 71, z * 0.018 + 71);
    const dry = ss(0.45, 0.85, m1 * 0.55 + m2 * 0.45);
    const damp = 1 - ss(0.15, 0.55, m1 * 0.4 + m2 * 0.6);
    let g = mix(col, mul(col, [1.28, 1.12, 0.66]), dry);
    g = mix(g, mul(g, [0.72, 0.86, 0.72]), damp);
    col = mix(col, g, share);
  }
  return col;
}

/** Linear tolerance 0.004: under 2/255 in sRGB over the ground's range. */
const close = (c: THREE.Color, e: V3, tol = 0.004): void => {
  expect(Math.abs(c.r - e[0])).toBeLessThan(tol);
  expect(Math.abs(c.g - e[1])).toBeLessThan(tol);
  expect(Math.abs(c.b - e[2])).toBeLessThan(tol);
};

const PTS: [number, number][] = [[50, 60], [13.7, 88.2], [71.1, 24.9], [96.4, 101.3]];

describe('groundColorAt (far-path colour on the CPU)', () => {
  it('keeps to the shader: the mirrored FAR_BODY terms are all still there', () => {
    for (const t of [
      'float mFar = smoothstep(0.35, 0.65, vFarm + (nA - 0.5) * 0.25);',
      'col = mix(col, f.col * clamp(lum, 0.8, 1.12), cropFar);',
      'col = mix(col, mix(uHedge, vcol, 0.3), vFarm * 0.6 * hedge);',
      'float macroF = vnoise(mat2(0.8, -0.6, 0.6, 0.8) * wp * 0.03 + 41.0) * 0.7 + nA * 0.3;',
      'col *= (0.84 + 0.32 * macroF) * mix(vec3(1.0), vec3(1.07, 1.03, 0.88), smoothstep(0.5, 0.85, macroF) * flatK);',
      'float fmEdge = 0.04 + mpp * 0.12;',
      'float fmK = fmLo == fmHi ? 1.0 : smoothstep(-fmEdge, fmEdge, (planL.a - 0.5) * 2.0 + (nA - 0.5) * 0.3);',
      'float farGrass = clamp(farMeadow + farCrop, 0.0, 1.0) * fmBase;',
      'float m1 = mpp < 0.75 ? vnoise(mat2(0.6, 0.8, -0.8, 0.6) * wp * 0.1 + 5.3) : 0.5;',
      'float m2 = vnoise(wp * 0.018 + 71.0);',
      'vec3 g = mix(col, col * vec3(1.28, 1.12, 0.66), dry);',
      'g = mix(g, g * vec3(0.72, 0.86, 0.72), damp);',
    ]) expect(FAR_BODY, t).toContain(t);
  });

  it('meadow: the vertex colour with macro, warm tint and the grass mottle', () => {
    for (const [x, z] of PTS) close(groundColorAt(source(), x, z), expected(GRASS, x, z, { grass: 1 }));
  });

  it('slope: no flat-ground warm tint where the normal tilts past ~56 deg', () => {
    for (const [x, z] of PTS) close(groundColorAt(source({ normalY: 0.5 }), x, z), expected(GRASS, x, z, { grass: 1, flatK: 0 }));
  });

  it('fields: stubble and plough in their crop colour, no mottle; green crop mottled', () => {
    const lum = Math.min(1.12, Math.max(0.8, (GRASS[0] * 0.3 + GRASS[1] * 0.59 + GRASS[2] * 0.11) / 0.32));
    for (const ci of [0, 1, 2, 3]) {
      const f = sc([PAL.fields[ci].r, PAL.fields[ci].g, PAL.fields[ci].b], lum);
      const green = fieldLayer(ci) === layerIndex('grass');
      for (const [x, z] of PTS) {
        // vFarm 1: mFar = smoothstep(0.35, 0.65, 1 + (nA - 0.5) * 0.25) = 1, far from hedges.
        close(groundColorAt(source({ farm: 1, fieldColour: ci }), x, z), expected(f, x, z, { grass: green ? 1 : 0 }));
      }
    }
  });

  it('forest floor: the forest tint, and no grass mottle on the plan type share', () => {
    const forest = lin(GROUND_LAYERS.find((l) => l.name === 'forest')!.tint!);
    const base = mix(GRASS, mix(GRASS, forest, 0.65), 1);
    // Pair (forest, base) with the balance fully on forest: base share 0.
    for (const [x, z] of PTS) close(groundColorAt(source({ forest: 1, pair: [FOREST_ID, BASE_ID], balance: 1 }), x, z), expected(base, x, z, { grass: 1, baseShare: 0 }));
    // Balance fully on base: base share 1 (the mottle comes back).
    for (const [x, z] of PTS) close(groundColorAt(source({ forest: 1, pair: [FOREST_ID, BASE_ID], balance: 0 }), x, z), expected(base, x, z, { grass: 1, baseShare: 1 }));
  });

  it('road: the road tint on the carriageway (90 %), plain ground well off it', () => {
    const road = lin(GROUND_LAYERS.find((l) => l.name === 'road')!.tint!);
    const base = mix(GRASS, road, 0.9);
    close(groundColorAt(source({ roadD: 1 }), 50, 60), expected(base, 50, 60, { grass: 1 }));
    close(groundColorAt(source({ roadD: 8 }), 50, 60), expected(GRASS, 50, 60, { grass: 1 }));
  });

  it('is deterministic, writes into `out`, and turns white-grey under winter snow', () => {
    const s = source();
    const out = new THREE.Color();
    expect(groundColorAt(s, 12.3, 45.6, out)).toBe(out);
    expect(groundColorAt(s, 12.3, 45.6).getHex()).toBe(out.getHex());
    const w = groundColorAt(source({ winter: true }), 50, 60);
    expect(w.r).toBeGreaterThan(0.5);
    expect(w.b).toBeGreaterThan(w.r - 0.1);
    expect(Math.max(w.r, w.g, w.b)).toBeLessThanOrEqual(0.86);
  });
});
