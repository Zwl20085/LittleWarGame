import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildingsNear } from '../src/sim/buildings';
import { COUNTRYSIDE_AB, countrysideStats } from '../src/sim/countryside';
import { COUNTRYSIDE } from '../src/sim/countrysideRules';
import { FIELD_ROW_M, fieldBlockAngle, hash12, toRowLine } from '../src/sim/countrysideFieldGrid';
import { RURAL_FADE_PPM, ruralFade } from '../src/render/buildings/ruralFade';
import { generateMap, type MapSize } from '../src/sim/mapgen';
import { NavGrid } from '../src/sim/nav';
import { isRoadside } from '../src/sim/roadside';
import { Ground, Terrain, type Building } from '../src/sim/terrain';
import type { V2 } from '../src/sim/vec';
import { freshMaps } from './mapCache/store';

/** Footprint sample points (≈2 m grid incl. the edges), raster rotation convention. */
function footprint(b: Building): V2[] {
  const out: V2[] = [];
  const cs = Math.cos(b.rot);
  const sn = Math.sin(b.rot);
  for (let lx = -b.w / 2; lx <= b.w / 2 + 0.01; lx += b.w / Math.ceil(b.w / 2)) {
    for (let lz = -b.d / 2; lz <= b.d / 2 + 0.01; lz += b.d / Math.ceil(b.d / 2)) out.push({ x: b.x + lx * cs + lz * sn, z: b.z - lx * sn + lz * cs });
  }
  return out;
}

function segDist(p: V2, a: V2, b: V2): number {
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return Math.hypot(p.x - a.x - vx * t, p.z - a.z - vz * t);
}

/** Polyline distance queries through a 32 m bucket grid (segments registered within `reach`). */
class Lines {
  private readonly cells = new Map<number, Array<readonly [V2, V2]>>();
  constructor(lines: ReadonlyArray<ReadonlyArray<V2>>, private readonly reach: number) {
    for (const l of lines) for (let s = 0; s < l.length - 1; s++) {
      const a = l[s];
      const b = l[s + 1];
      for (let i = Math.floor((Math.min(a.x, b.x) - reach) / 32); i <= Math.floor((Math.max(a.x, b.x) + reach) / 32); i++) {
        for (let j = Math.floor((Math.min(a.z, b.z) - reach) / 32); j <= Math.floor((Math.max(a.z, b.z) + reach) / 32); j++) {
          const k = i * 100000 + j;
          const list = this.cells.get(k) ?? [];
          list.push([a, b]);
          this.cells.set(k, list);
        }
      }
    }
  }
  /** Distance to the nearest line, capped at `reach`. */
  dist(p: V2): number {
    let best = this.reach;
    for (const [a, b] of this.cells.get(Math.floor(p.x / 32) * 100000 + Math.floor(p.z / 32)) ?? []) best = Math.min(best, segDist(p, a, b));
    return best;
  }
}

const radius = (b: Building): number => Math.hypot(b.w, b.d) / 2;

/** p within `pad` of footprint o (raster rotation convention). */
function inside(o: Building, p: V2, pad: number): boolean {
  const dx = p.x - o.x;
  const dz = p.z - o.z;
  const cs = Math.cos(o.rot);
  const sn = Math.sin(o.rot);
  return Math.abs(dx * cs - dz * sn) < o.w / 2 + pad && Math.abs(dx * sn + dz * cs) < o.d / 2 + pad;
}

function build(seed: number, size: MapSize, enabled = true): Terrain {
  COUNTRYSIDE_AB.enabled = enabled;
  try {
    return new Terrain(generateMap({ seed, factions: 4, size }));
  } finally {
    COUNTRYSIDE_AB.enabled = true;
  }
}

describe('countryside (5.1): determinism', () => {
  it('the same seed gives the same buildings', () => {
    const a = build(7, 'medium');
    const b = freshMaps(() => build(7, 'medium'));
    expect(a.buildings.length).toBe(b.buildings.length);
    expect(JSON.stringify(a.buildings)).toBe(JSON.stringify(b.buildings));
    expect(countrysideStats(a)?.added ?? 0).toBeGreaterThan(0);
  }, 120000);
});

describe('countryside (5.1): rules.json mirror', () => {
  it('docs/data/rules.json countryside equals the sim table', () => {
    const json = JSON.parse(readFileSync('docs/data/rules.json', 'utf8')) as { countryside: Record<string, unknown> };
    const { comment: _comment, ...table } = json.countryside;
    expect(table).toEqual(JSON.parse(JSON.stringify(COUNTRYSIDE)));
  });
});

/**
 * Every rule a countryside building must hold; also: no building of any kind on a rail bed.
 * Violations are collected (one expect per map: millions of expect calls made the sweep slow)
 * and the first few are shown when there are any.
 */
function checkPlacement(t: Terrain): void {
  const def = t.def;
  const stats = countrysideStats(t)!;
  const near: number[] = [];
  const rails = new Lines((def.rails ?? []).map((l) => l.pts), 30);
  const roads = new Lines(def.roads, 30);
  const bad: string[] = [];
  const fail = (what: string, b: Building): void => {
    if (bad.length < 20) bad.push(`${what} at ${b.x.toFixed(0)},${b.z.toFixed(0)} (${b.kind})`);
  };
  for (const b of t.buildings) {
    const pts = footprint(b);
    // The rail corridor stays clear for every building (town, roadside and countryside).
    if (pts.some((p) => rails.dist(p) <= COUNTRYSIDE.clear.railM - 6)) fail('on the rail bed', b);
    // MOVEMENT: every rural footprint (roadside and countryside) at least 10 m from any road centreline.
    if (isRoadside(def, b) && pts.some((p) => roads.dist(p) < 10)) fail('within 10 m of a road', b);
  }
  for (const b of stats.buildings) {
    const pts = footprint(b);
    for (const p of pts) {
      const g = t.groundAt(p.x, p.z);
      if (g === Ground.Road || g === Ground.Water || g === Ground.Ford || g === Ground.Town) fail(`on ground ${g}`, b);
      if (t.slopeAt(p.x, p.z) > COUNTRYSIDE.slopeDeg[1] + 2) fail('on a steep slope', b);
      if (rails.dist(p) <= COUNTRYSIDE.clear.railM - 1) fail('in the rail corridor', b);
      // MOVEMENT: bridge and ford approaches stay clear (40 m beyond a bridge end, 40 m round a ford).
      if (t.bridges.some((br) => Math.hypot(br.x - p.x, br.z - p.z) <= br.length / 2 + 40)) fail('on a bridge approach', b);
      if (def.rivers.some((rv) => rv.fords.some((f) => Math.hypot(f.x - p.x, f.z - p.z) <= 40))) fail('at a ford', b);
    }
    // Minimum spacing: no footprint point of b within clusterGap of another building's walls.
    for (const k of new Set(buildingsNear(t, b, 40, near))) {
      const o = t.buildings[k];
      if (o !== b && pts.some((p) => inside(o, p, COUNTRYSIDE.clear.clusterGapM - 0.5))) fail('too close to another building', b);
    }
    if (t.buildingH(b.x, b.z) < 4) fail('missing from the raster', b);
  }
  expect(bad).toEqual([]);
}

describe('countryside (5.1): placement rules and count band, seeds 1-12', () => {
  for (const size of ['medium', 'large'] as const) {
    it(`${size}: off road / rail / water / steep, spaced, count within the band`, () => {
      const rows: string[] = [];
      for (let seed = 1; seed <= 12; seed++) {
        const t = build(seed, size);
        const s = countrysideStats(t)!;
        // The band is one of the COUNTRY's houses. 6.0: the houses of the capitals (four ring roads: 6,500 more in these twelve medium maps) count on neither
        // side; with them 9 of the 12 lay at 1.15-1.19 though the maps as a whole hold 2 % more houses than before. (The pass itself adds 30 % fewer: three
        // quarters of what is gone lay where the capitals and their clear ground lie now, within 700 m of an HQ.)
        const added = new Set(s.buildings);
        const city = t.buildings.filter((b) => !added.has(b) && t.def.cities.some((c) => c.ring && Math.hypot(c.hq.x - b.x, c.hq.z - b.z) < c.ring.outerM)).length;
        const ratio = (t.buildings.length - city) / (s.before - city);
        rows.push(`${size} seed ${seed}: before ${s.before} pruned ${s.pruned} added ${s.added} total ${t.buildings.length} x${ratio.toFixed(2)} ${JSON.stringify(s.bySite)}`);
        checkPlacement(t);
        expect(ratio).toBeGreaterThanOrEqual(COUNTRYSIDE.countBand[size][0]);
        expect(ratio).toBeLessThanOrEqual(COUNTRYSIDE.countBand[size][1]);
      }
      process.stdout.write(`${rows.join('\n')}\n`);
    }, 900000);
  }
});

describe('countryside (5.1): navigation stays connected', () => {
  for (const seed of [7, 3]) {
    it(`seed ${seed}: every cell reachable before is reachable after, except under the new footprints`, () => {
      const off = build(seed, 'medium', false);
      const on = build(seed, 'medium');
      const added = countrysideStats(on)!.buildings;
      const nearNew = (p: V2, list: number[]): boolean => {
        for (const k of buildingsNear(on, p, 16, list)) {
          const b = on.buildings[k];
          if (added.includes(b) && Math.hypot(b.x - p.x, b.z - p.z) < radius(b) + 9) return true;
        }
        return false;
      };
      const list: number[] = [];
      for (const vehicle of [false, true]) {
        const cls = { vehicle, maxSlopeDeg: vehicle ? 18 : 35 };
        const a = new NavGrid(off, cls);
        const b = new NavGrid(on, cls);
        const home = on.def.cities[0].exit;
        const ra = a.regionAt(a.nearestPassable(home, 24)!);
        const rb = b.regionAt(b.nearestPassable(home, 24)!);
        let lost = 0;
        for (let z = 0; z <= on.def.depth; z += a.cell) for (let x = 0; x <= on.def.width; x += a.cell) {
          const p = { x, z };
          if (a.regionAt(p) !== ra || b.regionAt(p) === rb) continue;
          if (!nearNew(p, list)) lost++;
        }
        expect(lost).toBe(0);
        // No capital loses an objective it could reach before (seed 3 has one village objective whose
        // centre snaps off the region lattice with or without countryside: findPath still reaches it).
        const lostObj = on.def.objectives.filter((o) => on.def.cities.some((c) => a.connected(c.exit, o.pos) && !b.connected(c.exit, o.pos)));
        expect(lostObj.map((o) => o.id)).toEqual([]);
      }
    }, 300000);
  }
});

describe('countryside (5.1): field-grid mirror and far fade', () => {
  it('block angles are the plan quantisation steps, constant inside a block; row offsets within half a row', () => {
    const steps = new Set(Array.from({ length: 16 }, (_, q) => ((q / 15) * 1.6 - 0.8).toFixed(6)));
    for (let k = 0; k < 400; k++) {
      const x = (k * 97.3) % 3600;
      const z = (k * 211.7) % 3600;
      const a = fieldBlockAngle(x, z);
      expect(steps.has(a.toFixed(6))).toBe(true);
      expect(Math.abs(toRowLine({ x, z }, a))).toBeLessThanOrEqual(FIELD_ROW_M / 2 + 1e-6);
    }
    // hash12 pinned (float32 port of glslNoise.ts): values must stay stable.
    expect(hash12(17, 17)).toBeCloseTo(0.1962890625, 9);
    expect(hash12(18, 20)).toBeCloseTo(0.05419921875, 9);
    expect(hash12(14, 40)).toBeCloseTo(0.218017578125, 9);
  });

  it('rural far shells fade out below the band and are whole above it', () => {
    expect(ruralFade(RURAL_FADE_PPM[0] * 0.9)).toBe(0);
    expect(ruralFade(RURAL_FADE_PPM[1] * 1.1)).toBe(1);
    const mid = ruralFade((RURAL_FADE_PPM[0] + RURAL_FADE_PPM[1]) / 2);
    expect(mid).toBeGreaterThan(0.4);
    expect(mid).toBeLessThan(0.6);
  });

  it('farm lanes start on a road and end at their yard', () => {
    const t = build(7, 'medium');
    const lanes = countrysideStats(t)!.sites.filter((s) => s.lane);
    expect(lanes.length).toBeGreaterThan(20);
    const roads = new Lines(t.def.roads, 30);
    for (const s of lanes) {
      const l = s.lane!;
      expect(roads.dist(l[0])).toBeLessThan(10);
      expect(Math.hypot(l[l.length - 1].x - s.x, l[l.length - 1].z - s.z)).toBeLessThan(s.yardR + 30);
    }
  }, 120000);
});
