import { describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, setTask } from '../src/sim/groups/battleGroups';
import { COMMAND_TICKS, commandPart, lookCommand, orderCommand } from '../src/sim/groups/command6';
import { orderForce, takeForce } from '../src/sim/groups/forcePlanInput';
import { takeStaff } from '../src/sim/staff';
import type { Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 6.0 LOOK AND ORDER (groups/command6.ts): the order is given a fixed number of ticks after the look, to the groups as they are then. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2600, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_ticks60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
const scene = (own = 20): World => {
  const world = emptyMatch(data, map, places, 1, 300, 1).world;
  for (const z of [600, 1200, 1800, 2400]) for (let i = 0; i < own; i++) world.spawnUnit(0, 'infantry', { x: 1500 + (i % 5) * 14, z: z + Math.floor(i / 5) * 14 }, {});
  for (let i = 0; i < 6; i++) world.spawnUnit(1, 'infantry', { x: 2600 + i * 14, z: 1500 }, {});
  world.spatial.rebuild(world.aliveUnits);
  return world;
};

/** The first thing of the order: the staff's answer comes in. */
const take = (world: World, f: Faction): void => takeForce(world, f, takeStaff(world, f)!);

describe('look and order', () => {
  it('each side looks and orders once a second, in this order and at this distance, and no two sides share a tick', () => {
    const at = new Map<number, string>();
    for (let t = 100; t < 120; t++) for (let f = 0; f < 4; f++) {
      const part = commandPart(t, 20, f);
      if (!part) continue;
      expect(at.has(t)).toBe(false);
      at.set(t, `${f}:${part}`);
      if (part === 'look') expect(commandPart(t + COMMAND_TICKS.order - COMMAND_TICKS.look, 20, f)).toBe('order');
    }
    expect(at.size).toBe(8);
    // (none in the ticks of the once-a-second work and of the sight)
    expect([0, 10].some((t) => at.has(100 + t))).toBe(false);
    // (nor in those of the front field: sim.step)
    expect([33, 38].some((t) => at.has(100 + (t % 20)))).toBe(false);
  });

  it('the look tells nobody; the order waits as plain data and is given once', () => {
    const world = scene();
    const f = world.factions[0];
    lookCommand(world, f);
    const groups = groupsOf(world, 0);
    expect(groups.length).toBeGreaterThan(2);
    expect(groups.every((g) => g.task === null)).toBe(true);
    expect(f.forcePlan!.written).toBeUndefined();
    take(world, f);
    expect(groups.every((g) => g.task === null)).toBe(true);
    const written = f.forcePlan!.written!;
    expect(written.tasks.length).toBe(groups.length);
    expect(JSON.parse(JSON.stringify(written))).toEqual(JSON.parse(JSON.stringify(structuredClone(written))));
    orderCommand(world, f);
    expect(groups.every((g) => g.task !== null)).toBe(true);
    expect(f.forcePlan!.written).toBeUndefined();
  });

  it('a group that is gone by then has no order, and one the player has taken keeps his', () => {
    const world = scene();
    const f = world.factions[0];
    lookCommand(world, f);
    const [gone, taken, ...rest] = [...groupsOf(world, 0)];
    f.groups!.list = f.groups!.list.filter((g) => g.id !== gone.id);
    f.groups!.rev++;
    setTask(world, taken, { kind: 'hold', area: { a: { x: 700, z: 900 }, b: { x: 700, z: 1000 }, depthM: 100 }, facing: 0, level: 2, byPlayer: true });
    take(world, f);
    const his = JSON.stringify(taken.task);
    orderForce(world, f);
    expect(gone.task).toBeNull();
    expect(f.forcePlan!.told?.[gone.id]).toBeUndefined();
    expect(JSON.stringify(taken.task)).toBe(his);
    expect(rest.length > 0 && rest.every((g) => g.task !== null && !g.task.byPlayer)).toBe(true);
  });

  it('an operation whose place is ours by then is not begun', () => {
    const world = scene(40);
    const f = world.factions[0];
    lookCommand(world, f);
    take(world, f);
    const w = f.forcePlan!.written!;
    expect(w.op).not.toBeNull();
    const first = w.op!.groups[0];
    expect(w.tasks.some(([id]) => id === first)).toBe(true);
    world.objectives[w.op!.option - 1].owner = 0;
    orderForce(world, f);
    const by = new Map(groupsOf(world, 0).map((g) => [g.id, g]));
    for (const id of w.op!.groups) expect(by.get(id)!.task).toBeNull();
  });
});
