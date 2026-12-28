import { pickLod, type LodView } from '../units/lod';
import type { PlantFamily } from './placement';

/**
 * Vegetation levels of detail (5.0 vegetation, stage 1). Plants are grouped in square map cells;
 * every plant of a cell uses the level picked from the pixels per metre at the cell's nearest
 * point (so the foreground of a perspective view gets the detailed meshes and the horizon the
 * impostors). Levels: trees 0 mesh, 1 low mesh, 2 impostor; bushes 0, 1, 2 = not drawn;
 * ferns 0, 1 = not drawn. Pure; the per-frame state lives in vegField.ts.
 */

export type LodGroup = 'tree' | 'bush' | 'fern' | 'debris' | 'rock';

export const VEG_LOD = {
  /** Cell side (m). */
  cell: 50,
  /** Descending ppm thresholds per group (units/lod.ts pickLod). */
  /** (Trees: an impostor of 45 pixels is not told from the low mesh, which costs 170 to 270 triangles.) */
  tree: [11, 4.4],
  bush: [5, 2],
  fern: [6.5],
  debris: [4],
  /** Boulders: full mesh near hero zoom only (stage 5: a dense cluster in the close band cost
   *  1.3 ms at 5 px/m), low mesh, then not drawn (below 1 px/m, as the 4.x scatter). */
  rock: [9, 1],
} as const;

/** Threshold scale of interior trees (deep in a stand: they switch to coarser levels sooner). */
export const INTERIOR_SCALE = 3.6;

/**
 * Half-width of the per-plant switch band around a threshold (share of the threshold). Stage 8d:
 * 20 % at the level-0 / level-1 swap (neighbours switch at well spread zooms); the later swaps
 * (level 1 / impostor) keep 12 %, so interior trees stay impostors across the close band.
 */
export const FADE_BAND = 0.2;
export const FADE_BAND_FAR = 0.12;

/** Band of threshold `i` (`band0`: the level-0 band in use). */
/** Cells are culled against the view frustum grown by this much (m): shadows of trees just off screen,
 * and the slack a moving view may use before the drawn cells follow (rebuildGate.ts). */
export const CULL_PAD = 25;
/**
 * Each cell's level span is computed with its near ppm raised and far ppm lowered by this share, so
 * the drawn levels stay a superset of what the shader's per-plant fade wants while the view's scale
 * drifts that much between rebuilds (rebuildGate.ts SCALE_TOL / MOVE_OF_DIST).
 */
export const SPAN_MARGIN = 0.1;

export function bandOf(i: number, band0: number = FADE_BAND): number {
  return i === 0 ? band0 : FADE_BAND_FAR;
}

/**
 * Level-0 band for a season index (0 summer .. 3 spring): winter keeps the narrow band, since the
 * wider one drew more see-through twig crowns at forest-close (+0.4 ms in the stage 8d hold).
 */
export function winterBand0(season: number): number {
  return season > 1.5 && season < 2.5 ? FADE_BAND_FAR : FADE_BAND;
}

/** Stones smaller than this instance scale cast no shadow at any level (vegMaterial depth pass). */
export const ROCK_CAST_MIN = 0.7;

/**
 * Mesh levels that cast shadows (level index < result) of a species with `levels` levels. Trees cast
 * through their impostor quads; bushes only at full mesh; stones at every level, so the shadow
 * never pops at the level switch (small stones excluded by ROCK_CAST_MIN).
 */
export function castLevels(group: LodGroup, levels: number): number {
  return group === 'rock' ? levels : group === 'bush' ? 1 : 0;
}

export function groupOf(f: PlantFamily): LodGroup {
  return f === 'bush' ? 'bush' : f === 'fern' ? 'fern' : f === 'debris' ? 'debris' : f === 'rock' ? 'rock' : 'tree';
}

function smooth(e0: number, e1: number, x: number): number {
  const t = Math.min(1, Math.max(0, (x - e0) / (e1 - e0)));
  return t * t * (3 - 2 * t);
}

/**
 * Weight of `level` for a plant at `ppm` (thresholds scaled by `scale`; interior trees use > 1):
 * level i shows where the ppm is above threshold i but not above threshold i - 1, with a smooth
 * band of ±bandOf(i) around threshold i. The weights of all levels (the last one being the
 * impostor or nothing) sum to 1. Mirrored in GLSL by vegMaterial.ts / billboards.ts (`vegFade`).
 */
export function fadeAt(group: LodGroup, level: number, ppm: number, scale = 1): number {
  const t: readonly number[] = VEG_LOD[group];
  const above = (i: number): number => (i < 0 ? 0 : i >= t.length ? 1 : smooth(t[i] * scale * (1 - bandOf(i)), t[i] * scale * (1 + bandOf(i)), ppm));
  return above(level) - above(level - 1);
}

/**
 * Levels a cell must draw so every plant in it can cross-fade: from the finest level any plant
 * may show at the cell's nearest point (`ppmNear`, scale 1) to the coarsest at its farthest point
 * (`ppmFar`, scale `scaleMax`). Returns [finest, coarsest]; index thresholds.length = impostor or none.
 */
export function levelSpan(group: LodGroup, ppmNear: number, ppmFar: number, scaleMax = 1, thresholds?: readonly number[], band0: number = FADE_BAND): [number, number] {
  return levelSpanInto([0, 0], group, ppmNear, ppmFar, scaleMax, thresholds, band0);
}

/** levelSpan written into `out` (per-frame callers: no array per call). */
export function levelSpanInto(out: [number, number], group: LodGroup, ppmNear: number, ppmFar: number, scaleMax = 1, thresholds?: readonly number[], band0: number = FADE_BAND): [number, number] {
  const t: readonly number[] = thresholds ?? VEG_LOD[group];
  let lo = t.length;
  for (let i = 0; i < t.length; i++) if (ppmNear > t[i] * (1 - bandOf(i, band0))) { lo = i; break; }
  let hi = t.length;
  for (let i = 0; i < t.length; i++) if (ppmFar >= t[i] * scaleMax * (1 + bandOf(i, band0))) { hi = i; break; }
  out[0] = lo;
  out[1] = Math.max(lo, hi);
  return out;
}

/**
 * Debug (stage 10 swap measures): a span widened to hold the forced mesh level (0 or 1) when the cell
 * already draws a mesh level; force < 0 (off) or impostor-only spans come back unchanged.
 */
export function forceSpan(span: readonly [number, number], force: number): [number, number] {
  return forceSpanInto([span[0], span[1]], force);
}

/** forceSpan applied to `span` in place. */
export function forceSpanInto(span: [number, number], force: number): [number, number] {
  if (force < 0 || span[0] > 1) return span;
  span[0] = Math.min(span[0], force);
  span[1] = Math.max(span[1], force);
  return span;
}

/** Level of a cell at `ppm`, with hysteresis against `prev` (-1: none). */
export function cellLevel(group: LodGroup, ppm: number, prev: number): number {
  return pickLod(ppm, VEG_LOD[group], prev);
}

/** Pixels per metre at the point of the cell box nearest to the camera (ground height y). */
export function cellPpm(view: LodView, x0: number, z0: number, x1: number, z1: number, y: number): number {
  if (!view.perspective) return view.k;
  const nx = Math.min(x1, Math.max(x0, view.x));
  const nz = Math.min(z1, Math.max(z0, view.z));
  return view.k / Math.max(1e-3, Math.hypot(nx - view.x, y - view.y, nz - view.z));
}

/** Pixels per metre at the point of the cell box farthest from the camera (ground height y). */
export function cellPpmFar(view: LodView, x0: number, z0: number, x1: number, z1: number, y: number): number {
  if (!view.perspective) return view.k;
  const fx = Math.abs(x0 - view.x) > Math.abs(x1 - view.x) ? x0 : x1;
  const fz = Math.abs(z0 - view.z) > Math.abs(z1 - view.z) ? z0 : z1;
  return view.k / Math.max(1e-3, Math.hypot(fx - view.x, y - view.y, fz - view.z));
}

export interface CellBox {
  readonly x0: number;
  readonly z0: number;
  readonly x1: number;
  readonly z1: number;
}

/** Square cells over the map; index = j * nx + i. */
export class CellGrid {
  readonly nx: number;
  readonly nz: number;

  constructor(width: number, depth: number, readonly cell: number) {
    this.nx = Math.max(1, Math.ceil(width / cell));
    this.nz = Math.max(1, Math.ceil(depth / cell));
  }

  get count(): number {
    return this.nx * this.nz;
  }

  cellOf(x: number, z: number): number {
    const i = Math.min(this.nx - 1, Math.max(0, Math.floor(x / this.cell)));
    const j = Math.min(this.nz - 1, Math.max(0, Math.floor(z / this.cell)));
    return j * this.nx + i;
  }

  box(c: number): CellBox {
    const i = c % this.nx;
    const j = Math.floor(c / this.nx);
    return { x0: i * this.cell, z0: j * this.cell, x1: (i + 1) * this.cell, z1: (j + 1) * this.cell };
  }
}
