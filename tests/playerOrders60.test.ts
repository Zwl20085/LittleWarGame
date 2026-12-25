import { autoCommandActive, autoResumeAt, autoResumeS } from '../src/sim/directive';
import { thinkDirective } from '../src/sim/groups/doctrineInput';
import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import type { Command, CommandOutcome } from '../src/sim/commands';
import { applySetDirective } from '../src/sim/commands/directive';
import { applyDrawn } from '../src/sim/commands/drawn';
import { applyGroupTask } from '../src/sim/commands/groups';
import { auditGroups, groupOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { type BattleGroup } from '../src/sim/groups/contracts';
import { GROUP_EXEC } from '../src/sim/groups/groupExec';
import { ARROW6, thinkPlayerOrders } from '../src/sim/groups/playerOrders';
import { attackAxes } from '../src/sim/drawnOrders';
import { strengthAt } from '../src/sim/strength';
import { applyFocus, applyUnitOrder } from '../src/sim/commands/units';
import { step, type Match } from '../src/sim/sim';
import { jobOf } from '../src/sim/structures';
import { directivePrefer } from '../src/sim/groups/directiveInput';
import type { OpOption, Stretch } from '../src/sim/groups/forcePlan';
import type { Directive, Unit } from '../src/sim/types';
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
const put = (owner: number, id: string, p: V2): Unit => world.spawnUnit(owner, id, p, {});
const body = (id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => put(0, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }));
const think = (): void => { const f = world.factions[0]; thinkGroups(world, f); thinkPlayerOrders(world, f); };
type Drawn = Parameters<typeof applyDrawn>[2];
const run = (c: Command): CommandOutcome => applyDrawn(match, world.factions[0], c as Drawn);
const arrowsOn = (): { id: number; force: number; state: string; level?: string }[] => world.factions[0].command.tasks.list.map((t) => ({ id: t.id, force: t.force?.length ?? 0, state: t.state, level: t.level }));

let a: Unit[];
let b: Unit[];
let far: Unit[];
let gA: BattleGroup;
let gB: BattleGroup;
let gFar: BattleGroup;

beforeEach(() => {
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

describe('the player\'s drawn commands and the battle groups', () => {
  it('an arrow: named units bring their whole group; none named: the nearest free group, sized by the force plan; recall takes the tasks away', () => {
    expect(new Set([gA, gB, gFar]).size).toBe(3);
    // named units bring their whole group
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2200, z: 500 }, { x: 2800, z: 450 }], unitIds: [b[3].id], level: 'high' })).toEqual({ ok: true });
    expect(gA.task).toBeNull();
    const [rec] = arrowsOn();
    expect(rec.force).toBe(9);
    expect([gB.task!.kind, gB.task!.byPlayer, gB.task!.level, gB.task!.opId, gB.task!.echelon, gB.task!.axis!.length]).toEqual(['attack', true, 2, rec.id, 0, 3]);
    expect(gB.task!.area.a).toEqual({ x: 2800, z: 450 });
    expect(gB.task!.area.depthM).toBe(GROUP_EXEC.areaMaxM);
    // no units named, the tail at A, no enemy known at the tip: one group, the nearest that has no task of the player's
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1600, z: 450 }, { x: 2800, z: 450 }] })).toEqual({ ok: true });
    expect(gA.task!.kind).toBe('attack');
    expect(gA.task!.echelon).toBe(0);
    expect(gFar.task).toBeNull();
    expect(gB.task!.opId).toBe(rec.id);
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
    // a normal arrow with A's units named does not take A from the high one
    expect(run({ type: 'drawAttackArrow', points: [tail, { x: 2800, z: 1200 }], unitIds: [a[0].id] })).toEqual({ ok: false, reason: 'NO_FORCE' });
    expect(gA.task!.opId).toBe(first);
    // a second high one does
    expect(run({ type: 'drawAttackArrow', points: [tail, { x: 2800, z: 1200 }], unitIds: [a[0].id], level: 'high' })).toEqual({ ok: true });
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

  it.each(['done', 'blocked'] as const)('two groups under one arrow go one behind the other: the second waits for its go until the first is through, or can go no further (%s); gone stays gone', (end) => {
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1500, z: 420 }, { x: 2800, z: 420 }], unitIds: [a[0].id, b[0].id] })).toEqual({ ok: true });
    const [one, two] = [gA, gB].sort((p, q) => p.task!.echelon! - q.task!.echelon!);
    expect([one.task!.echelon, one.task!.go, two.task!.echelon, two.task!.go]).toEqual([0, undefined, 1, false]);
    for (const s of ['ready', 'moving', 'engaged'] as const) { one.state = s; think(); expect(two.task!.go).toBe(false); }
    one.state = end;
    think();
    expect(two.task!.go).toBe(true);
    const id = arrowsOn().at(-1)!.id;
    one.state = 'engaged';
    expect(run({ type: 'setPriority', target: 'arrow', id, level: 'high' })).toEqual({ ok: true });
    think();
    expect(two.task!.go).toBe(true);
  });

  it('an arrow that names nobody competes by level too: it takes a group from a lower command of the player, not from one of its own level', () => {
    const tailB = { x: 1520, z: 1710 };
    expect(run({ type: 'drawAttackArrow', points: [tailB, { x: 2800, z: 1700 }], unitIds: [b[0].id] })).toEqual({ ok: true });
    const low = gB.task!.opId;
    // a task from the panel on A, of normal level
    expect(applyGroupTask(match, world.factions[0], { type: 'groupTask', groupId: gA.id, task: 'hold', pos: { x: 1500, z: 400 } })).toEqual({ ok: true });
    // a high arrow with its tail at B, nobody named: B is nearest and on a lower command: taken
    expect(run({ type: 'drawAttackArrow', points: [tailB, { x: 2800, z: 2000 }], level: 'high' })).toEqual({ ok: true });
    const high = gB.task!.opId;
    expect(high).not.toBe(low);
    expect([gB.task!.level, gA.task!.kind, gFar.task]).toEqual([2, 'hold', null]);
    // a second high arrow there, nobody named: B is on a command of its own level and stays; the nearest free one comes
    // (A, on the normal task from the panel), not the group far away
    expect(run({ type: 'drawAttackArrow', points: [tailB, { x: 2800, z: 1400 }], level: 'high' })).toEqual({ ok: true });
    expect(gB.task!.opId).toBe(high);
    expect([gA.task!.kind, gA.task!.level]).toEqual(['attack', 2]);
    expect(gFar.task).toBeNull();
    // a normal one: A and B are held higher; the far group is the only free one
    expect(run({ type: 'drawAttackArrow', points: [tailB, { x: 2800, z: 1700 }] })).toEqual({ ok: true });
    expect([gB.task!.opId, gA.task!.level, gFar.task!.kind, gFar.task!.level]).toEqual([high, 2, 'attack', 1]);
    // and then nobody is free for another normal one
    expect(run({ type: 'drawAttackArrow', points: [tailB, { x: 2800, z: 1700 }] })).toEqual({ ok: false, reason: 'NO_FORCE' });
  });

  it('an arrow that names nobody never takes more than half of the groups; the record carries the ratio at its tip', () => {
    // a strong enemy at the tip: 2:1 would ask for everything
    for (let i = 0; i < 30; i++) put(1, 'infantry', { x: 2800 + (i % 6) * 15, z: 1650 + Math.floor(i / 6) * 15 });
    world.spatial.rebuild(world.aliveUnits);
    expect(strengthAt(world, 0, { x: 2800, z: 1700 }, ARROW6.tipM)).toBeGreaterThan(0);
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1520, z: 1710 }, { x: 2800, z: 1700 }] })).toEqual({ ok: true });
    // three infantry groups: one at most (half, rounded down, at least one), the nearest
    expect([gB.task?.kind, gA.task, gFar.task]).toEqual(['attack', null, null]);
    const [v] = attackAxes(world.factions[0]);
    expect(v.ratio).toBeGreaterThan(0);
    expect(v.ratio!).toBeLessThan(ARROW6.weakBelow);
    // named units are the player's own choice: no cap
    expect(run({ type: 'drawAttackArrow', points: [{ x: 1520, z: 1710 }, { x: 2800, z: 1700 }], unitIds: [a[0].id, b[0].id, far[0].id] })).toEqual({ ok: true });
    expect([gA.task?.kind, gB.task?.kind, gFar.task?.kind]).toEqual(['attack', 'attack', 'attack']);
    think();
    const views = attackAxes(world.factions[0]);
    expect(views).toHaveLength(1);
    expect(views[0].ratio!).toBeGreaterThan(v.ratio!);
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

  it('an arrow whose groups have no round left, or are all cut off, halts and says why; one that still can fire goes on', () => {
    const f = world.factions[0];
    const notes: string[] = [];
    const note = world.note.bind(world);
    world.note = ((o: number, key: string, ...r: unknown[]) => { notes.push(key); return (note as (...x: unknown[]) => void)(o, key, ...r); }) as typeof world.note;
    const arrow = (): void => { expect(run({ type: 'drawAttackArrow', points: [{ x: 1520, z: 410 }, { x: 2800, z: 450 }] })).toEqual({ ok: true }); think(); };
    arrow();
    a.slice(0, 4).forEach((u) => { u.ammo = 0; });
    think();
    expect(arrowsOn().length).toBe(1);
    a.forEach((u) => { u.ammo = 0; });
    think();
    expect(arrowsOn()).toEqual([]);
    expect(notes).toContain('log.axisNoAmmo');
    expect(gA.task).toBeNull();
    a.forEach((u) => { u.ammo = 1; });
    arrow();
    gA.state = 'cut';
    thinkPlayerOrders(world, f);
    expect(arrowsOn()).toEqual([]);
    expect(notes).toContain('log.axisCut');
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

  it('direct orders with the switch on (whole step): the unit obeys the player, and when the order is over it is back under its group\'s task', () => {
    const f = world.factions[0];
    expect(applyGroupTask(match, f, { type: 'groupTask', groupId: gA.id, task: 'hold', pos: { x: 1520, z: 420 } })).toEqual({ ok: true });
    const run = (s: number, until?: () => boolean): void => { for (let i = 0; i < s * world.tickHz && !until?.(); i++) step(match); };
    run(8);
    const u = a[4];
    expect(u.order6?.groupId).toBe(gA.id);
    const rev = gA.task!.revision;
    const dest = { x: u.pos.x + 260, z: u.pos.z + 120 };
    expect(applyUnitOrder(match, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: dest }, 0)).toEqual({ ok: true });
    run(4);
    expect(u.manual?.type).toBe('move');
    expect(u.act6?.p.kind).toBe('orders');
    // still a member, and the group's task is untouched by the order to one of its squads
    expect(groupOf(world, u)).toBe(gA);
    expect([gA.task!.byPlayer, gA.task!.revision]).toEqual([true, rev]);
    run(240, () => u.manual === null);
    expect(u.manual).toBeNull();
    const reached = Math.hypot(u.pos.x - dest.x, u.pos.z - dest.z);
    expect(reached).toBeLessThan(60);
    // back to its place under the group's task
    const inTask = (): boolean => !!u.order6 && Math.hypot(u.pos.x - (u.order6.area.a.x + u.order6.area.b.x) / 2, u.pos.z - (u.order6.area.a.z + u.order6.area.b.z) / 2) <= Math.hypot(u.order6.area.b.x - u.order6.area.a.x, u.order6.area.b.z - u.order6.area.a.z) / 2 + u.order6.area.depthM;
    run(240, () => u.act6?.p.kind !== 'orders' && inTask());
    expect(u.order6?.groupId).toBe(gA.id);
    expect(inTask()).toBe(true);
    // hold has no end of its own: `resume` gives the unit back
    expect(applyUnitOrder(match, { type: 'unitOrder', unitIds: [u.id], order: 'hold' }, 0)).toEqual({ ok: true });
    run(3);
    expect(u.manual?.type).toBe('hold');
    expect(applyUnitOrder(match, { type: 'unitOrder', unitIds: [u.id], order: 'resume' }, 0)).toEqual({ ok: true });
    expect(u.manual).toBeNull();
    // focus on an enemy that is known
    const foe = put(1, 'infantry', { x: u.pos.x + 200, z: u.pos.z });
    run(3);
    const r = applyFocus(match, { type: 'focus', unitIds: [u.id], targetId: foe.id }, 0);
    if (r.ok) { run(3); expect(u.act6?.p.kind).toBe('orders'); expect(groupOf(world, u)).toBe(gA); }
    else expect(r).toEqual({ ok: false, reason: 'STALE_TARGET' });
  });

  it('the direction named with a directive: the operation whose way in passes nearest (offensive), or the stretches there (defend); none without a direction or from the HQ', () => {
    const st = (id: number, z: number): Stretch => ({ id, area: { a: { x: 2000, z }, b: { x: 2000, z: z + 400 }, depthM: 200 }, facing: 0, floor: 0, hold: 1, enemy: 0, threat: 0 } as Stretch);
    const stretches = [st(1, 0), st(2, 400), st(3, 800), st(4, 1200)];
    const op = (id: number, z: number): OpOption => ({ id, kind: 'single', entry: { x: 2100, z }, axis: [{ x: 1900, z }, { x: 3000, z }], enemy: 1, worth: 1 } as OpOption);
    const options = [op(5, 200), op(6, 1000), { ...op(7, 2600), axis2: [{ x: 1900, z: 1500 }, { x: 3000, z: 1500 }] } as OpOption];
    const dir = (kind: Directive['kind'], axis: V2 | null, line: Directive['line'] = null, manual = true): Directive => ({ kind, axis, line, issuedAt: 0, manual });
    expect(directivePrefer(dir('offensive', { x: 2500, z: 950 }), options, stretches)).toEqual({ option: 6 });
    expect(directivePrefer(dir('advance', { x: 2500, z: 1550 }), options, stretches)).toEqual({ option: 7 }); // its second arm
    expect(directivePrefer(dir('defend', { x: 2000, z: 650 }), options, stretches)).toEqual({ stretches: [2, 3] }); // 50 m and 350 m from their middles
    expect(directivePrefer(dir('fortify', null, { a: { x: 2050, z: 900 }, b: { x: 2050, z: 1500 } }), options, stretches)).toEqual({ stretches: [3, 4, 2] });
    expect(directivePrefer(dir('defend', { x: 2000, z: 5000 }), options, stretches)).toEqual({ stretches: [4] }); // far from all: the nearest
    expect(directivePrefer(dir('offensive', null), options, stretches)).toBeUndefined();
    // (the HQ's own offensive names its doctrine's objective: doctrineInput.ts; its other kinds give none)
    expect(directivePrefer(dir('offensive', { x: 2500, z: 950 }, null, false), options, stretches)).toEqual(directivePrefer(dir('offensive', { x: 2500, z: 950 }), options, stretches));
    expect(directivePrefer(dir('defend', { x: 2050, z: 950 }, null, false), options, stretches)).toBeUndefined();
    expect(directivePrefer(dir('offensive', { x: 2500, z: 950 }), [], stretches)).toBeUndefined();
  });

  it('the countdown of the HQ card is true with the switch on: the player\'s directive stands for auto_resume_s, then the auto HQ takes the directive back', () => {
    const f = world.factions[0];
    (f as { isPlayer: boolean }).isPlayer = true;
    f.autoCommand = true;
    expect(applySetDirective(match, f, { type: 'setDirective', kind: 'defend' })).toEqual({ ok: true });
    expect([f.directive.kind, f.directive.manual, autoCommandActive(world, f)]).toEqual(['defend', true, false]);
    const due = autoResumeAt(world, f);
    expect(due - world.time).toBe(autoResumeS(world));
    world.tick = (Math.floor(due / 5) * 5 - 5) * world.tickHz;
    thinkDirective(world, f);
    expect([f.directive.kind, f.directive.manual]).toEqual(['defend', true]);
    world.tick = Math.ceil(due / 5) * 5 * world.tickHz;
    thinkDirective(world, f);
    // (the HQ's own choice by the same rules as an AI side's: here nothing calls for a defence)
    expect(f.directive.manual).toBe(false);
    expect(autoCommandActive(world, f)).toBe(true);
  });

  it('never OK and nothing: the directive is the force plan\'s input, named engineers go to the line\'s works', () => {
    const f = world.factions[0];
    expect(applySetDirective(match, f, { type: 'setDirective', kind: 'defend' })).toEqual({ ok: true });
    expect(f.directive.kind).toBe('defend');
    expect(run({ type: 'drawDefenceLine', points: [{ x: 1700, z: 400 }, { x: 1700, z: 800 }], template: 'trench1' })).toEqual({ ok: true });
    // engineers named to the line: recorded on it (a squad is no engineer), and the groups' works send them to a site
    const line = f.drawn!.lines[0];
    const eng = put(0, 'engineer', { x: 1520, z: 500 });
    think();
    expect(run({ type: 'assignLineEngineers', lineId: line.id, unitIds: [a[0].id] })).toEqual({ ok: false, reason: 'NO_ENGINEER' });
    expect(run({ type: 'assignLineEngineers', lineId: line.id, unitIds: [eng.id] })).toEqual({ ok: true });
    expect(line.engineers).toEqual([eng.id]);
    expect(groupOf(world, eng)).toBe(gA);
    for (let i = 0; i < 40 * world.tickHz && jobOf(world, eng) === null; i++) step(match);
    expect(jobOf(world, eng)).not.toBeNull();
    expect(line.state).not.toBe('planned');
    expect(applySetDirective(match, f, { type: 'setDirective', kind: 'offensive', axis: { x: 3000, z: 1500 } }).ok).toBe(true);
    expect(run({ type: 'assignLineEngineers', lineId: f.drawn!.lines[0].id, unitIds: [a[0].id] })).toEqual({ ok: false, reason: 'NO_ENGINEER' });
  });
});
