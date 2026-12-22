import { RINGS } from './formationTable';
import type { Faction, Front } from './types';
import type { V2 } from './vec';

/**
 * 5.1 crowding round 4: slots on concentric arcs round a target, split between the fronts that share
 * the target. Each front gets its own sub-arc (fronts ordered by id), filled from the innermost ring
 * out at the ground's interval, so the fronts of one faction on one capital no longer stack on the
 * same points (formation.ts then only polishes the gaps).
 */

/** A front's share of an arc: sub-arc `idx` of `k`. */
export interface ArcShare {
  readonly idx: number;
  readonly k: number;
}

/** Fronts of `f` with the same target as `s` (same target capital, else the same objective). */
export function sharedTargetShare(f: Faction, s: Front): ArcShare {
  const same = (o: Front): boolean => s.targetCity !== null ? o.targetCity === s.targetCity : s.targetObjective !== null && o.targetObjective === s.targetObjective;
  const ids = f.fronts.filter((o) => o === s || same(o)).map((o) => o.id).sort((a, b) => a - b);
  return { idx: Math.max(0, ids.indexOf(s.id)), k: Math.max(1, ids.length) };
}

export interface RingSpec {
  readonly centre: V2;
  /** Bearing of the arc's middle from the centre (rad). */
  readonly bearing: number;
  readonly halfArc: number;
  /** Innermost ring radius (m). */
  readonly r0: number;
  readonly n: number;
  readonly share: ArcShare;
  /** Rings inside this radius use the town interval (m; 0 = open ground everywhere). */
  readonly townR: number;
  /** Rings inside this radius are shared by all the fronts (round-robin on the full arc, RINGS.core*). */
  readonly coreR?: number;
  /** Interval along and between the rings outside the core, on any ground (m; RINGS' intervals otherwise). */
  readonly gapM?: number;
}

/** n slots on the front's sub-arc, innermost ring first, each ring at the ground's interval. */
export function ringLayout(spec: RingSpec): V2[] {
  const { centre, bearing, halfArc, n, share, townR } = spec;
  const w = (2 * halfArc) / share.k;
  const a0 = bearing - halfArc + w * share.idx;
  const out: V2[] = [];
  let r = Math.max(1, spec.r0);
  for (let ring = 0; out.length < n; ring++) {
    // Core rings (a storm's capture zone): the full arc at the core interval, dealt round-robin to the fronts.
    if (r < (spec.coreR ?? 0)) {
      const m = Math.max(share.k, Math.floor((r * 2 * halfArc) / RINGS.coreLateralM));
      for (let i = share.idx; i < m && out.length < n; i += share.k) {
        const a = bearing - halfArc + (2 * halfArc * (i + 0.5)) / m;
        out.push({ x: centre.x + Math.cos(a) * r, z: centre.z + Math.sin(a) * r });
      }
      r += RINGS.coreDepthM;
      continue;
    }
    const town = r < townR;
    const lat = spec.gapM ?? (town ? RINGS.townLateralM : RINGS.openLateralM);
    const m = Math.max(1, Math.floor((r * w) / lat));
    // Alternate rings are staggered by a quarter slot so the echelons do not stand file behind file.
    const stagger = ring % 2 === 0 ? 0.5 : m > 1 ? 0.75 : 0.5;
    for (let i = 0; i < m && out.length < n; i++) {
      const a = a0 + (w * (i + stagger)) / m;
      out.push({ x: centre.x + Math.cos(a) * r, z: centre.z + Math.sin(a) * r });
    }
    r += spec.gapM ?? (town ? RINGS.townDepthM : RINGS.openDepthM);
  }
  return out;
}

/** n points spread evenly over the front's sub-arc at radius r (routes, dig parties). */
export function arcPoints(centre: V2, bearing: number, halfArc: number, r: number, n: number, share: ArcShare): V2[] {
  const w = (2 * halfArc) / share.k;
  const a0 = bearing - halfArc + w * share.idx;
  const out: V2[] = [];
  for (let i = 0; i < n; i++) {
    // Centres of n equal parts: neighbouring fronts' sub-arcs never share an end point.
    const a = a0 + (w * (i + 0.5)) / n;
    out.push({ x: centre.x + Math.cos(a) * r, z: centre.z + Math.sin(a) * r });
  }
  return out;
}
