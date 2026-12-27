import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { moveTo, reachableDest, stop, updateMovement } from '../src/sim/movement';
import { serviceRoutes } from '../src/sim/routeQueue';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/**
 * 2.2 pathing round (45-min soak stuck / unreachable anomalies): destinations validated against
 * the unit's own nav class, no spawn or goal inside a house, detour loops on steep banks, and
 * units boxed into a closed yard between two houses.
 */
describe('pathing: reachable destinations and stuck loops (seed 7 map)', () => {
  const match = createMatch(loadGameData(), {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true,
  });
  const world = match.world;
  const t = world.terrain;

  /** Walk one unit on its own (no AI, no other units moving) for `seconds`. */
  function walk(u: Unit, dest: V2, seconds: number): void {
    moveTo(world, u, dest, true);
    for (let i = 0; i < seconds * world.tickHz; i++) {
      world.tick++;
      if (u.path.length === 0 && u.dest && dist(u.pos, u.dest) > 6 && i % world.tickHz === 0) moveTo(world, u, u.dest);
      updateMovement(world, u);
    }
  }

  it('never returns a point inside a house as the nearest passable point', () => {
    const nav = world.nav(false, 35);
    let checked = 0;
    for (const b of t.buildings.slice(0, 400)) {
      const q = nav.nearestPassable({ x: b.x, z: b.z }, 40);
      if (!q) continue;
      checked++;
      expect(t.buildingH(q.x, q.z)).toBe(0);
    }
    expect(checked).toBeGreaterThan(50);
  });

  it('labels regions consistently with the router', () => {
    const nav = world.nav(true, 22);
    const a = nav.nearestPassable(world.cityOf(0).exit, 40)!;
    const b = nav.nearestPassable(world.cityOf(1).exit, 40)!;
    expect(nav.regionAt(a)).toBeGreaterThan(0);
    if (nav.regionAt(a) === nav.regionAt(b)) expect(nav.connected(a, b)).toBe(true);
    // A water cell is in no region; a goal there snaps to the unit's own ground. (x and z run between nav cells: the
    // point the cell of (x, z) is sampled at must be water too; 6.0 rivers are wide enough for the difference to show.)
    let water: V2 | null = null;
    for (let z = 100; z < t.depth - 100 && !water; z += 16) for (let x = 100; x < t.width - 100 && !water; x += 16) if (t.groundAt(x, z) === Ground.Water && t.groundAt(Math.round(x / 8) * 8, Math.round(z / 8) * 8) === Ground.Water && t.groundAt(x + 28, z) !== Ground.Water) water = { x, z };
    expect(water).not.toBeNull();
    expect(nav.regionAt(water!)).toBe(0);
    const truck = world.spawnUnit(0, 'supply_truck', a);
    const region = nav.regionFrom(truck.pos);
    const snapped = nav.reachableNear(water!, region, 48);
    if (snapped) {
      expect(nav.regionAt(snapped)).toBe(region);
      expect(dist(snapped, water!)).toBeLessThanOrEqual(48);
    }
    truck.hp = 0;
  });

  it('moves goals in another pocket onto the unit\'s connected ground', () => {
    const gun = world.spawnUnit(0, 'mortar', world.cityOf(0).exit);
    const nav = world.navFor(gun);
    const region = nav.regionFrom(gun.pos);
    // Any blocked cell near the exit: the destination must come back on the gun's region.
    for (let r = 40; r < 600; r += 24) {
      for (let a = 0; a < 16; a++) {
        const p = { x: gun.pos.x + Math.cos(a * 0.39) * r, z: gun.pos.z + Math.sin(a * 0.39) * r };
        if (!t.inBounds(p.x, p.z) || nav.regionAt(p) === region) continue;
        const d = reachableDest(world, gun, p);
        if (d !== p) expect(nav.regionAt(d)).toBe(region);
      }
    }
    gun.hp = 0;
  });

  it('walks out of a closed yard between two houses (seed 7 town, 1567,3099)', () => {
    const u = world.spawnUnit(0, 'infantry', { x: 1569, z: 3099 });
    expect(t.buildingH(u.pos.x, u.pos.z)).toBe(0);
    const start = { ...u.pos };
    walk(u, { x: 1421, z: 2931 }, 90);
    expect(dist(u.pos, start)).toBeGreaterThan(40);
    u.hp = 0;
  });

  it('walks out of a yard whose only way out is a narrow gap', () => {
    // Neither closed (pocketExit) nor open to a detour with a cell of clearance: squads stood here for minutes (6.0 soak, a
    // town yard of the seed 7 map; built here by hand, since the towns of 6.1 have none).
    const c = t.bcell;
    const clear = (x: number, z: number): boolean => {
      for (let dz = -30; dz <= 30; dz += c) for (let dx = -30; dx <= 30; dx += c) if (!t.inBounds(x + dx, z + dz) || t.buildingH(x + dx, z + dz) > 0 || t.groundAt(x + dx, z + dz) !== Ground.Open || t.slopeAt(x + dx, z + dz) > 8) return false;
      return true;
    };
    let at: V2 | null = null;
    for (let z = 200; z < t.depth - 200 && !at; z += 20) for (let x = 200; x < t.width - 200 && !at; x += 20) if (clear(x, z)) at = { x, z };
    expect(at).not.toBeNull();
    const ci = Math.round(at!.x / c);
    const cj = Math.round(at!.z / c);
    for (let dj = -10; dj <= 10; dj++) {
      for (let di = -10; di <= 10; di++) {
        if (Math.max(Math.abs(di), Math.abs(dj)) < 2 || (di === 0 && dj > 0)) continue; // (the yard, and a gap of one cell to the south)
        t.bldH[(cj + dj) * t.bnx + ci + di] = 8;
      }
    }
    world.onTerrainChanged!({ x: at!.x - 24, z: at!.z - 24 }, { x: at!.x + 24, z: at!.z + 24 });
    at = { x: at!.x, z: at!.z - c }; // (at the wall toward its goal: no place in the yard is nearer to it)
    const goal = { x: at.x, z: at.z - 150 };
    expect(t.detour(at!, goal, 40, world.nav(false, 35).walkFn)).toBeNull();
    const u = world.spawnUnit(0, 'infantry', at!);
    u.pos.x = at!.x;
    u.pos.z = at!.z;
    walk(u, goal, 60);
    expect(dist(u.pos, at!)).toBeGreaterThan(25);
    u.hp = 0;
  });

  it('walks out of a yard on an open 8 m cell (seed 7, 2107,3247)', () => {
    const u = world.spawnUnit(0, 'infantry', { x: 2107, z: 3247 });
    const start = { ...u.pos };
    walk(u, { x: 1550, z: 3184 }, 90);
    expect(dist(u.pos, start)).toBeGreaterThan(40);
    u.hp = 0;
  });

  it('a gun that has stood at its post for a minute keeps its next order (6.1 soak: an AA gun stood eight minutes)', () => {
    // An open straight: one leg to the post, one leg on from it.
    const nav = world.nav(false, 25);
    let at: V2 | null = null;
    for (let z = 200; z < t.depth - 200 && !at; z += 40) for (let x = 200; x < t.width - 200 && !at; x += 40) {
      let open = true;
      for (let k = 0; k <= 80 && open; k += 2) open = nav.walkableXZ(x + k, z) && t.slopeAt(x + k, z) < 6 && t.groundAt(x + k, z) === Ground.Open && t.buildingH(x + k, z) === 0;
      if (open) at = { x, z };
    }
    expect(at).not.toBeNull();
    const u = world.spawnUnit(0, 'mortar', at!);
    walk(u, { x: at!.x + 12, z: at!.z }, 40);
    expect(u.path.length).toBe(0);
    stop(u); // (arrived: whoever sent it lets it stand)
    for (let i = 0; i < 60 * world.tickHz; i++) { world.tick++; updateMovement(world, u); }
    // (walked out of a stuck spot lately: the watchdog has only the order left to drop)
    u.unstuckAt = world.time;
    const goal = { x: at!.x + 72, z: at!.z };
    moveTo(world, u, goal, true);
    for (let i = 0; i < 90 * world.tickHz; i++) { world.tick++; updateMovement(world, u); expect(u.pathFailed).toBe(false); }
    expect(dist(u.pos, goal)).toBeLessThan(6);
    u.hp = 0;
  });

  it('turns round at a detour corner without drifting back into the wall (seed 7, 3118,2020)', () => {
    // The state the 2.2 soak caught: a detour corner north of the unit, then a leg south that
    // clips the corner of the house east of it by a few decimetres.
    const u = world.spawnUnit(0, 'infantry', { x: 3118.2, z: 2019.5 });
    u.dest = { x: 3197, z: 1989 };
    u.path = [{ x: 3118, z: 2026 }, { x: 3120, z: 2008 }, { x: 3176, z: 2000 }, { x: 3192, z: 2000 }, { x: 3197, z: 1989 }];
    u.pathIdx = 0;
    u.heading = Math.PI / 2; // walking north, to the detour corner
    const start = { ...u.pos };
    for (let i = 0; i < 40 * world.tickHz; i++) {
      world.tick++;
      updateMovement(world, u);
    }
    expect(u.path.length).toBeLessThan(10);
    expect(dist(u.pos, start)).toBeGreaterThan(30);
    u.hp = 0;
  });

  it('finishes a detour round a steep bank instead of looping on it (seed 7, 2276,2215)', () => {
    const u = world.spawnUnit(0, 'infantry', { x: 2276, z: 2215.1 });
    const start = { ...u.pos };
    walk(u, { x: 1881, z: 2548 }, 90);
    expect(u.path.length).toBeLessThan(60);
    expect(dist(u.pos, start)).toBeGreaterThan(60);
    u.hp = 0;
  });
});

describe('pathing: terrain islands (seed 11 map)', () => {
  const match = createMatch(loadGameData(), {
    mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true,
  });
  const world = match.world;
  // (the first such cell of the map: gentle open ground, apart from the main ground that touches one of its corners)
  const ISLAND = ((): V2 => {
    const t = world.terrain;
    const main = (x: number, z: number): boolean => world.nav(true, 22).regionAt({ x, z }) > 0;
    for (let x = 104; x < t.def.width - 100; x += 8) for (let z = 104; z < t.def.depth - 100; z += 8) {
      if (t.groundAt(x, z) !== Ground.Open || t.buildingH(x, z) > 0 || t.slopeAt(x, z) >= 22 || main(x, z)) continue;
      if ([[8, 0], [-8, 0], [0, 8], [0, -8]].some(([a, b]) => main(x + a, z + b))) continue;
      if ([[-8, -8], [-8, 8], [8, -8], [8, 8]].some(([a, b]) => main(x + a, z + b))) return { x, z };
    }
    throw new Error('no such cell on this map');
  })();

  it('closes a one-cell island joined only across a corner (supply trucks jammed in it)', () => {
    const nav = world.nav(true, 22);
    expect(world.terrain.slopeAt(ISLAND.x, ISLAND.z)).toBeLessThan(22);
    expect(nav.regionAt(ISLAND)).toBe(0);
    expect(nav.walkableXZ(ISLAND.x, ISLAND.z)).toBe(false);
    // Its neighbour on the main ground stays open.
    expect([[-8, -8], [-8, 8], [8, -8], [8, 8]].some(([x, z]) => nav.regionAt({ x: ISLAND.x + x, z: ISLAND.z + z }) > 0)).toBe(true);
  });

  it('routes a short hop across a stream the long way round instead of failing (mortar 50 m from its post)', () => {
    // A river between two places 85 m apart: the way round is a far ford or bridge.
    const t = world.terrain;
    const u = world.spawnUnit(0, 'mortar', world.cityOf(0).exit);
    const nav = world.navFor(u);
    const len = (from: V2, pts: readonly V2[]): number => pts.reduce((m, p, i) => m + dist(i > 0 ? pts[i - 1] : from, p), 0);
    let hop: { a: V2; b: V2 } | null = null;
    for (let x = 600; x < t.width - 600 && !hop; x += 24) for (let z = 600; z < t.depth - 600 && !hop; z += 24) {
      const a = { x, z };
      const b = { x: x + 60, z: z + (((x + z) / 24) % 2 ? 60 : -60) };
      if (!nav.passable(a) || !nav.passable(b) || nav.regionAt(a) === 0 || nav.regionAt(a) !== nav.regionAt(b) || t.groundAt((a.x + b.x) / 2, (a.z + b.z) / 2) !== Ground.Water) continue;
      const r = nav.findPath(a, b, 40000);
      if (r.ok && len(a, r.points) > 150) hop = { a, b };
    }
    expect(hop).not.toBeNull();
    u.pos = { ...hop!.a };
    moveTo(world, u, hop!.b, true);
    expect(u.pathFailed).toBe(false);
    expect(u.path.length).toBeGreaterThan(0);
    // (over a far deck it goes leg by leg: it is walked out)
    let walked = 0;
    for (let i = 0; i < 400 * world.tickHz && dist(u.pos, hop!.b) > 10; i++) {
      world.tick++;
      if (i % world.tickHz === 0) moveTo(world, u, hop!.b);
      const p = { ...u.pos };
      updateMovement(world, u);
      serviceRoutes(world);
      walked += dist(p, u.pos);
    }
    expect(dist(u.pos, hop!.b)).toBeLessThanOrEqual(10);
    expect(walked).toBeGreaterThan(140);
    u.hp = 0;
  });

  it('gets a truck standing in the closed cell back onto open ground', () => {
    const u = world.spawnUnit(0, 'supply_truck', { x: ISLAND.x + 2, z: ISLAND.z - 2 });
    moveTo(world, u, { x: 441, z: 1476 }, true);
    const start = { ...u.pos };
    for (let i = 0; i < 40 * world.tickHz; i++) {
      world.tick++;
      if (u.path.length === 0 && u.dest && i % world.tickHz === 0) moveTo(world, u, u.dest);
      updateMovement(world, u);
    }
    expect(dist(u.pos, start)).toBeGreaterThan(60);
    u.hp = 0;
  });
});

describe('a waypoint beside a fast unit', () => {
  it('is reached and not circled: a squad on its trucks slows down until it can turn onto it (6.2 play-test: a truck went round and round at a bridge)', () => {
    const m = createMatch(loadGameData(), { mapId: 'two_wings', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 36 });
    const w = m.world;
    // (on a road, where the trucks are fastest and their circle is widest)
    let at = { x: 0, z: 0 };
    const road = (x: number, z: number): boolean => [-3, 0, 3].every((a) => [-3, 0, 3].every((b) => w.terrain.groundAt(x + a, z + b) === Ground.Road && w.terrain.buildingH(x + a, z + b) === 0));
    for (let x = 300; x < w.terrain.width - 300 && at.x === 0; x += 7) for (let z = 300; z < w.terrain.depth - 300; z += 7) if (road(x, z)) { at = { x, z }; break; }
    expect(at.x).toBeGreaterThan(0);
    const u = w.spawnUnit(0, 'infantry', at);
    u.mounted = true;
    u.heading = 0;
    // (a corner that must be rounded: the next leg is not clear from here, so it has to come within 0.6 m)
    u.path = [{ x: at.x, z: at.z + 1.1 }, { x: at.x - 60, z: at.z + 1.1 }, { x: at.x - 400, z: at.z }];
    u.pathIdx = 0;
    u.dest = { ...u.path[2] };
    u.legCheckIdx = 0;
    u.legClear = false;
    u.detourAt = Infinity;
    for (let i = 0; i < 40 && u.pathIdx === 0; i++) { w.tick++; updateMovement(w, u); }
    expect(u.pathIdx).toBeGreaterThan(0);
  });
});
