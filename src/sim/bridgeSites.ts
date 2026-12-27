import { Ground, type Terrain } from './terrain';
import type { V2 } from './vec';

/**
 * Bridge sites (5.0 bridge damage, step 1): one record per fixed river crossing of the map's
 * roads and rail lines, derived purely from the map so the worker and the main-thread mirror
 * (and the renderer) get the same list with the same ids.
 *
 * Ids are dense, 0..n-1:
 * - Road bridges first: id k = the k-th fixed bridge of `Terrain.bridges` (built once in the
 *   Terrain constructor; engineer pontoons are appended later and are not sites).
 * - Rail bridges next: per rail line in `MapDef.rails` order, its water crossings in order along
 *   the line (runs of 2 m samples over the river channel, as the renderer's railCrossings).
 */

export type BridgeKind = 'road' | 'rail';

export interface BridgeSite {
  readonly id: number;
  readonly kind: BridgeKind;
  /** Centre of the span (m). */
  readonly x: number;
  readonly z: number;
  /** Direction across the river (radians, sim heading: atan2(dz, dx)). */
  readonly angle: number;
  /** Span length bank to bank (m). */
  readonly length: number;
  /** Half the deck width (m), for hit tests. */
  readonly halfWidth: number;
  /** Deck height (m), for the destruction burst. */
  readonly deckY: number;
  /** HE damage that destroys it (bridgeMaxHp). */
  readonly maxHp: number;
  /** Rail: index of its line in `MapDef.rails` (= `RailLine.id`) and arc length of the centre along it; road: -1 and 0. */
  readonly line: number;
  readonly lineS: number;
}

/** Deck half widths (m): a two-lane road bridge and a single-track rail bridge. */
export const BRIDGE_HALF_WIDTH: Readonly<Record<BridgeKind, number>> = { road: 4, rail: 3 };

/**
 * Rail crossings: sample step, bank padding, shortest water run and deck height over the water
 * (the renderer's `RAIL_BRIDGE` values), and the distance within which a renderer rail plan
 * matches its site.
 */
export const RAIL_SITE = { stepM: 2, padM: 5, minRunM: 6, deckAboveWaterM: 1.2, matchM: 15 } as const;

/** Hit points (HE damage) that destroy a bridge: per kind, base plus per metre of span. */
export const BRIDGE_HP = {
  hpBase: { road: 1800, rail: 2400 } as Readonly<Record<BridgeKind, number>>,
  hpPerM: { road: 40, rail: 50 } as Readonly<Record<BridgeKind, number>>,
  /**
   * 6.0: metres of span that count. A bridge falls when one span is cut, so the long bridges of the wide rivers
   * (60-140 m) are no harder to drop than a 45 m one; shorter ones (the hand maps, pre-6.0 saves) are as before.
   */
  lenCapM: 45,
} as const;

export function bridgeMaxHp(kind: BridgeKind, length: number): number {
  return BRIDGE_HP.hpBase[kind] + BRIDGE_HP.hpPerM[kind] * Math.min(length, BRIDGE_HP.lenCapM);
}

/** River channel cell: water, ford, or road over the channel (causeway / pontoon). */
function inChannel(t: Terrain, x: number, z: number): number {
  const i = Math.min(t.nx - 1, Math.max(0, Math.round(x / t.cell)));
  const j = Math.min(t.nz - 1, Math.max(0, Math.round(z / t.cell)));
  const k = j * t.nx + i;
  const surf = t.waterSurface[k];
  if (Number.isNaN(surf)) return NaN;
  const g = t.ground[k];
  return g === Ground.Water || g === Ground.Ford || g === Ground.Road ? surf : NaN;
}

interface RailRun { x: number; z: number; angle: number; length: number; deckY: number; s: number }

/**
 * A rail line's water crossings, as the renderer finds them (bridgeLayout.railCrossings): runs of
 * samples over the river channel, padded onto the banks. The channel test reads cells that a
 * pontoon does not change (it turns water into road but keeps the water surface).
 */
function railRuns(t: Terrain, pts: readonly V2[]): RailRun[] {
  const samples: V2[] = [];
  /** Arc length along the line at each sample. */
  const arc: number[] = [];
  let s0 = 0;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const b = pts[k];
    const len = Math.hypot(b.x - a.x, b.z - a.z);
    const n = Math.max(1, Math.ceil(len / RAIL_SITE.stepM));
    for (let s = k === 1 ? 0 : 1; s <= n; s++) {
      samples.push({ x: a.x + ((b.x - a.x) * s) / n, z: a.z + ((b.z - a.z) * s) / n });
      arc.push(s0 + (len * s) / n);
    }
    s0 += len;
  }
  const pad = Math.round(RAIL_SITE.padM / RAIL_SITE.stepM);
  const out: RailRun[] = [];
  let start = -1;
  let level = -Infinity;
  const close = (end: number): void => {
    if ((end - start) * RAIL_SITE.stepM >= RAIL_SITE.minRunM) {
      const k0 = Math.max(0, start - pad);
      const k1 = Math.min(samples.length - 1, end + pad);
      const p0 = samples[k0];
      const p1 = samples[k1];
      out.push({
        x: (p0.x + p1.x) / 2, z: (p0.z + p1.z) / 2, angle: Math.atan2(p1.z - p0.z, p1.x - p0.x),
        length: Math.hypot(p1.x - p0.x, p1.z - p0.z), deckY: level + RAIL_SITE.deckAboveWaterM, s: (arc[k0] + arc[k1]) / 2,
      });
    }
    start = -1;
    level = -Infinity;
  };
  for (let k = 0; k < samples.length; k++) {
    const surf = inChannel(t, samples[k].x, samples[k].z);
    if (!Number.isNaN(surf)) {
      if (start < 0) start = k;
      level = Math.max(level, surf);
    } else if (start >= 0) close(k);
  }
  if (start >= 0) close(samples.length - 1);
  return out;
}

/** The sites computed afresh (uncached; bridgeSites is the cached entry point). */
export function computeBridgeSites(t: Terrain): BridgeSite[] {
  const sites: BridgeSite[] = [];
  for (const b of t.bridges) {
    if (b.kind === 'pontoon') continue;
    sites.push({
      id: sites.length, kind: 'road', x: b.x, z: b.z, angle: b.angle, length: b.length,
      halfWidth: BRIDGE_HALF_WIDTH.road, deckY: b.deckY, maxHp: bridgeMaxHp('road', b.length), line: -1, lineS: 0,
    });
  }
  (t.def.rails ?? []).forEach((line, li) => {
    for (const h of railRuns(t, line.pts)) {
      sites.push({
        id: sites.length, kind: 'rail', x: h.x, z: h.z, angle: h.angle, length: h.length,
        halfWidth: BRIDGE_HALF_WIDTH.rail, deckY: h.deckY, maxHp: bridgeMaxHp('rail', h.length), line: li, lineS: h.s,
      });
    }
  });
  return sites;
}

const cache = new WeakMap<Terrain, readonly BridgeSite[]>();

/** The map's bridge sites (built once per terrain; see the file comment for the id rule). */
export function bridgeSites(t: Terrain): readonly BridgeSite[] {
  let s = cache.get(t);
  if (!s) {
    s = Object.freeze(computeBridgeSites(t));
    cache.set(t, s);
  }
  return s;
}

/** Another view of the same terrain (staff.ts) has the same sites, whatever has been laid since they were first read. */
export function shareBridgeSites(of: Terrain, to: Terrain): void { cache.set(to, bridgeSites(of)); }

/**
 * Id of the site of `kind` nearest (x, z) within `maxM`, or -1. For the renderer: a road plan
 * is built from the same `Terrain.bridges` entry (same centre), a rail plan from the rendered
 * water run, whose centre lies within `RAIL_SITE.matchM` of its site.
 */
export function nearestBridgeSite(sites: readonly BridgeSite[], kind: BridgeKind, x: number, z: number, maxM: number = RAIL_SITE.matchM): number {
  let best = -1;
  let bd = maxM;
  for (const s of sites) {
    if (s.kind !== kind) continue;
    const d = Math.hypot(s.x - x, s.z - z);
    if (d <= bd) { bd = d; best = s.id; }
  }
  return best;
}
