import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { sectorsOf } from '../src/sim/sectors';
import { forceInput, homeFew, homeRace, type HomeSight } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import { raceAlarm as homeAlarm } from '../src/sim/groups/stretchRace';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 the force plan in the world (groups/forcePlanInput.ts): the table reaches the register, whole and steady. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2600, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_force60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
const body = (world: World, owner: number, id: string, c: V2, n: number): void => { for (let i = 0; i < n; i++) world.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, {}); };

describe('the force plan in the world', () => {
  it('every group of the side has a task from the table, and a second look changes none', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    for (const z of [600, 1200, 1800, 2400]) body(world, 0, 'infantry', { x: 1500, z }, 20);
    body(world, 1, 'infantry', { x: 2600, z: 1500 }, 10);
    const f = world.factions[0];
    thinkGroups(world, f);
    const groups = groupsOf(world, 0);
    expect(groups.length).toBeGreaterThan(2);
    const inp = forceInput(world, f);
    expect(inp.groups.length).toBe(groups.length);
    expect(inp.worth(groups[0])).toBeGreaterThan(0);
    const plan = thinkForce(world, f)!;
    expect(plan.tasks.size).toBe(groups.length);
    for (const g of groups) expect(g.task).not.toBeNull();
    const before = groups.map((g) => `${g.id}:${g.task!.id}:${g.task!.revision}:${g.task!.kind}`).join(' ');
    thinkForce(world, f);
    thinkForce(world, f);
    expect(groups.map((g) => `${g.id}:${g.task!.id}:${g.task!.revision}:${g.task!.kind}`).join(' ')).toBe(before);
    // the look: stretches with lasting ids, the enemy entered by sight, the memory on the faction as plain data
    const again = forceInput(world, f);
    expect(again.stretches.length).toBeGreaterThan(0);
    expect([...thinkForce(world, f)!.tasks.values()].some((t) => t.kind === 'hold' || t.kind === 'screen' || t.kind === 'attack')).toBe(true);
    expect(again.stretches.map((s) => s.id)).toEqual(forceInput(world, f).stretches.map((s) => s.id));
    expect(again.events).toEqual([]);
    expect(f.forcePlan).toBeDefined();
    expect(JSON.stringify(JSON.parse(JSON.stringify(f.forcePlan)))).toBe(JSON.stringify(f.forcePlan));
  });
});

describe('the capital is threatened when a body that could take it can be there before help', () => {
  // (the old test stood for a radius of 900 m round the capital: on a small map that is the neighbour's own base. Now: his time against ours)
  const u = (id: number, t: number | null, gone = false): HomeSight => ({ id, pos: { x: id, z: 0 }, t, worth: 100, gone });
  it('the race: lost when more of him than of us can be there at some moment of his coming, not for a few men, not when we are nearer', () => {
    const his = [1, 2, 3, 4, 5].map((id) => u(id, 60));
    expect(homeRace(his, [], 4)).toBe(true);
    expect(homeRace(his.slice(0, 3), [], 4)).toBe(false);
    expect(homeRace(his, [{ t: 40, worth: 600 }], 4)).toBe(false);
    expect(homeRace(his, [{ t: 80, worth: 600 }], 4)).toBe(true); // (help that comes after him is none)
    expect(homeRace(his.map((x) => ({ ...x, t: null })), [], 4)).toBe(false); // (who does not come threatens nothing, however many)
  });
  it('fewer than a body: they count against what stands at the post now, fetch a holder only, and are an attack as soon as the race is lost', () => {
    const two = [u(1, 50), u(2, 60), u(3, null)];
    expect(homeFew(two, 0, 4)).toEqual([1, 2]);
    expect(homeFew(two, two[0].worth * 2, 4)).toEqual([]);
    expect(homeFew([1, 2, 3, 4, 5, 6].map((i) => u(i, 50 + i)), 0, 4)).toEqual([1, 2, 3]); // (of an army only its first: the rest is the race's)
    let a = homeAlarm({}, two, false, [1, 2]);
    expect(Object.values(a).map((x) => x.few)).toEqual([true, true]);
    a = homeAlarm(a, two, false, []); // (the holder is there: it stands for them until they are gone)
    expect(Object.keys(a)).toEqual(['1', '2']);
    a = homeAlarm(a, two, true, []);
    expect(Object.values(a).some((x) => x.few)).toBe(false);
  });
  it('raised, it stands for them until each is dead, seen turned away, or its last place is seen empty', () => {
    expect(homeAlarm({}, [u(1, 50), u(2, 50)], false)).toEqual({});
    let a = homeAlarm({}, [u(1, 50), u(2, 50), u(3, 50), u(4, null)], true);
    expect(Object.keys(a)).toEqual(['1', '2', '3']);
    a = homeAlarm(a, [u(1, null), u(2, 50), u(3, 50)], false); // (1 halts on the way, or is out of sight; help is near: it still stands)
    expect(Object.keys(a)).toEqual(['1', '2', '3']);
    a = homeAlarm(a, [u(2, null, true), u(3, 50), u(5, 90)], false); // (1 dead, 2 turned away, 5 joins them)
    expect(Object.keys(a)).toEqual(['3', '5']);
    expect(homeAlarm(a, [], false)).toEqual({});
  });
});

describe('two capitals close to one another', () => {
  // (960 m apart, as on the smallest map: the enemy's base is a short march from ours)
  const near: LabPlace[] = [{ id: 'w', pos: { x: 420, z: 400 }, kind: 'town', owner: 0 }, { id: 'e', pos: { x: 780, z: 400 }, kind: 'town', owner: 1 }];
  const small = labMap({ id: 'lab_near60', width: 1200, depth: 800, capitals: [{ x: 120, z: 400 }, { x: 1080, z: 400 }], places: near, roads: [], rivers: [] });
  const war = (enemy: V2): { world: World; inp: ReturnType<typeof forceInput> } => {
    const world = emptyMatch(data, small, near, 1, 300, 1).world;
    for (const z of [200, 400, 600]) body(world, 0, 'infantry', { x: 300, z }, 15);
    body(world, 1, 'infantry', enemy, 20);
    thinkGroups(world, world.factions[0]);
    thinkForce(world, world.factions[0]); // (its first look draws the line)
    return { world, inp: forceInput(world, world.factions[0]) };
  };
  it('his army before our line is entered at the line and raises no alarm at the capital; a body behind the line does', () => {
    const before = war({ x: 800, z: 400 });
    expect(before.inp.stretches.some((s) => s.enemy > 0 && s.id >= 0)).toBe(true);
    expect(before.inp.stretches.some((s) => s.id < 0 && s.attacked)).toBe(false);
    expect(war({ x: 170, z: 400 }).inp.stretches.some((s) => s.id < 0 && s.attacked)).toBe(true);
  });
  it('the post of the reserve is not farther behind the line than the capital, so it lies on the map', () => {
    const { world, inp } = war({ x: 800, z: 400 });
    const f = world.factions[0];
    expect(inp.stretches.some((s) => s.id >= 0)).toBe(true);
    expect(f.forcePlan!.resAt!.p.x).toBeGreaterThanOrEqual(world.hqPos(0).x - 1);
  });
});

describe('ammunition is part of what a group is worth', () => {
  it('a full group counts whole, a low one by its slower fire, an empty one nothing', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    body(world, 0, 'infantry', { x: 1500, z: 1500 }, 9);
    const f = world.factions[0];
    thinkGroups(world, f);
    const g = groupsOf(world, 0).find((x) => x.kind === 'infantry')!;
    const at = (ammo: number): number => { for (const id of g.members) world.units.get(id)!.ammo = ammo; return forceInput(world, f).worth(g); };
    const s = world.data.rules.supply;
    const full = at(1);
    expect(at(s.low_ammo_threshold - 0.01)).toBeCloseTo(full / s.low_ammo_interval_multiplier, 5);
    expect(at(0)).toBe(0);
  });
});

describe('what an option costs, and what is inside the line', () => {
  // (the lab map of this file: the line is drawn at x = 1744, z 1392 to 1584, facing east; his place `east` lies at x = 2600)
  const war = (his: { at: V2; n: number }[]): ReturnType<typeof forceInput> => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    for (const h of his) body(world, 1, 'infantry', h.at, h.n);
    thinkGroups(world, world.factions[0]);
    thinkForce(world, world.factions[0]);
    return forceInput(world, world.factions[0]);
  };
  const east = (inp: ReturnType<typeof forceInput>) => inp.options.find((o) => o.id === 2 && o.kind === 'single')!;
  it('the first ground of an attack lies between the entry and the objective, not at the middle of his army behind it', () => {
    const o = east(war([{ at: { x: 2450, z: 1500 }, n: 10 }, { at: { x: 3000, z: 1500 }, n: 40 }]));
    expect(o).toBeDefined();
    if (o.ground) expect(o.ground.x).toBeLessThanOrEqual(2600 + 1);
  });
  it('who cannot be there in the time of our crossing is not in the price', () => {
    const near = [{ at: { x: 2450, z: 1500 }, n: 10 }];
    const alone = east(war(near));
    const withFar = east(war([...near, { at: { x: 5600, z: 1500 }, n: 40 }]));
    expect(withFar.enemy).toBeCloseTo(alone.enemy, 5);
  });
  it('a body before the line attacks no stretch; one behind the held line does; one past the end of the line does not', () => {
    // (as the plan is told of it: once it has given the ground up its line lies behind him, and he is before it)
    const hit = (at: V2): boolean => {
      const world = emptyMatch(data, map, places, 1, 300, 1).world;
      for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
      thinkGroups(world, world.factions[0]);
      thinkForce(world, world.factions[0]); // (the line is drawn)
      body(world, 1, 'infantry', at, 10);
      return forceInput(world, world.factions[0]).stretches.some((s) => s.id >= 0 && s.attacked);
    };
    expect(hit({ x: 1850, z: 1480 })).toBe(false);
    expect(hit({ x: 1500, z: 1480 })).toBe(true);
    expect(hit({ x: 1500, z: 2100 })).toBe(false);
  });
  it('the capital rings when a body marches on it and is there before help, and not when it stands, when the line lies between, or when a group is near', () => {
    const rings = (at: V2, moving: boolean, guard: boolean): boolean => {
      const world = emptyMatch(data, map, places, 1, 300, 1).world;
      const f = world.factions[0];
      for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
      if (guard) body(world, 0, 'infantry', { x: 160, z: 1500 }, 15);
      thinkGroups(world, f);
      thinkForce(world, f);
      body(world, 1, 'infantry', at, 10);
      for (const u of world.units.values()) if (u.owner === 1) { u.moving = moving; u.heading = Math.PI; }
      thinkForce(world, f);
      return f.command.homeThreat.alert;
    };
    expect(rings({ x: 700, z: 1500 }, true, false)).toBe(true);
    expect(rings({ x: 700, z: 1500 }, true, true)).toBe(false);
    expect(rings({ x: 700, z: 1500 }, false, false)).toBe(false);
    expect(rings({ x: 2450, z: 1500 }, true, false)).toBe(false);
  });
  it('who is on the march to the axis is in the price, who marches past it or stands as far off is not', () => {
    const at = (moving: boolean, heading: number): number => {
      const world = emptyMatch(data, map, places, 1, 300, 1).world;
      const f = world.factions[0];
      for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 1600, z }, 15);
      body(world, 1, 'infantry', { x: 2450, z: 1500 }, 10);
      thinkGroups(world, f);
      thinkForce(world, f);
      body(world, 1, 'infantry', { x: 3880, z: 1470 }, 30);
      for (const u of world.units.values()) if (u.owner === 1 && u.pos.x > 3000) { u.moving = moving; u.heading = heading; }
      return east(forceInput(world, f)).enemy;
    };
    const still = at(false, 0);
    expect(at(true, Math.PI)).toBeGreaterThan(still); // (west, onto the axis)
    expect(at(true, 0)).toBeCloseTo(still, 5); // (away from it)
  });
  it('a direction the player insists on stays with the effort that carries it out, though another option comes nearer to his point', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    const f = world.factions[0];
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    body(world, 1, 'infantry', { x: 2450, z: 1500 }, 10);
    thinkGroups(world, f);
    thinkForce(world, f);
    f.directive = { kind: 'offensive', axis: { x: 2600, z: 1500 }, line: null, issuedAt: world.time, manual: true, forced: true };
    const first = thinkForce(world, f);
    expect(first).not.toBeNull();
    const op = f.forcePlan!.op!;
    expect(op).toBeTruthy();
    expect(f.forcePlan!.meant).toEqual({ at: world.time, option: op.option.id });
    f.directive = { ...f.directive, axis: { x: 100, z: 2900 } }; // (his point as far from it as it can lie: the same order all the same)
    expect(forceInput(world, f).prefer).toEqual({ option: op.option.id, force: true });
    f.directive = { ...f.directive, issuedAt: world.time + 1 }; // (a new order is read anew)
    expect(f.forcePlan!.meant!.at).not.toBe(f.directive.issuedAt);
  });
  it('a place nobody owns is an objective while a body of his stands at it, and a place to walk into when he is gone', () => {
    const neutral: LabPlace[] = [places[0], { id: 'mid', pos: { x: 2300, z: 1500 }, kind: 'town', owner: -1 }, { id: 'east', pos: { x: 2600, z: 1500 }, kind: 'town', owner: 1 }];
    const m2 = labMap({ id: 'lab_mid60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places: neutral, roads: [], rivers: [] });
    const see = (n: number): ReturnType<typeof forceInput> => {
      const world = emptyMatch(data, m2, neutral, 1, 300, 1).world;
      for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
      body(world, 1, 'infantry', { x: 2290, z: 1480 }, n);
      body(world, 1, 'infantry', { x: 2700, z: 1480 }, 15);
      thinkGroups(world, world.factions[0]);
      thinkForce(world, world.factions[0]);
      return forceInput(world, world.factions[0]);
    };
    expect(see(12).options.some((o) => o.id === 2 && !o.forward)).toBe(true);
    const empty = see(0);
    expect(empty.options.some((o) => o.id === 2 && !o.forward)).toBe(false);
    expect((empty.takes ?? []).some((t) => t.id === 2)).toBe(true);
  });
  it('who walks in across the line has broken in, and is out again when he goes back; a line drawn over men who did not move is no break-in', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    const f = world.factions[0];
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    body(world, 1, 'infantry', { x: 1850, z: 1480 }, 10);
    const his = [...world.units.values()].filter((u) => u.owner === 1);
    const go = (x: number): void => his.forEach((u, i) => { u.pos.x = x + (i % 5) * 14; });
    const hit = (): boolean => forceInput(world, f).stretches.some((s) => s.id >= 0 && s.attacked);
    thinkGroups(world, f);
    thinkForce(world, f);
    expect(hit()).toBe(false);
    go(1500);
    expect(hit()).toBe(true);
    expect(hit()).toBe(true); // (he stays inside until he goes, dies, or the line lies behind him)
    go(1850);
    expect(hit()).toBe(false);
    // (the line forward of him, he where he was at the last look: the ledger knows him at that place and not as one who came in)
    go(1500);
    for (const u of his) f.forcePlan!.enemyAt![u.id].p = { x: u.pos.x, z: u.pos.z };
    expect(hit()).toBe(false);
    // (known all along, only too far from any stretch for the ledger until the line came near: no break-in; never seen before and found there: one)
    f.forcePlan!.enemyAt = {};
    f.forcePlan!.far = his.map((u) => u.id);
    expect(hit()).toBe(false);
    f.forcePlan!.enemyAt = {};
    f.forcePlan!.far = [];
    expect(hit()).toBe(true);
  });
  it('who came in keeps the mark while the line is cut anew behind him and swings back, until he walks back himself; a line that comes over men who stand marks none', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    const f = world.factions[0];
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    body(world, 1, 'infantry', { x: 1850, z: 1480 }, 10);
    const his = [...world.units.values()].filter((u) => u.owner === 1);
    const go = (x: number): void => his.forEach((u, i) => { u.pos.x = x + (i % 5) * 14; });
    thinkGroups(world, f);
    thinkForce(world, f);
    /** The cut moved as a whole, as sectors.recut would lay it. */
    const line = (dx: number): void => { for (const s of sectorsOf(f)) { s.a.x += dx; s.b.x += dx; } };
    /** Who of them is marked, and is the stretch attacked: judged without what was open before. */
    const look = (): [number, boolean] => {
      f.forcePlan!.entered = {};
      const attacked = forceInput(world, f).stretches.some((s) => s.id >= 0 && !!s.attacked);
      return [his.filter((u) => f.forcePlan!.enemyAt![u.id]?.in).length, attacked];
    };
    expect(look()).toEqual([0, false]);
    go(1500);
    expect(look()).toEqual([10, true]);
    line(-450); // (behind him: he stands before our line and is no break-in, but he came in)
    expect(look()).toEqual([10, false]);
    line(450);
    expect(look()).toEqual([10, true]);
    // (he walks back while the line lies behind him: past where he came in he is out, and the line that swings forward finds one who never came)
    line(-450);
    look();
    go(1900);
    expect(look()).toEqual([0, false]);
    line(450);
    look();
    line(500); // (over men who stand)
    expect(sectorsOf(f).every((x) => Math.min(x.a.x, x.b.x) > 1956)).toBe(true);
    expect(look()).toEqual([0, false]);
  });
  it('the line behind our own forward troops needs nobody; a body that slips through has it held again, few men or many, at the same look', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    const f = world.factions[0];
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    body(world, 1, 'infantry', { x: 2300, z: 1480 }, 10);
    const his = [...world.units.values()].filter((u) => u.owner === 1);
    const go = (who: typeof his, x: number): void => who.forEach((u, i) => { u.pos.x = x + (i % 5) * 14; });
    thinkGroups(world, f);
    thinkForce(world, f);
    const m = f.forcePlan!;
    const line = () => forceInput(world, f).stretches.filter((s) => s.id >= 0);
    const all = (row: string): void => { for (const g of Object.keys(m.given)) m.given[Number(g)] = row; };
    // (those who hold the line are not before it, wherever they stand)
    all('hold:1');
    expect(line().every((s) => !s.passed && s.floor > 0)).toBe(true);
    all('attack:2:0');
    expect(line().length).toBeGreaterThan(0);
    expect(line().every((s) => s.passed && s.floor === 0 && s.hold === 0)).toBe(true);
    // two men behind it: no break-in, but ground that wants somebody
    go(his.slice(0, 2), 1600);
    expect(line().some((s) => !s.passed && s.floor > 0 && !s.attacked)).toBe(true);
    // ten: entered, held and to be had back
    go(his, 2300);
    expect(line().every((s) => s.passed)).toBe(true);
    go(his, 1500);
    const now = forceInput(world, f);
    expect(now.stretches.some((s) => s.id >= 0 && s.attacked && !s.passed && s.hold > 0)).toBe(true);
    expect((now.entered ?? []).length).toBeGreaterThan(0);
  });
  it('it begins only over ground that is in sight, and does not end because sight does', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    const f = world.factions[0];
    for (const z of [1100, 1500, 1900]) body(world, 0, 'infantry', { x: 2000, z }, 15);
    thinkGroups(world, f);
    thinkForce(world, f);
    const m = f.forcePlan!;
    for (const g of Object.keys(m.given)) m.given[Number(g)] = 'attack:2:0';
    const ids = forceInput(world, f).stretches.filter((s) => s.passed).map((s) => s.id);
    expect(ids.length).toBeGreaterThan(0);
    // (fog, and nobody has looked yet)
    (world.config as { infoMode: string }).infoMode = 'fog';
    expect(forceInput(world, f).stretches.filter((s) => s.passed).map((s) => s.id)).toEqual(ids);
    m.passed = [];
    expect(forceInput(world, f).stretches.some((s) => s.passed)).toBe(false);
  });
  it('a body that stands forward before our line is offered as a smaller blow; nobody forward, none', () => {
    const fw = (inp: ReturnType<typeof forceInput>) => inp.options.filter((o) => o.forward);
    const some = fw(war([{ at: { x: 1850, z: 1480 }, n: 10 }]));
    expect(some.length).toBeGreaterThan(0);
    expect(Math.abs(some[0].ground!.x - 1878)).toBeLessThan(60);
    expect(fw(war([])).length).toBe(0);
  });
});
