import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import { computeBridgeSites, type BridgeSite } from '../src/sim/bridgeSites';
import { roadRiverCrossings } from '../src/sim/railgen';
import { freshMaps } from './mapCache/store';

/**
 * 5.0 (user approved: "Yes, change router"): rail lines cross rivers away from road bridges, so
 * a rail bridge never overlaps a road bridge. Measure from the trains engineer's probe
 * (.probe/structures/bridgePairs.test.ts): closest distance between the two decks' centre lines.
 */

/** Closest distance between two bridge deck centre lines (each `length` long across its river). */
function deckGap(a: BridgeSite, b: BridgeSite): number {
  const ends = (s: BridgeSite): [number, number, number, number] => {
    const c = (Math.cos(s.angle) * s.length) / 2;
    const d = (Math.sin(s.angle) * s.length) / 2;
    return [s.x - c, s.z - d, s.x + c, s.z + d];
  };
  const [ax0, az0, ax1, az1] = ends(a);
  const [bx0, bz0, bx1, bz1] = ends(b);
  const pt = (px: number, pz: number, x0: number, z0: number, x1: number, z1: number): number => {
    const dx = x1 - x0;
    const dz = z1 - z0;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((px - x0) * dx + (pz - z0) * dz) / L2)) : 0;
    return Math.hypot(x0 + dx * t - px, z0 + dz * t - pz);
  };
  const den = (ax1 - ax0) * (bz1 - bz0) - (az1 - az0) * (bx1 - bx0);
  if (Math.abs(den) > 1e-9) {
    const t = ((bx0 - ax0) * (bz1 - bz0) - (bz0 - az0) * (bx1 - bx0)) / den;
    const u = ((bx0 - ax0) * (az1 - az0) - (bz0 - az0) * (ax1 - ax0)) / den;
    if (t >= 0 && t <= 1 && u >= 0 && u <= 1) return 0;
  }
  return Math.min(pt(ax0, az0, bx0, bz0, bx1, bz1), pt(ax1, az1, bx0, bz0, bx1, bz1), pt(bx0, bz0, ax0, az0, ax1, az1), pt(bx1, bz1, ax0, az0, ax1, az1));
}

type Cfg = { seed: number; factions: number; size: 'medium' | 'large' };
const MEDIUM: Cfg[] = Array.from({ length: 12 }, (_, k) => ({ seed: k + 1, factions: 4, size: 'medium' }));
/** The 2-faction medium map is the smallest generated map. */
const SMALL: Cfg[] = [1, 4, 7].map((seed) => ({ seed, factions: 2, size: 'medium' }));
const LARGE: Cfg[] = [2, 9].map((seed) => ({ seed, factions: 4, size: 'large' }));

/** Pairs allowed to stay closer than 30 m (centre to centre): no other crossing within the router's limit. */
const KNOWN_CLOSE: Record<string, readonly string[]> = {
  // None since 6.0. (5.x listed 12/4/medium 'rail 16/road 12': the line to the river-side town ended at its station
  // 5 m from the water, its last 10 m a short rail bridge 18 m from the town's road bridge. 6.0 draws the river in
  // beside a station that would stand in or at the water, mapgen RIVER.stationClearM: that line has no bridge now.)
};

/** Lines that come within 48 m of the map border away from their own stations. */
function borderLines(map: ReturnType<typeof generateMap>): string[] {
  const out: string[] = [];
  const edge = (p: { x: number; z: number }): number => Math.min(p.x, p.z, map.width - p.x, map.depth - p.z);
  (map.rails ?? []).forEach((l, i) => {
    const ends = [map.stations![l.a].pos, map.stations![l.b].pos];
    for (const p of l.pts) {
      if (edge(p) >= 48) continue;
      // Allowed only next to a station the map placed near the edge.
      if (ends.some((e) => edge(e) < 64 && Math.hypot(e.x - p.x, e.z - p.z) < 150)) continue;
      out.push(`line ${i} at (${p.x.toFixed(0)}, ${p.z.toFixed(0)}), ${edge(p).toFixed(0)} m from the border`);
      return;
    }
  });
  return out;
}

function closePairs(c: Cfg): { gap7: string[]; centres30: string[]; border: string[] } {
  const map = generateMap(c);
  const t = new Terrain(map);
  const sites = computeBridgeSites(t);
  const road = sites.filter((s) => s.kind === 'road');
  const rail = sites.filter((s) => s.kind === 'rail');
  const gap7: string[] = [];
  const centres30: string[] = [];
  for (const r of rail) for (const q of road) {
    if (deckGap(r, q) < 7) gap7.push(`rail ${r.id}/road ${q.id}`);
    if (Math.hypot(r.x - q.x, r.z - q.z) < 30) centres30.push(`rail ${r.id}/road ${q.id}`);
  }
  return { gap7, centres30, border: borderLines(map) };
}

describe('rail lines avoid road bridges', () => {
  for (const c of [...MEDIUM, ...SMALL, ...LARGE]) {
    it(`seed ${c.seed}, ${c.factions} factions, ${c.size}: no overlapping decks, centres at least 30 m apart, off the border`, () => {
      const { gap7, centres30, border } = closePairs(c);
      expect(gap7).toEqual([]);
      expect(border).toEqual([]);
      expect(centres30).toEqual(KNOWN_CLOSE[`${c.seed}/${c.factions}/${c.size}`] ?? []);
    }, 120000);
  }

  it('lines keep their stations as end points and generation stays deterministic', () => {
    for (const c of [MEDIUM[1], MEDIUM[6], SMALL[2]]) {
      const a = generateMap(c);
      const b = freshMaps(() => generateMap(c));
      expect(JSON.stringify(b.rails)).toBe(JSON.stringify(a.rails));
      for (const l of a.rails ?? []) {
        const p0 = l.pts[0];
        const p1 = l.pts[l.pts.length - 1];
        expect(Math.hypot(p0.x - a.stations![l.a].pos.x, p0.z - a.stations![l.a].pos.z)).toBeLessThan(1e-6);
        expect(Math.hypot(p1.x - a.stations![l.b].pos.x, p1.z - a.stations![l.b].pos.z)).toBeLessThan(1e-6);
      }
    }
  }, 120000);

  it('finds the road bridges where Terrain lays them', () => {
    const map = generateMap(MEDIUM[6]);
    const t = new Terrain(map);
    const crossings = roadRiverCrossings(map.roads, map.rivers);
    for (const b of t.bridges) expect(Math.min(...crossings.map((c) => Math.hypot(c.x - b.x, c.z - b.z)))).toBeLessThan(1e-6);
  }, 120000);
});
