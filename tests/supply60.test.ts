import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { capitalCutOff } from '../src/sim/capitalCutOff';
import { NECK } from '../src/sim/neck';
import { placeById, placeOwner, stockSecond } from '../src/sim/settlements';
import type { Match } from '../src/sim/sim';
import { PROF, PROFILE, SUPPLY_COST, buildField, enemyPocketsOf, linkedAt, pocketOf, pocketsOf, staticGrid, supplyField, traceAt, updateSupplyField } from '../src/sim/supplyField';
import { enemyFeedRoute, feedLossAt, feedRoute, feedRoutes, routeCapacity } from '../src/sim/supplyLines';
import { capitalRoute, corridorOf, feedOf, reach } from '../src/sim/supplyNet';
import { SUPPLY_AB, SUPPLY_NET } from '../src/sim/supplyTable';
import { convoySecond, thinkConvoyTruck, truckMission } from '../src/sim/convoy';
import { dumpsOf, tallyOf } from '../src/sim/supplyDumps';
import { missionOfUnit, missionsDirty, missionsOf } from '../src/sim/supplyMission';
import { SUPPLY_ECON, SUPPLY_FEED } from '../src/sim/supplyTable';
import { SUPPLY_BUDGET, supplyBinds, supplyBudgetSecond, supplyDefers, supplyReserveM } from '../src/sim/supplyBudget';
import { supplyFlowsOf } from '../src/sim/convoy';
import { supplyAggression, supplyRefillMul, worksRefill } from '../src/sim/supplyState';
import { transfer } from '../src/sim/unitIntent';
import { SUPPLY_STATE, isCutOff, retreatToward, supplyGivesUp, supplyIntervalMul, supplyLevel, supplyMoveMul, supplyStateSecond, supplyVerdict } from '../src/sim/supplyState';
import { openTask } from '../src/sim/tasks';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 stage D step 1 (docs/SUPPLY_DESIGN.md 5.2, 5.3): the denial field, the supply trace, pockets and the network
 * behind supplyLines.ts, on hand-made maps. West capital at x 60; a road runs east along z 800.
 */
const data = loadGameData();
const W = 3200;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 2600, z: 800 }, kind: 'town', owner: 1 },
];
const road: V2[][] = [[{ x: 40, z: 800 }, { x: W - 40, z: 800 }]];
const open = labMap({ id: 'lab_supply60_open', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: road, rivers: [] });
const riverPts: V2[] = [];
for (let z = -10; z <= D + 10; z += 20) riverPts.push({ x: 1250, z });
/** A river at x 1250 with no ford: the main road's bridge, and a second road with its bridge at z 300. */
const twoBridges = labMap({
  id: 'lab_supply60_river', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places,
  roads: [...road, [{ x: 600, z: 800 }, { x: 600, z: 300 }, { x: 1900, z: 300 }, { x: 1900, z: 800 }]], rivers: [{ points: riverPts, width: 40, fords: [] }],
});

function field(def = open): { match: Match; world: World } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world };
}
function put(world: World, owner: number, id: string, p: V2): Unit {
  const u = world.spawnUnit(owner, id, p, world.factions[owner].fronts[0].id);
  u.behavior = 'advance';
  return u;
}
/** A north-south line of squads at `x` from z0 to z1, `gap` apart. */
function line(world: World, owner: number, x: number, z0: number, z1: number, gap = 40, id = 'infantry'): Unit[] {
  const out: Unit[] = [];
  for (let z = z0; z <= z1; z += gap) out.push(put(world, owner, id, { x, z }));
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
/** A ring of squads round `c`. */
function ring(world: World, owner: number, c: V2, r: number, n: number): Unit[] {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) { const a = (i / n) * Math.PI * 2; out.push(put(world, owner, 'infantry', { x: c.x + Math.cos(a) * r, z: c.z + Math.sin(a) * r })); }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
const kill = (world: World, us: readonly Unit[]): void => { for (const u of us) u.hp = 0; world.removeDead(); world.spatial.rebuild(world.aliveUnits); };

afterEach(() => Object.assign(SUPPLY_AB, { field: true, inSupply: true, network: true, byMission: true, dumps: true, consumption: true, handover: true, interdiction: true, states: true, surrender: true, culmination: true, retreat: true, carriers: true, leadDump: true, economy: true }));

describe('the denial field and the trace (supplyField.ts)', () => {
  it('with no enemy known every ground with a way home is open, and the static grid knows the road', () => {
    const { world } = field();
    const g = staticGrid(world);
    expect(g.cell).toBe(32);
    expect(g.road[Math.floor(800 / 32) * g.nx + Math.floor(1000 / 32)]).toBe(1);
    const t = traceAt(world, 0, { x: 1600, z: 800 });
    expect(t.trace).toBe('open');
    expect(t.trucks).toBe('clean');
    expect(t.neckM).toBeGreaterThanOrEqual(NECK.minWidthM);
    expect(pocketsOf(world, 0, true)).toHaveLength(0);
    expect(linkedAt(world, 0, { x: 1600, z: 200 })).toBe(true);
  });

  it('a line of enemy units across the only road turns a front interdicted, then cut; opening a gap opens it again', () => {
    const { world } = field();
    const ours = line(world, 0, 1700, 700, 900, 20);
    // an enemy detachment sits on the road behind the front: the road is under its fire, the country round it is free
    const block = line(world, 1, 1200, 760, 840, 20);
    updateSupplyField(world, 0);
    let t = traceAt(world, 0, ours[5].pos);
    expect(t.trucks).not.toBe('none');
    expect(linkedAt(world, 0, ours[5].pos)).toBe(true);
    // the fed ground behind the block is still open (trucks go round over the fields), the ground AT the block is denied
    const fd = supplyField(world, 0)!;
    expect(fd.deny[Math.floor(800 / 32) * fd.grid.nx + Math.floor(1200 / 32)]).toBe(2);
    expect(t.trace).toBe('open');
    // the enemy closes most of the width: a neck of some 160 m is left at the north edge
    const wall = line(world, 1, 1200, 200, D - 20, 40);
    updateSupplyField(world, 0);
    t = traceAt(world, 0, ours[5].pos);
    expect(t.trace).toBe('interdicted');
    expect(t.neckM).toBeLessThan(NECK.minWidthM);
    expect(t.neckAt).not.toBeNull();
    expect(t.neckAt!.z).toBeLessThan(260);
    expect(Math.abs(t.neckAt!.x - 1200)).toBeLessThan(200);
    // the wall is closed from edge to edge: the front is cut and is a pocket
    const plug = line(world, 1, 1200, 20, 180, 40);
    updateSupplyField(world, 0);
    t = traceAt(world, 0, ours[5].pos);
    expect(t.trace).toBe('cut');
    expect(linkedAt(world, 0, ours[5].pos)).toBe(false);
    const ps = pocketsOf(world, 0);
    expect(ps).toHaveLength(1);
    expect(ps[0].sealed).toBe(true);
    expect(ps[0].sealQuality).toBe(1);
    expect(ps[0].units).toHaveLength(ours.length);
    expect(ps[0].captor).toBe(1);
    expect(pocketOf(world, ours[0])?.id).toBe(ps[0].id);
    expect(ps[0].gapAt).not.toBeNull();
    expect(ps[0].reliefFrom).not.toBeNull();
    expect(ps[0].reliefFrom!.x).toBeLessThan(1200);
    // a town of ours inside is the pocket's own depot: its stock is counted
    expect(ps[0].stockSp).toBeGreaterThan(0);
    const since = ps[0].since;
    // the pocket keeps its identity over a rebuild
    world.tick += 4 * world.tickHz;
    updateSupplyField(world, 0);
    expect(pocketsOf(world, 0)[0].id).toBe(ps[0].id);
    expect(pocketsOf(world, 0)[0].since).toBe(since);
    // a gap is opened (the wall's middle is destroyed): the trace comes back
    kill(world, [...block, ...wall.filter((u) => u.pos.z > 500 && u.pos.z < 1100)]);
    updateSupplyField(world, 0);
    t = traceAt(world, 0, ours[5].pos);
    expect(t.trace).not.toBe('cut');
    expect(pocketsOf(world, 0).filter((p) => p.sealed)).toHaveLength(0);
    expect(plug.length).toBeGreaterThan(0);
  });

  it('a ring with one gap is a leaky pocket: interdicted, the gap named; closed, it is sealed', () => {
    const { world } = field();
    const c = { x: 2000, z: 500 };
    const inside = line(world, 0, c.x, c.z - 40, c.z + 40, 20);
    const around = ring(world, 1, c, 260, 48);
    // take out an arc on the west side (toward home): 4 squads, some 135 m
    const arc = around.filter((u) => u.pos.x < c.x - 245);
    kill(world, arc);
    updateSupplyField(world, 0);
    let p = pocketOf(world, inside[0]);
    expect(p).not.toBeNull();
    expect(p!.sealed).toBe(false);
    expect(p!.sealQuality).toBeGreaterThan(0.5);
    expect(p!.sealQuality).toBeLessThan(1);
    expect(p!.gapAt!.x).toBeLessThan(c.x - 150);
    expect(traceAt(world, 0, inside[0].pos).trace).toBe('interdicted');
    // closed again
    for (const u of arc) put(world, 1, 'infantry', u.pos);
    world.spatial.rebuild(world.aliveUnits);
    updateSupplyField(world, 0);
    p = pocketOf(world, inside[0]);
    expect(p!.sealed).toBe(true);
    expect(traceAt(world, 0, inside[0].pos).trace).toBe('cut');
    // the encircler knows the pocket too (what it sees of it)
    const theirs = enemyPocketsOf(world, 1, 0);
    expect(theirs).toHaveLength(1);
    expect(theirs[0].units.length).toBe(inside.length);
    expect(theirs[0].stockSp).toBe(0);
  });

  it('fog: an enemy the side does not know denies nothing', () => {
    const match = emptyMatch(data, open, places, 1, 300, 1);
    const world = match.world;
    (world.config as { infoMode: string }).infoMode = 'fog';
    const ours = line(world, 0, 1700, 700, 900, 20);
    line(world, 1, 1200, 20, D - 20, 40);
    world.visibleTo[0].clear();
    updateSupplyField(world, 0);
    expect(traceAt(world, 0, ours[0].pos).trace).toBe('open');
    for (const u of world.unitsOf(1)) world.visibleTo[0].add(u.id);
    updateSupplyField(world, 0);
    expect(traceAt(world, 0, ours[0].pos).trace).toBe('cut');
  });

  it('a river with one bridge: the far bank is fed over the bridge, cut when the bridge is denied; garrisons and fixed weapons deny', () => {
    const { world } = field(twoBridges);
    const g = staticGrid(world);
    // the river is a wall for men and trucks but at the bridges
    const k = Math.floor(600 / 32) * g.nx + Math.floor(1250 / 32);
    expect(g.foot[k]).toBe(0);
    const far = line(world, 0, 1700, 760, 840, 20);
    updateSupplyField(world, 0);
    expect(traceAt(world, 0, far[0].pos).trace).toBe('open');
    // a fixed machine gun and a garrison squad hold each far bridgehead (neither holds a line for zoc.ts)
    for (const z of [800, 300]) {
      world.spawnUnit(1, 'mg', { x: 1300, z }, 0, { fixed: true, facingDeg: 180 });
      const s = put(world, 1, 'infantry', { x: 1290, z: z + 20 });
      s.opRole = 'garrison';
    }
    world.spatial.rebuild(world.aliveUnits);
    updateSupplyField(world, 0);
    expect(traceAt(world, 0, far[0].pos).trace).toBe('cut');
    expect(pocketOf(world, far[0])).not.toBeNull();
  });

  it('cost of one rebuild with about 2,500 units worth of stamps', () => {
    const { world } = field();
    // 1,250 hostile squads and machine guns along a deep front, 1,250 of ours facing them
    for (let i = 0; i < 1250; i++) put(world, 1, i % 5 === 0 ? 'mg' : 'infantry', { x: 1900 + (i % 25) * 24, z: 30 + Math.floor(i / 25) * 31 });
    for (let i = 0; i < 1250; i++) put(world, 0, 'infantry', { x: 1100 + (i % 25) * 24, z: 30 + Math.floor(i / 25) * 31 });
    world.spatial.rebuild(world.aliveUnits);
    staticGrid(world);
    for (let i = 0; i < 8; i++) buildField(world, 0);
    PROFILE.on = true;
    for (const k of Object.keys(PROF)) PROF[k] = 0;
    const t0 = performance.now();
    const N = 30;
    let stamps = 0;
    for (let i = 0; i < N; i++) stamps = buildField(world, 0).stamps;
    const ms = (performance.now() - t0) / N;
    PROFILE.on = false;
    const g = staticGrid(world);
    // eslint-disable-next-line no-console
    console.log(`supply field: ${g.nx}x${g.nz} = ${g.nx * g.nz} cells, ${world.aliveUnits.length} units, ${stamps} cell stamps: ${ms.toFixed(2)} ms per rebuild (static grid once: ${SUPPLY_COST.staticMs.toFixed(1)} ms)`);
    // eslint-disable-next-line no-console
    console.log(Object.entries(PROF).map(([k, v]) => `${k} ${(v / N).toFixed(2)}`).join('  '));
    expect(ms).toBeLessThan(40);
  });

  it('cost on ground of the largest generated size (about 12,700 cells) with 2,500 units', () => {
    const bigPlaces: LabPlace[] = [{ id: 'bw', pos: { x: 900, z: 1800 }, kind: 'town', owner: 0 }, { id: 'be', pos: { x: 2900, z: 1800 }, kind: 'town', owner: 1 }];
    const big = labMap({ id: 'lab_supply60_big', width: 3616, depth: 3616, capitals: [{ x: 60, z: 1800 }, { x: 3550, z: 1800 }], places: bigPlaces, roads: [[{ x: 40, z: 1800 }, { x: 3570, z: 1800 }]], rivers: [] });
    const world = emptyMatch(data, big, bigPlaces, 1, 300, 1).world;
    for (let i = 0; i < 1250; i++) put(world, 1, i % 5 === 0 ? 'mg' : 'infantry', { x: 2000 + (i % 12) * 30, z: 150 + Math.floor(i / 12) * 31 });
    for (let i = 0; i < 1250; i++) put(world, 0, 'infantry', { x: 1500 + (i % 12) * 30, z: 150 + Math.floor(i / 12) * 31 });
    world.spatial.rebuild(world.aliveUnits);
    staticGrid(world);
    for (let i = 0; i < 6; i++) buildField(world, 0);
    PROFILE.on = true;
    for (const k of Object.keys(PROF)) PROF[k] = 0;
    const N = 20;
    const times: number[] = [];
    for (let i = 0; i < N; i++) { const t0 = performance.now(); buildField(world, 0); times.push(performance.now() - t0); }
    PROFILE.on = false;
    times.sort((a, b) => a - b);
    const g = staticGrid(world);
    // eslint-disable-next-line no-console
    console.log(`big field: ${g.nx}x${g.nz} = ${g.nx * g.nz} cells: median ${times[N >> 1].toFixed(2)} ms, worst ${times[N - 1].toFixed(2)} ms per rebuild; ` + Object.entries(PROF).map(([k, v]) => `${k} ${(v / N).toFixed(2)}`).join('  '));
    expect(times[N >> 1]).toBeLessThan(40);
  });
});

describe('sim.inSupply and the capital cut-off are cases of the trace', () => {
  it('a town behind a closed enemy line is not connected; the capital ringed by the enemy is cut off', () => {
    const { world } = field();
    line(world, 1, 1200, 20, D - 20, 40);
    updateSupplyField(world, 0);
    expect(linkedAt(world, 0, placeById(world, 'mid')!.pos)).toBe(false);
    expect(linkedAt(world, 0, placeById(world, 'west')!.pos)).toBe(true);
    const connected = (f: number, p: V2): boolean => linkedAt(world, f, p);
    const rules = { on: true, share: 0.4, radius_m: 600 };
    expect(capitalCutOff(world, 0, connected, rules)).toBe(false);
    // the enemy stands astride the road 500 m out and round the capital
    ring(world, 1, { x: 60, z: 800 }, 420, 60);
    updateSupplyField(world, 0);
    expect(capitalCutOff(world, 0, connected, rules)).toBe(true);
  });
});

describe('the network behind supplyLines.ts (supplyNet.ts)', () => {
  it('the feed route follows the road, carries its trace, and bends round ground that is denied', () => {
    const { world } = field();
    const p = { x: 1700, z: 800 };
    const r = feedRoute(world, 0, p);
    expect(r.ok).toBe(true);
    expect(r.trace).toBe('open');
    expect(Math.max(...r.path.slice(1, -1).map((q) => Math.abs(q.z - 800)))).toBeLessThan(40);
    expect(r.lengthM).toBeGreaterThan(1600);
    expect(r.junctions.some((j) => j.place === 'west')).toBe(true);
    line(world, 1, 1200, 700, 900, 20);
    updateSupplyField(world, 0);
    const bent = feedRoute(world, 0, p);
    expect(bent.ok).toBe(true);
    expect(bent.lengthM).toBeGreaterThan(r.lengthM);
    expect(Math.max(...bent.path.map((q) => Math.abs(q.z - 800)))).toBeGreaterThan(100);
    // with the network switched off the inside is stage C's (no denial test)
    SUPPLY_AB.network = false;
    const old = feedRoute(world, 0, p);
    expect(old.ok).toBe(true);
    expect(old.trace).toBeUndefined();
  });

  it('a bridge blown or denied: the route switches to the other bridge and what it passes is read off it; closing a point is a re-trace', () => {
    const { world } = field(twoBridges);
    const p = { x: 1700, z: 800 };
    const routes = feedRoutes(world, 0, p);
    expect(routes[0].ok).toBe(true);
    expect(routes[0].crossings.filter((c) => c.kind === 'bridge')).toHaveLength(1);
    expect(dist(routes[0].crossings[0].pos, { x: 1250, z: 800 })).toBeLessThan(60);
    expect(routes.length).toBeGreaterThanOrEqual(2);
    expect(dist(routes[1].crossings.find((c) => c.kind === 'bridge')!.pos, { x: 1250, z: 300 })).toBeLessThan(60);
    expect(routes[0].detoursM!.length).toBeGreaterThanOrEqual(1);
    expect(routeCapacity(routes[0]).trucksPerMin).toBeGreaterThan(0);
    expect(routes[0].trucksPerMin).toBe(routeCapacity(routes[0]).trucksPerMin);
    // closing the main bridge: the detour over the other carries the far bank (no loss); closing it where both roads have joined again: lost
    const fed = [{ pos: p, weight: 3 }];
    expect(feedLossAt(world, world.hqPos(0), { x: 300, z: 800 }, fed, 0)).toBe(3);
    // closing the main bridge: the far bank is still fed over the other one, but that detour is 1.4 km longer: at the table's detourRatio it counts as lost, at a generous one it does not
    expect(feedLossAt(world, world.hqPos(0), { x: 1250, z: 800 }, fed, 0)).toBe(3);
    const table = SUPPLY_NET as { detourRatio: number };
    const kept = table.detourRatio;
    table.detourRatio = 3;
    expect(feedLossAt(world, world.hqPos(0), { x: 1250, z: 800 }, fed, 0)).toBe(0);
    table.detourRatio = kept;
    // the enemy denies the main bridge's far end: the route goes over the other bridge
    line(world, 1, 1310, 780, 820, 20);
    updateSupplyField(world, 0);
    const r2 = feedRoute(world, 0, p);
    expect(r2.ok).toBe(true);
    expect(dist(r2.crossings.find((c) => c.kind === 'bridge')!.pos, { x: 1250, z: 300 })).toBeLessThan(60);
    expect(r2.lengthM).toBeGreaterThan(routes[0].lengthM + 300);
    // the truck route too
    const truck = feedOf(world, 0, p);
    expect(truck.ok).toBe(true);
    expect(truck.source).not.toBeNull();
  });

  it("an enemy's feed route is worked out from what the side knows; reach gives the culmination estimate; one corridor model", () => {
    const { world } = field();
    const theirs = line(world, 1, 2200, 700, 900, 20);
    const ours = line(world, 0, 2000, 700, 900, 20);
    updateSupplyField(world, 0);
    const er = enemyFeedRoute(world, 0, 1, { x: 2250, z: 800 });
    expect(er.ok).toBe(true);
    expect(dist(er.path[0], world.hqPos(1))).toBeLessThan(120);
    expect(capitalRoute(world, 1, supplyField(world, 1), theirs[0].pos).ok).toBe(true);
    const near = reach(world, 0, ours[0].pos, { x: 2300, z: 800 }, ours, 6);
    expect(near.route.ok).toBe(true);
    expect(near.demandSpMin).toBeGreaterThan(0);
    expect(near.ratio).toBeGreaterThan(1);
    expect(near.culminatesInS).toBeNull();
    expect(near.nextDepot).toBe('mid');
    const starved = reach(world, 0, ours[0].pos, { x: 2300, z: 800 }, ours, 0);
    expect(starved.ratio).toBe(0);
    expect(starved.culminatesInS).toBeGreaterThan(0);
    expect(starved.minutesOfFire).toBeGreaterThan(0);
    // the corridor of an arm from the town to the enemy's line: neck.ts's geometry on the field's walls
    const c = corridorOf(world, 0, { x: 1600, z: 800 }, { x: 2400, z: 800 });
    expect(c.geometry.depthM).toBeCloseTo(800, 0);
    expect(c.neckM).toBeLessThanOrEqual(SUPPLY_NET.clearCapM * 2);
  });
});

/**
 * 6.0 stage D step 2 (docs/SUPPLY_DESIGN.md 5.4): feeding by mission. The same maps; units are put by hand, so the
 * missions are rebuilt by hand (missionsDirty) and the field by updateSupplyField.
 */
describe('feeding by mission (supplyMission.ts, convoy.ts)', () => {
  const fresh = (world: World): void => { world.spatial.rebuild(world.aliveUnits); updateSupplyField(world, 0); missionsDirty(world); };
  /** A block of squads round `c`; `party`: they carry an axis intent of that mission id. */
  function body(world: World, c: V2, n: number, party = 0): Unit[] {
    const out: Unit[] = [];
    for (let i = 0; i < n; i++) {
      const u = put(world, 0, 'infantry', { x: c.x + (i % 5) * 12, z: c.z + (Math.floor(i / 5) - 2) * 12 });
      u.ammo = 0.4;
      if (party) transfer(u, { owner: 'axis', missionId: party, goal: { ...u.pos }, stance: 'advance' }, 'test');
      out.push(u);
    }
    return out;
  }
  function truck(world: World): Unit {
    const cap = placeById(world, 'cap:0')!;
    cap.stock = 1e5;
    const t = world.spawnUnit(0, 'supply_truck', { x: cap.pos.x + 30, z: cap.pos.z }, world.factions[0].fronts[0].id);
    t.truckState = 'load';
    t.cargo = 1e3;
    return t;
  }

  it('a party far ahead of its front is a mission of its own, with its supply point behind it on its feed route; a body of two is fed with its front', () => {
    const { world } = field();
    const s = world.factions[0].fronts[0];
    Object.assign(s, { front: { x: 500, z: 500 } });
    const line = body(world, { x: 500, z: 500 }, 20);
    const arm = body(world, { x: 2100, z: 500 }, 15, 77);
    const two = body(world, { x: 1300, z: 1200 }, 2, 78);
    fresh(world);
    const ms = missionsOf(world, 0);
    expect([...ms.keys()].sort()).toEqual([`${s.id}`, 'p77']);
    const m = missionOfUnit(world, arm[0])!;
    expect(m.kind).toBe('party');
    expect(m.count).toBe(15);
    expect(missionOfUnit(world, two[0])!.key).toBe(`${s.id}`);
    expect(missionOfUnit(world, line[0])!.count).toBe(22);
    // behind the arm (nearer home along the route), within reach of it, with a route from a stocked source
    expect(m.fed).toBe(true);
    expect(dist(m.point, m.mid)).toBeLessThan(SUPPLY_FEED.backMaxM + 60);
    expect(m.routeM).toBeGreaterThan(300);
    expect(m.route.length).toBeGreaterThan(2);
    expect(dist(m.route[m.route.length - 1], m.point)).toBeLessThan(80);
    expect(m.trace).toBe(0);
    // the old rule dropped it: 1,400 m from its front's line
    expect(dist(m.mid, s.front)).toBeGreaterThan(600);
  });

  it('a truck is sent to the mission that needs it and carries its key; none is sent to a mission that is cut off, and one on the way turns back', () => {
    const { world } = field();
    const s = world.factions[0].fronts[0];
    Object.assign(s, { front: { x: 400, z: 800 } });
    body(world, { x: 2100, z: 800 }, 15, 77);
    const t = truck(world);
    fresh(world);
    thinkConvoyTruck(world, t);
    expect(t.truckState).toBe('out');
    expect(truckMission(t)).toBe('p77');
    expect(dist(t.truckDest!, missionsOf(world, 0).get('p77')!.point)).toBeLessThan(260);
    // the enemy closes the country behind the arm
    line(world, 1, 1850, 20, 1580, 40);
    fresh(world);
    const m = missionsOf(world, 0).get('p77')!;
    expect(m.fed).toBe(false);
    expect(m.trace).toBe(2);
    world.tick += world.tickHz;
    thinkConvoyTruck(world, t);
    expect(t.truckState).toBe('return');
    const t2 = truck(world);
    fresh(world);
    thinkConvoyTruck(world, t2);
    expect(t2.truckState).toBe('load');
    // with the rule off it is sent as before
    SUPPLY_AB.interdiction = false;
    thinkConvoyTruck(world, t2);
    expect(t2.truckState).toBe('out');
  });

  it('at a party\'s supply point the truck unloads into a forward dump, the dump hands over, and an enemy on it takes it; one writer of `supplied`', () => {
    const { world } = field();
    const f = world.factions[0];
    const arm = body(world, { x: 2100, z: 800 }, 15, 77);
    const t = truck(world);
    fresh(world);
    thinkConvoyTruck(world, t);
    expect(t.truckState).toBe('out');
    // it arrives
    t.pos = { ...t.truckDest! };
    world.spatial.rebuild(world.aliveUnits);
    world.tick += world.tickHz;
    thinkConvoyTruck(world, t);
    expect(t.truckState).toBe('unload');
    const before = t.cargo;
    convoySecond(world, f);
    const d = dumpsOf(world).find((x) => x.owner === 0)!;
    expect(d).toBeDefined();
    expect(d.key).toBe('p77');
    expect(before - t.cargo).toBeGreaterThan(0);
    expect(tallyOf(world, 0).dumped).toBeGreaterThan(0);
    // the squads at the dump take from it
    for (const u of arm) u.pos = { x: d.pos.x + 10, z: d.pos.z + (u.id % 5) * 6 };
    world.spatial.rebuild(world.aliveUnits);
    t.cargo = 0;
    d.stock = 50;
    const had = arm.reduce((a, u) => a + u.ammo, 0);
    convoySecond(world, f);
    expect(arm.reduce((a, u) => a + u.ammo, 0)).toBeGreaterThan(had);
    expect(d.stock).toBeLessThan(50);
    expect(arm[0].supplied).toBe(true);
    // a unit nobody reached for long is not supplied (the one writer), a fixed weapon and a truck always are
    const far = put(world, 0, 'infantry', { x: 400, z: 300 });
    far.lastSuppliedAt = -1e6;
    convoySecond(world, f);
    expect(far.supplied).toBe(false);
    expect(t.supplied).toBe(true);
    // the enemy stands on the dump
    for (const u of arm) u.pos = { x: 400, z: 400 };
    d.stock = 40;
    put(world, 1, 'infantry', { x: d.pos.x + 5, z: d.pos.z });
    world.spatial.rebuild(world.aliveUnits);
    convoySecond(world, f);
    expect(d.stock).toBe(0);
    expect(tallyOf(world, 0).lost).toBe(40);
  });

  it('the hand-over of a truck no longer levels off with the number of takers; what a mission uses is its fall of ammunition plus what it was given', () => {
    const run = (): number => {
      const { world } = field();
      const f = world.factions[0];
      const us = body(world, { x: 2100, z: 800 }, 40);
      for (const u of us) { u.ammo = 0.2; u.pos = { x: 2100 + (u.id % 8) * 8, z: 800 + (Math.floor(u.id / 8) % 5) * 8 }; }
      const t = world.spawnUnit(0, 'supply_truck', { x: 2110, z: 810 }, f.fronts[0].id);
      t.truckState = 'unload';
      t.cargo = 1e3;
      fresh(world);
      missionsOf(world, 0);
      const had = t.cargo;
      convoySecond(world, f);
      const gave = had - t.cargo;
      for (const u of us) u.ammo = Math.max(0, u.ammo - 0.01);
      world.tick += world.tickHz;
      missionsDirty(world);
      const m = missionOfUnit(world, us[0])!;
      // used in that second: 1 % of every squad's load, though their ammunition rose (they were handed more)
      expect(m.useRate * SUPPLY_FEED.useWindowS).toBeGreaterThan(0.2);
      return gave;
    };
    const on = run();
    SUPPLY_AB.handover = false;
    const off = run();
    expect(on).toBeGreaterThan(off * 2);
  });
});

/** 6.0 stage D step 3 (docs/SUPPLY_DESIGN.md 2.5, 5.2): the states drive behaviour. */
describe('supply states, surrender, retreat, culmination (supplyState.ts)', () => {
  /** `n` game seconds of the state machine alone (units stand; the field is rebuilt as it goes stale). */
  const pass = (world: World, n: number, each?: () => void): void => {
    for (let i = 0; i < n; i++) { world.tick += world.tickHz; each?.(); world.spatial.rebuild(world.aliveUnits); missionsDirty(world); supplyStateSecond(world); world.removeDead(); }
  };

  it('cut off: no attrition, slower fire and movement, vehicles stand when their fuel is gone; a broken squad surrenders to the captor', () => {
    const { world } = field();
    const c = { x: 1900, z: 500 };
    const inside = [0, 1, 2, 3, 4, 5].map((i) => put(world, 0, 'infantry', { x: c.x - 20 + (i % 3) * 20, z: c.z - 10 + Math.floor(i / 3) * 20 }));
    const tank = put(world, 0, 'medium_tank', { x: c.x, z: c.z + 30 });
    const out = put(world, 0, 'infantry', { x: 500, z: 500 });
    ring(world, 1, c, 150, 40);
    pass(world, 5);
    expect(supplyLevel(inside[0])).toBe(0); // not yet: a change holds 10 s
    pass(world, 8);
    expect(supplyLevel(inside[0])).toBe(2);
    expect(isCutOff(world, inside[0])).toBe(false); // the grace
    expect(supplyIntervalMul(world, inside[0])).toBe(1);
    pass(world, SUPPLY_STATE.graceS + 1);
    expect(isCutOff(world, inside[0])).toBe(true);
    expect(supplyIntervalMul(world, inside[0])).toBe(1.25);
    expect(supplyMoveMul(world, inside[0])).toBe(0.85);
    expect(supplyMoveMul(world, tank)).toBe(0.7);
    expect(supplyLevel(out)).toBe(0);
    expect(supplyMoveMul(world, out)).toBe(1);
    // nobody died of it
    expect(inside.every((u) => u.hp === u.def.maxHp)).toBe(true);
    // a squad breaks: it does not rally, it surrenders; the steady ones stay
    inside[0].routing = true;
    inside[0].morale = 20;
    pass(world, SUPPLY_STATE.surrenderAfterS + 2);
    expect(inside[0].hp).toBe(0);
    expect(inside[1].hp).toBeGreaterThan(0);
    const rep = world.stats.report;
    expect(rep.f[0].prisonersLost).toBe(1);
    expect(rep.f[1].prisonersTaken).toBe(1);
    expect(rep.f[0].lostByCause.surrendered).toBe(1);
    expect(rep.f[1].killsTotal).toBe(1);
    // the tank runs dry (no stock in the pocket)
    pass(world, SUPPLY_STATE.vehicleFuelS);
    expect(supplyMoveMul(world, tank)).toBe(0);
    // with the rule off a broken squad is not taken
    SUPPLY_AB.surrender = false;
    inside[1].routing = true;
    inside[1].morale = 20;
    pass(world, SUPPLY_STATE.surrenderAfterS + 2);
    expect(inside[1].hp).toBeGreaterThan(0);
    // a routed unit in the pocket goes to its middle; one in open country back along its feed route
    const to = retreatToward(world, inside[2])!;
    expect(dist(to, c)).toBeLessThan(80);
    const far = put(world, 0, 'infantry', { x: 1500, z: 800 });
    pass(world, 1);
    const back = retreatToward(world, far)!;
    expect(back.x).toBeLessThan(1500 - 200);
    expect(Math.abs(back.z - 800)).toBeLessThan(60);
  });

  it('a party that runs down while less comes than it uses is blocked: culminated, halts, and goes on when fed; the operations layer may recall it', () => {
    const { world } = field();
    const f = world.factions[0];
    const t = openTask(f.command.tasks, { kind: 'axis', target: 'axis:test', pos: { x: 2400, z: 800 }, value: 0, need: 0, owner: 'hq' }, world.time);
    t.state = 'active';
    const arm: Unit[] = [];
    for (let i = 0; i < 12; i++) {
      const u = put(world, 0, 'infantry', { x: 2100 + (i % 4) * 12, z: 780 + Math.floor(i / 4) * 12 });
      u.ammo = 0.22;
      transfer(u, { owner: 'axis', missionId: t.id, goal: { ...u.pos }, stance: 'advance' }, 'test');
      arm.push(u);
    }
    const burn = (): void => { for (const u of arm) u.ammo = Math.max(0.05, u.ammo - 0.002); };
    pass(world, 20, burn);
    expect(t.state).toBe('active');
    pass(world, SUPPLY_STATE.culminateS, burn);
    expect(t.state).toBe('blocked');
    expect(t.reason).toBe('culminated');
    expect(supplyVerdict(t)).toBe('culminated');
    expect(t.defensive).toBe(true);
    expect(supplyGivesUp(world, t)).toBe(false);
    pass(world, SUPPLY_STATE.giveUpS + 1, burn);
    expect(supplyGivesUp(world, t)).toBe(true);
    // fed again
    for (const u of arm) u.ammo = 0.8;
    pass(world, 3);
    expect(t.state).toBe('active');
    expect(t.defensive).toBe(false);
    expect(supplyVerdict(t)).toBeNull();
    // off: nothing is judged
    SUPPLY_AB.culmination = false;
    for (const u of arm) u.ammo = 0.1;
    pass(world, SUPPLY_STATE.culminateS + 20, burn);
    expect(t.state).toBe('active');
  });

  it('carriers: a squad 150 m from the truck is fed at half its rate, also while it fights; one held down, or with the rule off, gets nothing', () => {
    const { world } = field();
    const f = world.factions[0];
    const t = world.spawnUnit(0, 'supply_truck', { x: 2000, z: 500 }, f.fronts[0].id);
    t.truckState = 'unload';
    t.cargo = 1e3;
    const near = put(world, 0, 'infantry', { x: 2020, z: 500 });
    const far = put(world, 0, 'infantry', { x: 2150, z: 500 });
    const fighting = put(world, 0, 'infantry', { x: 2150, z: 540 });
    const pinned = put(world, 0, 'infantry', { x: 2150, z: 460 });
    for (const u of [near, far, fighting, pinned]) u.ammo = 0.3;
    fighting.lastFiredAt = world.time;
    fighting.lastDamagedAt = world.time;
    pinned.moraleState = 'pinned';
    world.spatial.rebuild(world.aliveUnits);
    convoySecond(world, f);
    const got = (u: Unit): number => u.ammo - 0.3;
    expect(got(near)).toBeGreaterThan(0);
    expect(got(far)).toBeCloseTo(got(near) * 0.5, 6);
    expect(got(fighting)).toBeCloseTo(got(near) * 0.5, 6);
    expect(got(pinned)).toBe(0);
    SUPPLY_AB.carriers = false;
    for (const u of [near, far, fighting, pinned]) u.ammo = 0.3;
    world.tick += world.tickHz;
    convoySecond(world, f);
    expect(got(near)).toBeGreaterThan(0);
    expect(got(far)).toBe(0);
    expect(got(fighting)).toBe(0);
  });
});

/** 6.0 stage D step 4 (docs/SUPPLY_DESIGN.md 2.2): supply is bought with M as it enters a stock. */
describe('the economy side (settlements.stockSecond, SUPPLY_ECON)', () => {
  it('half the base is free; the rest costs 0.5 M per SP, at most a share of the M income; with no M only the free base comes', () => {
    const run = (m: number, incomeM: number): { got: number; paid: number } => {
      const { world } = field();
      const f = world.factions[0];
      for (const p of world.places) p.stock = 0;
      f.logistics = world.data.rules.economy.logistics_base * 3;
      f.m = m;
      f.incomeM = incomeM;
      const m0 = f.m;
      for (let i = 0; i < 60; i++) stockSecond(world, () => true);
      return { got: world.places.filter((p) => placeOwner(world, p) === 0).reduce((a, p) => a + p.stock, 0), paid: m0 - f.m };
    };
    const base = data.rules.economy.logistics_base;
    const rich = run(1e6, 1e6);
    // a minute: half the base free + two bases bought
    // (a place takes its share of the flow only: a little of it finds no room, as before)
    expect(rich.got).toBeGreaterThan(base * 2);
    expect(rich.got).toBeLessThanOrEqual(base * 2.5 + 1e-6);
    expect(rich.paid).toBeCloseTo((rich.got - base * 0.5) * 0.5, 3);
    const broke = run(0, 1e6);
    expect(broke.got).toBeGreaterThan(base * 0.4);
    expect(broke.got).toBeLessThanOrEqual(base * 0.5 + 1e-6);
    expect(broke.paid).toBe(0);
    // an income of 10 M a minute buys at most its share (paidShareOfIncome) of supply
    const poor = run(1e6, 10);
    const most = 10 * SUPPLY_ECON.paidShareOfIncome;
    expect(poor.paid).toBeLessThanOrEqual(most + 1e-6);
    expect(poor.paid).toBeGreaterThan(most * 0.8);
    expect(poor.got).toBeLessThanOrEqual(base * 0.5 + most / SUPPLY_ECON.mPerSp + 1e-6);
    SUPPLY_AB.economy = false;
    const old = run(0, 0);
    expect(old.got).toBeGreaterThan(rich.got);
    expect(old.paid).toBe(0);
  });
});

describe('the stewards know what supply costs (supplyBudget.ts)', () => {
  it('the reserve follows the smoothed spend; supply binds when ammunition AND stocks are low for bindHoldS, and then heavy consumers are deferred', () => {
    const { world } = field();
    const f = world.factions[0];
    f.supplyPaid = 0;
    supplyBudgetSecond(world);
    expect(supplyReserveM(f)).toBe(0);
    for (let i = 0; i < 200; i++) { f.supplyPaid = (f.supplyPaid ?? 0) + 2; supplyBudgetSecond(world); }
    expect(supplyReserveM(f)).toBeGreaterThan(2 * SUPPLY_BUDGET.reserveS * 0.95);
    expect(supplyReserveM(f)).toBeLessThanOrEqual(2 * SUPPLY_BUDGET.reserveS + 1e-6);
    const us = line(world, 0, 1700, 700, 900);
    for (const u of us) u.ammo = 0.2;
    for (const p of world.places) p.stock = 0;
    supplyBudgetSecond(world);
    expect(supplyBinds(f)).toBe(false);
    world.tick += (SUPPLY_BUDGET.bindHoldS + 1) * world.tickHz;
    supplyBudgetSecond(world);
    expect(supplyBinds(f)).toBe(true);
    expect(supplyDefers(f, 'howitzer')).toBe(true);
    expect(supplyDefers(f, 'infantry')).toBe(false);
    for (const u of us) u.ammo = 0.9;
    supplyBudgetSecond(world);
    expect(supplyBinds(f)).toBe(false);
    SUPPLY_AB.budget = false;
    expect(supplyReserveM(f)).toBe(0);
    SUPPLY_AB.budget = true;
  });
});

describe('posture, works and the eye (stage D remainder)', () => {
  it('an army in full supply keeps its aggression and its refill rate', () => {
    const { world } = field();
    const us = line(world, 0, 1700, 700, 900);
    updateSupplyField(world, 0);
    supplyStateSecond(world);
    expect(supplyAggression(world, world.factions[0])).toBe(1);
    expect(supplyRefillMul(us[0])).toBe(1);
  });
  it('a work regains ammunition from a stock on linked ground and pays for it in SP', () => {
    const { world } = field();
    const u = put(world, 0, 'mg', { x: 1000, z: 800 });
    (u as { fixed: boolean }).fixed = true;
    u.ammo = 0.5;
    updateSupplyField(world, 0);
    const west = placeById(world, 'west')!;
    west.stock = 100;
    expect(worksRefill(world, u, 1)).toBe(true);
    expect(u.ammo).toBeCloseTo(0.5 + SUPPLY_STATE.worksRefill[0], 6);
    expect(west.stock).toBeCloseTo(100 - SUPPLY_STATE.worksRefill[0] * u.def.supplyDemand, 6);
    SUPPLY_AB.works = false;
    expect(worksRefill(world, u, 1)).toBe(false);
    SUPPLY_AB.works = true;
  });
  it('a hand-over leaves a flow for the eye: from the truck, to the unit, with the amount', () => {
    const { world } = field();
    const u = put(world, 0, 'infantry', { x: 1700, z: 800 });
    u.ammo = 0.3;
    const t = put(world, 0, 'supply_truck', { x: 1690, z: 800 });
    t.truckState = 'unload';
    t.cargo = 10;
    updateSupplyField(world, 0);
    world.spatial.rebuild(world.aliveUnits);
    convoySecond(world, world.factions[0]);
    const fl = supplyFlowsOf(world);
    expect(u.ammo).toBeGreaterThan(0.3);
    expect(fl.length % 5).toBe(0);
    const i = fl.findIndex((v, k) => k % 5 === 2 && v === u.id);
    expect(i).toBeGreaterThan(0);
    expect(fl[i + 1]).toBeGreaterThan(0);
    expect(fl[i + 2]).toBe(0);
  });
});
