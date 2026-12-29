import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { auditGroups, groupsOf, regroup, thinkGroups } from '../src/sim/groups/battleGroups';
import { CommandBus } from '../src/sim/commands';
import { PLAYER_GROUP_TASKS, playerTasksOf } from '../src/sim/commands/groups';
import { type BattleGroup } from '../src/sim/groups/contracts';
import { contractLine, insideLine, layOnLine } from '../src/sim/groups/contractLine';
import { forcePlanOf } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import { FORCE, newPlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { targetArmy } from '../src/sim/groups/groupProduction';
import { canRaid, fittest, RAID, escortLooks, newRaidMemory, raidersDo, raidInput, raidUnfinished, stepRaids, type Raid, type RaidOrder } from '../src/sim/groups/raidInput';
import { manRaiders, raidersOf } from '../src/sim/groups/raiders';
import { armies } from '../src/sim/armyWorth';
import { createDefenceBoard } from '../src/sim/defenceTable';
import { FOCUS, duelTrailer } from '../src/sim/warFocus';
import { initTransport } from '../src/sim/rail';
import { dumpAt } from '../src/sim/supplyDumps';
import { step, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import { Ground } from '../src/sim/terrain';
import type { EconBuilding, Unit } from '../src/sim/types';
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
const midX = (o: Raid): number => (o.area.a.x + o.area.b.x) / 2;
const body = (owner: number, id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = world.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, {}); u.ammo = 1; return u; });
const second = (): void => { world.tick += world.tickHz; world.spatial.rebuild(world.aliveUnits); };
const line: Stretch[] = [0, 1, 2].map((i) => ({ id: i + 1, area: { a: { x: 2250, z: i * 1000 }, b: { x: 2250, z: i * 1000 + 1000 }, depthM: 200 }, facing: 0, enemy: 0, floor: 100, hold: 100, threat: 0 }));
const worth = (g: BattleGroup): number => g.members.length * 80;
const see = (p: V2): void => { world.visibleTo[0].add(world.aliveUnits.find((u) => dist(u.pos, p) < 1)!.id); };

/** A wood round `c`: who stands in it is seen only from close by. */
const wood = (c: V2): void => {
  const t = world.terrain;
  const ground = t.groundAt.bind(t);
  (t as { groundAt: (x: number, z: number) => number }).groundAt = (x, z) => (Math.hypot(x - c.x, z - c.z) < 30 ? Ground.Forest : ground(x, z));
};

beforeEach(() => {
  match = emptyMatch(data, map, places, 1, 900, 1);
  world = match.world;
  (world.factions[0] as { isPlayer: boolean }).isPlayer = false;
});

const troops = (n: number): readonly BattleGroup[] => {
  for (let i = 0; i < n; i++) body(0, 'infantry', { x: 1900, z: 60 + (i * 2800) / n }, 10);
  body(0, 'light_tank', { x: 1700, z: 1500 }, 6);
  world.spatial.rebuild(world.aliveUnits);
  thinkGroups(world, world.factions[0]);
  return groupsOf(world, 0);
};

/** Side 0 commands by configuration `n` of the template. */
const lead = (n: number): void => { const t = data.rules.templates; Object.assign(world.factions[0], { template: { ...t.base, ...t.sets[n - 1], set: n } }); };

/** A railway of side 1, from its town in the south-east to its capital. */
const railway = (): void => {
  lead(3); // (the one that raids railways)
  Object.assign(world.map, { stations: [{ pos: { x: 2600, z: 2500 }, placeIdx: 4 }, { pos: { x: 5900, z: 1500 }, placeIdx: -2 }], rails: [{ a: 0, b: 1, pts: [{ x: 2600, z: 2500 }, { x: 3300, z: 1500 }, { x: 5900, z: 1500 }] }] });
  initTransport(world);
  expect(world.transport!.lines[0].heldBy).toBe(1);
};

describe('the raiders', () => {
  const fog = (): void => { (world.config as { infoMode: string }).infoMode = 'fog'; };
  const noRoads = (): void => { for (const o of world.objectives) if (o.owner === 1) o.owner = -1; };
  const f0 = (): World['factions'][number] => world.factions[0];
  /** An army with its raiding group already made, at home behind the middle of the line. */
  const withRaiders = (n = 6): { groups: readonly BattleGroup[]; r: BattleGroup } => {
    troops(9);
    const us = body(0, 'light_tank', { x: 1700, z: 1450 }, n);
    second();
    thinkGroups(world, f0());
    const r = regroup(world, f0(), us, 'raiders');
    return { groups: groupsOf(world, 0), r };
  };
  const post = { x: 1700, z: 1480 };
  const ask = (m = newRaidMemory()): RaidOrder | null => raidInput(world, f0(), m, groupsOf(world, 0), line, worth, post).raiders[0] ?? null;
  const c = (a: { a: V2; b: V2 }): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
  /** The group is on the raid it was told (as the plan and the executor have it). */
  const onIt = (r: BattleGroup, raid: Raid): void => { r.task = { id: 900 + raid.id, revision: 0, kind: 'raid', area: raid.area, facing: raid.facing, level: 1, byPlayer: false }; r.state = 'moving'; delete r.exec; };

  it('in fog, with nothing of his in sight: the stretch of his road that feeds most, behind his line and not at a place of his, past his known men', () => {
    withRaiders();
    second();
    fog();
    const m = newRaidMemory();
    const raid = ask(m)!.raid!;
    expect([raid.what, raid.target, raid.fed!.map((k) => world.objectives[k].id).sort()]).toEqual(['road', 1, ['ne', 'se']]);
    const at = c(raid.area);
    expect(at.x - 2250).toBeGreaterThanOrEqual(RAID.rearM);
    expect(at.x - 2250).toBeLessThanOrEqual(RAID.rangeM);
    for (const o of world.objectives) if (o.owner === 1) expect(dist(o.pos, at)).toBeGreaterThanOrEqual(RAID.placeM);
    expect(dist(raid.way[raid.way.length - 1], at)).toBeLessThan(80);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
    expect(world.log.filter((l) => l.key === 'log.raidLaunched').length).toBe(1);
    second();
    expect(ask(m)!.raid!.id).toBe(raid.id);
  });

  it('never the road of an ally, nor of a side outside the pact that the pact is not made against', () => {
    withRaiders();
    second();
    expect(ask()!.raid?.what).toBe('road');
    const pact = { members: [0, 1], against: 2 } as unknown as NonNullable<NonNullable<World['pacts']>['pact']>;
    (world as { pacts: unknown }).pacts = { ...(world.pacts ?? {}), pact };
    const row = world.hostile[0];
    row[1] = false; // (as a pact writes it)
    expect(ask()!.raid).toBeUndefined();
    row[1] = true;
    pact.members = [0, 2];
    pact.against = 3;
    expect(ask()!.raid).toBeUndefined();
    pact.against = 1;
    expect(ask()!.raid?.what).toBe('road');
  });

  it('no way past his known bodies: it stays at home; and no raid by a group the player leads', () => {
    const { r } = withRaiders();
    second();
    r.task = { id: 800, revision: 0, kind: 'hold', area: line[0].area, facing: 0, level: 1, byPlayer: true };
    expect(ask()).toBeNull();
    r.task = null;
    expect(ask()!.raid).toBeDefined();
    const posts: Unit[] = [];
    const row = (id: string, every: number): void => { for (const u of posts) u.hp = 0; for (let z = 20; z < 3000; z += every) posts.push(world.spawnUnit(1, id, { x: 2550, z }, {})); for (const u of posts) u.ammo = 1; world.tick += 600 * world.tickHz; second(); };
    row('mg', 150);
    expect(ask()!.raid).toBeDefined(); // (a thin line that is no match for the group and has nothing against tanks: it drives through)
    row('infantry', 110);
    expect(ask()!.raid).toBeDefined(); // (through the reach of two)
    row('infantry', 20);
    expect(ask()!.raid).toBeUndefined(); // (of more: some have a launcher)
    row('at_gun', 260);
    expect(ask()!.raid).toBeUndefined(); // (an anti-tank gun reaches farther)
    for (const u of posts) u.hp = 0;
    for (let k = 0; k < 4; k++) for (let z = 20; z < 3000; z += 60) world.spawnUnit(1, 'infantry', { x: 2565 + k * 15, z }, {}).ammo = 1;
    world.tick += 60 * world.tickHz; // (the picture of the ground is drawn anew every few seconds)
    second();
    const o = ask()!;
    expect(o.raid).toBeUndefined();
    expect(o.home!.at).toEqual(post);
  });

  it('a truck hit on the road and no other in sight: on to his guns, from there to the next road, not the same stretch at once', () => {
    const { r } = withRaiders();
    fog();
    const [gun] = body(1, 'howitzer', { x: 3100, z: 700 }, 1);
    see(gun.pos);
    second();
    const m = newRaidMemory();
    const road = ask(m)!.raid!;
    expect(road.what).toBe('road');
    onIt(r, road);
    Object.assign(r.centre, c(road.area));
    second();
    expect(ask(m)!.raid!.id).toBe(road.id); // (nobody has come yet)
    world.factions[1].trucksUnderFire.push({ id: 4711, at: world.time, pos: c(road.area) });
    see(gun.pos);
    const next = ask(m)!.raid!;
    expect([next.what, next.target]).toEqual(['gun', gun.id]);
    onIt(r, next);
    Object.assign(r.centre, gun.pos);
    body(0, 'infantry', { x: gun.pos.x + 30, z: gun.pos.z }, 1); // (somebody of ours sees it fall)
    gun.hp = 0;
    second();
    const third = ask(m)!.raid!;
    expect(third.what).toBe('road');
    expect(world.log.filter((l) => l.key === 'log.raidLaunched').length).toBe(1); // (it has not been home between)
    // (the road again and nothing else: not where it has just been)
    onIt(r, third);
    world.factions[1].trucksUnderFire.push({ id: 4712, at: world.time, pos: c(third.area) });
    const fourth = ask(m)!;
    if (fourth.raid) expect(dist(c(fourth.raid.area), c(third.area))).toBeGreaterThan(RAID.apartM);
  });

  it('broken off by the group itself, or too strong a guard known there: it does not go on with that one', () => {
    const { r } = withRaiders();
    second();
    const m = newRaidMemory();
    const road = ask(m)!.raid!;
    onIt(r, road);
    r.exec = { taskId: r.task!.id, phase: 'return' } as unknown as BattleGroup['exec'];
    const o = ask(m)!;
    expect(o.raid?.id).not.toBe(road.id);
    if (o.raid) expect(dist(c(o.raid.area), c(road.area))).toBeGreaterThan(RAID.apartM);
    const m2 = newRaidMemory();
    delete r.exec;
    const again = ask(m2)!.raid!;
    onIt(r, again);
    body(1, 'infantry', c(again.area), 20);
    second();
    expect(ask(m2)!.raid?.id).not.toBe(again.id);
  });

  it('his men become known on its way: it goes round them, by a new way', () => {
    const { r } = withRaiders();
    second();
    const m = newRaidMemory();
    const road = ask(m)!.raid!;
    onIt(r, road);
    const way = road.way.map((p) => ({ ...p }));
    const p = way[Math.floor(way.length / 2)];
    for (const u of body(1, 'infantry', { x: p.x - 28, z: p.z }, 15)) u.ammo = 1;
    world.tick += 60 * world.tickHz;
    second();
    expect(ask(m)!.raid!.turn).toBe(0); // (they are far ahead: it is another picture by the time it is there)
    Object.assign(r.centre, way[Math.max(0, Math.floor(way.length / 2) - 2)]);
    const o = ask(m)!.raid!;
    expect([o.id, o.turn]).toEqual([road.id, 1]);
    expect(Math.min(...o.way.map((q) => dist(q, p)))).toBeGreaterThan(40);
  });

  it('worn or dry it goes home and stays until it is refitted, then out again', () => {
    const { r } = withRaiders();
    second();
    const m = newRaidMemory();
    const road = ask(m)!.raid!;
    onIt(r, road);
    const men = r.members.map((id) => world.units.get(id)!);
    for (const u of men) u.ammo = 0.1;
    expect([ask(m)!.raid, m.by[r.id].refit]).toEqual([undefined, true]);
    r.task = null;
    for (const u of men) u.ammo = 0.5; // (enough to fight with, not to set out with)
    expect(ask(m)!.raid).toBeUndefined();
    for (const u of men) u.ammo = 1;
    expect(ask(m)!.raid).toBeDefined();
    onIt(r, m.by[r.id].now!);
    r.strength = 0.4;
    expect(ask(m)!.raid).toBeUndefined();
    r.strength = 0.6;
    expect(ask(m)!.raid).toBeUndefined();
    r.strength = FORCE.refitTo;
    expect(ask(m)!.raid).toBeDefined();
  });

  it('ONE recall: the capital is besieged. Entered ground, an alarm at home, a contraction do not call it back', () => {
    const { r } = withRaiders();
    second();
    const f = f0();
    const m = newRaidMemory();
    const road = ask(m)!.raid!;
    onIt(r, road);
    f.command.homeThreat.alert = true;
    f.directive = { ...f.directive, kind: 'contract' };
    f.forcePlan = { ...newPlanMemory(), entered: { 1: { at: 0 } } as never };
    second();
    expect(ask(m)!.raid!.id).toBe(road.id);
    f.besieged = true;
    const o = ask(m)!;
    expect([o.raid, o.home!.at]).toEqual([undefined, world.hqPos(0)]);
    f.besieged = false;
    expect(ask(m)!.raid).toBeDefined();
  });

  it('a gun on the move is no target, a railway only when a piece of it has been in sight, at the point easiest to reach', () => {
    const { r } = withRaiders();
    railway();
    noRoads();
    second();
    fog();
    expect(ask()!.raid).toBeUndefined();
    const m = newRaidMemory();
    const [scout] = body(0, 'infantry', { x: 2650, z: 2450 }, 1);
    second();
    ask(m);
    scout.hp = 0; // (seen once is known)
    delete m.by[r.id].now;
    second();
    const rail = ask(m)!.raid!;
    expect([rail.what, rail.target]).toEqual(['rail', 0]);
    expect(rail.area.a.x).toBeGreaterThanOrEqual(2250 + RAID.rearM);
    onIt(r, rail);
    world.transport!.lines[0].cut = true;
    expect(ask(m)!.raid).toBeUndefined();
    const [gun] = body(1, 'howitzer', { x: 3200, z: 1500 }, 1);
    see(gun.pos);
    second();
    gun.moving = true;
    expect(ask()!.raid).toBeUndefined();
    gun.moving = false;
    expect(ask()!.raid?.target).toBe(gun.id);
  });

  it('a supply dump behind his men is a target while its place is in sight, until it is gone; an ally\'s is none', () => {
    withRaiders();
    noRoads();
    second();
    fog();
    const d = dumpAt(world, 1, 'p', { x: 2700, z: 1500 }, 30);
    d.stock = 60;
    expect(ask()!.raid).toBeUndefined(); // (nobody sees it)
    (world.config as { infoMode: string }).infoMode = 'open';
    const m = newRaidMemory();
    const raid = ask(m)!.raid!;
    expect([raid.what, raid.target]).toEqual(['dump', d.id]);
    expect(raidUnfinished(world, 0, raid.area)).toBe(false); // (the plan has not taken the memory up)
    f0().forcePlan = { ...newPlanMemory(), raids: m };
    expect(raidUnfinished(world, 0, raid.area)).toBe(true);
    d.stock = 0;
    expect(raidUnfinished(world, 0, raid.area)).toBe(false);
    second();
    expect(ask(m)!.raid).toBeUndefined();
  });

  it('the raiders on the spot destroy a depot second by second; until then there is something left to do', () => {
    const { groups, r } = withRaiders();
    const f = f0();
    const depot: EconBuilding = { id: 77, kind: 'depot', placeId: 'x', slot: 0, pos: { x: 3100, z: 1500 }, facing: 0, owner: 1, hp: 1000, maxHp: 1000, progress: 1, ruined: false };
    world.econ.push(depot);
    const area = { a: { x: 3100, z: 1500 }, b: { x: 3100, z: 1500 }, depthM: RAID.areaM };
    const now: Raid = { id: 1, what: 'building', target: 77, area, facing: 0, way: [], turn: 0 };
    f.forcePlan = { ...newPlanMemory(), raids: { ...newRaidMemory(), by: { [r.id]: { now } } } };
    onIt(r, now);
    stepRaids(world, f, groups);
    expect(depot.hp).toBe(1000); // (nobody there yet)
    expect(raidUnfinished(world, 0, area)).toBe(true);
    for (const id of r.members) Object.assign(world.units.get(id)!.pos, { x: 3105, z: 1500 });
    let s = 0;
    while (!depot.ruined && s < 60) { stepRaids(world, f, groups); s++; }
    expect(s).toBe(Math.ceil(1000 / (RAID.hands * 40)));
    expect(raidUnfinished(world, 0, area)).toBe(false);
  });

  it('one home until it goes out again, though the reserve moves; a road whose way has closed is open to it when there is a way again', () => {
    const { r } = withRaiders();
    second();
    const m = newRaidMemory();
    const first = ask(m)!.raid!;
    onIt(r, first);
    for (let k = 0; k < 5; k++) for (let z = 20; z < 3000; z += 60) world.spawnUnit(1, 'infantry', { x: midX(first) - 420 + k * 15, z }, {}).ammo = 1; // (on the way, and no guard of the road itself: that one would bar it until the group was home)
    Object.assign(r.centre, { x: midX(first) - 800, z: 1500 }); // (before them)
    world.tick += 60 * world.tickHz;
    second();
    const h = ask(m)!.home!;
    expect(h).toBeDefined();
    expect(h.at).toEqual(post);
    expect(m.by[r.id].last).toBeUndefined();
    const other = raidInput(world, f0(), m, groupsOf(world, 0), line, worth, { x: 1200, z: 400 }).raiders[0];
    expect(other.home).toEqual(h);
    for (const u of world.aliveUnits) if (u.owner === 1) u.hp = 0;
    world.tick += 600 * world.tickHz;
    second();
    expect(ask(m)!.raid?.what).toBe('road');
  });

  it('a road that turns out to be guarded too strongly is not the next target', () => {
    const { r } = withRaiders();
    second();
    const m = newRaidMemory();
    const first = ask(m)!.raid!;
    onIt(r, first);
    const at = { x: midX(first), z: (first.area.a.z + first.area.b.z) / 2 };
    Object.assign(r.centre, { x: at.x - 350, z: at.z });
    body(1, 'infantry', { x: at.x - 28, z: at.z }, 25);
    world.tick += 60 * world.tickHz;
    second();
    const next = ask(m)!;
    expect(m.by[r.id].last?.at).toEqual(at);
    if (next.raid) expect(Math.hypot(midX(next.raid) - at.x, (next.raid.area.a.z + next.raid.area.b.z) / 2 - at.z)).toBeGreaterThan(RAID.apartM);
  });

  it('founded when the side has its first line and a second fast group; the first stays with the army', () => {
    const f = f0();
    troops(3); // (three of foot, one of light tanks)
    thinkForce(world, f);
    manRaiders(world, f);
    expect(raidersOf(world, 0)).toEqual([]);
    for (let i = 0; i < 3; i++) body(0, 'infantry', { x: 1950, z: 400 + i * 900 }, 10);
    second();
    thinkGroups(world, f);
    thinkForce(world, f);
    manRaiders(world, f);
    expect(raidersOf(world, 0)).toEqual([]); // (its only fast group is the army's)
    const medium = body(0, 'medium_tank', { x: 1500, z: 1600 }, 6);
    second();
    thinkGroups(world, f);
    f.besieged = true;
    manRaiders(world, f);
    expect(raidersOf(world, 0)).toEqual([]);
    f.besieged = false;
    manRaiders(world, f);
    const r = raidersOf(world, 0)[0];
    expect(r.members.map((id) => world.units.get(id)!.def.id)).toEqual(Array(6).fill('light_tank'));
    expect(groupsOf(world, 0).filter((g) => g.kind === 'armour').flatMap((g) => g.members).sort()).toEqual(medium.map((u) => u.id).sort());
    expect(auditGroups(world)).toEqual([]);
    thinkGroups(world, f);
    manRaiders(world, f);
    expect(groupsOf(world, 0).filter((g) => g.kind === 'raiders').length).toBe(1);
  });

  describe('how many', () => {
    /** Two raiding groups' worth beside the army: `n` more fast groups of light tanks. */
    const more = (n: number): BattleGroup[] => {
      const out: BattleGroup[] = [];
      for (let i = 0; i < n; i++) out.push(regroup(world, f0(), body(0, 'light_tank', { x: 1500, z: 600 + i * 500 }, 6), 'armour'));
      second();
      thinkGroups(world, f0());
      return out;
    };
    const look = (m: ReturnType<typeof newRaidMemory>, over?: number[]): RaidOrder[] => { world.tick += world.tickHz; return raidInput(world, f0(), m, groupsOf(world, 0), line, worth, post, over).raiders; };

    /** The side has its first line. */
    const onLine = (raids: ReturnType<typeof newRaidMemory>): void => { f0().forcePlan = { ...newPlanMemory(), raids, given: { [groupsOf(world, 0).find((g) => g.kind === 'infantry')!.id]: 'hold:0' } }; };

    it('one, until the plan has fast groups over during an effort; his template says which share of them', () => {
      const { r } = withRaiders();
      const ids = more(4).map((g) => g.id);
      const m = newRaidMemory();
      onIt(r, look(m)[0].raid!);
      expect([m.want, m.more]).toEqual([1, undefined]);
      const want: Record<number, number> = {};
      for (const d of [1, 2, 3, 4]) { lead(d); look(m, ids); want[d] = m.want!; }
      expect(want).toEqual({ 1: 3, 2: 2, 3: 5, 4: 4 });
      look(m, Array.from({ length: 40 }, () => ids[0]));
      expect(m.want).toBe(RAID.groupsMax);
      look(m); // (the effort is over: its next one comes first)
      expect(m.want).toBe(1);
    });

    it('the next is founded only when nobody waits and there is another road with a way; one group a road', () => {
      // (his two towns on a road each)
      const two = [500, 2500].map((z) => [{ x: 60, z: 1500 }, { x: 1900, z }, { x: 2600, z }, { x: 5000, z }, { x: 5940, z: 1500 }]);
      match = emptyMatch(data, labMap({ id: 'lab_raid60b', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: two, rivers: [] }), places, 1, 900, 1);
      world = match.world;
      (world.factions[0] as { isPlayer: boolean }).isPlayer = false;
      const { r } = withRaiders();
      const ids = more(3).map((g) => g.id);
      lead(3);
      const m = newRaidMemory();
      onLine(m);
      r.strength = 0.3;
      expect(look(m, ids)[0].home).toBeDefined();
      expect(m.more).toBeUndefined(); // (the one there is refits)
      r.strength = 1;
      const held = (): { area: Raid['area']; fed: number[] }[] => Object.values(m.by).flatMap((x) => (x.now ? [{ area: x.now.area, fed: x.now.fed ?? [] }] : []));
      for (let i = 0; i < 8; i++) {
        for (const o of look(m, ids.filter((id) => groupsOf(world, 0).some((g) => g.id === id)))) if (o.raid) onIt(groupsOf(world, 0).find((g) => g.id === o.group)!, o.raid);
        manRaiders(world, f0());
        second();
      }
      const at = held();
      expect(at.length).toBeGreaterThan(1);
      expect(raidersOf(world, 0).length).toBe(at.length); // (none without a road)
      for (const a of at) for (const b of at) if (a !== b) {
        expect(dist(c(a.area), c(b.area))).toBeGreaterThan(RAID.apartM);
        expect(a.fed.filter((k) => b.fed.includes(k))).toEqual([]);
      }
      expect(auditGroups(world)).toEqual([]);
      // (the effort over: who is out ends his raid, who is at home goes back to the army)
      look(m);
      const n = raidersOf(world, 0).length;
      manRaiders(world, f0());
      expect(raidersOf(world, 0).length).toBe(n);
      for (const g of raidersOf(world, 0)) g.task = null;
      for (let i = 0; i < n; i++) manRaiders(world, f0());
      expect(raidersOf(world, 0).map((g) => g.id)).toEqual([r.id]);
      expect(auditGroups(world)).toEqual([]);
    });

    it('told to be fewer, who is out goes home after this raid and there back to the army; behind his line it stays a group of its own', () => {
      const { r } = withRaiders();
      const f = f0();
      const m = newRaidMemory();
      onLine(m);
      const raid = look(m)[0].raid!;
      onIt(r, raid);
      Object.assign(r.centre, c(raid.area));
      f.groupsSaid = { raid: 0 };
      expect(look(m)[0].raid?.id).toBe(raid.id); // (it ends this one)
      r.exec = { taskId: r.task!.id, phase: 'return' } as unknown as BattleGroup['exec'];
      const home = look(m)[0].home!;
      expect(home.at).toEqual(post);
      r.task = null;
      manRaiders(world, f);
      expect(raidersOf(world, 0)).toEqual([r]);
      expect(look(m)[0].raid).toBeUndefined();
      Object.assign(r.centre, home.at);
      manRaiders(world, f);
      expect(raidersOf(world, 0)).toEqual([]);
      expect(auditGroups(world)).toEqual([]);
    });

    it('the next one comes out of what the plan has over, the waiting second echelon too; never out of a ring, a holding attack or an echelon that has gone', () => {
      const from = (kind: 'reserve' | 'hold' | 'exploit' | 'block' | 'pin', go?: boolean): number => {
        match = emptyMatch(data, map, places, 1, 900, 1);
        world = match.world;
        const { r } = withRaiders();
        const ids = more(2);
        const m = newRaidMemory();
        onLine(m);
        m.want = 2;
        m.more = ids[0].id;
        onIt(r, { id: 5, area: line[0].area, facing: 0 } as Raid);
        for (const g of ids) { g.task = { id: 700 + g.id, revision: 0, kind, area: line[0].area, facing: 0, level: 1, byPlayer: false, ...(go === undefined ? {} : { go }) }; g.state = 'ready'; }
        manRaiders(world, f0());
        return raidersOf(world, 0).length;
      };
      expect([from('reserve'), from('hold'), from('exploit', false)]).toEqual([2, 2, 2]);
      expect([from('exploit', true), from('block'), from('pin')]).toEqual([1, 1, 1]);
    });

    it('none is founded or built without a raid for it, unless the player asks for one', () => {
      troops(9);
      more(2);
      const f = f0();
      const m = newRaidMemory();
      onLine(m);
      const near = line.map((s) => ({ ...s, area: { ...s.area, a: { ...s.area.a, x: 5400 }, b: { ...s.area.b, x: 5400 } } })); // (his capital is 540 m behind his line: no road)
      raidInput(world, f, m, groupsOf(world, 0), near, worth, post);
      expect([m.use, m.more]).toEqual([undefined, undefined]);
      manRaiders(world, f);
      expect(raidersOf(world, 0)).toEqual([]);
      f.groupsSaid = { raid: 1 };
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(1);
      f.groupsSaid = { raid: 0 };
      manRaiders(world, f);
      f.groupsSaid = undefined;
      expect(raidersOf(world, 0)).toEqual([]);
      look(m);
      expect(m.use).toBe(true);
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(1);
    });

    it('with nothing to raid it stays while the army has enough, and goes back to it when that is short; not when the player set the number', () => {
      withRaiders();
      const f = f0();
      const m = newRaidMemory();
      onLine(m);
      noRoads();
      for (const u of world.aliveUnits) if (u.owner === 1) u.hp = 0;
      second();
      expect(look(m)[0].raid).toBeUndefined();
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(1);
      f.forcePlan!.short = true;
      f.groupsSaid = { raid: 1 };
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(1);
      f.groupsSaid = undefined;
      manRaiders(world, f);
      expect(raidersOf(world, 0)).toEqual([]);
    });

    it('hurt, it goes to the workshops of the capital, whole or not; too few and none to come, back to the army', () => {
      const { r } = withRaiders();
      const f = f0();
      const m = newRaidMemory();
      onLine(m);
      const us = r.members.map((id) => world.units.get(id)!);
      for (const u of us) u.hp = u.def.maxHp * 0.5;
      r.strength = 0.5;
      const o = look(m)[0];
      expect(o.home!.at).toEqual(world.hqPos(0));
      expect(o.home!.mendM).toBeLessThan(data.rules.supply.city_recovery_radius_m);
      expect(look(m)[0].home!.id).toBe(o.home!.id); // (one home, not a new one every look)
      for (const u of us) u.hp = u.def.maxHp;
      r.strength = 1;
      expect(look(m)[0].raid).toBeDefined();
      for (const u of us.slice(4)) u.hp = 0;
      second();
      thinkGroups(world, f);
      m.by[r.id] = { refit: true };
      Object.assign(r.centre, look(m)[0].home!.at);
      expect(r.strength).toBeLessThan(FORCE.refitTo);
      f.weights.light_tank = 1;
      f.caps.light_tank = 20;
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(1); // (more may come)
      f.paused.light_tank = true;
      manRaiders(world, f);
      expect(raidersOf(world, 0)).toEqual([]);
    });

    it('a gun: not of a side that is no enemy any more; killed or driven off out of sight it is still raided, seen to be gone it is not', () => {
      const { r } = withRaiders();
      const [gun] = body(1, 'howitzer', { x: 3100, z: 1500 }, 1);
      const m = newRaidMemory();
      onLine(m);
      second();
      const raid: Raid = { id: 50, what: 'gun', target: gun.id, of: 1, gun: { ...gun }, area: { a: { ...gun.pos }, b: { ...gun.pos }, depthM: RAID.areaM }, facing: 0, way: [{ x: 2600, z: 1500 }, { ...gun.pos }], turn: 0 };
      const now = (): number | undefined => { m.by[r.id] = { now: structuredClone(raid) }; onIt(r, raid); return look(m)[0].raid?.id; };
      expect(now()).toBe(50);
      world.hostile[0][1] = false;
      world.hostile[1][0] = false;
      expect(now()).not.toBe(50);
      world.hostile[0][1] = true;
      world.hostile[1][0] = true;
      fog();
      expect(world.knows(0, gun)).toBe(false);
      gun.pos.x += 600;
      expect(now()).toBe(50);
      see(gun.pos); // (seen elsewhere)
      expect(now()).not.toBe(50);
      world.visibleTo[0].clear();
      gun.hp = 0;
      world.removeDead();
      expect(now()).toBe(50);
      body(0, 'infantry', { x: 3080, z: 1500 }, 1); // (its place is looked into)
      second();
      expect(now()).not.toBe(50);
    });

    it('a gun last seen in a wood: whether it is still there or was killed out of sight, who cannot look into the wood does not know', () => {
      const { r } = withRaiders();
      const [gun] = body(1, 'howitzer', { x: 3100, z: 1500 }, 1);
      const at = { ...gun.pos };
      wood(at);
      const m = newRaidMemory();
      onLine(m);
      fog();
      second();
      const raid: Raid = { id: 50, what: 'gun', target: gun.id, of: 1, gun: { ...gun }, area: { a: at, b: at, depthM: RAID.areaM }, facing: 0, way: [{ x: 2600, z: 1500 }, at], turn: 0 };
      const now = (): number | undefined => { m.by[r.id] = { now: structuredClone(raid) }; onIt(r, raid); return look(m)[0].raid?.id; };
      body(0, 'infantry', { x: 3000, z: 1500 }, 1); // (100 m off: the place within its sight, a gun in the wood not)
      second();
      expect(now()).toBe(50);
      gun.hp = 0;
      world.removeDead();
      expect(now()).toBe(50);
      body(0, 'infantry', { x: 3090, z: 1500 }, 1);
      second();
      expect(now()).not.toBe(50);
    });

    it('a fast group of wrecks is no raiding group', () => {
      const [g] = more(1);
      const hurt = (share: number): boolean => { for (const id of g.members) { const u = world.unitAlive(id)!; u.hp = u.def.maxHp * share; } return canRaid(world, g); };
      expect([hurt(1), hurt(0.75), hurt(0.5)]).toEqual([true, true, false]);
      hurt(0.1);
      const [whole] = body(0, 'light_tank', { x: 1500, z: 700 }, 1);
      expect(fittest([...g.members, whole.id].map((id) => world.unitAlive(id)!))[0]).toBe(whole);
    });

    it('the player sets a number, or hands it back; the recall is the same for all', () => {
      withRaiders();
      more(3);
      onLine(newRaidMemory());
      const f = f0();
      const bus = new CommandBus();
      let ok = false;
      bus.onResult = (_, out): void => { ok = out.ok; };
      const set = (n: number | null): boolean => { bus.issue(match, 0, { type: 'setGroupCount', kind: 'raid', n }); bus.flush(match); return ok; };
      expect([set(-1), set(1.5), set(RAID.groupsMax + 1), set(3)]).toEqual([false, false, false, true]);
      for (let i = 0; i < 4; i++) manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(3);
      const m = newRaidMemory();
      f.besieged = true;
      second();
      for (const o of look(m)) expect([o.raid, o.home!.at]).toEqual([undefined, world.hqPos(0)]);
      manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(3);
      f.besieged = false;
      expect(set(0)).toBe(true);
      for (let i = 0; i < 4; i++) manRaiders(world, f);
      expect(raidersOf(world, 0).length).toBe(0);
      // (the browser's mirror shows the number, and that it was handed back)
      const mirror = emptyMatch(data, map, places, 1, 900, 1);
      const cur = newCursor();
      const shown = (): number | undefined => { let x = makeSnapshot(match, cur, 0); while (!x.factions) x = makeSnapshot(match, cur, 0); applySnapshot(mirror, structuredClone(x), 0); return mirror.world.factions[0].groupsSaid?.raid; };
      expect(shown()).toBe(0);
      expect(set(null)).toBe(true);
      expect(shown()).toBeUndefined();
    });
  });

  it('filled at home, by new light tanks first and by what went to others while it was out; nobody is sent after it', () => {
    const { r } = withRaiders(4);
    const f = f0();
    const add = (): Unit => { const [u] = body(0, 'light_tank', { x: 1600, z: 1500 }, 1); second(); thinkGroups(world, f); return u; };
    const a = add();
    expect(r.members).toContain(a.id);
    onIt(r, { id: 5, area: line[0].area, facing: 0 } as Raid);
    const b = add();
    expect(r.members).not.toContain(b.id);
    manRaiders(world, f);
    expect(r.members.length).toBe(5);
    r.task = null;
    body(0, 'medium_tank', { x: 1500, z: 1600 }, 6);
    second();
    thinkGroups(world, f);
    manRaiders(world, f);
    expect(r.members.length).toBe(6);
    expect(auditGroups(world)).toEqual([]);
    // (a heavy tank is no raider)
    r.members.pop();
    const [h] = body(0, 'medium_tank', { x: 1700, z: 1480 }, 1);
    second();
    thinkGroups(world, f);
    expect(r.members).not.toContain(h.id);
  });

  it('the production builds a whole group of light tanks for it beside the army; its tanks call for no guns', () => {
    const { r } = withRaiders();
    const f = f0();
    world.tick = 1e4 * world.tickHz;
    f.groupsSaid = { salvo: 0, tactical: 0, missile: 0 }; // (a battery of rockets, or the missile truck, alone would fill the small army of this field)
    const withIt = targetArmy(world, f);
    r.kind = 'armour';
    const without = targetArmy(world, f);
    r.kind = 'raiders';
    expect(withIt.get('light_tank')! - without.get('light_tank')!).toBeGreaterThan(3);
    expect(withIt.get('light_tank')! - without.get('light_tank')!).toBeLessThanOrEqual(6);
    expect(withIt.get('infantry')!).toBeLessThan(without.get('infantry')!);
    const pop = (t: ReadonlyMap<string, number>): number => [...t].reduce((n, [id, k]) => n + k * world.data.units.get(id)!.population, 0);
    expect(Math.abs(pop(withIt) - pop(without))).toBeLessThan(1);
    f.caps.light_tank = 6;
    expect(targetArmy(world, f).get('light_tank')).toBeCloseTo(6, 6);
    f.declined = { light_tank: 1 }; // (all of them are the raiders': his cancellation counts all the same)
    expect(targetArmy(world, f).get('light_tank')).toBeCloseTo(5, 6);
    f.declined = undefined;
    f.caps.light_tank = 4;
    expect(targetArmy(world, f).get('light_tank')).toBeLessThanOrEqual(4);
    f.paused.light_tank = true;
    expect(targetArmy(world, f).get('light_tank') ?? 0).toBe(0);
  });

  it('in the plan: a task of its own, and none of the plan\'s counts has it', () => {
    const { r } = withRaiders();
    const f = f0();
    second();
    thinkForce(world, f);
    expect([r.task?.kind, r.task?.axis && r.task.axis.length > 1]).toEqual(['raid', true]);
    const p = forcePlanOf(f)!;
    const fighting = groupsOf(world, 0).filter((g) => g.kind === 'infantry' || g.kind === 'armour');
    expect(p.reserve).not.toContain(r.id);
    expect(p.account.raid).toBeGreaterThan(0);
    const total = p.account.total;
    r.members.forEach((id) => { world.units.get(id)!.hp = 0; });
    second();
    thinkGroups(world, f);
    thinkForce(world, f);
    expect(forcePlanOf(f)!.account.total).toBe(total);
    expect(fighting.every((g) => g.task && g.task.kind !== 'raid')).toBe(true);
  });

  it('the group list says what it does: on the way, on his road, going home, refitting, recalled; an order of the player is his', () => {
    const { r } = withRaiders();
    const f = f0();
    second();
    f.forcePlan = { ...newPlanMemory(), raids: newRaidMemory() };
    const m = f.forcePlan.raids!;
    const raid = ask(m)!.raid!;
    onIt(r, raid);
    expect(raidersDo(world, r)).toBe('way');
    Object.assign(r.centre, c(raid.area));
    expect(raidersDo(world, r)).toBe('road');
    r.strength = 0.3;
    ask(m);
    expect(raidersDo(world, r)).toBe('home');
    Object.assign(r.centre, post);
    expect(raidersDo(world, r)).toBe('refit');
    f.besieged = true;
    expect(raidersDo(world, r)).toBe('siege');
    r.task = { ...r.task!, byPlayer: true };
    expect(raidersDo(world, r)).toBeNull();
    expect(playerTasksOf('raiders')).toEqual(PLAYER_GROUP_TASKS);
  });

  it('in the game, in fog: the raiders go to his road and shoot the trucks that come, his men who see it report it, and they go on or home', () => {
    const { r } = withRaiders();
    fog();
    let there = -1;
    let hit = -1;
    let on = -1;
    let id = 0;
    let truck: Unit | null = null;
    const told = (): boolean => world.log.some((l) => l.key === 'log.roadRaided' && l.faction === 1);
    for (let s = 0; s < 240 && !(told() && on >= 0); s++) {
      for (let k = 0; k < world.tickHz; k++) step(match);
      const now = f0().forcePlan?.raids?.by[r.id]?.now;
      const at = now?.what === 'road' ? c(now.area) : null;
      if (there < 0 && at && dist(r.centre, at) < 120) {
        there = s;
        id = now!.id;
        truck = world.spawnUnit(1, 'supply_truck', { x: at.x + 300, z: at.z }, {});
      }
      if (truck && at && now!.id === id) { if (truck.hp < truck.def.maxHp) { if (hit < 0) hit = s; } else truck.manual = { type: 'move', dest: { x: at.x - 300, z: at.z } } as Unit['manual']; /* (his convoys would call it home) */ }
      if (truck && truck.hp <= 0 && hit < 0) hit = s;
      if (there >= 0 && on < 0 && now?.id !== id) on = s;
    }
    expect(there).toBeGreaterThan(0);
    expect(hit).toBeGreaterThanOrEqual(there);
    expect(told()).toBe(true);
    expect(on).toBeGreaterThanOrEqual(hit);
  }, 120_000);

  it('in the game: they go through to a building behind his line, he loses it, and they are free for the next', () => {
    const { r } = withRaiders();
    for (const u of body(1, 'infantry', { x: 2650, z: 520 }, 10)) u.ammo = 1;
    const depot: EconBuilding = { id: 77, kind: 'depot', placeId: 'x', slot: 0, pos: { x: 3300, z: 1500 }, facing: 0, owner: 1, hp: 1500, maxHp: 1500, progress: 1, ruined: false };
    world.econ.push(depot);
    // (his road would be raided first: this raid is under way, as `choose` lays it)
    const area = { a: { ...depot.pos }, b: { ...depot.pos }, depthM: RAID.areaM };
    f0().forcePlan = { ...newPlanMemory(), raids: { ...newRaidMemory(), seq: 2, by: { [r.id]: { refit: false, now: { id: 1, what: 'building', target: 77, area, facing: 0, turn: 0, way: [2000, 2250, 2500, 2750, 3000, 3250].map((x) => ({ x, z: 1500 })) } } } } };
    let on = -1;
    let s = 0;
    for (; s < 420 && on < 0; s++) {
      for (let k = 0; k < world.tickHz; k++) step(match);
      if (f0().forcePlan?.raids?.by[r.id]?.now?.id !== 1) on = s;
    }
    expect(depot.ruined || depot.owner !== 1).toBe(true);
    expect(on).toBeGreaterThan(0); // (and they go on, or home)
  }, 90_000);
});

describe('escorts', () => {
  const road = (n = 9) => {
    const groups = troops(n);
    const f = world.factions[0];
    (world.config as { infoMode: string }).infoMode = 'fog';
    const m = newRaidMemory();
    const [t] = body(0, 'supply_truck', { x: 1000, z: 1500 }, 1);
    t.path = [{ x: 1800, z: 1500 }];
    t.pathIdx = 0;
    const foe = body(1, 'infantry', { x: 1050, z: 1700 }, 1)[0];
    world.visibleTo[0].add(foe.id);
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    const look = (): number[] => raidInput(world, f, m, groups, line, worth).escorts.map((x) => x.id);
    return { groups, f, m, t, foe, look };
  };

  it('a road on which a truck was hit is held across, however long nothing happens; it ends when the raider is dead, or seen elsewhere, or no longer where he was', () => {
    for (const end of ['dead', 'elsewhere', 'gone'] as const) {
      match = emptyMatch(data, map, places, 1, 900, 1);
      world = match.world;
      (world.factions[0] as { isPlayer: boolean }).isPlayer = false;
      const { f, m, t, foe, look } = road();
      const [id] = look();
      const e = m.escorts[0];
      expect(dist(e.area.a, e.area.b)).toBeCloseTo(RAID.roadM, 3);
      expect(Math.abs(e.area.a.z - 1500)).toBeLessThan(1);
      expect(JSON.parse(JSON.stringify(m))).toEqual(m);
      // the truck is lost, the raider out of sight: no time ends it
      t.hp = 0;
      f.trucksUnderFire = [];
      world.visibleTo[0].delete(foe.id);
      foe.pos.z = 2300;
      world.tick += 3000 * world.tickHz;
      second();
      expect(look()).toEqual([id]);
      if (end === 'dead') foe.hp = 0;
      if (end === 'elsewhere') world.visibleTo[0].add(foe.id);
      if (end === 'gone') { body(0, 'infantry', { x: 1040, z: 1690 }, 1); second(); }
      expect(look()).toEqual([]);
    }
  });

  it('a raider lost in a wood within somebody\'s radius is not gone, and his place is still to be looked at; seen into, he is', () => {
    const { f, m, t, foe, look } = road();
    const [id] = look();
    const last = { ...m.escorts[0].foes[foe.id] };
    f.forcePlan = { ...newPlanMemory(), raids: m };
    t.hp = 0;
    f.trucksUnderFire = [];
    foe.lastFiredAt = -1e9;
    world.visibleTo[0].delete(foe.id);
    // (the town's watch sees into a wood too: here it has none)
    for (const o of world.objectives) o.owner = -1;
    wood(last);
    foe.pos.z = 2300;
    body(0, 'infantry', { x: last.x, z: last.z - 90 }, 1);
    second();
    expect(look()).toEqual([id]);
    expect(escortLooks(world, 0).map((l) => l.pos)).toEqual([last]);
    body(0, 'infantry', { x: last.x, z: last.z - 40 }, 1);
    second();
    expect(escortLooks(world, 0)).toEqual([]);
    expect(look()).toEqual([]);
  });

  it('it ends when a truck has gone through unhurt, not by one that is hit there; and when nobody is there and none is to come', () => {
    const { f, m, t, foe, look } = road();
    const [id] = look();
    // the truck that was hit drives off: that is no proof
    t.pos.x = 1500;
    second();
    f.trucksUnderFire = [];
    expect(look()).toEqual([id]);
    t.pos.x = 1000;
    second();
    expect(look()).toEqual([id]);
    t.pos.x = 1500;
    second();
    expect(look()).toEqual([]);
    // no raider was seen at all, the truck is lost: held until the place is in sight, empty, with no truck to come
    foe.hp = 0;
    t.pos.x = 1450; // (out of sight of the town)
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    const [id2] = look();
    expect(m.escorts[0].foes).toEqual({});
    t.hp = 0;
    second();
    f.trucksUnderFire = [];
    expect(look()).toEqual([id2]);
    body(0, 'infantry', { x: 1460, z: 1520 }, 1);
    second();
    expect(look()).toEqual([]);
  });

  it.each(['in the open', 'in a wood'])('in the game: the escort sends one squad to look at the last place of a raider who is gone, and is over with what it sees: %s', (where) => {
    const { groups, f, t, foe } = road(14);
    foe.pos.z = 1860; // (off the stretch, out of sight from it)
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    f.forcePlan = undefined;
    thinkForce(world, f);
    const e = f.forcePlan!.raids!.escorts[0];
    const last = { ...e.foes[foe.id] };
    expect(dist(last, foe.pos)).toBe(0);
    if (where === 'in a wood') wood(last);
    foe.lastFiredAt = -1e9;
    // the truck is lost and he is away, unseen: nothing would ever end it but a look
    t.hp = 0;
    f.trucksUnderFire = [];
    world.visibleTo[0].delete(foe.id);
    Object.assign(foe.pos, { x: 4800, z: 2700 });
    let held = -1;
    let sent = -1;
    let over = -1;
    let back = -1;
    let out: number[] = [];
    let holder: BattleGroup | undefined;
    for (let s = 0; s < 600 && back < 0; s++) {
      for (let k = 0; k < world.tickHz; k++) step(match);
      const g = groups.find((x) => x.task?.kind === 'block' && dist(x.task.area.a, e.area.a) < 1);
      if (g && held < 0) { held = s; holder = g; }
      const det = Object.entries(holder?.exec?.detach ?? {}).filter(([, d]) => dist(d.pos, last) < 1).map(([id]) => Number(id));
      if (det.length > 0 && sent < 0) { sent = s; out = det; }
      const stands = f.forcePlan!.raids!.escorts.some((x) => x.id === e.id);
      if (!stands && over < 0) over = s;
      if (over >= 0 && det.length === 0) back = s;
    }
    process.stdout.write(`ESCORT ${where} held ${held} sent ${sent} (${out.length}) over ${over} back ${back}\n`);
    expect(held).toBeGreaterThanOrEqual(0);
    expect(sent).toBeGreaterThanOrEqual(held);
    expect(out).toHaveLength(1);
    expect(over).toBeGreaterThan(sent);
    expect(back).toBeGreaterThanOrEqual(over);
  }, 120_000);

  it('the front is not a road, and an army of a few groups escorts nobody', () => {
    const { f, t, look, groups, m } = road();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    expect(raidInput(world, f, m, groups, line, worth).escorts.length).toBe(1);
    expect(raidInput(world, f, newRaidMemory(), groups.slice(0, 5), line, worth).escorts).toEqual([]);
    m.escorts = [];
    t.pos.x = 2100;
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    expect(look()).toEqual([]);
  });
});

describe('the weaker side of a duel', () => {
  it('is the one a third of the strength, no longer when the odds are better; the stronger side never', () => {
    const [a, b] = world.factions;
    // (worth by what is known, armyWorth.ts)
    body(0, 'infantry', { x: 1900, z: 60 }, 10);
    body(1, 'infantry', { x: 2900, z: 60 }, 10);
    const known = (of: typeof a, by: typeof a, times: number): void => {
      const u = world.unitsOf(of.id).find((x) => x.primary && !x.fixed)!;
      by.command.defence = { ...createDefenceBoard(), known: { [u.id]: { ...u.pos, vx: 0, vz: 0, flees: false, v: mine(by) * times } } };
    };
    const mine = (f: typeof a): number => armies(world, f).mine;
    known(b, a, 1.9);
    known(a, b, 1 / 1.9);
    expect([duelTrailer(world, a), duelTrailer(world, b)]).toEqual([false, false]);
    known(b, a, 2);
    expect([duelTrailer(world, a), duelTrailer(world, b)]).toEqual([true, false]);
    a.directive = { ...a.directive, kind: 'contract', manual: false };
    known(b, a, 1.65);
    expect(duelTrailer(world, a)).toBe(true);
    known(b, a, 1.55);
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
