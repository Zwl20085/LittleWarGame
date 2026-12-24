import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from '../src/sim/groups/contracts';
import { contractLine, insideLine, layOnLine } from '../src/sim/groups/contractLine';
import { forcePlanOf, thinkForce } from '../src/sim/groups/forcePlanInput';
import { FORCE, type Stretch } from '../src/sim/groups/forcePlan';
import { RAID, newRaidMemory, raidInput, raidUnfinished, stepRaids } from '../src/sim/groups/raidInput';
import { FOCUS, duelTrailer } from '../src/sim/warFocus';
import { step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 raids and escorts as inputs of the force plan (groups/raidInput.ts), and the line of a side that contracts (groups/contractLine.ts). */
const data = loadGameData();
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'nw', pos: { x: 1900, z: 500 }, kind: 'town', owner: 0 }, { id: 'sw', pos: { x: 1900, z: 2500 }, kind: 'town', owner: 0 },
  { id: 'ne', pos: { x: 2600, z: 500 }, kind: 'town', owner: 1 }, { id: 'se', pos: { x: 2600, z: 2500 }, kind: 'town', owner: 1 },
];
const map = labMap({ id: 'lab_raid60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [[{ x: 60, z: 1500 }, { x: 5940, z: 1500 }]], rivers: [] });
let match: Match;
let world: World;
const body = (owner: number, id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = world.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, world.factions[owner].fronts[0].id, {}); u.ammo = 1; return u; });
const second = (): void => { world.tick += world.tickHz; world.spatial.rebuild(world.aliveUnits); };
const line: Stretch[] = [0, 1, 2].map((i) => ({ id: i + 1, area: { a: { x: 2250, z: i * 1000 }, b: { x: 2250, z: i * 1000 + 1000 }, depthM: 200 }, facing: 0, enemy: 0, floor: 100, hold: 100, threat: 0 }));
const worth = (g: BattleGroup): number => g.members.length * 80;
const see = (p: V2): void => { world.visibleTo[0].add(world.aliveUnits.find((u) => dist(u.pos, p) < 1)!.id); };

beforeEach(() => {
  COMMAND6_AB.on = true;
  match = emptyMatch(data, map, places, 1, 900, 1);
  world = match.world;
  (world.factions[0] as { isPlayer: boolean }).isPlayer = false;
});
afterEach(() => { COMMAND6_AB.on = false; });

const troops = (n: number): readonly BattleGroup[] => {
  for (let i = 0; i < n; i++) body(0, 'infantry', { x: 1900, z: 60 + (i * 2800) / n }, 10);
  body(0, 'light_tank', { x: 1700, z: 1500 }, 6);
  world.spatial.rebuild(world.aliveUnits);
  thinkGroups(world, world.factions[0]);
  return groupsOf(world, 0);
};

describe('raids', () => {
  it('a truck seen on the road behind his line is offered to light armour and to quiet infantry; the offer stands, one at a time, and follows it', () => {
    const groups = troops(9);
    const f = world.factions[0];
    const m = newRaidMemory();
    const [truck] = body(1, 'supply_truck', { x: 3100, z: 1500 }, 1);
    second();
    (world.config as { infoMode: string }).infoMode = 'fog';
    expect(raidInput(world, f, m, groups, line, worth).raids).toEqual([]); // (not seen)
    see(truck.pos);
    const [r] = raidInput(world, f, m, groups, line, worth).raids;
    expect([r.what, r.target, r.area.a]).toEqual(['truck', truck.id, { x: 3100, z: 1500 }]);
    const tanks = groups.find((g) => g.kind === 'armour')!;
    expect(r.by).toContain(tanks.id);
    // a group sets out: it is the raid's; the target moves, the raid goes after it
    tanks.task = { id: 900, revision: 0, kind: 'raid', area: r.area, facing: r.facing, level: 1, byPlayer: false };
    truck.pos.x = 3250;
    second();
    const [r2] = raidInput(world, f, m, groups, line, worth).raids;
    expect([r2.id, r2.area.a.x, r2.by]).toEqual([r.id, 3250, [tanks.id]]);
    // done: gone, and the next of its kind only after the interval
    tanks.state = 'done';
    expect(raidInput(world, f, m, groups, line, worth).raids).toEqual([]);
    tanks.task = null;
    tanks.state = 'ready';
    expect(raidInput(world, f, m, groups, line, worth).raids).toEqual([]);
    world.tick = Math.ceil(m.next.convoy! * world.tickHz);
    expect(raidInput(world, f, m, groups, line, worth).raids.length).toBe(1);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });

  it('none against a strong guard, close to the line, by a side with too few groups, or while it contracts', () => {
    const groups = troops(9);
    const f = world.factions[0];
    const [truck] = body(1, 'supply_truck', { x: 3100, z: 1500 }, 1);
    see(truck.pos);
    second();
    const offers = (g: readonly BattleGroup[] = groups): number => raidInput(world, f, newRaidMemory(), g, line, worth).raids.length;
    expect(offers()).toBe(1);
    expect(offers(groups.slice(0, 5))).toBe(0);
    const d = f.directive;
    f.directive = { ...d, kind: 'contract' };
    expect(offers()).toBe(0);
    f.directive = d;
    truck.pos.x = 2500;
    second();
    expect(offers()).toBe(0);
    truck.pos.x = 3100;
    for (const u of body(1, 'infantry', { x: 3110, z: 1520 }, 20)) world.visibleTo[0].add(u.id);
    second();
    expect(offers()).toBe(0);
  });

  it('the raiders on the spot destroy a depot second by second; until then there is something left to do', () => {
    const groups = troops(9);
    const f = world.factions[0];
    const tanks = groups.find((g) => g.kind === 'armour')!;
    const zone = { id: 77, owner: 1, pos: { x: 3100, z: 1500 }, hp: 1000, maxHp: 1000, ruined: false, progress: 1, level: 1, target: 1, kind: 'ezone1', linked: true };
    world.econZones.push(zone as unknown as World['econZones'][number]);
    f.forcePlan = undefined;
    thinkForce(world, f);
    const area = { a: { x: 3100, z: 1500 }, b: { x: 3100, z: 1500 }, depthM: RAID.areaM };
    f.forcePlan!.raids!.out = [{ id: 1, what: 'zone', kind: 'zone', target: 77, area, facing: 0, enemy: 0, by: [tanks.id], group: tanks.id }];
    tanks.task = { id: 901, revision: 0, kind: 'raid', area, facing: 0, level: 1, byPlayer: false };
    stepRaids(world, f, groups);
    expect(zone.hp).toBe(1000); // (nobody there yet)
    expect(raidUnfinished(world, 0, area)).toBe(true);
    for (const id of tanks.members) Object.assign(world.units.get(id)!.pos, { x: 3105, z: 1500 });
    let s = 0;
    while (!zone.ruined && s < 60) { stepRaids(world, f, groups); s++; }
    expect(s).toBe(Math.ceil(1000 / (RAID.hands * 40)));
    expect(raidUnfinished(world, 0, area)).toBe(false);
  });

  it('in the plan: the raid gets the light armour from what is left over, and keeps it', () => {
    const groups = troops(14);
    const f = world.factions[0];
    const [truck] = body(1, 'supply_truck', { x: 3200, z: 1500 }, 1);
    see(truck.pos);
    second();
    thinkForce(world, f);
    const raiders = groups.filter((g) => g.task?.kind === 'raid');
    expect(raiders.length).toBe(1);
    expect(raiders[0].kind).toBe('armour');
    // (the reserve keeps its share beside it)
    const a = forcePlanOf(f)!.account;
    expect(a.reserve).toBeGreaterThanOrEqual(a.total * FORCE.reserveShare);
    expect(world.log.some((l) => l.key === 'log.raidLaunched')).toBe(false);
    second();
    thinkForce(world, f);
    expect(world.log.some((l) => l.key === 'log.raidLaunched')).toBe(true);
    expect(groups.filter((g) => g.task?.kind === 'raid').map((g) => g.id)).toEqual(raiders.map((g) => g.id));
  });

  it('in the game: the raiders go through to a zone behind his line, he loses it, and they come home', () => {
    const groups = troops(14);
    for (const u of body(1, 'infantry', { x: 2650, z: 520 }, 10)) u.ammo = 1;
    const zone = { id: 77, owner: 1, pos: { x: 3300, z: 1500 }, hp: 1500, maxHp: 1500, ruined: false, progress: 1, level: 1, target: 1, kind: 'ezone1', linked: true };
    world.econZones.push(zone as unknown as World['econZones'][number]);
    world.tick = RAID.firstS.zone * world.tickHz;
    let raider = 0;
    let takenAt = -1;
    let home = -1;
    for (let s = 0; s < 420 && home < 0; s++) {
      for (let k = 0; k < world.tickHz; k++) step(match);
      const g = groups.find((x) => x.task?.kind === 'raid');
      if (g && raider === 0) raider = g.id;
      if ((zone.ruined || zone.owner === 0) && takenAt < 0) takenAt = s;
      if (takenAt >= 0 && !groups.some((x) => x.id === raider && x.task?.kind === 'raid')) home = s;
    }
    expect(raider).toBeGreaterThan(0);
    expect(takenAt).toBeGreaterThan(0);
    expect(home).toBeGreaterThan(takenAt);
  }, 90_000);
});

describe('escorts', () => {
  it('a road on which a truck was hit is held across for as long as it is known; the front is not a road', () => {
    const groups = troops(9);
    const f = world.factions[0];
    const m = newRaidMemory();
    const [t] = body(0, 'supply_truck', { x: 1000, z: 1500 }, 1);
    t.path = [{ x: 1800, z: 1500 }];
    t.pathIdx = 0;
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    const [e] = raidInput(world, f, m, groups, line, worth).escorts;
    expect(dist(e.area.a, e.area.b)).toBeCloseTo(RAID.roadM, 3);
    expect(Math.abs(e.area.a.z - 1500)).toBeLessThan(1);
    second();
    expect(raidInput(world, f, m, groups, line, worth).escorts.map((x) => x.id)).toEqual([e.id]);
    world.tick += (RAID.hitS + 1) * world.tickHz;
    expect(raidInput(world, f, m, groups, line, worth).escorts).toEqual([]);
    t.pos.x = 2100;
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    expect(raidInput(world, f, m, groups, line, worth).escorts).toEqual([]);
  });
});

describe('the weaker side of a duel', () => {
  it('is the one a third of the strength, no longer when the odds are better; the stronger side never', () => {
    const [a, b] = world.factions;
    a.popPresent = 100;
    b.popPresent = 190;
    expect([duelTrailer(world, a), duelTrailer(world, b)]).toEqual([false, false]);
    b.popPresent = 200;
    expect([duelTrailer(world, a), duelTrailer(world, b)]).toEqual([true, false]);
    a.directive = { ...a.directive, kind: 'contract', manual: false };
    b.popPresent = 165;
    expect(duelTrailer(world, a)).toBe(true);
    b.popPresent = 155;
    expect(duelTrailer(world, a)).toBe(false);
  });

  const hq = { x: 60, z: 1500 };
  it('draws its line in to what its groups can fill, once; what lies beyond comes back to it, what lies inside stays', () => {
    const l = contractLine(line, hq, 2000, 0.2);
    const len = l.reduce((n, s) => n + dist(s.a, s.b), 0);
    expect(len).toBeLessThanOrEqual(1600);
    expect(len).toBeGreaterThan(1590);
    const laid = layOnLine(line, l, hq);
    for (const s of laid) { expect(insideLine(l, hq, s.area.a)).toBe(true); expect(s.floor).toBeLessThan(100); }
    // the new cut of the line, after the withdrawal: nothing moves, and the line is the same object of ground
    expect(contractLine(laid, hq, 2000, 0.2, l)).toBe(l);
    expect(layOnLine(laid, l, hq).map((s) => s.area)).toEqual(laid.map((s) => s.area));
    // a few losses do not move it, a loss that no reserve makes good does; never nearer than the homes' ground
    expect(contractLine(laid, hq, 1650, 0.2, l)).toBe(l);
    expect(contractLine(laid, hq, 1200, 0.2, l)).not.toBe(l);
    for (const s of contractLine(line, hq, 10, 0.2)) expect(dist(s.a, hq)).toBeGreaterThanOrEqual(FOCUS.homeHoldM - 1);
    // wide enough already: it stays where it is
    expect(layOnLine(line, contractLine(line, hq, 9000, 0.2), hq)).toEqual(line);
  });

  it('in the game: a third of the enemy\'s strength holds a shorter line nearer home, and begins no attack', () => {
    for (const z of [500, 1500, 2500]) body(0, 'infantry', { x: 1900, z }, 12);
    for (const z of [300, 900, 1500, 2100, 2700]) body(1, 'infantry', { x: 3000, z }, 30);
    for (let k = 0; k < 40 * world.tickHz; k++) step(match);
    const f = world.factions[0];
    expect(f.directive.kind).toBe('contract');
    const l = f.forcePlan!.line!;
    expect(l.length).toBeGreaterThan(0);
    for (const g of groupsOf(world, 0)) {
      if (!g.task) continue;
      expect(['hold', 'screen', 'reserve', 'garrison', 'block', 'withdraw', 'support', 'take']).toContain(g.task.kind);
      if (g.task.kind === 'hold') expect(insideLine(l, world.hqPos(0), g.task.area.a)).toBe(true);
    }
  }, 60_000);
});
