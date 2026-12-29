import { AIR } from '../src/sim/airTable';
import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { HIGHLAND, highland } from '../src/sim/highland';
import { generateMap } from '../src/sim/mapgen';
import { segDist } from '../src/sim/roadnet';
import { airTick, sendPlane, type Plane } from '../src/sim/air';
import { createMatch } from '../src/sim/sim';
import { dist } from '../src/sim/vec';
import { OBELISK } from '../src/sim/wonder';
import { parseState, toConfig, defaultState } from '../src/ui/menu/setupState';
import { freshMaps } from './mapCache/store';

/** The land of peaks: tangled mountains that nobody is shut in by, and the obelisk on the highest of them. */
const MAPS = [{ seed: 1, factions: 4 }, { seed: 2, factions: 2 }, { seed: 7, factions: 3 }] as const;
const data = loadGameData();

describe.each(MAPS)('mountain map $seed/$factions', ({ seed, factions }) => {
  const world = createMatch(data, { mapId: 'generated', land: 'mountains', mapSize: 'medium', factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  const t = world.terrain;
  const wonder = world.map.features!.filter((f) => f.kind === 'wonder');

  it('has one obelisk on the summit, higher than all the land', () => {
    expect(wonder.map((f) => f.wonder!.look)).toEqual(['obelisk']);
    const top = t.heightAt(wonder[0].pos.x, wonder[0].pos.z);
    expect(top).toBeGreaterThan(200);
    // (its ground is level all round the steps)
    for (let a = 0; a < 12; a++) expect(Math.abs(t.heightAt(wonder[0].pos.x + Math.cos(a) * 76, wonder[0].pos.z + Math.sin(a) * 76) - top)).toBeLessThan(1.5);
    expect(t.buildingH(wonder[0].pos.x + OBELISK.stepM - 2, wonder[0].pos.z)).toBeGreaterThan(0);
  });

  it('is steep in many places, and lets every side reach every place, on foot and on wheels', () => {
    let steep = 0;
    let land = 0;
    for (let z = 600; z < t.depth - 600; z += 24) for (let x = 600; x < t.width - 600; x += 24) {
      const h = t.heightAt(x, z);
      if (h < 3) continue;
      land++;
      if (Math.hypot(t.heightAt(x + 12, z) - t.heightAt(x - 12, z), t.heightAt(x, z + 12) - t.heightAt(x, z - 12)) / 24 > Math.tan((25 * Math.PI) / 180)) steep++;
    }
    expect(steep / land).toBeGreaterThan(0.2);
    for (const [vehicle, id] of [[false, 'infantry'], [true, 'medium_tank'], [true, 'supply_truck']] as const) {
      const nav = world.nav(vehicle, data.units.get(id)!.maxSlopeDeg);
      const home = nav.regionAt(nav.nearestPassable(world.hqPos(0), 80)!);
      for (const p of [...world.map.cities.map((c) => c.exit), ...world.objectives.map((o) => o.pos)]) {
        const q = nav.nearestPassable(p, 60);
        expect(q && nav.regionAt(q), `${id} to ${p.x}, ${p.z}`).toBe(home);
      }
    }
  });

  it('has a road to the summit with a place to hold at its end', () => {
    const at = world.objectives.filter((o) => dist(o.pos, wonder[0].pos) < HIGHLAND.peak.topM + 20);
    expect(at.length).toBe(1);
    const climb = world.map.roads.find((r) => dist(r[r.length - 1], at[0].pos) < 40)!;
    // No river has cut it: it goes up all the way, as steeply as a lorry can drive.
    for (let i = 1; i < climb.length; i++) {
      const [a, b] = [climb[i - 1], climb[i]];
      const d = dist(a, b);
      if (d > 4) expect(Math.abs(t.heightAt(b.x, b.z) - t.heightAt(a.x, a.z)) / d).toBeLessThan(0.45);
    }
  });

  it('has a road to every place and a railway to every capital', () => {
    const roads = world.map.roads;
    for (const c of world.map.towns) expect(roads.some((l) => l.slice(1).some((q, i) => segDist(c, l[i], q) < c.r)), `${c.kind} ${c.x}, ${c.z}`).toBe(true);
    world.map.cities.forEach((_, i) => expect(world.map.stations!.some((s) => s.placeIdx === -1 - i)).toBe(true));
  });

  it('is flown over, but not through', () => {
    const base = world.cityOf(0).exit;
    const f = wonder[0].pos;
    for (const kind of ['recon', 'attack'] as const) for (const aim of [{ x: f.x, z: f.z + 84 }, { x: 2 * f.x - base.x, z: 2 * f.z - base.z }]) {
      const p: Plane = { id: 1, owner: 0, kind, wing: 0, state: 'over', x: base.x, z: base.z, y: t.heightAt(base.x, base.z), px: 0, py: 0, pz: 0, heading: 0, hp: AIR.rows[kind].hp, left: AIR.rows[kind].fuelS, paid: true, aim: null, targetId: null, goal: null, with: null, foe: null, base: world.econ.find((b) => b.owner === 0)!.id, stand: 0, slot: 0, dir: 1, bombs: 0, killed: 0, ordered: true, raid: null, ship: null };
      world.planes.splice(0, world.planes.length, p);
      sendPlane(world, p, aim, null, true);
      let was = { x: p.x, z: p.z, y: p.y };
      let nearest = Infinity;
      for (let i = 0; i < 20 * 400; i++) {
        world.tick++;
        airTick(world);
        if (p.state === 'refit') break;
        expect(dist(p, was)).toBeLessThan(6);
        if (p.state === 'taxi') expect(p.y).toBeGreaterThanOrEqual(t.heightAt(p.x, p.z));
        else expect(p.y).toBeGreaterThan(t.heightAt(p.x, p.z));
        nearest = Math.min(nearest, dist(p, f));
        was = { x: p.x, z: p.z, y: p.y };
      }
      expect(p.state).toBe('refit');
      expect(nearest).toBeGreaterThan(OBELISK.footM * Math.SQRT2);
      expect(nearest).toBeLessThan(400);
      expect(was.y - t.heightAt(base.x, base.z)).toBeLessThan(40);
    }
    world.planes.length = 0;
  });

  it('lays its railways round the mountains', () => {
    const rails = world.map.rails ?? [];
    expect(rails.length).toBeGreaterThan(2);
    let steep = 0;
    let n = 0;
    for (const l of rails) for (let i = 1; i < l.pts.length; i++) {
      const [a, b] = [l.pts[i - 1], l.pts[i]];
      const d = dist(a, b);
      if (d < 4) continue;
      n++;
      if (Math.abs(t.heightAt(a.x, a.z) - t.heightAt(b.x, b.z)) / d > Math.tan((22 * Math.PI) / 180)) steep++;
    }
    expect(steep / n).toBeLessThan(0.02);
    world.map.stations!.forEach((_, k) => expect(rails.some((l) => l.a === k || l.b === k)).toBe(true));
  });
});

describe('the land of a match', () => {
  it('draws the same mountains from the same seed', () => {
    const make = (): string => JSON.stringify(generateMap({ seed: 5, factions: 2, size: 'medium', land: 'mountains' }));
    expect(freshMaps(make)).toBe(make());
  });
  it('joins every basin with the net of valleys', () => {
    const [W, D] = [4000, 4000];
    const h = highland({ width: W, depth: D, cell: 4, seed: 3, capitals: [{ x: 800, z: 800 }, { x: 3200, z: 3200 }], shoreAt: (p) => Math.min(p.x, p.z, W - p.x, D - p.z) });
    // The low ground is one piece.
    const nx = W / 4 + 1;
    const low = (k: number): boolean => h.lift[k] < 12;
    const start = 200 * nx + 200;
    const seen = new Uint8Array(h.lift.length);
    const q = [start];
    seen[start] = 1;
    for (const k of q) for (const o of [k - 1, k + 1, k - nx, k + nx]) if (o >= 0 && o < seen.length && !seen[o] && low(o)) { seen[o] = 1; q.push(o); }
    expect(seen[800 * nx + 800]).toBe(1);
    const all = h.lift.reduce((s, v) => s + (v < 12 ? 1 : 0), 0);
    expect(q.length / all).toBeGreaterThan(0.98);
  });
  it('is chosen on the setup sheet, and plains unless asked', () => {
    expect(toConfig(defaultState()).land).toBe('plains');
    expect(toConfig(parseState(JSON.stringify({ land: 'mountains' }))).land).toBe('mountains');
    expect(parseState(JSON.stringify({ land: 'x' })).land).toBe('plains');
  });
});
