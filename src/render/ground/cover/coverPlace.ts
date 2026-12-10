import { hashFinal, hashMix, makeRng } from '../../fx/rng';
import { decodeDist } from '../planLayout';

/**
 * Deterministic placement of ground cover: hedge bushes along the baked hedge lines and grass
 * tufts per cell (crater debris: craterDebris.ts). Pure functions (tests in groundCover.test.ts);
 * the meshes live in hedgerows.ts, clods.ts and tufts.ts.
 */

/** The plan texture read back to the CPU (planLayout.ts layout). */
export interface PlanBytes {
  readonly data: Uint8Array;
  readonly w: number;
  readonly h: number;
  readonly texel: number;
}

export interface CoverPoint {
  readonly x: number;
  readonly z: number;
  /** Size multiplier (about 0.6 .. 1.4). */
  readonly scale: number;
  /** Rotation about the vertical (rad). */
  readonly rot: number;
  /** 0..1 colour / shape variant. */
  readonly v: number;
  /** Hedge: bush mesh 0-2, or 3 = a hedgerow tree. Other cover: 0. */
  readonly kind: number;
}

export const COVER = {
  /** Bushes per hedge texel (a 1.4 m texel holds about one clump). */
  hedgeDensity: 0.6,
  /** Texels whose hedge distance is below this (m) are hedge. */
  hedgeInside: 0.1,
  /** Bush size range. */
  bushScale: [0.6, 1.6] as const,
  /** A second, overlapping bush on this share of hedge texels. */
  overlap: 0.2,
  /** Gateways: one per `gateCell` m square with probability `gateChance`, `gateHalf` m each side. */
  gateCell: 40,
  gateChance: 0.6,
  gateHalf: 3,
  /** Hedge trees: chance per placed bush: about one every 30-80 m of hedge. */
  treeChance: 0.02,
  /** Tufts per square metre at density 1. */
  tuftsPerM2: 0.6,
} as const;

const seeded = (a: number, b: number, c: number): number => hashFinal(hashMix(hashMix(hashMix(0x2545f491, a), b), c));

/** Is (x, z) inside a gateway (a seeded gap in the hedges, about one per field side)? */
function inGateway(x: number, z: number, seed: number): boolean {
  const c = COVER.gateCell;
  const ci = Math.floor(x / c);
  const cj = Math.floor(z / c);
  for (let dj = -1; dj <= 1; dj++) {
    for (let di = -1; di <= 1; di++) {
      const r = makeRng(seeded(ci + di, cj + dj, seed ^ 0x6a7e));
      if (r.next() > COVER.gateChance) continue;
      const gx = (ci + di + r.next()) * c;
      const gz = (cj + dj + r.next()) * c;
      if (Math.hypot(x - gx, z - gz) < COVER.gateHalf) return true;
    }
  }
  return false;
}

/** Bush clumps (three shapes, 0.6x-1.6x, some overlapping) and a few trees on the plan's hedges. */
export function hedgePoints(p: PlanBytes, seed: number): CoverPoint[] {
  const out: CoverPoint[] = [];
  const [s0, s1] = COVER.bushScale;
  for (let j = 0; j < p.h; j++) {
    for (let i = 0; i < p.w; i++) {
      const o = (j * p.w + i) * 4;
      if (decodeDist(p.data[o + 2]) > COVER.hedgeInside) continue;
      const r = makeRng(seeded(i, j, seed));
      if (r.next() > COVER.hedgeDensity) continue;
      const x = (i + r.next()) * p.texel;
      const z = (j + r.next()) * p.texel;
      if (inGateway(x, z, seed)) continue;
      if (r.next() < COVER.treeChance) {
        out.push({ x, z, scale: 0.8 + 0.5 * r.next(), rot: r.next() * 6.2832, v: r.next(), kind: 3 });
        continue;
      }
      const bush = (dx: number, dz: number): CoverPoint => ({ x: x + dx, z: z + dz, scale: s0 + (s1 - s0) * r.next() ** 1.3, rot: r.next() * 6.2832, v: r.next(), kind: Math.floor(r.next() * 2.999) });
      out.push(bush(0, 0));
      if (r.next() < COVER.overlap) out.push(bush((r.next() - 0.5) * 1.2, (r.next() - 0.5) * 1.2));
    }
  }
  return out;
}

/** Grass tufts in square cell (ci, cj) of side `cell` m, at `density` 0..1. */
export function tuftPoints(ci: number, cj: number, cell: number, density: number, seed: number): CoverPoint[] {
  const n = Math.round(cell * cell * COVER.tuftsPerM2 * Math.max(0, Math.min(1, density)));
  const r = makeRng(seeded(ci, cj, seed));
  const out: CoverPoint[] = [];
  for (let k = 0; k < n; k++) out.push({ x: (ci + r.next()) * cell, z: (cj + r.next()) * cell, scale: 0.6 + 0.8 * r.next(), rot: r.next() * 6.2832, v: r.next(), kind: 0 });
  return out;
}
