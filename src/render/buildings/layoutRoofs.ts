import { crossGable, rand, type RoofType } from './look';
import { faces, eachBay, type Ctx } from './layoutCore';

/**
 * Roofs of the authored buildings (5.0 Phase 5): gabled (segments along the ridge, a verge with
 * its gable triangle at each end), hipped (hip ends taking min(w, d) / 2 of the length each, a
 * pyramid when the house is deeper than wide), mansard (steep lower slope with dormers, shallow
 * upper slope, hipped ends) and flat with a parapet. Houses may carry a cross gable over the front
 * door, blocks dormers on pitched slopes. Module frames: roof ridge along X, eaves at y = 0.
 */

export interface RoofSpec {
  readonly w: number;
  readonly d: number;
  /** Eaves height above the base. */
  readonly H: number;
  /** Rise from the eaves to the ridge (0 for flat). */
  readonly rh: number;
  /** End module of a gabled roof (render gable or boarded barn gable). */
  readonly end: 'roof_end' | 'barn_end';
  readonly dormers: boolean;
  /** x offset of the roof centre and its length (a church nave roof stops at the tower). */
  readonly x0?: number;
}

/**
 * Dormers per roof segment and slope as one bitmask (bit 2i: the +z slope of segment i, 2i + 1:
 * the -z slope), shared by the modules (level 0) and the shell (level 1, aType.y), so both levels
 * show the same dormers. A float attribute holds 24 bits exactly: segments past
 * DORMER_MAX_SEGMENTS carry no dormers in either level (the cap; long roofs are rare).
 */
export const DORMER_MAX_SEGMENTS = 12;
/** The slope the mansard module's dormer stands on (its Blender -y face: +z in the module frame). */
export const MANSARD_DORMER_SIDE = 1;

/** Roof segments along the ridge: hip ends take min(w, d) / 2 of the length each. */
export function roofSegments(w: number, d: number, roof: RoofType, bay: number): { inward: number; span: number; n: number } {
  const hipped = roof === 'hip' || roof === 'mansard';
  const inward = hipped ? Math.min(w, d) / 2 : 0;
  const span = w - 2 * inward;
  return { inward, span, n: span > 0.3 ? Math.max(1, Math.round(span / bay)) : 0 };
}

/** Roof segments of a damaged pitched roof shown broken (no dormer on them). */
function brokenSegment(seed: number, state: number, roof: RoofType, i: number, n: number): boolean {
  const forced = Math.floor(rand(seed, 599) * n);
  return state === 1 && roof !== 'mansard' && (i === forced || rand(seed, 600 + i) < 0.3);
}

/** The dormer bitmask (see DORMER_MAX_SEGMENTS) of a roof; 0 for flat roofs. */
export function dormerMask(seed: number, state: number, roof: RoofType, w: number, d: number, bay: number, dormers: boolean): number {
  if (roof === 'flat') return 0;
  const { n } = roofSegments(w, d, roof, bay);
  let mask = 0;
  for (let i = 0; i < Math.min(n, DORMER_MAX_SEGMENTS); i++) {
    if (roof === 'mansard') {
      if (rand(seed, 620 + i) < 0.7) mask += 2 ** (2 * i + (MANSARD_DORMER_SIDE > 0 ? 0 : 1));
      continue;
    }
    if (!dormers || brokenSegment(seed, state, roof, i, n)) continue;
    for (const s of [1, -1]) if (!(rand(seed, 700 + i * 2 + (s > 0 ? 0 : 1)) > 0.7)) mask += 2 ** (2 * i + (s > 0 ? 0 : 1));
  }
  return mask;
}

const hasBit = (mask: number, k: number): boolean => Math.floor(mask / 2 ** k) % 2 === 1;

export function roof(c: Ctx, r: RoofSpec): void {
  if (c.roof === 'flat') return flatRoof(c, r);
  const t = c.dims.town;
  const sy = r.rh / t.roofRise;
  const sz = r.d / t.roofDepth;
  const x0 = r.x0 ?? 0;
  const hipped = c.roof === 'hip' || c.roof === 'mansard';
  const { inward, span, n } = roofSegments(r.w, r.d, c.roof, t.bay);
  const seg = c.roof === 'mansard' ? 'mansard_seg' : 'roof_seg';
  const mask = dormerMask(c.inp.seed, c.inp.state, c.roof, r.w, r.d, t.bay, r.dormers);
  const mside = MANSARD_DORMER_SIDE > 0 ? 0 : 1;
  for (let i = 0; i < n; i++) {
    const x = x0 - span / 2 + (i + 0.5) * (span / n);
    // A damaged roof always has one broken section, others by chance.
    const broken = brokenSegment(c.inp.seed, c.inp.state, c.roof, i, n);
    const set = c.roof === 'mansard' ? (hasBit(mask, 2 * i + mside) ? 0 : 2) : 0;
    c.e.add(broken ? 'roof_seg_d' : seg, x, r.H, 0, 0, span / n / t.bay, sy, sz, set);
    if (c.roof !== 'mansard' && !broken) dormers(c, x, r, i, mask);
  }
  if (hipped) {
    const end = c.roof === 'mansard' ? 'mansard_end' : 'hip_end';
    const sx = (2 * inward) / t.roofDepth;
    c.e.add(end, x0 + r.w / 2, r.H, 0, 0, sx, sy, sz);
    c.e.add(end, x0 - r.w / 2, r.H, 0, Math.PI, sx, sy, sz);
  } else {
    c.e.add(r.end, x0 + r.w / 2, r.H, 0, 0, 1, sy, sz);
    c.e.add(r.end, x0 - r.w / 2, r.H, 0, Math.PI, 1, sy, sz);
  }
  if (c.inp.archetype === 'house' && c.roof !== 'mansard' && r.w >= 7.5 && crossGable(c.inp.seed)) {
    // A wall gable rising from the front eaves over the door bay; its ridge stays under the main one.
    c.e.add('cross_gable', 0, r.H, r.d / 2, 0, 1, Math.min(1, (r.rh * 0.75) / 2.8), 1);
  }
}

function dormers(c: Ctx, x: number, r: RoofSpec, i: number, mask: number): void {
  const t = c.dims.town;
  const slope = r.rh / (r.d / 2);
  const inset = 0.9;
  for (const s of [1, -1]) {
    if (!hasBit(mask, 2 * i + (s > 0 ? 0 : 1))) continue;
    // Base on the tiles (0.12 m thick in the nominal roof, scaled with the rise).
    const y = r.H + slope * inset + 0.12 * (r.rh / t.roofRise);
    c.e.add('dormer', x, y, s * (r.d / 2 - inset), s > 0 ? 0 : Math.PI, 1, 1, t.dormerSlope / slope);
  }
}

/** Flat roof behind a parapet on every face (blocks, towers): parapet bays and the roof slab. */
function flatRoof(c: Ctx, r: RoofSpec): void {
  const t = c.dims.town;
  for (const f of faces(r.w, r.d, t.blockBay)) {
    eachBay(f, (_i, x, z, yaw, w) => c.e.add('blk_parapet', x, r.H, z, yaw, w / t.blockBay, 1, 1));
  }
  c.e.add('flat_roof', r.x0 ?? 0, r.H, 0, 0, r.w, 1, r.d);
}
