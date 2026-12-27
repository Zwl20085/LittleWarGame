import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { MAPS } from '../src/sim/maps';
import { NavGrid } from '../src/sim/nav';
import { createMatch } from '../src/sim/sim';
import { Ground, Terrain } from '../src/sim/terrain';
import { dist, type V2 } from '../src/sim/vec';

/** 6.0 the hand-made map for operations in depth (src/sim/mapWings.ts): fair by point symmetry, nothing closed, room for two arms. */
const def = MAPS.two_wings();
const terrain = new Terrain(def);
const turned = (p: V2): V2 => ({ x: def.width - p.x, z: def.depth - p.z });
const has = (list: readonly V2[], p: V2, tol = 1e-6): boolean => list.some((q) => dist(p, q) <= tol);

describe('Two Wings Plain', () => {
  it('is the same map turned by half a circle: ground, places, roads, woods, water, capitals', () => {
    const h = def.heightfield!;
    expect(h.length).toBe((def.width / 4 + 1) * (def.depth / 4 + 1));
    for (let k = 0; k < h.length; k += 97) expect(h[k]).toBe(h[h.length - 1 - k]);
    for (const t of def.towns) expect(def.towns.some((o) => dist(o, turned(t)) < 1e-6 && o.r === t.r && o.buildings === t.buildings && o.kind === t.kind)).toBe(true);
    for (const o of def.objectives) expect(def.objectives.some((q) => dist(q.pos, turned(o.pos)) < 1e-6 && q.kind === o.kind && q.type === o.type && q.strategic === o.strategic)).toBe(true);
    for (const f of def.forests) expect(has(def.forests, turned(f))).toBe(true);
    for (const l of def.roads) expect(def.roads.some((m) => m.length === l.length && l.every((p, i) => dist(turned(p), m[i]) < 1e-6))).toBe(true);
    for (const r of def.rivers) expect(def.rivers.some((q) => r.points.every((p, i) => dist(turned(p), q.points[i]) < 1e-6) && q.profile!.every((s, i) => Math.abs(s.s0 - r.profile![i].s0) < 1e-6 && s.width === r.profile![i].width && s.fordable === r.profile![i].fordable))).toBe(true);
    const [a, b] = def.cities;
    expect(dist(turned(a.hq), b.hq)).toBeLessThan(1e-6);
    a.vanguard.forEach((v, i) => expect(dist(turned(v), b.vanguard[i])).toBeLessThan(1e-6));
    expect(terrain.bridges.length).toBe(4);
    for (const q of terrain.bridges) expect(has(terrain.bridges, turned(q), 1)).toBe(true);
  });

  it('has its own names, each once in each language', () => {
    for (const lang of ['zh', 'en'] as const) { const n = [...def.objectives.map((o) => o.name[lang]), ...def.cities.map((c) => c.name[lang])]; expect(new Set(n).size).toBe(n.length); }
  });

  it('everything is reachable on foot, by tank and by truck, and no place is sealed by its houses', () => {
    for (const cls of [{ vehicle: false, maxSlopeDeg: 35 }, { vehicle: true, maxSlopeDeg: 18 }]) {
      const nav = new NavGrid(terrain, cls);
      for (const c of def.cities) for (const p of [...def.objectives.map((o) => o.pos), ...def.cities.map((d) => d.hq)]) expect(nav.findPath(c.exit, p, 300000).ok).toBe(true);
    }
    for (const o of def.objectives) { const p = terrain.freeNear(o.pos, 30); expect(terrain.buildingH(p.x, p.z)).toBe(0); }
  }, 60000);

  it('is deep, and its flanks are open: capitals, wings, corridors, the bulge and its one road', () => {
    const places = def.objectives.filter((o) => o.kind !== 'point');
    // the outer flanks: 600 m between the last place and the map's edge
    for (const t of def.towns) { expect(t.z - t.r).toBeGreaterThanOrEqual(600); expect(def.depth - t.z - t.r).toBeGreaterThanOrEqual(600); }
    // no place and no wood in the two corridors between the belts, from first line to first line
    const lane = (p: { x: number; z: number; r: number }, z0: number, z1: number): boolean => p.z + p.r > z0 && p.z - p.r < z1 && p.x > 1500 && p.x < 3700;
    for (const [z0, z1] of [[1080, 1610], [1990, 2520]]) for (const p of [...def.forests, ...def.towns]) expect(lane(p, z0, z1)).toBe(false);
    // the water closes no way: a stream is behind the second belt and ends inside its own half
    for (const r of def.rivers) for (const p of r.points) expect(Math.min(p.x, def.width - p.x)).toBeLessThan(1500);
    const bulge = places.find((o) => o.id === 'w_bulge')!;
    expect(def.roads.filter((l) => l.some((p) => dist(p, bulge.pos) < 1)).length).toBe(1);
    const neck = places.find((o) => o.id === 'w_neck')!;
    const supply = def.roads.find((l) => l.some((p) => dist(p, bulge.pos) < 1))!;
const along = (l: readonly V2[]): V2[] => l.slice(1).flatMap((b, i) => Array.from({ length: Math.ceil(dist(l[i], b) / 20) + 1 }, (_, k, n = Math.ceil(dist(l[i], b) / 20)) => ({ x: l[i].x + ((b.x - l[i].x) * k) / n, z: l[i].z + ((b.z - l[i].z) * k) / n })));
    // (no other road meets it on the way)
    for (const l of def.roads) if (l !== supply) for (const p of along(l)) if (dist(p, neck.pos) > 150) expect(along(supply).every((q) => dist(p, q) > 60 || dist(q, neck.pos) < 150)).toBe(true);
    // 1,000 m and more of ground behind the first line before the capital: the junction towns
    for (const id of ['w_junctionN', 'w_junctionS']) { const j = places.find((o) => o.id === id)!; expect(dist(j.pos, def.cities[0].hq)).toBeGreaterThan(800); expect(2300 - j.pos.x).toBeGreaterThan(1000); }
  });

  it('starts dry: every unit of both sides on its own passable ground', () => {
    const w = createMatch(loadGameData(), { mapId: 'two_wings', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 36 }).world;
    expect(w.factions.length).toBe(2);
    for (const u of w.units.values()) {
      expect([Ground.Water, Ground.Ford]).not.toContain(w.terrain.groundAt(u.pos.x, u.pos.z));
      if (!u.fixed) expect(w.navFor(u).nearestPassable(u.pos, 12)).not.toBeNull();
    }
    const owned = w.factions.map((f) => w.objectives.filter((o) => o.owner === f.id).map((o) => o.id.slice(2)).sort());
    expect(owned[0].length).toBeGreaterThan(0);
    expect(owned[0]).toEqual(owned[1]);
  }, 60000);
});
