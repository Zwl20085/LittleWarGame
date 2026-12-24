import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { MapDef } from '../src/sim/mapdef';
import { NavGrid } from '../src/sim/nav';
import { scaleRules } from '../src/sim/scale';
import { Ground, Terrain } from '../src/sim/terrain';
import { navCostFns } from '../src/sim/transport';
import { COLUMN, MARCH, FORMATION, formationOf } from '../src/sim/formationTable';
import { disperseSlots, spreadPoint, type DisperseEnv } from '../src/sim/formation';
import { thinkHomeGuard } from '../src/sim/homeguardUnit';
import { thinkRearGuard } from '../src/sim/behaviorOps';
import { thinkConvoyTruck } from '../src/sim/convoy';
import { thinkUnit } from '../src/sim/behavior';
import { markTrench, onTrenchCell, syncTrenchNav } from '../src/sim/navWorks';
import { newBay } from '../src/sim/fieldworks';
import { DISPERSE, TRENCH_NAV } from '../src/sim/formationTable';
import { createMatch } from '../src/sim/sim';
import { moveTo, updateMovement } from '../src/sim/movement';
import { longRouteNav, setMovePosture, isMarching } from '../src/sim/march';
import type { Front, Unit } from '../src/sim/types';
import { orderAlong, stableAlong } from '../src/sim/frontslots';
import { angleDiff, DEG, dist, type V2 } from '../src/sim/vec';

/**
 * 5.1 movement round: tanks march on roads, units stand dispersed (per-kind spacing table, echelons
 * when a line is over-full), and columns queue at a bridge instead of piling up.
 */

const data = loadGameData();
/** The shipped army scale (large-army overrides: tracked off road 0.78). */
const GAME_SCALE = data.rules.proposed_defaults.army_scale ?? 10;

/** Flat 2 km square with one dog-leg road A -> (700,1500) -> B: 1.41x the straight line. */
function roadMap(): MapDef {
  return {
    id: 'test-road', name: { zh: 't', en: 't' }, width: 2000, depth: 2000, seed: 3, baseHeight: 10, noiseAmp: 0,
    hills: [], ridges: [], forests: [], towns: [], mud: [], rivers: [], cities: [], objectives: [],
    roads: [[{ x: 150, z: 1000 }, { x: 700, z: 1550 }, { x: 1250, z: 1000 }]],
  };
}

/** Share of a polyline's length (sampled every 2 m) that lies on road ground. */
function roadShare(t: Terrain, start: V2, pts: readonly V2[]): number {
  let on = 0;
  let all = 0;
  let a = start;
  for (const b of pts) {
    const n = Math.max(1, Math.ceil(dist(a, b) / 2));
    for (let k = 0; k < n; k++) {
      const x = a.x + ((b.x - a.x) * (k + 0.5)) / n;
      const z = a.z + ((b.z - a.z) * (k + 0.5)) / n;
      all++;
      if (t.groundAt(x, z) === Ground.Road) on++;
    }
    a = b;
  }
  return all > 0 ? on / all : 0;
}

describe('5.1 roads: a tank column takes the road for a 1 km march', () => {
  const rules = scaleRules(data.rules, GAME_SCALE);
  const terrain = new Terrain(roadMap());
  const start = { x: 200, z: 990 };
  const goal = { x: 1200, z: 990 };

  it('marching: most of the route lies on road cells', () => {
    const march = new NavGrid(terrain, { vehicle: true, maxSlopeDeg: 15, ...navCostFns(rules, true), marchCost: MARCH.offRoadCost });
    const r = march.pathByField(start, goal, 4000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(roadShare(terrain, start, r.points)).toBeGreaterThan(0.75);
  });

  it('trucks march on their wheeled march grid and keep to the road too', () => {
    const march = new NavGrid(terrain, { vehicle: true, maxSlopeDeg: 22, ...navCostFns(rules, true, true), marchCost: MARCH.wheeledOffRoadCost });
    const r = march.pathByField(start, goal, 4000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(roadShare(terrain, start, r.points)).toBeGreaterThan(0.75);
  });

  it('deployed (speed-only costs, tracked off road 0.78 at the shipped army scale): cuts across country (the 5.0 cause)', () => {
    const plain = new NavGrid(terrain, { vehicle: true, maxSlopeDeg: 15, ...navCostFns(rules, true) });
    const r = plain.pathByField(start, goal, 4000);
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    expect(roadShare(terrain, start, r.points)).toBeLessThan(0.4);
  });
});

/** Minimal unit stand-in for the pure dispersal function. */
const fake = (id: number, unitId: string, kind: 'infantry' | 'crew' | 'vehicle'): Unit => ({ id, def: { id: unitId, kind } } as unknown as Unit);

const openEnv: DisperseEnv = { free: () => true, isPost: () => false };

function minPairGap(units: Unit[], slots: Record<number, V2>): number {
  let worst = Infinity;
  for (let i = 0; i < units.length; i++) {
    for (let j = i + 1; j < units.length; j++) {
      const need = Math.max(formationOf(units[i]).minGapM, formationOf(units[j]).minGapM);
      worst = Math.min(worst, dist(slots[units[i].id], slots[units[j].id]) - need);
    }
  }
  return worst;
}

describe('5.1 formation: per-kind spacing and echelons', () => {
  const facing = 0; // facing +x: the line runs along z, depth is -x.

  it('spreads a dense line to the table spacing and spills the excess into echelons', () => {
    const units: Unit[] = [];
    const slots: Record<number, V2> = {};
    // 36 rifle squads, 4 AT guns and 6 tanks ordered onto a 300 m line at the 4.0 density (8 m).
    for (let i = 0; i < 46; i++) {
      const u = i < 36 ? fake(i + 1, 'infantry', 'infantry') : i < 40 ? fake(i + 1, 'at_gun', 'crew') : fake(i + 1, 'medium_tank', 'vehicle');
      units.push(u);
      slots[u.id] = { x: 1000 - Math.floor(i / 38) * 30, z: 850 + (i % 38) * 8 };
    }
    const out = disperseSlots(openEnv, units, slots, facing);
    expect(minPairGap(units, out)).toBeGreaterThanOrEqual(-1e-6);
    // Echelons: distinct depth bands (x) behind the line, at least two.
    const bands = new Set(units.map((u) => Math.round((1000 - out[u.id].x) / FORMATION.infantry.echelonDepthM)));
    expect(bands.size).toBeGreaterThanOrEqual(2);
    // Nobody is pushed absurdly far: within the line's frontage + 3 lateral tries and 4 echelons.
    for (const u of units) {
      expect(1000 - out[u.id].x).toBeLessThanOrEqual(30 + 4 * FORMATION.tank.echelonDepthM + 1);
      expect(Math.abs(out[u.id].z - 1000)).toBeLessThan(150 + 3 * FORMATION.tank.lateralM + 1);
    }
    // Input untouched (no mutation).
    expect(slots[units[1].id]).toEqual({ x: 1000, z: 858 });
  });

  it('leaves a line that already respects the spacing exactly as it is', () => {
    const units = [1, 2, 3, 4, 5].map((id) => fake(id, 'infantry', 'infantry'));
    const slots: Record<number, V2> = {};
    units.forEach((u, i) => { slots[u.id] = { x: 500, z: 500 + i * 60 }; });
    expect(disperseSlots(openEnv, units, slots, facing)).toEqual(slots);
  });

  it('keeps last pass\'s slots when one unit of a dense line dies (no re-seating cascade)', () => {
    const units = Array.from({ length: 12 }, (_, i) => fake(i + 1, 'infantry', 'infantry'));
    const slots: Record<number, V2> = {};
    units.forEach((u, i) => { slots[u.id] = { x: 500, z: 500 + i * 10 }; });
    const first = disperseSlots(openEnv, units, slots, facing);
    const rest = units.slice(1);
    const again = disperseSlots({ ...openEnv, prev: (u) => first[u.id] }, rest, slots, facing);
    const moved = (o: Record<number, V2>): number => rest.filter((u) => dist(o[u.id], first[u.id]) > 1).length;
    expect(minPairGap(rest, again)).toBeGreaterThanOrEqual(-1e-6);
    // A unit whose own slot came free moves into it (the slot itself always comes first, so the line
    // follows its base slots); without the previous pass more of them re-seat.
    const fresh = disperseSlots(openEnv, rest, slots, facing);
    process.stdout.write(`STICKY moved with prev ${moved(again)}, without ${moved(fresh)} of ${rest.length}\n`);
    expect(moved(fresh)).toBeGreaterThan(moved(again));
  });

  it('a slot moved out of a town onto open ground keeps the open-ground gap (not the town floor)', () => {
    // Town strip z < 20 (gaps x0.5), open ground beyond; 8 squads piled on the town's edge.
    const units = Array.from({ length: 8 }, (_, i) => fake(i + 1, 'infantry', 'infantry'));
    const slots: Record<number, V2> = {};
    units.forEach((u, i) => { slots[u.id] = { x: 500, z: 10 + i * 2 }; });
    const inTown = (p: V2): boolean => p.z < 20;
    const env: DisperseEnv = { ...openEnv, gapMul: (p) => (inTown(p) ? DISPERSE.townGapShare : 1) };
    const out = disperseSlots(env, units, slots, facing);
    let openPairs = 0;
    for (let i = 0; i < units.length; i++) {
      for (let j = i + 1; j < units.length; j++) {
        const a = out[units[i].id];
        const b = out[units[j].id];
        const need = inTown(a) && inTown(b) ? FORMATION.infantry.minGapM * DISPERSE.townGapShare : FORMATION.infantry.minGapM;
        if (!inTown(a) || !inTown(b)) openPairs++;
        expect(dist(a, b)).toBeGreaterThanOrEqual(need - 1e-6);
      }
    }
    expect(openPairs).toBeGreaterThan(0);
  });

  it('keeps manning posts (buildings, trench bays) where the works put them', () => {
    const units = [1, 2, 3].map((id) => fake(id, 'infantry', 'infantry'));
    const slots: Record<number, V2> = { 1: { x: 0, z: 0 }, 2: { x: 0, z: 3 }, 3: { x: 0, z: 6 } };
    const env: DisperseEnv = { free: () => true, isPost: (p) => p.z <= 3 };
    const out = disperseSlots(env, units, slots, facing);
    expect(out[1]).toEqual(slots[1]);
    expect(out[2]).toEqual(slots[2]);
    expect(dist(out[3], out[1])).toBeGreaterThanOrEqual(FORMATION.infantry.minGapM);
  });
});

describe('5.1 march posture and bridge queue (seed 7 map, shipped army scale)', () => {
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
  const world = match.world;

  it('long routes: trucks on the wheeled march grid unless deployed', () => {
    const t = world.spawnUnit(0, 'supply_truck', world.cityOf(0).exit, world.factions[0].mainFront);
    const own = world.navFor(t);
    expect(longRouteNav(world, t, own)).toBe(world.nav(true, t.def.maxSlopeDeg, true, true));
    setMovePosture(t, 'deployed');
    expect(longRouteNav(world, t, own)).toBe(own);
    t.hp = 0;
  });

  it('posture: explicit flag wins, automatic = marching with no known enemy near', () => {
    const u = world.spawnUnit(0, 'medium_tank', world.cityOf(0).exit, world.factions[0].mainFront);
    expect(isMarching(world, u)).toBe(true);
    setMovePosture(u, 'deployed');
    expect(isMarching(world, u)).toBe(false);
    setMovePosture(u, undefined);
    expect(isMarching(world, u)).toBe(true);
  });

  it('a column ordered across a bridge queues on the approach and everyone crosses', () => {
    const t = world.terrain;
    const br = t.bridges.find((b) => {
      const ax = { x: b.x - Math.cos(b.angle) * 160, z: b.z - Math.sin(b.angle) * 160 };
      const bx = { x: b.x + Math.cos(b.angle) * 160, z: b.z + Math.sin(b.angle) * 160 };
      return world.nav(true, 18).passable(ax) && world.nav(true, 18).passable(bx);
    });
    expect(br).toBeDefined();
    if (!br) return;
    // An empty crossing: since the 5.1 opening deployment (opening.ts) faction 3's starting army stands
    // on this bridge's approach (1651, 740), and the tanks had to weave through sixty squads.
    for (const o of world.aliveUnits) if (dist(o.pos, br) < 400) o.hp = 0;
    world.removeDead();
    const ca = Math.cos(br.angle);
    const sa = Math.sin(br.angle);
    const tanks: Unit[] = [];
    // Eight tanks in a 3-wide blob 100-140 m before the bridge, all ordered 140 m beyond it.
    for (let i = 0; i < 8; i++) {
      const back = 100 + Math.floor(i / 3) * 14;
      const side = ((i % 3) - 1) * 10;
      const p = { x: br.x - ca * back - sa * side, z: br.z - sa * back + ca * side };
      tanks.push(world.spawnUnit(0, 'medium_tank', world.nav(true, 18).nearestPassable(p, 30) ?? p, world.factions[0].mainFront));
    }
    const goal = { x: br.x + ca * 140, z: br.z + sa * 140 };
    world.spatial.rebuild(world.aliveUnits);
    for (const u of tanks) moveTo(world, u, goal, true);
    let worstNearBridge = Infinity;
    let crossedAll = -1;
    for (let i = 0; i < 150 * world.tickHz; i++) {
      world.tick++;
      world.spatial.rebuild(world.aliveUnits);
      for (const u of tanks) {
        if (u.path.length === 0 && u.dest && dist(u.pos, u.dest) > 12 && i % world.tickHz === 0) moveTo(world, u, u.dest);
        updateMovement(world, u);
      }
      const near = tanks.filter((u) => dist(u.pos, br) < 45);
      for (let a = 0; a < near.length; a++) for (let b = a + 1; b < near.length; b++) worstNearBridge = Math.min(worstNearBridge, dist(near[a].pos, near[b].pos));
      if (tanks.every((u) => (u.pos.x - br.x) * ca + (u.pos.z - br.z) * sa > 40)) { crossedAll = world.time; break; }
    }
    // 5.0 (no column rule): all across in 43.7 s but piled 3 m apart at the bank; 5.1 first cut: 85.7 s.
    // Closed-up queue on the approach and deck (COLUMN.crossing*): ~60 s, nobody closer than ~12 m.
    process.stdout.write(`BRIDGE8 tanks across in ${crossedAll.toFixed(1)} s, closest near the bridge ${worstNearBridge.toFixed(1)} m\n`);
    expect(crossedAll).toBeGreaterThan(0);
    expect(crossedAll).toBeLessThanOrEqual(62);
    const stopM = FORMATION.tank.columnGapM * COLUMN.crossingGapShare * COLUMN.crossingStopShare;
    expect(worstNearBridge).toBeGreaterThanOrEqual(stopM - 1);
  }, 120_000);

  it('faceHeading: a stopped tank turns its hull smoothly at the hull rate, cleared when it gets a route', () => {
    const u = world.spawnUnit(0, 'medium_tank', world.cityOf(0).exit, world.factions[0].mainFront);
    const step = u.def.hullTurnDegps * DEG * world.dt;
    const target = u.heading + Math.PI / 2;
    u.faceHeading = target;
    let ticks = 0;
    while (u.faceHeading !== undefined && ticks < 2000) {
      const before = u.heading;
      world.tick++;
      updateMovement(world, u);
      expect(Math.abs(angleDiff(before, u.heading))).toBeLessThanOrEqual(step + 1e-9);
      ticks++;
    }
    expect(Math.abs(angleDiff(u.heading, target))).toBeLessThan(1e-6);
    expect(ticks).toBe(Math.ceil(Math.PI / 2 / step - 1e-9));
    u.faceHeading = target + 1;
    moveTo(world, u, { x: u.pos.x + 60, z: u.pos.z }, true);
    world.tick++;
    updateMovement(world, u);
    expect(u.path.length === 0 || u.faceHeading === undefined).toBe(true);
  });
});

/** Gap factor at p: the town floor (DISPERSE.townGapShare) on town ground. */
const townMul = (w: { terrain: Terrain }, p: V2): number => (w.terrain.groundAt(p.x, p.z) === Ground.Town ? DISPERSE.townGapShare : 1);

describe('5.1 posts chosen one unit at a time (seed 7 map): roll-out and home guard', () => {
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
  const world = match.world;

  it('spreadPoint: a roll-out point clear of the squads standing at the exit, on the same ground', () => {
    const exit = world.cityOf(1).exit;
    const nav = world.nav(false, 35);
    // No unit of faction 3 anywhere near faction 1's exit: the point is kept as it is.
    world.spatial.rebuild(world.aliveUnits);
    const alone = spreadPoint(world, { id: -1, owner: 3, def: data.units.get('infantry')! }, exit, 0);
    expect(alone).toEqual(exit);
    const standing = [0, 1, 2, 3, 4].map((k) => world.spawnUnit(1, 'infantry', { x: exit.x + (k % 3) * 6, z: exit.z + Math.floor(k / 3) * 6 }, world.factions[1].mainFront));
    world.spatial.rebuild(world.aliveUnits);
    const p = spreadPoint(world, { id: -1, owner: 1, def: data.units.get('infantry')! }, exit, 0);
    expect(standing.length).toBe(5);
    // Clear of every faction-1 unit standing there (the initial forces too), at the larger of the two gaps.
    for (const o of world.aliveUnits) {
      if (o.owner !== 1 || o.path.length > 0) continue;
      const floor = Math.min(townMul(world, p), townMul(world, o.pos));
      expect(dist(p, o.pos)).toBeGreaterThanOrEqual(Math.max(FORMATION.infantry.minGapM, formationOf(o).minGapM) * floor - 1e-6);
    }
    expect(nav.regionAt(p)).toBe(nav.regionAt(exit));
    expect(world.terrain.buildingH(p.x, p.z)).toBe(0);
  });

  it('home guard: tanks guarding the capital take posts at platoon intervals', () => {
    const hq = world.hqPos(2);
    const tanks = [0, 1, 2, 3, 4, 5].map(() => world.spawnUnit(2, 'medium_tank', world.nav(true, 18).nearestPassable(hq, 80) ?? hq, world.factions[2].mainFront));
    for (const u of tanks) {
      world.spatial.rebuild(world.aliveUnits);
      thinkHomeGuard(world, u);
    }
    let close = 0;
    for (let i = 0; i < tanks.length; i++) {
      for (let j = i + 1; j < tanks.length; j++) {
        const floor = Math.min(townMul(world, tanks[i].opTarget!), townMul(world, tanks[j].opTarget!));
        if (dist(tanks[i].opTarget!, tanks[j].opTarget!) < FORMATION.tank.minGapM * floor - 1e-6) close++;
      }
    }
    expect(close).toBe(0);
  });
});

/** Flat 2 km square, a road along z = 1080 and a trench line along x = 1000 broken at the road. */
function trenchMap(): MapDef {
  return { ...roadMap(), id: 'test-trench', roads: [[{ x: 0, z: 1080 }, { x: 2000, z: 1080 }]] };
}

describe('5.1 trenches on the vehicle nav grids', () => {
  const rules = scaleRules(data.rules, GAME_SCALE);
  const a = { x: 940, z: 1000 };
  const b = { x: 1060, z: 1000 };
  const crossesBand = (t: Terrain, pts: readonly V2[]): boolean => {
    let prev = a;
    for (const q of pts) {
      const n = Math.max(1, Math.ceil(dist(prev, q) / 2));
      for (let k = 1; k <= n; k++) if (onTrenchCell(t, { x: prev.x + ((q.x - prev.x) * k) / n, z: prev.z + ((q.z - prev.z) * k) / n })) return true;
      prev = q;
    }
    return false;
  };

  it('a truck goes round through the road gap 80 m away; a tank may cross', () => {
    const t = new Terrain(trenchMap());
    markTrench(t, { x: 1000, z: 500 }, { x: 1000, z: 1062 }, 1);
    markTrench(t, { x: 1000, z: 1098 }, { x: 1000, z: 1600 }, 1);
    expect(onTrenchCell(t, { x: 1000, z: 1080 })).toBe(false);
    const truck = new NavGrid(t, { vehicle: true, maxSlopeDeg: 22, ...navCostFns(rules, true, true), trenchCost: TRENCH_NAV.wheeledCost });
    const r = truck.findPath(a, b, 30000);
    expect(r.ok && !r.bestEffort).toBe(true);
    if (!r.ok) return;
    expect(crossesBand(t, r.points)).toBe(false);
    expect(r.points.some((q) => Math.abs(q.z - 1080) < 20)).toBe(true);
    const tank = new NavGrid(t, { vehicle: true, maxSlopeDeg: 22, ...navCostFns(rules, true), trenchCost: TRENCH_NAV.trackedCost });
    const rt = tank.findPath(a, b, 30000);
    expect(rt.ok && crossesBand(t, rt.points)).toBe(true);
  });

  it('a bay finished / destroyed in a match updates the grids through the terrain refresh; trucks do not park on it', () => {
    const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
    const w = match.world;
    const truckDef = { def: data.units.get('supply_truck')! } as Unit;
    const footDef = { def: data.units.get('infantry')! } as Unit;
    const truckNav = w.navFor(truckDef);
    const footNav = w.navFor(footDef);
    // An open, flat, off-road spot near faction 0's exit.
    const c = truckNav.nearestPassable(w.cityOf(0).exit, 60)!;
    let p = c;
    for (let k = 0; k < 400; k++) {
      const q = { x: c.x + ((k * 37) % 400) - 200, z: c.z + ((k * 53) % 400) - 200 };
      if (truckNav.passable(q) && w.terrain.groundAt(q.x, q.z) === Ground.Open && w.terrain.buildingH(q.x, q.z) === 0) { p = q; break; }
    }
    const cost = (g: NavGrid): number => (g as unknown as { cost: Float32Array }).cost[Math.round(p.z / 8) * g.nx + Math.round(p.x / 8)];
    const truck0 = cost(truckNav);
    const foot0 = cost(footNav);
    const bay = newBay(w, 0, { x: p.x, z: p.z - 12 }, { x: p.x, z: p.z + 12 }, 0, 1);
    w.forts.push(bay);
    syncTrenchNav(w);
    expect(cost(truckNav)).toBeCloseTo(truck0 * TRENCH_NAV.wheeledCost, 4);
    expect(cost(footNav)).toBe(foot0);
    const u = w.spawnUnit(0, 'supply_truck', truckNav.nearestPassable({ x: p.x - 80, z: p.z }, 40)!, w.factions[0].mainFront);
    moveTo(w, u, p, true);
    expect(u.dest && onTrenchCell(w.terrain, u.dest)).toBe(false);
    bay.hp = 0;
    w.tick += Math.ceil(TRENCH_NAV.syncSeconds * w.tickHz);
    syncTrenchNav(w);
    expect(cost(truckNav)).toBe(truck0);
  });
});

/** Value at quantile q of a sample. */
const quantile = (a: readonly number[], q: number): number => {
  const s = [...a].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor(q * s.length))];
};

describe('5.1 march files: a group on the march keeps its intervals (seed 7 map, shipped army scale)', () => {
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
  const world = match.world;
  const nav = world.nav(false, 35);

  /** 12 squads: a 4 x 3 block at the formation gap `back0` m behind `c` (heading `ang`), slots a 30 m line `fwd` m beyond it. */
  function group(c: V2, ang: number, back0: number, fwd: number): { units: Unit[]; slots: V2[] } {
    const ca = Math.cos(ang);
    const sa = Math.sin(ang);
    const units: Unit[] = [];
    const slots: V2[] = [];
    const g = FORMATION.infantry.minGapM;
    for (let i = 0; i < 12; i++) {
      const back = back0 + Math.floor(i / 4) * g;
      const side = ((i % 4) - 1.5) * g;
      const p = { x: c.x - ca * back - sa * side, z: c.z - sa * back + ca * side };
      units.push(world.spawnUnit(0, 'infantry', nav.nearestPassable(p, 30) ?? p, world.factions[0].mainFront));
      const lat = (i - 5.5) * FORMATION.infantry.lateralM;
      const q = { x: c.x + ca * fwd - sa * lat, z: c.z + sa * fwd + ca * lat };
      slots.push(nav.nearestPassable(q, 30) ?? q);
    }
    return { units, slots };
  }

  /** Steps the group to its slots; NN of every marching squad each second, arrival times, closest pair within r of `at`. */
  function march(units: Unit[], slots: V2[], at: V2 | null, r: number): { nn: number[]; arrive: number[]; closest: number } {
    const arrive = units.map(() => -1);
    const nn: number[] = [];
    let closest = Infinity;
    const t0 = world.time;
    world.spatial.rebuild(world.aliveUnits);
    units.forEach((u, k) => moveTo(world, u, slots[k], true));
    for (let i = 0; i < 1200 * world.tickHz && arrive.some((t) => t < 0); i++) {
      world.tick++;
      world.spatial.rebuild(world.aliveUnits);
      units.forEach((u, k) => {
        if (u.path.length === 0 && dist(u.pos, slots[k]) > 6 && i % world.tickHz === 0) moveTo(world, u, slots[k]);
        updateMovement(world, u);
        if (arrive[k] < 0 && dist(u.pos, slots[k]) < 4) arrive[k] = world.time - t0;
      });
      if (at) {
        const on = units.filter((u) => dist(u.pos, at) < r);
        for (let a = 0; a < on.length; a++) for (let b = a + 1; b < on.length; b++) closest = Math.min(closest, dist(on[a].pos, on[b].pos));
      }
      if (i % world.tickHz !== 0) continue;
      units.forEach((u, k) => {
        if (arrive[k] >= 0) return;
        let m = Infinity;
        for (const o of units) if (o !== u) m = Math.min(m, dist(u.pos, o.pos));
        nn.push(m);
      });
    }
    return { nn, arrive, closest };
  }

  it('12 squads, 800 m cross-country to dispersed slots: real intervals on the march, no slower', () => {
    // Open, rolling ground east of (1420, 1260); the shared field's route forks round a rise.
    const { units, slots } = group({ x: 1420, z: 1260 }, 0, 0, 800);
    const r = march(units, slots, null, 0);
    const last = Math.max(...r.arrive);
    process.stdout.write(`MARCH cross NN median ${quantile(r.nn, 0.5).toFixed(1)} p10 ${quantile(r.nn, 0.1).toFixed(1)}, last arrival ${last.toFixed(1)} s\n`);
    expect(r.arrive.every((t) => t >= 0)).toBe(true);
    expect(quantile(r.nn, 0.5)).toBeGreaterThanOrEqual(14);
    expect(quantile(r.nn, 0.1)).toBeGreaterThanOrEqual(10);
    // Before the march files (same scenario): median 16.8, p10 6.6, last arrival 594.5 s.
    expect(last).toBeLessThanOrEqual(1.15 * 594.5);
  }, 180_000);

  it('the same on a road over a bridge: one file on the deck, nobody closer than 8 m there, all across', () => {
    // 6.0: the same road's bridge, 144 m up the road since the rivers were widened (was at 624, 3200; a 59 m deck now).
    const anchor = { x: 624, z: 3056 };
    const br = world.terrain.bridges.reduce((a, b) => (dist(b, anchor) < dist(a, anchor) ? b : a));
    expect(dist(br, anchor)).toBeLessThan(20);
    const { units, slots } = group(br, br.angle, 350, 400);
    const r = march(units, slots, br, br.length / 2 + 4);
    process.stdout.write(`MARCH bridge closest on deck ${r.closest.toFixed(1)} m, NN median ${quantile(r.nn, 0.5).toFixed(1)} p10 ${quantile(r.nn, 0.1).toFixed(1)}, last arrival ${Math.max(...r.arrive).toFixed(1)} s\n`);
    expect(r.arrive.every((t) => t >= 0)).toBe(true);
    expect(r.closest).toBeGreaterThanOrEqual(8);
    // Before: closest 5.7 m on the deck, last arrival 379.4 s.
    expect(Math.max(...r.arrive)).toBeLessThanOrEqual(1.15 * 379.4);
  }, 180_000);
});

describe('5.1 stationary piles (seed 7 map, shipped army scale)', () => {
  const match = createMatch(data, { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: GAME_SCALE });
  const world = match.world;
  const gapFloor = (u: Unit, p: V2, q: V2): number => formationOf(u).minGapM * Math.min(townMul(world, p), townMul(world, q));

  it('rear guards posted at one route point by the capital stand spread, not on one spot', () => {
    const hq = world.hqPos(1);
    const post = world.nav(false, 35).nearestPassable({ x: hq.x + 60, z: hq.z + 60 }, 60)!;
    const guards = Array.from({ length: 10 }, (_, k) => world.spawnUnit(1, 'infantry', world.nav(false, 35).nearestPassable({ x: post.x + (k % 4) * 3, z: post.z + 30 + Math.floor(k / 4) * 3 }, 30)!, world.factions[1].mainFront));
    for (const g of guards) { g.opRole = 'rearguard'; g.opTarget = { ...post }; }
    for (const g of guards) {
      world.spatial.rebuild(world.aliveUnits);
      thinkRearGuard(world, g);
    }
    const at = guards.map((g) => g.dest ?? g.pos);
    let close = 0;
    for (let i = 0; i < at.length; i++) for (let j = i + 1; j < at.length; j++) if (dist(at[i], at[j]) < gapFloor(guards[i], at[i], at[j]) - 1e-6) close++;
    expect(close).toBe(0);
    for (const g of guards) g.hp = 0;
  });

  it('a truck unloads at its spread supply spot, not 35 m short of it where the convoy piles', () => {
    const exit = world.cityOf(0).exit;
    const nav = world.navFor({ def: data.units.get('supply_truck')! } as Unit);
    const t = world.spawnUnit(0, 'supply_truck', nav.nearestPassable(exit, 40)!, world.factions[0].mainFront);
    t.cargo = 30;
    t.truckState = 'out';
    t.truckDest = nav.nearestPassable({ x: t.pos.x + 150, z: t.pos.z }, 40)!;
    const goal = { ...t.truckDest };
    for (let i = 0; i < 120 * world.tickHz && t.truckState === 'out'; i++) {
      world.tick++;
      world.spatial.rebuild(world.aliveUnits);
      if (i % 8 === 0) thinkConvoyTruck(world, t);
      updateMovement(world, t);
    }
    expect(t.truckState).toBe('unload');
    expect(dist(t.pos, t.truckDest ?? goal)).toBeLessThan(12);
    t.hp = 0;
  });

  it('a holding squad that walked onto the objective takes cover by its own slot, not by the objective centre', () => {
    const f = world.factions[2];
    const s = f.fronts[0];
    // Beside a house (cover near the objective centre) far from every capital (no stock, no building duty).
    const far = (p: V2): boolean => world.factions.every((g) => dist(world.hqPos(g.id), p) > 700);
    const house = world.terrain.buildings.find((b) => b.kind === 'house' && far(b));
    expect(house).toBeDefined();
    const c = world.nav(false, 35).nearestPassable({ x: house!.x + 14, z: house!.z }, 30)!;
    const u = world.spawnUnit(2, 'infantry', { ...c }, s.id);
    s.posture = 'hold';
    s.targetPos = { ...c };
    const slot = world.nav(false, 35).nearestPassable({ x: c.x + 80, z: c.z }, 30)!;
    s.slots = { ...s.slots, [u.id]: slot };
    u.behavior = 'advance';
    u.ammo = 1;
    u.rearmAt = Infinity; // full; no top-up trip at the capital's stock
    world.spatial.rebuild(world.aliveUnits);
    thinkUnit(world, u);
    expect(u.status).toBe('status.holding');
    expect(u.dest).not.toBeNull();
    expect(dist(u.dest!, slot)).toBeLessThanOrEqual(formationOf(u).minGapM / 2 + 1);
  });
});

describe('5.1 line slot order is held between front thinks (frontslots.stableAlong)', () => {
  it('squads walking up from behind keep their place in the line; a newcomer is inserted where it stands', () => {
    const s = { slots: {} } as unknown as Front;
    const seg = Array.from({ length: 40 }, (_, k) => ({ x: k * 10, z: 0 }));
    const mk = (id: number, x: number, z: number): Unit => ({ id, pos: { x, z }, def: { id: 'infantry', kind: 'infantry' } } as unknown as Unit);
    const units = [mk(1, 50, -300), mk(2, 60, -310), mk(3, 300, -305), mk(4, 120, -320)];
    const first = stableAlong(s, 0, units, seg).map((u) => u.id);
    // They walk diagonally: by position along the segment the order would now differ.
    const walked = [mk(1, 250, -100), mk(2, 40, -120), mk(3, 90, -90), mk(4, 380, -150)];
    expect(orderAlong(walked, seg).map((u) => u.id)).not.toEqual(first);
    expect(stableAlong(s, 0, walked, seg).map((u) => u.id)).toEqual(first);
    // A newcomer at the far right end goes last; one that left is dropped.
    const next = stableAlong(s, 0, [...walked.filter((u) => u.id !== 2), mk(9, 395, -10)], seg).map((u) => u.id);
    expect(next).toEqual([...first.filter((id) => id !== 2), 9]);
    // A new line (ends moved): laid out afresh by position.
    const seg2 = seg.map((p) => ({ x: p.x, z: p.z + 500 }));
    expect(stableAlong(s, 0, walked, seg2).map((u) => u.id)).toEqual(orderAlong(walked, seg2).map((u) => u.id));
  });
});
