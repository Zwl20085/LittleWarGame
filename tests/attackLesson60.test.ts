import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import type { BattleGroup, GroupKind, GroupState } from '../src/sim/groups/contracts';
import { thinkGroups } from '../src/sim/groups/battleGroups';
import { newPlanMemory, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import { handWorld, planAndTell } from './helpers/command6';

/** 6.0: no attack that is over a few seconds after it was chosen (docs/ARCHITECTURE_6.md). The line runs north - south at x = 0, he is in the east. */
const W = 100;
const grp = (id: number, x: number, z: number): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x, z }, strength: 1, have: {}, refill: 1, merged: [] });
const stretch = (id: number): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 30, hold: W, enemy: W, threat: 0 });
const option = (id: number, z: number, enemy: number): OpOption => ({ id, kind: 'single', entry: { x: 0, z }, axis: [{ x: -100, z }, { x: 900, z }], ground: { x: 300, z }, enemy, worth: 1 });
const army = (n: number): BattleGroup[] => Array.from({ length: n }, (_, i) => grp(i + 1, -60, 200 + (i * 1700) / n));

describe('the lesson of an attack is about the men who stopped it', () => {
  /** An attack at 1 failed with ten groups' worth against five; `share` of those men stand on the way of 2 as well. */
  const next = (share: number, still = 5 * W): PlanMemory => {
    const m = newPlanMemory();
    m.failed = { 1: 5 * W };
    m.failedForce = { 1: 14 * W };
    m.failedWay = { 1: [[{ x: 0, z: 600 }, { x: 300, z: 600 }]] };
    const common: PlanInput['common'] = (p, q) => (p === q ? (p[0][2] === undefined ? still : 0) : p[0][2] === undefined ? still * share : 0);
    planAndTell(handWorld(), { owner: 0, now: 1, groups: army(18), stretches: [0, 1, 2, 3, 4].map(stretch), options: [option(2, 1000, 5 * W)], worth: () => W, common }, m);
    return m;
  };
  it('another objective behind the same men asks for the same clear step more; one with other men before it is free', () => {
    expect(next(1).op).toBeNull();
    expect(next(0).op?.option.id).toBe(2);
  });
  it('he is clearly fewer there than he was: the lesson is over', () => {
    expect(next(1, 2 * W).op?.option.id).toBe(2);
  });
});

describe('who is in the first echelon', () => {
  it('not who stands out before our line with the enemy between him and the entry', () => {
    const run = (barred: number) => {
      const groups = [...army(7), ...Array.from({ length: 8 }, (_, i) => grp(20 + i, 700, 900 + i * 40))];
      const m = newPlanMemory();
      const common: PlanInput['common'] = (p) => (p[0][2] !== undefined ? barred : 0);
      const p = planAndTell(handWorld(), { owner: 0, now: 1, groups, stretches: [0, 1, 2, 3, 4].map(stretch), options: [option(2, 1000, 5 * W)], worth: () => W, common: (a, b) => (a === b ? common(a, b) : 0) }, m);
      return p.main?.first[0].filter((id) => id >= 20).length ?? 0;
    };
    expect(run(0)).toBeGreaterThan(0);
    expect(run(5 * W)).toBe(0);
  });
  it('who was fed into it stays in it when he is stopped as well', () => {
    const groups = army(24);
    const m = newPlanMemory();
    const w = handWorld();
    let now = 0;
    const look = () => planAndTell(w, { owner: 0, now: ++now, groups, stretches: [0, 1, 2, 3, 4].map(stretch), options: [{ ...option(1, 1000, 3 * W), forward: true }], opAxis: { id: 1, enemy: 3 * W }, worth: () => W, frontage: () => 200 }, m);
    const stop = (ids: readonly number[]): void => { for (const id of ids) { const g = groups.find((x) => x.id === id)!; g.state = 'blocked'; g.reason = 'reason.group.outmatched'; g.stateAt = now + 0.5; } };
    const p = look();
    look();
    stop(p.main!.first[0]);
    look();
    look();
    const fed = groups.filter((g) => (m.given[g.id] ?? '').startsWith('feed:')).map((g) => g.id);
    expect(fed.length).toBeGreaterThan(1);
    stop([fed[0]]);
    for (let i = 0; i < 6; i++) { look(); expect(m.given[fed[0]]).toMatch(/^feed:/); }
  });
});

describe('a place nobody owns', () => {
  const data = loadGameData();
  const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'mid', pos: { x: 2300, z: 1500 }, kind: 'town', owner: -1 }, { id: 'east', pos: { x: 2600, z: 1500 }, kind: 'town', owner: 1 }];
  const map = labMap({ id: 'lab_lesson60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
  const see = () => {
    const world = emptyMatch(data, map, places, 1, 300, 1).world;
    for (const z of [1100, 1500, 1900]) for (let i = 0; i < 15; i++) world.spawnUnit(0, 'infantry', { x: 2000 + (i % 5) * 14, z: z + Math.floor(i / 5) * 14 }, {});
    for (let i = 0; i < 15; i++) world.spawnUnit(1, 'infantry', { x: 2700 + (i % 5) * 14, z: 1480 + Math.floor(i / 5) * 14 }, {});
    thinkGroups(world, world.factions[0]);
    thinkForce(world, world.factions[0]);
    return world;
  };
  it('is the objective of an attack under way until it is ours, not until fewer than a body of his are seen there', () => {
    const world = see();
    const f = world.factions[0];
    const m = f.forcePlan!;
    m.op = { option: { ...option(2, 1500, W), entry: { x: 2000, z: 1500 }, axis: [{ x: 1900, z: 1500 }, { x: 2300, z: 1500 }], ground: undefined }, phase: 'assault', since: 0, through: true } as PlanMemory['op'];
    const going = forceInput(world, f);
    expect([going.gone?.includes(2) ?? false, going.options.some((o) => o.id === 2)]).toEqual([false, true]);
    world.objectives[1].owner = 0;
    expect(forceInput(world, f).gone).toContain(2);
  });
  it('and one that is falling to us already is not chosen for one', () => {
    const world = see();
    const f = world.factions[0];
    world.objectives[1].owner = 1;
    const m = f.forcePlan!;
    m.op = null;
    const has = () => forceInput(world, f).options.some((o) => o.id === 2);
    const before = has();
    world.objectives[1].progress = { 0: 5 };
    expect([before, has()]).toEqual([true, false]);
  });
});
