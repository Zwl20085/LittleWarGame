import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { forceInput, thinkForce } from '../src/sim/groups/forcePlanInput';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 the force plan in the world (groups/forcePlanInput.ts): the table reaches the register, whole and steady. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2600, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_force60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
const body = (world: World, owner: number, id: string, c: V2, n: number): void => { for (let i = 0; i < n; i++) world.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, world.factions[owner].fronts[0].id, {}); };

beforeEach(() => { COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; });

describe('the force plan in the world', () => {
  it('off: nothing. On: every group of the side has a task from the table, and a second look changes none', () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    for (const z of [600, 1200, 1800, 2400]) body(world, 0, 'infantry', { x: 1500, z }, 20);
    body(world, 1, 'infantry', { x: 2600, z: 1500 }, 10);
    const f = world.factions[0];
    COMMAND6_AB.on = false;
    expect(thinkForce(world, f)).toBeNull();
    COMMAND6_AB.on = true;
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
    // the look ran without the old fronts: stretches with lasting ids, the enemy entered by sight, the memory on the faction as plain data
    const again = forceInput(world, f);
    expect(again.stretches.length).toBeGreaterThan(0);
    expect([...thinkForce(world, f)!.tasks.values()].some((t) => t.kind === 'hold' || t.kind === 'screen' || t.kind === 'attack')).toBe(true);
    expect(again.stretches.map((s) => s.id)).toEqual(forceInput(world, f).stretches.map((s) => s.id));
    expect(again.events).toEqual([]);
    expect(f.forcePlan).toBeDefined();
    expect(JSON.stringify(JSON.parse(JSON.stringify(f.forcePlan)))).toBe(JSON.stringify(f.forcePlan));
    expect(f.forcePlan!.wish!.infantry).toBeGreaterThan(0);
    expect(world.unitsOf(0).every((u) => u.intent === undefined || u.intent === null)).toBe(true);
  });
});
