import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadGameData } from '../src/data';
import { eligibleCapturer } from '../src/sim/capture';
import { beltStrength } from '../src/sim/beltLines';
import { newBay } from '../src/sim/fieldworks';
import { strengthAt } from '../src/sim/strength';
import { captureRoom, captureStand } from '../src/sim/captureStand';
import { reviewCapture, squadsNeeded } from '../src/sim/captureTask';
import { placeValue, thinkHighCommand, thinkOccupy } from '../src/sim/command';
import { runOperation as launchOperation } from '../src/sim/doctrine';
import { flankPoint, flankWay, goalStands } from '../src/sim/flankGoal';
import { FORMATION } from '../src/sim/formationTable';
import { captureDue, captureSlots } from '../src/sim/frontCapture';
import { recallDetachments } from '../src/sim/fronts';
import { thinkHomeDefence } from '../src/sim/homeguard';
import { behindLines, rearPlaces } from '../src/sim/rearSet';
import { CAPTURE_TASK, FLANK_GOAL, REAR_FORCE, REAR_SET, TASK_AB } from '../src/sim/rearTable';
import { REAR_TRACE, rearTraceOf } from '../src/sim/rearTrace';
import { drawCost, forceFor, partiesFor, rearOrder, thinkSecureRear } from '../src/sim/rearTask';
import { createMatch } from '../src/sim/sim';
import { createTaskBoard, liveTask, openTask, pruneTasks, rearSquad, setTask, standingTask, taskRests, type Task } from '../src/sim/tasks';
import type { Faction, Fort, Objective, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.2 the HQ task list, SECURE-REAR, capture contracts, graded safety and flank goals (docs/AI_DESIGN.md section 3). No game is run. */
const data = loadGameData();
let w: World;
let f: Faction;
const value = (o: Objective): number => placeValue(w, o);
const rearSquads = (): Unit[] => w.unitsOf(f.id).filter((u) => u.hp > 0 && rearSquad(f, u));
const parties = (): Task[] => f.command.tasks.list.filter((t) => t.kind === 'occupy' && t.owner === 'rear');
const pass = (seconds: number): void => { w.tick += Math.round(seconds * w.tickHz); };
const think = (): Set<string> => thinkSecureRear(w, f, value);
/** Leave one rear place open. */
function soleOpen(): void {
  const rear = rearPlaces(w, f, new Set());
  const only = w.objectives.find((o) => o.owner < 0 && rear.has(o.id))!;
  for (const o of w.objectives) if (o !== only) o.owner = 0;
}
const placeOf = (t: Task): Objective => w.objectives.find((o) => o.id === t.target)!;

beforeEach(() => {
  w = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 10 }).world;
  f = w.factions[0];
  for (const u of w.unitsOf(0)) { u.lastFiredAt = -1e3; u.lastDamagedAt = -1e3; u.ammo = 1; }
});
afterEach(() => {
  for (const k of Object.keys(TASK_AB) as (keyof typeof TASK_AB)[]) TASK_AB[k] = true;
  REAR_TRACE.on = false;
});

describe('task board', () => {
  const spec = { kind: 'occupy', target: 'a', pos: { x: 1, z: 2 }, value: 3, need: 2, owner: 'hq' } as const;
  it('opens, rests after a failure, goes on from other stand points, prunes', () => {
    const b = createTaskBoard();
    const t = openTask(b, spec, 10);
    expect([t.state, liveTask(b, 'a')]).toEqual(['proposed', t]);
    setTask(t, 'failed', 'unreachable');
    t.reviewAt = 100;
    expect([taskRests(b, 'a', 50), taskRests(b, 'a', 100), liveTask(b, 'a')]).toEqual([true, false, undefined]);
    const again = openTask(b, spec, 100);
    expect([again.id > t.id, again.standTry, b.list.length]).toEqual([true, 1, 1]);
    setTask(again, 'done');
    pruneTasks(b, () => true);
    expect(b.list).toEqual([]);
  });
  it('is plain data (it travels with the faction in the snapshot)', () => {
    think();
    expect(structuredClone(f.command.tasks)).toEqual(f.command.tasks);
  });
});

describe('what lies behind the line', () => {
  const hq = { x: 1000, z: 1000 };
  const line = [{ bearing: 0, depth: 800 }];
  it('is short of a front in its sector, and out to the open reach elsewhere', () => {
    expect(behindLines(hq, line, { x: 1500, z: 1000 }, false)).toBe(true);
    expect(behindLines(hq, line, { x: 1900, z: 1000 }, false)).toBe(false);
    expect(behindLines(hq, line, { x: 1000 - REAR_SET.openReachM + 10, z: 1000 }, false)).toBe(true);
    expect(behindLines(hq, line, { x: 1000 - REAR_SET.openReachM - 10, z: 1000 }, false)).toBe(false);
  });
  it('has hysteresis at the line and at the reach', () => {
    const p = { x: 1000 + 800, z: 1000 };
    expect([behindLines(hq, line, p, false), behindLines(hq, line, p, true)]).toEqual([false, true]);
    const q = { x: 1000 - REAR_SET.openReachM - 50, z: 1000 };
    expect([behindLines(hq, line, q, false), behindLines(hq, line, q, true)]).toEqual([false, true]);
  });
  it('includes places beyond the start radius and ones the enemy took behind us', () => {
    const rear = rearPlaces(w, f, new Set());
    const open = w.objectives.filter((o) => rear.has(o.id) && o.owner < 0);
    expect(open.length).toBeGreaterThan(0);
    expect(open.every((o) => dist(o.pos, w.hqPos(0)) > data.rules.territory!.initial_radius_m!)).toBe(true);
    open[0].owner = 1;
    expect(rearPlaces(w, f, new Set()).has(open[0].id)).toBe(true);
  });
});

describe('SECURE-REAR force', () => {
  it('has its floor and scales with the open places', () => {
    expect([forceFor(0), partiesFor(0), partiesFor(1), partiesFor(100)]).toEqual([REAR_FORCE.floorSquads, 0, 1, REAR_FORCE.maxParties]);
  });
  it('takes near places first, a dear one counting as nearer', () => {
    const o = (id: string, homeM: number, v: number): { id: string; homeM: number; value: number } => ({ id, homeM, value: v });
    expect(rearOrder([o('far', 1500, 2), o('near', 700, 2), o('town', 1000, 11)]).map((x) => x.id)).toEqual(['town', 'near', 'far']);
  });
  it('sends at least two squads at the very first HQ think, whatever cap a duel sets', () => {
    f.command.nextAt = 0;
    thinkHighCommand(w, f);
    expect(rearSquads().length).toBeGreaterThanOrEqual(REAR_FORCE.floorSquads);
    expect(parties().length).toBeGreaterThan(0);
    expect(standingTask(f.command.tasks, 'secureRear')!.state).toBe('active');
  });
  it('draws the nearest, and a fresh squad before one on the line', () => {
    const u = w.unitsOf(0).find((x) => x.def.id === 'infantry')!;
    const o = { pos: { x: u.pos.x + 900, z: u.pos.z } };
    u.behavior = 'advance';
    const line = drawCost(u, o, false);
    u.behavior = 'rally';
    expect(drawCost(u, o, false)).toBe(line - REAR_FORCE.freshBonusM);
    expect(drawCost(u, o, true)).toBeLessThan(line);
  });
  it('makes losses good, and frees the squads when the place is taken', () => {
    // One open place, so the small test army's force is not shared.
    soleOpen();
    think();
    const t = parties()[0];
    const mine = rearSquads().filter((u) => u.taskId === t.id);
    expect(mine.length).toBe(t.need);
    mine[0].hp = 0;
    pass(5);
    think();
    expect(rearSquads().filter((u) => u.taskId === t.id).length).toBe(t.need);
    placeOf(t).owner = 0;
    pass(5);
    think();
    expect(rearSquads().some((u) => u.taskId === t.id)).toBe(false);
    expect(f.command.tasks.list.includes(t)).toBe(false);
  });
  it('goes on watch when every place is held, and wakes for one the enemy takes', () => {
    think();
    for (const o of w.objectives) o.owner = 0;
    pass(5);
    think();
    expect([standingTask(f.command.tasks, 'secureRear')!.state, rearSquads().length]).toEqual(['done', 0]);
    const o = w.objectives.filter((x) => f.command.rear.includes(x.id)).sort((a, b) => dist(a.pos, w.hqPos(0)) - dist(b.pos, w.hqPos(0)))[0];
    o.owner = 1;
    pass(5);
    think();
    expect(liveTask(f.command.tasks, o.id)?.owner).toBe('rear');
  });
});

describe('nobody else draws on it', () => {
  it('a finisher, a duel and a binding order leave the squads out', () => {
    think();
    const before = rearSquads().map((u) => u.id);
    expect(before.length).toBeGreaterThan(0);
    f.command.finisher = true;
    f.command.nextAt = 0;
    for (const s of f.fronts) recallDetachments(s, w.unitsOf(0).filter((u) => u.frontId === s.id), false, w);
    thinkHighCommand(w, f);
    expect(before.every((id) => rearSquad(f, w.units.get(id)!))).toBe(true);
  });
  it('the standing garrison takes other squads; an assault on the capital may take these, and the task says so', () => {
    think();
    const u = rearSquads()[0];
    const t = f.command.tasks.list.find((x) => x.id === u.taskId)!;
    for (const x of w.unitsOf(0)) if (x !== u && !x.fixed) x.hp = 0;
    u.pos = { ...w.hqPos(0) };
    w.spatial.rebuild(w.aliveUnits);
    pass(200);
    thinkHomeDefence(w, f);
    expect(u.opRole).toBe('occupy');
    f.command.homeThreat.breachAt = w.time;
    thinkHomeDefence(w, f);
    expect([u.opRole, u.taskId, t.state, t.reason]).toEqual(['garrison', undefined, 'blocked', 'capitalAssault']);
    think();
    expect(standingTask(f.command.tasks, 'secureRear')!.reason).toBe('capitalAssault');
  });
});

describe('failure is reported', () => {
  it('a party that cannot get there tries other points, then the place rests with the reason', () => {
    soleOpen();
    think();
    const t = parties()[0];
    const mine = rearSquads().filter((u) => u.taskId === t.id);
    const block = (): void => { for (const u of mine) u.pathFailed = true; };
    reviewCapture(w, f, t, mine);
    block();
    pass(CAPTURE_TASK.graceS + 1);
    reviewCapture(w, f, t, mine);
    expect([t.state, t.reason, t.standTry]).toEqual(['blocked', 'unreachable', 1]);
    pass(5);
    reviewCapture(w, f, t, mine);
    pass(CAPTURE_TASK.graceS + 1);
    reviewCapture(w, f, t, mine);
    expect([t.state, t.reason]).toEqual(['failed', 'unreachable']);
    expect(mine.every((u) => u.opRole === 'line' && u.taskId === undefined)).toBe(true);
    think();
    expect(liveTask(f.command.tasks, t.target!)).toBeUndefined();
    pass(CAPTURE_TASK.retryS + 1);
    think();
    expect(liveTask(f.command.tasks, t.target!)?.standTry).toBe(2);
  });
});

describe('capture stand points', () => {
  it('each squad gets its own reachable point inside the circle', () => {
    think();
    let seen = 0;
    for (const t of parties().filter((x) => x.assigned > 0)) {
      const o = placeOf(t);
      const mine = rearSquads().filter((u) => u.taskId === t.id);
      for (const u of mine) expect(thinkOccupy(w, u)).toBe(true);
      expect(mine.some((u) => dist(u.opTarget!, o.pos) <= captureRoom(o) + 1e-6)).toBe(true);
      for (const a of mine) for (const b of mine) if (a.id < b.id) { expect(dist(a.opTarget!, b.opTarget!)).toBeGreaterThanOrEqual(FORMATION.infantry.minGapM - 1e-6); seen++; }
    }
    expect(seen).toBeGreaterThan(0);
  });
  it('a front puts squads into the circle of a place that is not ours, and leaves its slots alone otherwise', () => {
    const o = w.objectives.find((x) => x.owner < 0 && captureStand(w, w.unitsOf(0).find((u) => u.def.id === 'infantry')!, x, []) !== null)!;
    const s = f.fronts[0];
    s.targetObjective = o.id;
    const liners = w.unitsOf(0).filter((u) => u.def.id === 'infantry').slice(0, 5);
    const slots = Object.fromEntries(liners.map((u, i) => [u.id, { x: o.pos.x + o.radius + 80, z: o.pos.z + i * 30 }]));
    expect(captureDue(w, s, liners, { standing: false, contact: false })).toBe(o);
    expect(captureDue(w, s, liners, { standing: true, contact: false })).toBeNull();
    const out = captureSlots(w, s, liners, slots, o);
    expect(liners.filter((u) => eligibleCapturer(w, u) && dist(out[u.id], o.pos) <= o.radius).length).toBeGreaterThanOrEqual(1);
    expect(captureSlots(w, s, liners, out, o)).toEqual(out);
    o.owner = 0;
    expect(captureDue(w, s, liners, { standing: false, contact: false })).toBeNull();
  });
});

describe('graded safety', () => {
  it('a sighting raises the force; more than a detachment can beat is outmatched', () => {
    expect(squadsNeeded(w, 'village', 0)).toBe(CAPTURE_TASK.baseSquads.village);
    think();
    const t = parties()[0];
    const o = placeOf(t);
    w.spawnUnit(1, 'infantry', { x: o.pos.x + 40, z: o.pos.z }, 0);
    w.spawnUnit(1, 'infantry', { x: o.pos.x - 40, z: o.pos.z }, 0);
    w.spawnUnit(1, 'infantry', { x: o.pos.x, z: o.pos.z + 40 }, 0);
    w.spatial.rebuild(w.aliveUnits);
    for (const u of w.unitsOf(1)) w.visibleTo[0].add(u.id);
    pass(5);
    think();
    expect(t.need).toBeGreaterThan(CAPTURE_TASK.baseSquads.village);
    expect(t.assigned).toBeGreaterThan(0);
    for (let i = 0; i < 20; i++) w.visibleTo[0].add(w.spawnUnit(1, 'infantry', { x: o.pos.x + i * 5, z: o.pos.z + 20 }, 0).id);
    w.spatial.rebuild(w.aliveUnits);
    pass(5);
    think();
    expect([t.state, t.reason]).toEqual(['failed', 'outmatched']);
    expect(think().has(o.id)).toBe(false);
  });
});

describe('strength of a fortified line', () => {
  it('counts built-in works once, through the belt, and only when something there is known', () => {
    const at = { ...w.objectives.find((o) => o.owner < 0)!.pos };
    for (const u of w.unitsOf(1)) u.hp = 0;
    w.removeDead();
    w.forts.length = 0;
    const bay = newBay(w, 1, { x: at.x - 8, z: at.z }, { x: at.x + 8, z: at.z }, 0, 1);
    const crew = w.spawnUnit(1, 'mg', at, 0, { fixed: true });
    const nest: Fort = { ...bay, id: bay.id + 1, kind: 'mg_nest', bayId: bay.id, pos: at, hp: 2400, maxHp: 2400, occupant: crew.id };
    w.forts.push(bay, nest);
    w.spatial.rebuild(w.aliveUnits);
    const belt = beltStrength(w, 1, at, at, 100).value;
    expect(belt).toBeGreaterThan(0);
    expect(strengthAt(w, 0, at, 100)).toBe(belt);
    nest.hp /= 2;
    expect(strengthAt(w, 0, at, 100)).toBeCloseTo(belt / 2);
    crew.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(strengthAt(w, 0, at, 100)).toBe(0);
  });
});

describe('flank goals', () => {
  it('stand while the anchor stays about where it was, and refuse a long way round', () => {
    const g = { wp: { x: 0, z: 0 }, anchor: { x: 0, z: 0 }, target: { x: 900, z: 0 }, at: 0 };
    const far = { x: FLANK_GOAL.anchorMovedM + 1, z: 0 };
    expect(goalStands(g, { x: 100, z: 0 }, g.target, 500)).toBe(true);
    expect([goalStands(g, far, g.target, 5), goalStands(g, far, g.target, 500), goalStands(g, g.anchor, { x: 0, z: 0 }, 5)]).toEqual([true, false, false]);
    expect([flankWay(1000, 800), flankWay(2400, 800)]).toEqual([true, false]);
  });
});

describe('a flank nobody can reach', () => {
  /** Eight free squads on front 0, ordered to flank a place 900 m out; `route` = what the path service answers. */
  const launch = (reachable: boolean): Unit[] => {
    const s = f.fronts[0];
    const units = w.unitsOf(0).filter((u) => u.def.id === 'infantry').slice(0, 8);
    for (const u of units) Object.assign(u, { frontId: s.id, opRole: 'line', behavior: 'advance', spearhead: null });
    const hq = w.hqPos(0);
    const o = w.objectives.filter((x) => x.owner < 0).sort((p, q) => Math.abs(dist(p.pos, hq) - 900) - Math.abs(dist(q.pos, hq) - 900))[0];
    s.targetObjective = o.id;
    s.targetPos = { ...o.pos };
    s.op = 'flank';
    s.opLocked = true; // the choice of operation is not under test
    vi.spyOn(Object.getPrototypeOf(w.navFor(units[0])), 'pathByField').mockImplementation(((_: V2, to: V2) => ({ ok: reachable, points: reachable ? [to] : [] })) as never);
    const g = flankPoint(w, units[0], { x: units[0].pos.x + 60, z: units[0].pos.z });
    expect(g === null).toBe(!reachable);
    launchOperation(w, f, s, units);
    return units;
  };
  afterEach(() => { vi.restoreAllMocks(); });
  it('is not started: nobody leaves the line for it', () => {
    expect(launch(false).every((u) => u.opRole === 'line')).toBe(true);
  });
  it('a reachable one is: the group sets out', () => {
    expect(launch(true).some((u) => u.opRole === 'maneuver')).toBe(true);
  });
});

describe('switches and counters', () => {
  it('tasks off = the 5.1 planner, no task and no owner', () => {
    TASK_AB.tasks = false;
    f.command.nextAt = 0;
    thinkHighCommand(w, f);
    expect(f.command.tasks.list).toEqual([]);
    expect(w.unitsOf(0).every((u) => u.taskId === undefined)).toBe(true);
  });
  it('the debug counters note each open rear place', () => {
    REAR_TRACE.on = true;
    f.command.nextAt = 0;
    thinkHighCommand(w, f);
    const rows = rearTraceOf(w).filter((r) => r.faction === 0);
    expect(rows.length).toBeGreaterThan(0);
    expect(rows.some((r) => (r.n.issued ?? 0) > 0)).toBe(true);
  });
});
