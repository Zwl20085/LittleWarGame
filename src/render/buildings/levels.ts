import { pickLod } from '../units/lod';

/**
 * Level of detail per building (5.0 Phase 5): 0 modules, 1 detailed shell, 2 simple shell, -1
 * culled. Levels come from the building's own pixels per metre (perspective-aware, the units'
 * pickLod with its hysteresis); level 0 is capped to the `cap` buildings with the highest scale
 * so a close view over a dense town cannot multiply the module count without bound. Pure.
 */

/** Pixels-per-metre thresholds: modules above the first, detailed shells above the second (high tier). */
export const BUILDING_LOD_PPM: readonly [number, number] = [6.0, 2.2];
/** Most buildings drawn from modules in one frame (high tier). */
export const LEVEL0_CAP = 160;
/** Half-width of the cross-fade band round a threshold (fraction of it). */
export const BLEND_BAND = 0.1;

/**
 * Cross-fade weight of the finer level at `ppm` round `threshold`: 1 above the band, 0 below it,
 * smooth inside. The finer level draws the dither cells below the weight, the coarser one the
 * rest, so a slow zoom dissolves one into the other instead of popping.
 */
export function blendOf(ppm: number, threshold: number, band = BLEND_BAND): number {
  const lo = threshold * (1 - band);
  const hi = threshold * (1 + band);
  if (!(ppm > lo)) return 0;
  if (ppm >= hi) return 1;
  const t = (ppm - lo) / (hi - lo);
  return t * t * (3 - 2 * t);
}

/**
 * Fill `out` with each building's level. `visible[i]` 0 = culled; `prev` = last levels (-1 none);
 * `order` is scratch of at least `ppm.length` entries.
 */
export function chooseLevels(
  ppm: Float32Array, visible: Uint8Array, prev: Int8Array, out: Int8Array, order: Int32Array,
  thresholds: readonly number[] = BUILDING_LOD_PPM, cap = LEVEL0_CAP,
): number {
  let n0 = 0;
  for (let i = 0; i < ppm.length; i++) {
    if (!visible[i]) {
      out[i] = -1;
      continue;
    }
    const lvl = pickLod(ppm[i], thresholds, prev[i] < 0 ? -1 : prev[i]);
    out[i] = lvl;
    if (lvl === 0) order[n0++] = i;
  }
  if (n0 > cap) {
    const sub = Array.from(order.subarray(0, n0)).sort((a, b) => ppm[b] - ppm[a] || a - b);
    for (let j = cap; j < n0; j++) out[sub[j]] = 1;
    n0 = cap;
  }
  return n0;
}

/**
 * chooseLevels for the buildings listed in `cand` only (a move's candidates); the others keep
 * whatever `out` holds. Same levels and cap rule as chooseLevels over those buildings. `alt`:
 * other thresholds for the buildings it picks (ruins keep their own hand-over).
 */
export function chooseLevelsFor(
  cand: readonly number[], ppm: Float32Array, visible: Uint8Array, prev: Int8Array, out: Int8Array,
  thresholds: readonly number[] = BUILDING_LOD_PPM, cap = LEVEL0_CAP,
  alt?: { readonly thresholds: readonly number[]; readonly use: (i: number) => boolean },
): number {
  const zero: number[] = [];
  for (const i of cand) {
    if (!visible[i]) {
      out[i] = -1;
      continue;
    }
    const lvl = pickLod(ppm[i], alt && alt.use(i) ? alt.thresholds : thresholds, prev[i] < 0 ? -1 : prev[i]);
    out[i] = lvl;
    if (lvl === 0) zero.push(i);
  }
  if (zero.length > cap) {
    zero.sort((a, b) => ppm[b] - ppm[a] || a - b);
    for (let j = cap; j < zero.length; j++) out[zero[j]] = 1;
    return cap;
  }
  return zero.length;
}

/**
 * Ruins at level 0 draw the full rubble field and corner pier from RUIN_FINE_PPM up (where the
 * toppled props also show) and the low variants below it; once fine, a ruin stays fine down to
 * RUIN_FINE_KEEP of the threshold, so a zoom resting on it does not swap the meshes back and forth.
 */
export const RUIN_FINE_PPM = 9;
export const RUIN_FINE_KEEP = 0.92;
/** Level-0 module -> its low variant below RUIN_FINE_PPM. */
export const RUIN_LO: Readonly<Record<string, string>> = { rubble: 'rubble_lo', ruin_corner: 'ruin_corner_lo' };

export function ruinFine(ppm: number, wasFine: boolean): boolean {
  return ppm >= RUIN_FINE_PPM * (wasFine ? RUIN_FINE_KEEP : 1);
}
