import { hashFinal, hashMix, makeRng } from '../../fx/rng';

const seeded = (a: number, b: number, c: number): number => hashFinal(hashMix(hashMix(hashMix(0x2545f491, a), b), c));

/**
 * What a crater throws, where it lands and what it looks like (pure: no three.js). Earth ground
 * throws irregular clods and a few pale stones; paved ground (roads, town streets) throws flat
 * grey-buff paving and stone fragments with a little earth from under them. Pieces are densest
 * just outside the rim and thin out to ~2.7 crater radii; none land on water or in buildings.
 */

/** Base shapes (clodShapes.ts): squashed chunk, sheared chunk, wedge, slab. */
export const CLOD_SHAPES = ['chunk', 'sheared', 'wedge', 'slab'] as const;
export type ClodShape = 0 | 1 | 2 | 3;
/** What a piece is made of (its colour family). */
export type ClodStuff = 'earth' | 'stone' | 'paving';
/** The ground a piece lands on, as the crater debris needs it. */
export type DebrisSurface = 'earth' | 'paved' | 'none';

export const DEBRIS = {
  /** Pieces per metre of crater radius. */
  perM: 4,
  /** Paved ground: extra pieces per metre of radius, landing in the rim band (a broken ring of slabs). */
  pavedRimPerM: 4,
  /** Landing distance in crater radii: rim .. outer reach, skewed toward the rim; the rim band. */
  reach: [0.8, 2.7] as const,
  reachSkew: 2.5,
  rimBand: 1.3,
  /**
   * Size (largest horizontal extent, m) by distance: at the rim lumps of 0.12-0.4 m, at the outer
   * reach crumbs of 0.06-0.16 m (skews: more small ones). Paving fragments 1.4x larger (to 0.45 m).
   */
  rimSize: [0.12, 0.4] as const,
  farSize: [0.06, 0.16] as const,
  sizeSkew: 1.8,
  pavingK: 1.4,
  maxSize: 0.5,
  /** Earth: big lumps thrown onto the rim (count per crater, size m, rim band in radii). */
  lumps: [6, 10] as const,
  lumpSize: [0.3, 0.5] as const,
  lumpBand: [0.85, 1.3] as const,
  /** Earth: share of the scattered pieces kept (crumbs round the lumps, so they are not alone). */
  earthCrumbs: 1 / 3,
  /** Tilt off level (rad): loose pieces a little; paving slabs in the rim band lean outward, up to 0.35. */
  tilt: 0.08,
  rimTilt: [0.15, 0.35] as const,
  /** On earth: share of pale stones among the clods. */
  stoneShare: 0.15,
  /** On paving: share of earth from under the paving. */
  pavedEarth: 0.25,
} as const;

/** One thrown piece. */
export interface DebrisPoint {
  readonly x: number;
  readonly z: number;
  /** Largest horizontal extent (m). */
  readonly size: number;
  readonly shape: ClodShape;
  readonly stuff: ClodStuff;
  /** Landed on paved ground (roads, town): paving and the earth from under it get the weak contact blob. */
  readonly onPaving: boolean;
  /** Yaw about the piece's own vertical (rad). */
  readonly yaw: number;
  /** Tilt off level (rad) and the world direction its top leans toward (rad, atan2(z, x)). */
  readonly tilt: number;
  readonly tiltDir: number;
  /** Per-axis stretch of the base shape: x, height, z (about 1). */
  readonly sx: number;
  readonly sy: number;
  readonly sz: number;
  /** 0..1 variant (colour within the family; winter's kept share). */
  readonly v: number;
}

/** Shape by material: clods are chunks (some sheared, a few wedges); paving breaks into slabs and wedges. */
function pickShape(stuff: ClodStuff, u: number): ClodShape {
  if (stuff === 'paving') return u < 0.6 ? 3 : u < 0.9 ? 2 : 0;
  if (stuff === 'stone') return u < 0.5 ? 2 : u < 0.8 ? 0 : 3;
  return u < 0.45 ? 0 : u < 0.8 ? 1 : 2;
}

const lerp = (a: number, b: number, t: number): number => a + (b - a) * t;

/**
 * The pieces thrown by a crater at (x, z) of `radius` m (`seed` from the scar stamp). The landing
 * surface decides each piece's material; `none` (water, inside a building) drops it. Paved ground
 * gets a second, rim-band set (kept only where it lands on paving): the broken ring of slabs. Earth
 * gets 6-10 big lumps on the rim (kept only on earth) and keeps a third of the scattered pieces as
 * small crumbs.
 */
export function craterDebris(x: number, z: number, radius: number, seed: number, surfaceAt: (x: number, z: number) => DebrisSurface): DebrisPoint[] {
  if (!(radius >= 1)) return [];
  const r = makeRng(seeded(Math.round(x * 4), Math.round(z * 4), seed));
  const throwDir = r.next() * 6.2832;
  const n = Math.round(radius * DEBRIS.perM);
  const nRim = Math.round(radius * DEBRIS.pavedRimPerM);
  const nLump = DEBRIS.lumps[0] + Math.floor(r.next() * (DEBRIS.lumps[1] - DEBRIS.lumps[0] + 0.999));
  // Smaller craters throw smaller pieces.
  const sizeK = Math.min(1, 0.55 + radius / 6);
  const out: DebrisPoint[] = [];
  for (let k = 0; k < n + nRim + nLump; k++) {
    const rimSet = k >= n && k < n + nRim;
    const lump = k >= n + nRim;
    // Every draw is taken whether or not the piece lands, so one piece never shifts the next.
    const a = throwDir + (r.next() + r.next() - 1) * Math.PI * (rimSet ? 1 : 0.9);
    const uD = r.next();
    const dr = lump ? lerp(DEBRIS.lumpBand[0], DEBRIS.lumpBand[1], uD) : rimSet ? lerp(DEBRIS.reach[0], DEBRIS.rimBand, uD) : lerp(DEBRIS.reach[0], DEBRIS.reach[1], uD ** DEBRIS.reachSkew);
    const t = (dr - DEBRIS.reach[0]) / (DEBRIS.reach[1] - DEBRIS.reach[0]);
    const uS = r.next() ** DEBRIS.sizeSkew;
    const base = lerp(lerp(DEBRIS.rimSize[0], DEBRIS.rimSize[1], uS), lerp(DEBRIS.farSize[0], DEBRIS.farSize[1], uS), Math.min(1, t * 1.6));
    const uMat = r.next(), uShape = r.next(), v = r.next();
    const yaw = r.next() * 6.2832;
    const uTilt = r.next(), uTiltDir = r.next();
    const sx = 0.9 + 0.2 * r.next(), sy = 0.85 + 0.2 * r.next(), sz = 0.9 + 0.2 * r.next();
    const px = x + Math.cos(a) * dr * radius, pz = z + Math.sin(a) * dr * radius;
    const surface = surfaceAt(px, pz);
    if (surface === 'none' || (rimSet && surface !== 'paved') || (lump && surface !== 'earth')) continue;
    // Earth: the lumps carry the rim; of the scattered pieces only a share stays, as small crumbs.
    const crumb = !lump && !rimSet && surface === 'earth';
    // Every third scattered piece (not a coin flip: no crater is left with lumps alone).
    if (crumb && k % Math.round(1 / DEBRIS.earthCrumbs) !== 0) continue;
    const stuff: ClodStuff = rimSet ? 'paving' : surface === 'paved' ? (uMat < DEBRIS.pavedEarth ? 'earth' : 'paving') : uMat < DEBRIS.stoneShare ? 'stone' : 'earth';
    const shape = pickShape(stuff, uShape);
    const raw = lump ? lerp(DEBRIS.lumpSize[0], DEBRIS.lumpSize[1], uS) : crumb ? lerp(DEBRIS.farSize[0], DEBRIS.farSize[1], uS) : base * (stuff === 'paving' ? DEBRIS.pavingK : 1);
    const size = Math.min(DEBRIS.maxSize, raw * sizeK);
    // Slabs and wedges of paving in the rim band are heaved up: they lean outward (top away from the crater).
    const heaved = stuff === 'paving' && shape !== 0 && dr <= DEBRIS.rimBand;
    const tilt = heaved ? lerp(DEBRIS.rimTilt[0], DEBRIS.rimTilt[1], uTilt) : uTilt * DEBRIS.tilt;
    const tiltDir = heaved ? a : uTiltDir * 6.2832;
    out.push({ x: px, z: pz, size, shape, stuff, onPaving: surface === 'paved', yaw, tilt, tiltDir, sx, sy, sz, v });
  }
  return out;
}
