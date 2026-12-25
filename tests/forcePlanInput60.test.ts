import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { forceInput, homeAlarm, thinkForce, type HomeSight } from '../src/sim/groups/forcePlanInput';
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
    expect(f.forcePlan!.wish!.infantry).toBeGreaterThan(0);
  });
});

describe('the home alarm ends by an event', () => {
  const u = (id: number, d: number): HomeSight => ({ id, pos: { x: d, z: 0 }, d, worth: 100 });
  it('raised by a body at the capital; a step over the radius ends nothing; dead, gone beyond the forecast distance, or its last place seen empty does', () => {
    // (no body: three units near, nothing raised)
    expect(homeAlarm({}, [u(1, 300), u(2, 300)], false, 500, 1500)).toEqual({});
    let a = homeAlarm({}, [u(1, 300), u(2, 300), u(3, 300), u(4, 900)], true, 500, 1500);
    expect(Object.keys(a)).toEqual(['1', '2', '3']);
    // (they step out of the radius and in again, the body no longer counts as one: the alarm stands, nobody new joins)
    for (const d of [520, 480, 700, 495]) a = homeAlarm(a, [u(1, d), u(2, d), u(3, d), u(4, 400)], false, 500, 1500);
    expect(Object.keys(a)).toEqual(['1', '2', '3']);
    // (out of sight, the last place not seen: still there as far as we know)
    a = homeAlarm(a, [{ ...u(1, 495), d: -1 }, u(2, 495), u(3, 495)], false, 500, 1500);
    expect(Object.keys(a)).toEqual(['1', '2', '3']);
    // (1 is dead or its place is seen empty: not in the list; 2 is seen beyond the forecast distance; 3 stays)
    a = homeAlarm(a, [u(2, 1600), u(3, 495)], false, 500, 1500);
    expect(Object.keys(a)).toEqual(['3']);
    expect(homeAlarm(a, [], false, 500, 1500)).toEqual({});
  });
});

describe('two capitals close to one another', () => {
  // (960 m apart, as on the smallest map: the enemy's base lies within homeM of ours)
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
