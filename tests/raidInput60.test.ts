import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { type BattleGroup } from '../src/sim/groups/contracts';
import { contractLine, insideLine, layOnLine } from '../src/sim/groups/contractLine';
import { forcePlanOf } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import { FORCE, newPlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { RAID, escortLooks, newRaidMemory, raidInput, raidUnfinished, stepRaids } from '../src/sim/groups/raidInput';
import { FOCUS, duelTrailer } from '../src/sim/warFocus';
import { initTransport } from '../src/sim/rail';
import { step, type Match } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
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

/** A railway of side 1, from its town in the south-east to its capital. */
const railway = (): void => {
  (world.factions[0] as { doctrine: string | null }).doctrine = 'attrition'; // (the one that raids railways)
  Object.assign(world.map, { stations: [{ pos: { x: 2600, z: 2500 }, placeIdx: 4 }, { pos: { x: 5900, z: 1500 }, placeIdx: -2 }], rails: [{ a: 0, b: 1, pts: [{ x: 2600, z: 2500 }, { x: 3300, z: 1500 }, { x: 5900, z: 1500 }] }] });
  initTransport(world);
  expect(world.transport!.lines[0].heldBy).toBe(1);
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

  it('a truck lost in a wood within somebody\'s radius is still the target; the same place in the open, seen empty, is not', () => {
    for (const hidden of [true, false]) {
      match = emptyMatch(data, map, places, 1, 900, 1);
      world = match.world;
      (world.factions[0] as { isPlayer: boolean }).isPlayer = false;
      const groups = troops(9);
      const f = world.factions[0];
      const m = newRaidMemory();
      const [truck] = body(1, 'supply_truck', { x: 3100, z: 1500 }, 1);
      const last = { ...truck.pos };
      truck.lastFiredAt = -1e9;
      second();
      (world.config as { infoMode: string }).infoMode = 'fog';
      see(truck.pos);
      const [r] = raidInput(world, f, m, groups, line, worth).raids;
      const tanks = groups.find((g) => g.kind === 'armour')!;
      tanks.task = { id: 900, revision: 0, kind: 'raid', area: r.area, facing: r.facing, level: 1, byPlayer: false };
      raidInput(world, f, m, groups, line, worth);
      // out of sight, 130 m before our scouts (who see 160 m, a vehicle in a wood from 110 m); another truck of his drives in sight near by
      world.visibleTo[0].clear();
      if (hidden) wood(last);
      truck.pos.x = 4800;
      const [other] = body(1, 'supply_truck', { x: 3100, z: 1800 }, 1);
      see(other.pos);
      body(0, 'recon', { x: 2970, z: 1500 }, 1);
      second();
      expect([hidden, raidInput(world, f, m, groups, line, worth).raids[0].target]).toEqual([hidden, hidden ? truck.id : other.id]);
    }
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

  it('a gun in position and a railway are targets too: not a gun on the move, and of the railway the point easiest to reach', () => {
    const groups = troops(9);
    const f = world.factions[0];
    const offer = (): { what: string; target: number; area: { a: V2 } } | undefined => raidInput(world, f, newRaidMemory(), groups, line, worth).raids[0];
    const [gun] = body(1, 'howitzer', { x: 3200, z: 1500 }, 1);
    second();
    expect(offer()).toMatchObject({ what: 'gun', target: gun.id, area: { a: { x: 3200, z: 1500 } } });
    gun.moving = true;
    expect(offer()).toBeUndefined();
    gun.hp = 0;
    railway();
    world.tick = RAID.firstS.rail * world.tickHz;
    second();
    const r = offer()!;
    expect([r.what, r.target]).toEqual(['rail', 0]);
    expect(r.area.a.x).toBeGreaterThanOrEqual(2250 + RAID.rearM);
    expect(r.area.a.x).toBeLessThan(3300);
    world.transport!.lines[0].cut = true;
    expect(offer()).toBeUndefined();
  });

  it('a railway is raided only when a piece of it has been in sight once', () => {
    const groups = troops(9);
    const m = newRaidMemory();
    railway();
    world.tick = RAID.firstS.rail * world.tickHz;
    second();
    (world.config as { infoMode: string }).infoMode = 'fog';
    const offer = () => raidInput(world, world.factions[0], m, groups, line, worth).raids[0];
    expect(offer()).toBeUndefined();
    const [scout] = body(0, 'infantry', { x: 2650, z: 2450 }, 1);
    second();
    offer();
    scout.hp = 0; // (seen once is known)
    second();
    expect(offer()?.what).toBe('rail');
    expect(Object.keys(m.seen)).toContain(`r${world.transport!.lines[0].id}`);
  });

  it.each(['gun', 'rail'] as const)('in the game: the raid on a %s does its work and is over', (what) => {
    const groups = troops(14);
    const gun = what === 'gun' ? body(1, 'howitzer', { x: 3200, z: 1500 }, 1)[0] : null;
    if (gun) {
      // (it is told to stay: the side's own plan would take a lone gun home)
      thinkGroups(world, world.factions[1]);
      const g = groupsOf(world, 1).find((x) => x.members.includes(gun.id))!;
      setTask(world, g, { kind: 'support', area: { a: { ...gun.pos }, b: { ...gun.pos }, depthM: 60 }, facing: Math.PI, level: 1, byPlayer: true });
    } else railway();
    world.tick = (what === 'rail' ? RAID.firstS.rail : 0) * world.tickHz;
    let raider = 0;
    let doneAt = -1;
    let over = -1;
    for (let s = 0; s < 600 && over < 0; s++) {
      for (let k = 0; k < world.tickHz; k++) step(match);
      const g = groups.find((x) => x.task?.kind === 'raid');
      if (g && raider === 0) raider = g.id;
      if (doneAt < 0 && (gun ? gun.hp <= 0 : world.transport!.lines[0].cut)) doneAt = s;
      if (doneAt >= 0 && !groups.some((x) => x.id === raider && x.task?.kind === 'raid')) over = s;
    }
    expect(raider).toBeGreaterThan(0);
    expect(doneAt).toBeGreaterThan(0);
    expect(over).toBeGreaterThanOrEqual(doneAt);
  }, 120_000);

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

  it('the front is not a road, and raids and escorts share one limit', () => {
    const { f, t, look, groups, m } = road();
    const [truck] = body(1, 'supply_truck', { x: 3100, z: 1500 }, 1);
    world.visibleTo[0].add(truck.id);
    second();
    f.trucksUnderFire = [{ id: t.id, at: world.time }];
    const both = raidInput(world, f, m, groups, line, worth);
    expect([both.escorts.length, both.raids.length]).toEqual([1, 0]);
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
