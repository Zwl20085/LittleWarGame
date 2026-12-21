/**
 * Setup-panel map preview: draws a survey-sheet thumbnail (hill shading, water, forest, roads,
 * towns, rails, capitals) from a built Terrain grid into an RGBA buffer. Pure and allocation-
 * bounded so it runs in the preview worker and in unit tests.
 */
import type { V2 } from '../../sim/vec';

/** Ground codes as in sim/terrain.ts `Ground` (const enum, so mirrored here as plain numbers). */
const G_ROAD = 1;
const G_FOREST = 2;
const G_TOWN = 3;
const G_MUD = 4;
const G_WATER = 5;
const G_FORD = 6;

type Rgb = readonly [number, number, number];

/** Survey-sheet palette (tunable; the period map-table look of the start screen). */
export const SHEET_COLORS: Readonly<Record<string, Rgb>> = {
  paper: [214, 203, 172],
  forest: [128, 140, 92],
  water: [86, 124, 150],
  ford: [128, 156, 168],
  mud: [176, 158, 120],
  road: [244, 234, 206],
  town: [184, 162, 134],
  rail: [40, 36, 30],
  capital: [120, 30, 24],
};

export interface TerrainGrid {
  readonly nx: number;
  readonly nz: number;
  readonly heights: Float32Array;
  readonly ground: Uint8Array;
}

export interface SheetFeatures {
  readonly width: number;
  readonly depth: number;
  readonly rails: readonly (readonly V2[])[];
  readonly capitals: readonly V2[];
}

/** Lambert-style hill shade from the height gradient, light from the north-west; 1 = flat. */
export function hillShade(dx: number, dz: number): number {
  const len = Math.hypot(dx, dz, 1);
  const lit = (-dx * 0.6 - dz * 0.6 + 1) / len;
  return Math.min(1.25, Math.max(0.55, 0.35 + lit * 0.65));
}

function groundColor(code: number): Rgb {
  switch (code) {
    case G_WATER: return SHEET_COLORS.water;
    case G_FORD: return SHEET_COLORS.ford;
    case G_FOREST: return SHEET_COLORS.forest;
    case G_TOWN: return SHEET_COLORS.town;
    case G_ROAD: return SHEET_COLORS.road;
    case G_MUD: return SHEET_COLORS.mud;
    default: return SHEET_COLORS.paper;
  }
}

/** An RGBA picture `w` × `h` pixels. */
export interface Sheet {
  readonly w: number;
  readonly h: number;
  readonly data: Uint8ClampedArray;
}

/** Blends colour `c` into pixel (x, y) with weight `k` (per-call scratch write into `out`). */
function put(out: Sheet, x: number, y: number, c: Rgb, k = 1): void {
  if (x < 0 || y < 0 || x >= out.w || y >= out.h) return;
  const d = out.data;
  const o = (y * out.w + x) * 4;
  d[o] = d[o] + (c[0] - d[o]) * k;
  d[o + 1] = d[o + 1] + (c[1] - d[o + 1]) * k;
  d[o + 2] = d[o + 2] + (c[2] - d[o + 2]) * k;
  d[o + 3] = 255;
}

/** Ground layer: nearest grid cell per pixel, hill-shaded on land. */
function drawGround(g: TerrainGrid, out: Sheet): void {
  for (let y = 0; y < out.h; y++) {
    const j = Math.min(g.nz - 2, Math.floor((y / out.h) * (g.nz - 1)));
    for (let x = 0; x < out.w; x++) {
      const i = Math.min(g.nx - 2, Math.floor((x / out.w) * (g.nx - 1)));
      const k = j * g.nx + i;
      const code = g.ground[k];
      const c = groundColor(code);
      const wet = code === G_WATER || code === G_FORD;
      const s = wet ? 1 : hillShade((g.heights[k + 1] - g.heights[k]) * 0.5, (g.heights[k + g.nx] - g.heights[k]) * 0.5);
      put(out, x, y, [c[0] * s, c[1] * s, c[2] * s]);
    }
  }
}

/** Dashed rail line between consecutive points (sheet pixels). */
function drawRail(pts: readonly V2[], sx: number, sz: number, out: Sheet): void {
  let run = 0;
  for (let p = 0; p + 1 < pts.length; p++) {
    const ax = pts[p].x * sx, az = pts[p].z * sz, bx = pts[p + 1].x * sx, bz = pts[p + 1].z * sz;
    const n = Math.max(1, Math.ceil(Math.hypot(bx - ax, bz - az)));
    for (let s = 0; s < n; s++, run++) {
      if (run % 4 === 3) continue;
      put(out, Math.round(ax + ((bx - ax) * s) / n), Math.round(az + ((bz - az) * s) / n), SHEET_COLORS.rail, 0.85);
    }
  }
}

function drawCapital(c: V2, sx: number, sz: number, out: Sheet): void {
  const cx = Math.round(c.x * sx), cz = Math.round(c.z * sz);
  const r = Math.max(2, Math.round(Math.max(out.w, out.h) / 64));
  for (let dz = -r - 1; dz <= r + 1; dz++) {
    for (let dx = -r - 1; dx <= r + 1; dx++) {
      const ring = Math.max(Math.abs(dx), Math.abs(dz)) === r + 1;
      put(out, cx + dx, cz + dz, ring ? SHEET_COLORS.paper : SHEET_COLORS.capital);
    }
  }
}

/** The whole thumbnail; its longer side is `size` pixels and the map's aspect is kept. */
export function rasterSheet(g: TerrainGrid, f: SheetFeatures, size: number): Sheet {
  const wide = f.width >= f.depth;
  const w = wide ? size : Math.max(1, Math.round((size * f.width) / f.depth));
  const h = wide ? Math.max(1, Math.round((size * f.depth) / f.width)) : size;
  const out: Sheet = { w, h, data: new Uint8ClampedArray(w * h * 4) };
  drawGround(g, out);
  const sx = w / f.width;
  const sz = h / f.depth;
  for (const line of f.rails) drawRail(line, sx, sz, out);
  for (const c of f.capitals) drawCapital(c, sx, sz, out);
  return out;
}
