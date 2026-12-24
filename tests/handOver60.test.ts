import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type Area, type BattleGroup, type GroupTask } from '../src/sim/groups/contracts';
import { FORCE, newPlanMemory, type PlanMemory } from '../src/sim/groups/forcePlan';
import { stepGroups } from '../src/sim/groups/groupExec';
import { handOver } from '../src/sim/groups/handOver';
import { step, type Match } from '../src/sim/sim';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 leaving ground (groups/handOver.ts): groups that go back together cover each other in turn; a group is relieved on its
 * stretch before it leaves. The table is made by hand here; register, executor and units are the real ones, in real steps.
 */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 500, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_hand60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [], rivers: [] });
let match: Match;
let world: World;
const line = (x: number, i: number): Area => ({ a: { x, z: 200 + i * 700 }, b: { x, z: 600 + i * 700 }, depthM: 150 });
const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const body = (owner: number, c: V2, n = 9): void => { for (let i = 0; i < n; i++) world.spawnUnit(owner, 'infantry', { x: c.x + (i % 3) * 14, z: c.z + Math.floor(i / 3) * 14 }, world.factions[owner].fronts[0].id, {}).ammo = 1; };
const task = (id: number, area: Area, kind: GroupTask['kind'] = 'hold', revision = 1): GroupTask => ({ id, revision, kind, area, facing: 0, level: 1, byPlayer: false });

/** The part of forcePlanInput.thinkForce that writes the table into the register. */
const told: Record<number, string> = {};
function write(m: PlanMemory, plan: Map<number, GroupTask>): void {
  const groups = groupsOf(world, 0);
  const reg = (m.regIds ??= {});
  const table = handOver(groups, plan, m);
  for (const g of groups) {
    const t = table.get(g.id);
    if (!t || told[g.id] === `${t.id}:${t.revision}`) continue;
    told[g.id] = `${t.id}:${t.revision}`;
    const { id, revision: _r, ...rest } = t;
    setTask(world, g, reg[id] === undefined ? rest : { ...rest, id: reg[id] });
    reg[id] ??= g.task!.id;
  }
}
const groupAt = (p: V2): BattleGroup => [...groupsOf(world, 0)].sort((a, b) => dist(a.centre, p) - dist(b.centre, p))[0];

/** One second: the table, the executor, the units (the side's own plan is kept out: it is the table here). */
function second(m: PlanMemory, plan: Map<number, GroupTask>): void {
  write(m, plan);
  stepGroups(world, groupsOf(world, 0));
  COMMAND6_AB.on = true;
  for (const g of groupsOf(world, 0)) if (g.task) g.task.byPlayer = true; // (the plan inside the step leaves them alone)
  for (let k = 0; k < world.tickHz; k++) step(match);
  for (const g of groupsOf(world, 0)) if (g.task) g.task.byPlayer = false;
}

beforeEach(() => {
  COMMAND6_AB.on = true;
  for (const k of Object.keys(told)) delete told[Number(k)];
  match = emptyMatch(data, map, places, 1, 1200, 1);
  world = match.world;
});
afterEach(() => { COMMAND6_AB.on = false; });

const row = (n: number, x: number): BattleGroup[] => {
  for (let i = 0; i < n; i++) body(0, mid(line(x, i)));
  world.spatial.rebuild(world.aliveUnits);
  thinkGroups(world, world.factions[0]);
  return Array.from({ length: n }, (_, i) => groupAt(mid(line(x, i))));
};

describe('groups that go back together', () => {
  it('every second one goes, the others hold until those stand; then they go past them; in the end all hold the new line', () => {
    const gs = row(4, 2600);
    expect(new Set(gs).size).toBe(4);
    const m = newPlanMemory();
    m.seq = 100;
    const front = new Map(gs.map((g, i) => [g.id, task(i + 1, line(2600, i))]));
    for (let s = 0; s < 60 && !gs.every((g) => g.state === 'ready'); s++) second(m, front);
    expect(gs.map((g) => g.state)).toEqual(['ready', 'ready', 'ready', 'ready']);
    // 1,200 m farther back
    const back = new Map(gs.map((g, i) => [g.id, task(i + 1, line(1400, i), 'hold', 2)]));
    let turns = 0;
    let was = -1;
    let alone = 0;
    let s = 0;
    for (; s < 900; s++) {
      second(m, back);
      if (!m.back) { if (gs.every((g) => g.task!.kind === 'hold' && g.task!.area.a.x === 1400 && g.state === 'ready')) break; continue; }
      if (m.back.turn !== was) { was = m.back.turn; turns++; }
      // somebody always covers: while one group is on its way at least one other stands with a task to hold or on the ground it went to
      const going = gs.filter((g) => g.state === 'moving' || g.state === 'gathering');
      if (going.length > 2) alone++;
      // and the half that covers is never told to go
      for (const g of gs) if (m.back.half[g.id] !== undefined && m.back.half[g.id] !== m.back.turn) expect(g.task!.kind).toBe('hold');
    }
    expect(s).toBeLessThan(900);
    expect(alone).toBe(0); // (never more than two of the four on the way)
    expect(turns).toBeGreaterThanOrEqual(3);
    for (const [i, g] of gs.entries()) expect(dist(g.centre, mid(line(1400, i)))).toBeLessThan(250);
    expect(m.back).toBeUndefined();
  }, 120_000);

  it('one group alone goes at once; ground beside or in front is no going back; a group that is turned or spent waits for nobody', () => {
    const gs = row(3, 2600);
    const m = newPlanMemory();
    m.seq = 100;
    write(m, new Map(gs.map((g, i) => [g.id, task(i + 1, line(2600, i))])));
    const one = new Map(gs.map((g, i) => [g.id, task(i + 1, line(i === 0 ? 1400 : 2600, i), 'hold', i === 0 ? 2 : 1)]));
    expect(handOver(gs, one, m)).toEqual(one);
    const ahead = new Map(gs.map((g, i) => [g.id, task(i + 1, line(3400, i), 'hold', 2)]));
    expect(handOver(gs, ahead, m)).toEqual(ahead);
    expect(m.back).toBeUndefined();
    gs[0].state = 'spent';
    const all = new Map(gs.map((g, i) => [g.id, task(i + 1, line(1400, i), 'hold', 2)]));
    const t = handOver(gs, all, m);
    expect(t.get(gs[0].id)).toEqual(all.get(gs[0].id)); // (it goes with the plan's own task)
    expect([t.get(gs[1].id)?.kind, t.get(gs[2].id)]).toEqual(['withdraw', undefined]);
    expect(t.get(gs[1].id)!.area.a.x).toBeCloseTo(2600 - FORCE.fallbackM, 3);
    expect(JSON.parse(JSON.stringify(m))).toEqual(m);
  });
});

describe('relief in place', () => {
  it('the group leaves when the one that comes stands on the stretch, and not before', () => {
    body(0, mid(line(2600, 1)));
    body(0, { x: 1500, z: 1100 });
    world.spatial.rebuild(world.aliveUnits);
    thinkGroups(world, world.factions[0]);
    const old = groupAt(mid(line(2600, 1)));
    const next = groupAt({ x: 1500, z: 1100 });
    expect(old).not.toBe(next);
    const m = newPlanMemory();
    m.seq = 100;
    const rear: Area = { a: { x: 1500, z: 1100 }, b: { x: 1500, z: 1100 }, depthM: 300 };
    const before = new Map([[old.id, task(1, line(2600, 1))], [next.id, task(2, rear, 'reserve')]]);
    for (let s = 0; s < 60 && old.state !== 'ready'; s++) second(m, before);
    const after = new Map([[old.id, task(2, rear, 'reserve')], [next.id, task(1, line(2600, 1))]]);
    let left = -1;
    for (let s = 0; s < 500 && left < 0; s++) {
      const stood = next.task!.id === m.regIds![1] && (next.state === 'ready' || next.state === 'engaged');
      second(m, after);
      if (old.task!.kind !== 'hold') { left = s; expect(stood).toBe(true); expect(dist(next.centre, mid(line(2600, 1)))).toBeLessThan(250); }
    }
    expect(left).toBeGreaterThan(20);
  }, 120_000);

  it('turned, spent or cut it goes at once; so do two that relieve each other; nobody waits for a stretch that is given up', () => {
    const gs = row(3, 2600);
    const m = newPlanMemory();
    m.seq = 100;
    write(m, new Map(gs.map((g, i) => [g.id, task(i + 1, line(2600, i))])));
    for (const g of gs) g.state = 'ready';
    const [a, b, c] = gs;
    const chain = new Map([[a.id, task(9, line(3400, 0), 'attack')], [b.id, task(1, line(2600, 0))], [c.id, task(2, line(2600, 1))]]);
    // c leaves its stretch to nobody and goes; b waits for c, a for b
    const t = handOver(gs, chain, m);
    expect([t.has(a.id), t.has(b.id), t.has(c.id)]).toEqual([false, false, true]);
    for (const s of ['spent', 'cut', 'blocked'] as const) { a.state = s; expect(handOver(gs, chain, m).has(a.id)).toBe(true); }
    a.state = 'ready';
    const swap = new Map([[a.id, task(2, line(2600, 1))], [b.id, task(1, line(2600, 0))], [c.id, task(3, line(2600, 2))]]);
    expect(handOver(gs, swap, m)).toEqual(swap);
  });
});
