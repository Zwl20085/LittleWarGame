import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import type { Command, CommandOutcome } from '../src/sim/commands';
import { applySetDirective } from '../src/sim/commands/directive';
import { applyDrawn } from '../src/sim/commands/drawn';
import { applyGroupTask } from '../src/sim/commands/groups';
import { auditGroups, groupOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from '../src/sim/groups/contracts';
import { GROUP_EXEC } from '../src/sim/groups/groupExec';
import { thinkPlayerOrders } from '../src/sim/groups/playerOrders';
import type { Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 the player's drawn commands in the structure of battle groups (src/sim/groups/playerOrders.ts). */
const data = loadGameData();
const W = 6000;
const D = 3000;
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5000, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_orders60', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

let match: Match;
let world: World;
const put = (owner: number, id: string, p: V2): Unit => world.spawnUnit(owner, id, p, world.factions[owner].fronts[0].id, {});
const body = (id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => put(0, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }));
const think = (): void => { const f = world.factions[0]; thinkGroups(world, f); thinkPlayerOrders(world, f); };
type Drawn = Parameters<typeof applyDrawn>[2];
const run = (c: Command): CommandOutcome => applyDrawn(match, world.factions[0], c as Drawn);
const arrowsOn = (): { id: number; force: number; state: string; level?: string }[] => world.factions[0].command.tasks.list.filter((t) => t.kind === 'axis' && t.manual).map((t) => ({ id: t.id, force: t.force?.length ?? 0, state: t.state, level: t.level }));

let a: Unit[];
let b: Unit[];
let far: Unit[];
let gA: BattleGroup;
let gB: BattleGroup;
let gFar: BattleGroup;

beforeEach(() => {
  COMMAND6_AB.on = true;
  match = emptyMatch(data, map, places, 1, 300, 1);
  world = match.world;
  Object.assign(world.factions[0], { p: 5000, m: 5000 });
  // two infantry groups side by side (1,300 m apart: two gatherings), a third far to the south-east
  a = body('infantry', { x: 1500, z: 400 }, 9);
  b = body('infantry', { x: 1500, z: 1700 }, 9);
  far = body('infantry', { x: 3200, z: 2800 }, 9);
  think();
  gA = groupOf(world, a[0])!;
  gB = groupOf(world, b[0])!;
  gFar = groupOf(world, far[0])!;
});
afterEach(() => { COMMAND6_AB.on = false; });

describe('the player\'s drawn commands and the battle groups', () => {
  it('an arrow: the groups near its tail attack along it, the nearest first; nobody near: refused; recall takes the tasks away', () => {
    expect(new Set([gA, gB, gFar]).size).toBe(3);
    // the tail between A and B is too far from both; at A it takes A; named units bring their whole group
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1500, z: 1050 }, { x: 2600, z: 1050 }] })).toEqual({ ok: false, reason: 'NO_FORCE' });
    expect(arrowsOn()).toEqual([]);
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2200, z: 500 }, { x: 2800, z: 450 }], unitIds: [b[3].id], level: 'high' })).toEqual({ ok: true });
    expect(gA.task).toBeNull();
    const [rec] = arrowsOn();
    expect(rec.force).toBe(9);
    expect([gB.task!.kind, gB.task!.byPlayer, gB.task!.level, gB.task!.opId, gB.task!.echelon, gB.task!.axis!.length]).toEqual(['attack', true, 2, rec.id, 0, 3]);
    expect(gB.task!.area.a).toEqual({ x: 2800, z: 450 });
    expect(gB.task!.area.depthM).toBe(GROUP_EXEC.areaMaxM);
    // A joins by a second command with its tail at A: a new arrow of its own
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2800, z: 450 }] })).toEqual({ ok: true });
    expect(gA.task!.kind).toBe('attack');
    expect(gB.task!.opId).toBe(rec.id); // B is far from that tail, and on a higher command
    expect(arrowsOn()).toHaveLength(2);
    // recall the first: B is free for the force plan, the record is gone
    expect(run({ type: 'cancelAttackArrow', taskId: rec.id })).toEqual({ ok: true });
    expect(gB.task).toBeNull();
    expect(world.factions[0].groups!.bound![gB.id]).toBeUndefined();
    expect(arrowsOn()).toHaveLength(1);
    expect(run({ type: 'cancelAttackArrow', taskId: rec.id })).toEqual({ ok: false, reason: 'NO_ORDER' });
    expect(auditGroups(world)).toEqual([]);
  });

  it('two commands want the same group: the level decides; at the same level the newer one; the old arrow without a group ends', () => {
    const tail = { x: 1520, z: 410 };
    expect(run({ type: 'drawAttackArrow', points: [tail, { x: 2800, z: 450 }], level: 'high' })).toEqual({ ok: true });
    const first = arrowsOn()[0].id;
    // a normal arrow does not take A from the high one
    expect(run({ type: 'drawAttackArrow', points: [tail, { x: 2800, z: 1200 }] })).toEqual({ ok: false, reason: 'NO_FORCE' });
    expect(gA.task!.opId).toBe(first);
    // a second high one does
    expect(run({ type: 'drawAttackArrow', points: [tail, { x: 2800, z: 1200 }], level: 'high' })).toEqual({ ok: true });
    const second = arrowsOn().find((x) => x.id !== first)!.id;
    expect(gA.task!.opId).toBe(second);
    think();
    expect(arrowsOn().map((x) => x.id)).toEqual([second]);
    // the level button: the same task, a new revision, the level on the group's task and on the binding
    const id = gA.task!.id;
    const rev = gA.task!.revision;
    expect(run({ type: 'setPriority', target: 'arrow', id: second, level: 'urgent' })).toEqual({ ok: true });
    expect([gA.task!.id, gA.task!.revision, gA.task!.level]).toEqual([id, rev + 1, 3]);
    expect(world.factions[0].groups!.bound![gA.id].level).toBe(3);
    // a line of normal level does not take it either (see the next test for a line that does)
    expect(run({ type: 'drawDefenceLine', points: [{ x: 1700, z: 300 }, { x: 1700, z: 700 }], template: 'trench1' })).toEqual({ ok: true });
    expect(gA.task!.kind).toBe('attack');
  });

  it('an arrow is done when its groups report done: the record leaves the board, the groups are the force plan\'s again; a task from the panel ends the binding', () => {
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1520, z: 410 }, { x: 2800, z: 450 }] })).toEqual({ ok: true });
    think();
    expect(arrowsOn()[0].state).toBe('forming');
    gA.state = 'engaged';
    think();
    expect(arrowsOn()[0].state).toBe('active');
    gA.state = 'blocked';
    think();
    expect(arrowsOn()[0].state).toBe('blocked');
    gA.state = 'done';
    think();
    expect(arrowsOn()).toEqual([]);
    expect(gA.task).toBeNull();
    // again; then the player gives the group a task of its own in the panel: the arrow has no group left and ends
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1520, z: 410 }, { x: 2800, z: 450 }] })).toEqual({ ok: true });
    expect(applyGroupTask(match, world.factions[0], { type: 'groupTask', groupId: gA.id, task: 'hold', pos: { x: 1400, z: 400 } })).toEqual({ ok: true });
    think();
    expect(arrowsOn()).toEqual([]);
    expect([gA.task!.kind, gA.task!.byPlayer]).toEqual(['hold', true]);
  });

  it('a defence line: the infantry groups near it hold it, each its own part, facing the side it was drawn for; cancel takes the tasks away', () => {
    // 1,300 m from z 400 to z 1700 at x 1700: two groups' worth (900 m each), A and B stand at its ends
    expect(run({ type: 'drawDefenceLine', points: [{ x: 1700, z: 400 }, { x: 1700, z: 1700 }], template: 'trench1' })).toEqual({ ok: true });
    const line = world.factions[0].drawn!.lines[0];
    expect([gA.task!.kind, gB.task!.kind, gFar.task]).toEqual(['hold', 'hold', null]);
    expect([gA.task!.byPlayer, gA.task!.level]).toEqual([true, 1]);
    expect(gA.task!.area).toEqual({ a: { x: 1700, z: 400 }, b: { x: 1700, z: 1050 }, depthM: GROUP_EXEC.areaMaxM });
    expect(gB.task!.area).toEqual({ a: { x: 1700, z: 1050 }, b: { x: 1700, z: 1700 }, depthM: GROUP_EXEC.areaMaxM });
    // away from the capital in the west: facing east
    expect(Math.abs(Math.cos(gA.task!.facing) - 1)).toBeLessThan(1e-6);
    think();
    expect(world.factions[0].groups!.bound![gA.id]).toEqual({ kind: 'line', id: line.id, level: 1 });
    expect(run({ type: 'setPriority', target: 'line', id: line.id, level: 'high' })).toEqual({ ok: true });
    expect([gA.task!.level, gB.task!.level, gA.task!.revision]).toEqual([2, 2, 1]);
    expect(run({ type: 'cancelDefenceLine', lineId: line.id })).toEqual({ ok: true });
    expect([gA.task, gB.task]).toEqual([null, null]);
    expect(world.factions[0].groups!.bound).toEqual({});
  });

  it('never OK and nothing: what the new structure does not obey yet is refused; with the switch off everything is as before', () => {
    const f = world.factions[0];
    expect(applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', axis: { x: 3000, z: 1500 } })).toEqual({ ok: false, reason: 'NOT_CONNECTED' });
    expect(run({ type: 'drawDefenceLine', points: [{ x: 1700, z: 400 }, { x: 1700, z: 800 }], template: 'trench1' })).toEqual({ ok: true });
    expect(run({ type: 'assignLineEngineers', lineId: f.drawn!.lines[0].id, unitIds: [a[0].id] })).toEqual({ ok: false, reason: 'NOT_CONNECTED' });
    COMMAND6_AB.on = false;
    expect(applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', axis: { x: 3000, z: 1500 } }).ok).toBe(true);
    expect(run({ type: 'assignLineEngineers', lineId: f.drawn!.lines[0].id, unitIds: [a[0].id] })).toEqual({ ok: false, reason: 'NO_ENGINEER' });
  });
});
