import type { Fort } from '../sim/types';
import { CUT_CREST } from './trenchCut';
/**
 * The ground scar map's churned-earth mark (ground/scarMap.ts ScarMap.scorch): bare earth without a
 * crater's rim, bowl and thrown clods. Crater stamps (ScarSink.stamp) threw clods onto the cut and
 * bank, which then read as a flat surface (r4e stills).
 */
export interface BayScarSink {
  scorch(x: number, z: number, radius: number, soot: number, churn: number, seed: number): void;
}

/**
 * 5.1 traced trench lines (sim fieldworks.ts): pieces shorter than this are bays of one line,
 * drawn straight (the traverses are in the bay corners) and swept together as one earthwork per
 * chain of bays sharing their ends, slimmer and lower than the old 46 m pieces.
 */
export const BAY_MAX_M = 27;
/** Chain sweeps live in `sweeps` under this offset + their first bay's id (no clash with fort ids). */
export const CHAIN_ID = 1e9;
/**
 * The cut (trenchCut.ts): width scale; parapet crest lateral offset and height (unscaled, m, read
 * off the cut's profile); bag tone of the MG nests; depth drawn for a wrecked bay; bays stamp bare earth from this depth.
 */
export const CUT = { lateral: 1.0, crestLat: CUT_CREST.lat, crestY: CUT_CREST.y, bagTone: 0.55, wreckedK: 0.3, stampFrom: 0.3, endK: 0.15 } as const;

export const isBayPiece = (f: Fort): boolean => f.kind === 'trench' && (f.length ?? (f.start && f.end ? Math.hypot(f.end.x - f.start.x, f.end.z - f.start.z) : 99)) < BAY_MAX_M;

export const endKey = (p: { x: number; z: number }): string => `${Math.round(p.x * 20)},${Math.round(p.z * 20)}`;

/** Stamp bare earth under a bay's cut and trampled earth behind it (toward its own side). */
export function stampBayEarth(sink: BayScarSink, f: Fort): void {
  if (!f.start || !f.end) return;
  const s = f.start;
  const e = f.end;
  const len = Math.hypot(e.x - s.x, e.z - s.z) || 1;
  const side = Math.cos(f.facing) * -(e.z - s.z) + Math.sin(f.facing) * (e.x - s.x) >= 0 ? 1 : -1;
  const bx = ((e.z - s.z) / len) * side;
  const bz = (-(e.x - s.x) / len) * side;
  for (let d = 1.5; d < len; d += 3.5) {
    const x = s.x + ((e.x - s.x) * d) / len;
    const z = s.z + ((e.z - s.z) * d) / len;
    // Wider than the cut, so its outer edges sit on bare earth rather than a hard edge on the grass.
    sink.scorch(x, z, 4.6 * CUT.lateral, 0, 1, f.id * 31 + Math.round(d));
    sink.scorch(x - bx * 4, z - bz * 4, 3.4, 0, 0.8, f.id * 41 + Math.round(d));
    sink.scorch(x + bx * 4, z + bz * 4, 3.2, 0, 0.6, f.id * 37 + Math.round(d));
  }
}
