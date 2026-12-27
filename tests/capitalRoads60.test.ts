import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { capitalGates } from '../src/sim/capitalGates';
import { CAPITAL_CITY_R, CAPITAL_HOUSES, CAPITAL_ROADS, ringRadiusM } from '../src/sim/capitalRoads';
import { CAPITAL_TOWN, clearOfRoads, masksPerimeter, perimeterBearings, RING_FARMS, roadsRound } from '../src/sim/capitalTown';
import type { CityDef, MapDef } from '../src/sim/mapdef';
import { generateMap } from '../src/sim/mapgen';
import { MAPS } from '../src/sim/maps';
import { musterRules } from '../src/sim/muster';
import { segDist } from '../src/sim/roadnet';
import { createMatch } from '../src/sim/sim';
import { Ground, Terrain } from '../src/sim/terrain';
import { dist, type V2 } from '../src/sim/vec';
import { freshMaps } from './mapCache/store';

/** 6.0 ring roads and avenues of the capitals (capitalRoads.ts), the thinner town between them (capitalTown.ts). */

const data = loadGameData();
const maps: MapDef[] = [
  generateMap({ seed: 7, factions: 2, size: 'medium' }), generateMap({ seed: 21, factions: 2, size: 'large' }),
  generateMap({ seed: 7, factions: 4, size: 'medium' }), generateMap({ seed: 4242, factions: 4, size: 'large' }),
  MAPS.greystone_pinecreek(), MAPS.four_cities(), MAPS.two_wings(),
];
const terrains = new Map(maps.map((m) => [m.id, new Terrain(m)]));
const roadM = (m: MapDef, p: V2): number => Math.min(...m.roads.flatMap((l) => l.slice(1).map((q, i) => segDist(p, l[i], q))));
const each = (f: (m: MapDef, t: Terrain, c: CityDef, label: string) => void): void => { for (const m of maps) m.cities.forEach((c, i) => f(m, terrains.get(m.id)!, c, `${m.id} capital ${i}`)); };

describe('6.0 roads round the capitals', () => {
  it('every capital has its rings, closed or open for the stated reason, on dry and level ground of the map', () => {
    each((m, t, c, label) => {
      const ring = c.ring!;
      expect(ring, label).toBeTruthy();
      expect(ring.gates.length, label).toBeGreaterThanOrEqual(4);
      let gap = 0;
      for (let d = 0; d < 360; d += 5) {
        const a = (d * Math.PI) / 180;
        // The outermost ring wanders and may give way inward: is there a road where it says it is at this bearing?
        const r = ringRadiusM(c, ring.ringsM.length - 1, a);
        if (r === 0 || roadM(m, { x: c.hq.x + Math.cos(a) * r, z: c.hq.z + Math.sin(a) * r }) > 4) gap++;
      }
      // Four rings where the ground is the generator's own (and on Two Wings Plain); the two small hand-made maps have room for three.
      expect(ring.ringsM.length, label).toBe(m.width <= 1600 ? 3 : 4);
      for (let k = 1; k < ring.ringsM.length; k++) for (const [i, r] of ring.radiiM[k].entries()) {
        if (r === 0) continue;
        expect(r, label).toBeLessThanOrEqual(CAPITAL_ROADS.ringsM[k] * (k > 1 ? 1 + CAPITAL_ROADS.wander : 1) + 0.1);
        if (ring.radiiM[k - 1][i] > 0) expect(r - ring.radiiM[k - 1][i], label).toBeGreaterThan(50);
      }
      if (ring.open === null) expect(gap, label).toBe(0);
      else expect(gap, `${label} is open (${ring.open})`).toBeGreaterThan(0);
      if (ring.open === 'edge') expect(Math.min(c.hq.x, c.hq.z, m.width - c.hq.x, m.depth - c.hq.z), label).toBeLessThan(ring.outerM + CAPITAL_ROADS.edgeM);
      for (const g of ring.gates) {
        expect(t.inBounds(g.at.x, g.at.z), label).toBe(true);
        expect([Ground.Road, Ground.Town], label).toContain(t.groundAt(g.at.x, g.at.z));
        expect(roadM(m, g.at), label).toBeLessThan(1);
      }
    });
  });

  it('rings, avenues and the roads of the map are one network', () => {
    for (const m of maps) {
      // Lines that touch (an end of one on the other) belong together.
      const id = m.roads.map((_, i) => i);
      const find = (i: number): number => (id[i] === i ? i : (id[i] = find(id[i])));
      const on = (p: V2, l: readonly V2[]): boolean => l.some((q, i) => i > 0 && segDist(p, l[i - 1], q) < 25);
      m.roads.forEach((a, i) => m.roads.forEach((b, j) => { if (i !== j && (on(a[0], b) || on(a[a.length - 1], b))) id[find(i)] = find(j); }));
      const of = (p: V2): number => find(m.roads.findIndex((l) => on(p, l)));
      for (const c of m.cities) for (const g of c.ring!.gates) expect(of(g.at), `${m.id}`).toBe(of(m.cities[0].hq));
    }
  });

  it('the rings of neighbours stay apart', () => {
    for (const m of maps) for (const a of m.cities) for (const b of m.cities) if (a !== b) expect(dist(a.hq, b.hq), m.id).toBeGreaterThan(a.ring!.outerM + b.ring!.outerM + 300);
  });

  it('no house of a capital, and no farmstead round it, stands on a road', () => {
    each((m, t, c, label) => {
      const near = t.buildings.filter((b) => dist(b, c.hq) < c.ring!.outerM + 30);
      expect(near.length, label).toBeGreaterThan(10);
      const roads = roadsRound(m, c.hq, c.ring!.outerM + 60);
      for (const b of near) expect(clearOfRoads(roads, b, 8), `${label} ${b.kind}`).toBe(true);
    });
  });

  it('a big capital has its city, church, towers, blocks and lanes between its terraces, and suburbs that thin out from ring to ring', () => {
    each((m, t, c, label) => {
      const town = m.towns.find((x) => x.kind === 'capital' && dist(x, c.hq) < 60);
      if (!town) return;
      const own = t.buildings.filter((b) => dist(b, c.hq) < CAPITAL_CITY_R);
      const n = (k: string): number => own.filter((b) => b.kind === k).length;
      expect(own.length, label).toBeGreaterThan(90);
      expect(own.length, label).toBeLessThanOrEqual(CAPITAL_HOUSES.city);
      expect(n('church'), label).toBe(1);
      expect(n('tower'), label).toBeGreaterThanOrEqual(5);
      expect(n('block'), label).toBeGreaterThan(8);
      // (terraces run at most five houses: walls that nearly touch are of one terrace)
      const next = own.map((b) => own.filter((o) => o !== b && dist(o, b) < (o.w + b.w) / 2 + 1.5).length);
      expect(Math.max(...next), label).toBeLessThanOrEqual(2);
      expect(CAPITAL_TOWN.yardM).toBeGreaterThanOrEqual(8);
      // The suburbs, houses to the hectare: fewer in each band than in the one inside it, none of them empty.
      const band = (k: number): number => {
        const at = (b: V2, i: number): number => ringRadiusM(c, i, Math.atan2(b.z - c.hq.z, b.x - c.hq.x));
        const ha = c.ring!.radiiM[k].reduce((s, r, i) => s + (r * r - c.ring!.radiiM[k - 1][i] ** 2) * (Math.PI / c.ring!.radiiM[k].length), 0) / 1e4;
        return t.buildings.filter((b) => dist(b, c.hq) > at(b, k - 1) && dist(b, c.hq) < at(b, k)).length / ha;
      };
      expect(band(2), label).toBeLessThan(own.length / ((Math.PI * CAPITAL_CITY_R ** 2) / 1e4));
      expect(band(3), label).toBeLessThan(band(2));
      expect(band(3), label).toBeGreaterThan(2);
    });
  });

  it('the gates of a capital are its avenues at the outer ring, the first of them on the way forward, and ranked', () => {
    for (const [mapId, factions] of [['generated', 2], ['generated', 4], ['four_cities', 4]] as const) {
      const w = createMatch(data, { mapId, factions, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
      const m = musterRules(w)!;
      for (const f of w.factions) {
        const c = w.map.cities[f.cityIdx];
        const gates = capitalGates(w, f.id, m);
        expect(gates.length).toBe(Math.min(m.gates_max, c.ring!.gates.length));
        expect(gates.map((g) => g.rank).sort()).toEqual(gates.map((_, i) => i));
        for (const g of gates) {
          expect(g.onRoad).toBe(true);
          expect(Math.min(...c.ring!.gates.map((r) => dist(r.at, g.pos)))).toBeLessThan(12);
        }
        const fwd = (a: number): number => Math.abs(Math.atan2(Math.sin(a - (c.forwardDeg * Math.PI) / 180), Math.cos(a - (c.forwardDeg * Math.PI) / 180)));
        const first = gates.find((g) => g.rank === 0)!;
        for (const g of gates) expect(fwd(g.angle)).toBeGreaterThanOrEqual(fwd(first.angle) - 0.05);
      }
    }
  });

  it('the bunkers of the perimeter stand beside the roads with a clear field of fire', () => {
    const r = data.rules.capital_defence!;
    expect(r.strongpoints).toBe(RING_FARMS.works);
    expect(r.radius_m).toBe(RING_FARMS.worksM);
    each((m, t, c, label) => {
      const at = perimeterBearings(m, c, r.strongpoints, r.radius_m);
      for (const a of at) {
        const p = { x: c.hq.x + Math.cos(a) * r.radius_m, z: c.hq.z + Math.sin(a) * r.radius_m };
        if (t.inBounds(p.x, p.z)) expect(roadM(m, p), label).toBeGreaterThanOrEqual(15);
      }
      for (const b of t.buildings) if (dist(b, c.hq) > CAPITAL_CITY_R && dist(b, c.hq) < 268) expect(masksPerimeter(c, at, b), label).toBe(false);
    });
  });

  it('outside its outermost ring stand five places and more, unevenly spread; none within it', () => {
    each((m, _t, c, label) => {
      if (m.width <= 1600) return;
      const d = m.objectives.filter((o) => o.kind && o.kind !== 'point').map((o) => dist(o.pos, c.hq)).sort((a, b) => a - b);
      expect(d[0], label).toBeGreaterThan(c.ring!.outerM + 48);
      expect(d.filter((x) => x < 850).length, label).toBeGreaterThanOrEqual(5);
    });
  });

  it('no house of a village or a town stands with a corner on a road', () => {
    for (const m of [maps[0], maps[6]]) for (const town of m.towns) {
      const roads = roadsRound(m, town, town.r + 40);
      for (const b of terrains.get(m.id)!.buildings) if (dist(b, town) < town.r) expect(clearOfRoads(roads, b, 4), `${m.id} ${b.kind} ${b.x.toFixed(0)},${b.z.toFixed(0)}`).toBe(true);
    }
  });

  it('the same seed gives the same capital', () => {
    const again = freshMaps(() => generateMap({ seed: 7, factions: 4, size: 'medium' }));
    expect(again.roads).toEqual(maps[2].roads);
    expect(again.cities).toEqual(maps[2].cities);
    expect(freshMaps(() => new Terrain(again)).buildings).toEqual(terrains.get(maps[2].id)!.buildings);
  });
});
