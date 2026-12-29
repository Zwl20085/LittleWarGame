import { afterEach, describe, expect, it } from 'vitest';
import { GROUP_PARTY, rowOf } from '../src/sim/crossingArbiter';
import type { Area, BattleGroup, GroupTask, GroupTaskKind, UnitTask } from '../src/sim/groups/contracts';
import { EXEC_RULES, execGroup, GROUP_EXEC, groupPhase, inArea, type ExecView, type Member } from '../src/sim/groups/groupExec';
import type { Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';

/**
 * 6.0 command structure: how a battle group carries out its task (groups/groupExec.ts), on hand-made groups and a
 * made-up view of the world. East (+x) is toward the enemy.
 */
interface Scene { view: ExecView; orders: Map<number, UnitTask>; g: BattleGroup; ms: Map<number, Member>; enemy: { at: V2; value: number }[]; now: { t: number }; river: { near: V2; far: V2 } | null }

const RANGE: Record<string, number> = { infantry: 180, mg: 320, at_gun: 500, mortar: 900, howitzer: 2000, light_tank: 350, engineer: 150 };

function scene(force: Record<string, number>, at: V2 = { x: 0, z: 0 }): Scene {
  const ms = new Map<number, Member>();
  let id = 1;
  const n = Object.values(force).reduce((s, k) => s + k, 0);
  let i = 0;
  for (const [cls, k] of Object.entries(force)) for (let j = 0; j < k; j++, i++) ms.set(id, { id: id++, pos: { x: at.x - 20 * (i % 3), z: at.z + (i - n / 2) * 25 }, cls: cls === 'light_tank' ? 'tank' : cls, raids: cls === 'light_tank', rangeM: RANGE[cls] ?? 0, fit: true, stuck: false, value: 100 });
  const enemy: Scene['enemy'] = [];
  const now = { t: 0 };
  const orders = new Map<number, UnitTask>();
  const sc: Scene = { ms, enemy, now, river: null, orders, view: null as unknown as ExecView, g: { id: 7, owner: 0, kind: 'infantry', name: 'G7', members: [...ms.keys()], task: null, state: 'ready', reason: '', stateAt: 0, centre: { ...at }, strength: 1 } as unknown as BattleGroup };
  sc.view = {
    get time() { return now.t; },
    member: (m) => ms.get(m) ?? null,
    order: (id) => sc.orders.get(id),
    setOrder: (id, t) => { if (t) sc.orders.set(id, t); else sc.orders.delete(id); },
    enemyOn: (_o, area, margin) => enemy.filter((e) => inArea(e.at, { ...area, depthM: area.depthM + margin })).reduce((s, e) => s + e.value, 0),
    crossing: () => sc.river,
    cut: () => false,
  };
  return sc;
}

let taskSeq = 1;
const task = (kind: GroupTaskKind, area: Area, more: Partial<GroupTask> = {}): GroupTask => ({ id: taskSeq++, kind, area, facing: 0, level: 1, byPlayer: false, revision: 1, ...more });
const line = (x: number, half: number, depthM = 80): Area => ({ a: { x, z: -half }, b: { x, z: half }, depthM });
const look = (s: Scene): void => execGroup(s.view, s.g);
const tasks = (s: Scene): Map<number, UnitTask> => new Map(s.g.members.filter((id) => s.orders.has(id)).map((id) => [id, s.orders.get(id)!]));
const roles = (s: Scene, cls?: string): string[] => [...tasks(s)].filter(([id]) => !cls || s.ms.get(id)?.cls === cls).map(([, t]) => `${t.role}/${t.purpose}`).sort();
const count = (list: string[], what: string): number => list.filter((x) => x === what).length;
/** Every member walks into the middle of its area. */
const arrive = (s: Scene, only?: (id: number) => boolean): void => { for (const [id, t] of tasks(s)) if (!only || only(id)) s.ms.get(id)!.pos = { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 }; };
const revs = (s: Scene): string => [...tasks(s)].map(([id, t]) => `${id}:${t.revision}`).join(' ');

afterEach(() => { GROUP_PARTY.of = null; });

describe('6.0 groupExec: a holding group', () => {
  it('deals a line, a depth, a local reserve and support weapons with overlapping stretches; areas, never points', () => {
    const s = scene({ infantry: 9, mg: 2, at_gun: 1, mortar: 1, engineer: 1 });
    s.g.task = task('hold', line(0, 300));
    look(s);
    const inf = roles(s, 'infantry');
    expect(count(inf, 'line/hold')).toBe(6); // 600 m at one squad per 100 m
    expect(count(inf, 'depth/hold')).toBe(2);
    expect(count(inf, 'reserve/standBy')).toBe(1);
    expect(roles(s, 'mg')).toEqual(['support/denyFoot', 'support/denyFoot']);
    expect(roles(s, 'at_gun')).toEqual(['support/denyArmour']);
    expect(roles(s, 'mortar')).toEqual(['support/fireSupport']);
    expect(roles(s, 'engineer')).toEqual(['work/build']);
    for (const t of tasks(s).values()) {
      expect(t.area.depthM).toBeGreaterThanOrEqual(GROUP_EXEC.areaMinM);
      expect(t.area.depthM).toBeLessThanOrEqual(GROUP_EXEC.areaMaxM);
      expect(t.groupId).toBe(7);
    }
    // the line covers the whole stretch, each squad its own lane
    const lanes = [...tasks(s).values()].filter((t) => t.role === 'line').map((t) => [Math.min(t.area.a.z, t.area.b.z), Math.max(t.area.a.z, t.area.b.z)]).sort((p, q) => p[0] - q[0]);
    expect(lanes[0][0]).toBeCloseTo(-300);
    expect(lanes[5][1]).toBeCloseTo(300);
    for (let i = 1; i < lanes.length; i++) expect(lanes[i][0]).toBeCloseTo(lanes[i - 1][1]);
    // the two machine guns' stretches overlap; the mortar stands behind the line
    const mg = [...tasks(s)].filter(([id]) => s.ms.get(id)!.cls === 'mg').map(([, t]) => [Math.min(t.area.a.z, t.area.b.z), Math.max(t.area.a.z, t.area.b.z)]).sort((p, q) => p[0] - q[0]);
    expect(mg[0][1]).toBeGreaterThan(mg[1][0]);
    const mortar = [...tasks(s)].find(([id]) => s.ms.get(id)!.cls === 'mortar')![1];
    expect(mortar.area.a.x).toBeLessThan(-200);
  });

  it('changes no task because time passes or units move inside their areas; reports in place, then contact', () => {
    const s = scene({ infantry: 6, mg: 1 });
    s.g.task = task('hold', line(0, 300));
    look(s);
    expect(s.g.state).toBe('moving');
    const r0 = revs(s);
    arrive(s);
    for (let t = 1; t <= 200; t++) { s.now.t = t; for (const m of s.ms.values()) m.pos = { x: m.pos.x + Math.sin(t + m.id) * 3, z: m.pos.z + Math.cos(t * m.id) * 3 }; look(s); }
    expect(revs(s)).toBe(r0);
    expect(s.g.state).toBe('ready');
    expect(s.g.reason).toBe('reason.group.inPlace');
    // an enemy that is merely near is not contact; members that exchange fire are
    s.enemy.push({ at: { x: 250, z: 0 }, value: 100 });
    look(s);
    expect(s.g.state).toBe('ready');
    [...s.ms.values()][0].contact = true;
    look(s);
    expect(s.g.state).toBe('engaged');
    expect(revs(s)).toBe(r0);
  });

  it('one casualty does not renumber the others: the local reserve takes the lost seat, nobody else changes', () => {
    const s = scene({ infantry: 9, mg: 2 });
    s.g.task = task('hold', line(0, 300));
    look(s);
    const before = tasks(s);
    const lost = [...before].find(([, t]) => t.role === 'line')!;
    const reserve = [...before].find(([, t]) => t.role === 'reserve')![0];
    s.ms.delete(lost[0]);
    s.g.members = s.g.members.filter((id) => id !== lost[0]);
    look(s);
    const after = tasks(s);
    expect(after.has(lost[0])).toBe(false);
    expect(after.get(reserve)!.role).toBe('line');
    expect(after.get(reserve)!.area).toEqual(lost[1].area);
    for (const [id, t] of after) if (id !== reserve) expect(t).toBe(before.get(id)); // the same task object: untouched
    // a second loss with no reserve left: the seat stays empty, the others still stand
    const lost2 = [...after].find(([id, t]) => t.role === 'line' && id !== reserve)!;
    s.ms.delete(lost2[0]);
    s.g.members = s.g.members.filter((id) => id !== lost2[0]);
    look(s);
    for (const [id, t] of tasks(s)) expect(t).toBe(after.get(id));
    // an arrival takes the vacant seat
    s.ms.set(99, { id: 99, pos: { x: -50, z: 0 }, cls: 'infantry', rangeM: 180, fit: true, stuck: false });
    s.g.members.push(99);
    look(s);
    expect(s.orders.get(99)!.role).toBe('line');
    expect(s.orders.get(99)!.area).toEqual(lost2[1].area);
  });

  it('a new revision of the same task keeps every seat and moves the areas', () => {
    const s = scene({ infantry: 6, mg: 1 });
    s.g.task = task('hold', line(0, 300));
    look(s);
    const before = tasks(s);
    s.g.task = { ...s.g.task, area: line(100, 300), revision: 2 };
    look(s);
    for (const [id, t] of tasks(s)) {
      expect(t.role).toBe(before.get(id)!.role);
      expect(t.area.a.x).toBeCloseTo(before.get(id)!.area.a.x + 100);
      expect(t.revision).toBeGreaterThan(before.get(id)!.revision);
    }
  });

  it('a place (a = b) is held all round, with the weight toward the facing', () => {
    const s = scene({ infantry: 8, mg: 2, mortar: 1 });
    s.g.task = task('garrison', { a: { x: 0, z: 0 }, b: { x: 0, z: 0 }, depthM: 200 });
    look(s);
    const lines = [...tasks(s).values()].filter((t) => t.role === 'line');
    expect(lines.length).toBeGreaterThanOrEqual(4);
    const front = lines.filter((t) => t.area.a.x > 20).length;
    const rear = lines.filter((t) => t.area.a.x < -20).length;
    expect(front).toBeGreaterThanOrEqual(rear);
    expect(lines.reduce((x, t) => x + t.area.a.x, 0)).toBeGreaterThan(0); // the weight is in front
    expect(rear).toBeGreaterThanOrEqual(1); // somebody looks behind
    for (const t of lines) expect(Math.hypot(t.area.a.x, t.area.a.z)).toBeLessThanOrEqual(200);
    const mortar = [...tasks(s)].find(([id]) => s.ms.get(id)!.cls === 'mortar')![1];
    expect(Math.hypot(mortar.area.a.x, mortar.area.a.z)).toBeLessThan(1);
  });

  it('screen: every squad on the line; block: no depth; reserve: everyone stands by in the area', () => {
    const s = scene({ infantry: 6, mg: 1 });
    s.g.task = task('screen', line(0, 150));
    look(s);
    expect(count(roles(s, 'infantry'), 'line/hold')).toBe(6);
    s.g.task = task('block', line(0, 150));
    look(s);
    expect(count(roles(s, 'infantry'), 'depth/hold')).toBe(0);
    expect(count(roles(s, 'infantry'), 'reserve/standBy')).toBe(1);
    s.g.task = task('reserve', { a: { x: -100, z: 0 }, b: { x: -100, z: 0 }, depthM: 150 });
    look(s);
    expect(new Set(roles(s, 'infantry'))).toEqual(new Set(['reserve/standBy']));
    expect(s.g.state).toBe('ready');
  });
});

describe('6.0 groupExec: the way the order names', () => {
  it('an assembly is never laid off the map: an entry 141 m from the edge, the axis going away from it', () => {
    const s = scene({ light_tank: 4 }, { x: 2360, z: 1400 });
    s.view = { ...s.view, time: 0, member: s.view.member, ground: (p) => ({ x: Math.max(150, p.x), z: Math.max(150, p.z) }) };
    // (the second step back from the enemy near the entry would lie beyond the edge)
    s.enemy.push({ at: { x: 2700, z: 160 }, value: 1 });
    s.g.task = task('attack', line(4000, 150, 100), { area: { a: { x: 4000, z: 1735 }, b: { x: 4000, z: 1885 }, depthM: 100 }, axis: [{ x: 2644, z: 141 }, { x: 2644, z: 461 }, { x: 4000, z: 1810 }], go: false });
    look(s);
    const x = s.g.exec!;
    expect(x.assembly!.a.z).toBeGreaterThanOrEqual(150);
    expect(x.legs[x.legs.length - 1].z).toBeGreaterThanOrEqual(150);
    // the same without the look at the ground: this is the case that was
    const o = scene({ light_tank: 4 }, { x: 2360, z: 1400 });
    o.enemy.push({ at: { x: 2700, z: 160 }, value: 1 });
    o.g.task = { ...s.g.task! };
    look(o);
    expect(o.g.exec!.assembly!.a.z).toBeLessThan(0);
  });

  it('nor does a second echelon go up to a base of fire that lies beyond the map: its way stays on it, and it gets to the end of it', () => {
    for (const edge of [true, false]) {
      const s = scene({ light_tank: 4 }, { x: 0, z: 160 });
      if (edge) s.view = { ...s.view, time: 0, member: s.view.member, ground: (p) => ({ x: Math.max(-50, p.x), z: p.z }) };
      s.enemy.push({ at: { x: 0, z: 400 }, value: 1 });
      s.g.task = task('attack', { a: { x: 0, z: 1900 }, b: { x: 0, z: 1900 }, depthM: 300 }, { facing: Math.PI / 2, axis: [{ x: 0, z: 160 }, { x: 400, z: 180 }, { x: 0, z: 1900 }], echelon: 1, go: false });
      look(s);
      arrive(s);
      look(s);
      s.g.task!.go = true;
      look(s);
      expect(groupPhase(s.g)).toBe('approach');
      const legs = s.g.exec!.legs;
      if (!edge) { expect(Math.min(...legs.map((p) => p.x))).toBeLessThan(-200); continue; } // (this is the case that was)
      expect(Math.min(...legs.map((p) => p.x))).toBeGreaterThanOrEqual(-50);
      for (let i = 0; i < 12 && groupPhase(s.g) === 'approach'; i++) { arrive(s); look(s); }
      expect(groupPhase(s.g)).not.toBe('approach');
      expect((s.g.exec!.base!.a.x + s.g.exec!.base!.b.x) / 2).toBeGreaterThanOrEqual(-50.001); // (nor does the base itself lie there)
    }
  });

  it('a line along the edge of the map: nobody is given a place beyond it', () => {
    for (const edge of [true, false]) {
      const s = scene({ medium_tank: 3, infantry: 6, at_gun: 1 }, { x: 0, z: 160 });
      if (edge) s.view = { ...s.view, ground: (p) => ({ x: p.x, z: Math.max(150, p.z) }) };
      s.g.task = task('hold', { a: { x: -200, z: 40 }, b: { x: 200, z: 40 }, depthM: 150 }, { facing: Math.PI / 2 });
      look(s);
      const least = Math.min(...[...tasks(s).values()].map((t) => (t.area.a.z + t.area.b.z) / 2));
      if (edge) expect(least).toBeGreaterThanOrEqual(-0.001); else expect(least).toBeLessThan(0);
    }
  });

  it('a way along the edge of the map: a group past the entry goes on at a new revision, it is not sent back to it', () => {
    const s = scene({ infantry: 6 }, { x: 0, z: 200 });
    s.view = { ...s.view, ground: (p) => ({ x: p.x, z: Math.max(200, p.z) }) };
    s.g.task = task('block', { a: { x: 900, z: 1400 }, b: { x: 900, z: 1600 }, depthM: 150 }, { axis: [{ x: 0, z: 10 }, { x: 900, z: 10 }, { x: 900, z: 1500 }] });
    look(s);
    while (s.g.exec!.legs[s.g.exec!.leg].x < 500) { arrive(s); look(s); }
    s.g.task = { ...s.g.task!, revision: (s.g.task!.revision ?? 0) + 1 };
    look(s);
    expect(s.g.exec!.legs[s.g.exec!.leg].x).toBeGreaterThan(300);
  });

  it('a group in the middle of the front with an axis round the flank starts at its first point: attack, breakout and block alike; a point is passed when it stands on the stretch beyond it', () => {
    // the entry and the break-in lie 1500 m to the side; the objective lies straight ahead of the group, nearer than the break-in is to it
    const axis = [{ x: 0, z: 1500 }, { x: 400, z: 1500 }, { x: 1800, z: 0 }];
    for (const kind of ['attack', 'breakout'] as const) {
      const s = scene({ infantry: 6 }, { x: 0, z: 0 });
      s.g.task = task(kind, line(1800, 150, 100), { axis, go: true });
      look(s);
      const x = s.g.exec!;
      expect(x.wp, kind).toBe(0); // (the break-in is not passed)
      expect(Math.hypot(x.way![0].x - 400, x.way![0].z - 1500), kind).toBeLessThan(1);
      // it does not assault from where it stands, straight at the objective: every member is sent toward the flank
      if (kind === 'attack') { expect(groupPhase(s.g)).toBe('march'); for (const t of tasks(s).values()) expect(t.area.a.z).toBeGreaterThan(100); }
      // the same order to a group that stands on the stretch beyond the break-in: that point is behind it
      const n = scene({ infantry: 6 }, { x: 1100, z: 750 });
      n.g.task = task(kind, line(1800, 150, 100), { axis, go: true });
      look(n);
      expect(n.g.exec!.wp, kind).toBe(1);
    }
    const b = scene({ infantry: 6 }, { x: 0, z: 0 });
    b.g.task = task('block', line(1800, 150), { axis });
    look(b);
    expect(groupPhase(b.g)).toBe('march');
    const legs = b.g.exec!.legs;
    expect(legs.some((q) => Math.hypot(q.x, q.z - 1500) < 1)).toBe(true);
    expect(legs.some((q) => Math.hypot(q.x - 400, q.z - 1500) < 1)).toBe(true);
  });

  it('a sector that slides under the same task and revision: every seat keeps its lane and role and gets its ground 30 m along', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: 0, z: 0 });
    s.g.task = task('hold', line(0, 300));
    look(s); arrive(s); look(s);
    const was = new Map([...tasks(s)].map(([id, t]) => [id, { role: t.role, z: (t.area.a.z + t.area.b.z) / 2, x: (t.area.a.x + t.area.b.x) / 2 }]));
    const t0 = s.g.task!;
    s.g.task = { ...t0, area: { a: { x: t0.area.a.x, z: t0.area.a.z + 30 }, b: { x: t0.area.b.x, z: t0.area.b.z + 30 }, depthM: t0.area.depthM } };
    look(s);
    for (const [id, t] of tasks(s)) {
      expect(t.role).toBe(was.get(id)!.role);
      expect((t.area.a.z + t.area.b.z) / 2 - was.get(id)!.z).toBeCloseTo(30);
      expect((t.area.a.x + t.area.b.x) / 2).toBeCloseTo(was.get(id)!.x);
    }
  });

  it('a block group marches to its ground by the points of its axis, the entry first; a new revision does not send it back to a point it has passed', () => {
    const s = scene({ infantry: 6 }, { x: 0, z: 0 });
    const axis = [{ x: 0, z: 800 }, { x: 600, z: 800 }, { x: 1500, z: 0 }];
    s.g.task = task('block', line(1500, 150), { axis });
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    const legs = s.g.exec!.legs;
    const near = (p: { x: number; z: number }): boolean => legs.some((q) => Math.hypot(q.x - p.x, q.z - p.z) < 1);
    expect(near(axis[0])).toBe(true);
    expect(near(axis[1])).toBe(true);
    expect(Math.hypot(legs[legs.length - 1].x - 1500, legs[legs.length - 1].z)).toBeLessThan(1);
    // beyond the break-in, a new revision: the entry and the break-in are behind it
    for (const m of s.ms.values()) m.pos = { x: 900 + (m.pos.x % 20), z: 530 };
    s.g.task = { ...s.g.task!, revision: s.g.task!.revision + 1 };
    look(s);
    for (const q of s.g.exec!.legs) expect(q.x).toBeGreaterThan(850);
  });
});

describe('6.0 groupExec: an attacking group', () => {
  const attack = (s: Scene, more: Partial<GroupTask> = {}): GroupTask => (s.g.task = task('attack', line(600, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 600, z: 0 }], ...more }));

  it('gathers, reports ready, starts by itself, puts a base of fire and assault teams, takes the objective and reorganises', () => {
    const s = scene({ infantry: 9, mg: 2, at_gun: 1, mortar: 1, light_tank: 2 }, { x: -100, z: 0 });
    attack(s);
    look(s);
    expect(groupPhase(s.g)).toBe('gather');
    expect(s.g.state).toBe('gathering');
    // everyone has the same assembly area, and nobody is told to go on yet (the mortar, if it reaches the objective from where it is, stays there)
    expect(new Set([...tasks(s)].filter(([id]) => s.ms.get(id)!.cls !== 'mortar').map(([, t]) => JSON.stringify(t.area))).size).toBe(1);
    expect(new Set([...tasks(s)].filter(([id]) => s.ms.get(id)!.cls !== 'mortar').map(([, t]) => t.purpose))).toEqual(new Set(['standBy']));
    arrive(s);
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(s.g.state).toBe('moving'); // (engaged only when fire is exchanged)
    for (const m of s.ms.values()) m.contact = true;
    look(s);
    expect(s.g.state).toBe('engaged');
    const inf = roles(s, 'infantry');
    // all squads in lanes but the assault's own reserve; the base of fire is weapons only, the tanks watch over
    expect(count(inf, 'assault/take')).toBe(8);
    expect(count(inf, 'reserve/standBy')).toBe(1);
    expect(roles(s, 'tank')).toEqual(['base/fireSupport', 'base/fireSupport']);
    expect(roles(s, 'mg')).toEqual(['base/denyFoot', 'base/denyFoot']);
    // the base stands short of the objective, within its shortest weapon's range of it; the assault's areas are on it
    const base = [...tasks(s).values()].find((t) => t.role === 'base')!;
    expect(base.area.a.x).toBeLessThan(600);
    // THROUGH: the lanes go for the far edge of the objective, two squads deep, as wide as the group fills (4 lanes of 30 m), not as the stretch
    const lanes = [...tasks(s).values()].filter((t) => t.role === 'assault');
    expect(new Set(lanes.map((t) => Math.round(t.area.a.x)))).toEqual(new Set([700, 580]));
    expect(lanes.filter((t) => Math.round(t.area.a.x) === 700).length).toBe(4);
    expect(Math.max(...lanes.map((t) => Math.abs(t.area.a.z)))).toBeLessThanOrEqual(60);
    // the mortar reaches from where it stood when the task came: it stays there
    const mortar = [...tasks(s)].find(([id]) => s.ms.get(id)!.cls === 'mortar')![1];
    expect(mortar.area.a.x).toBeCloseTo(-100);
    // half way: not done, and no task changes while nothing happens
    for (const [id, t] of tasks(s)) if (t.role === 'assault') s.ms.get(id)!.pos = { x: 400, z: t.area.a.z };
    look(s);
    expect(s.g.state).toBe('engaged');
    const r1 = revs(s);
    look(s);
    expect(revs(s)).toBe(r1);
    // the foremost lanes are through the depth of the position: done, though an enemy still lives beside them
    s.enemy.push({ at: { x: 620, z: 140 }, value: 50 });
    arrive(s, (id) => s.orders.get(id)!.role === 'assault');
    look(s);
    expect(s.g.state).toBe('done');
    expect(s.g.reason).toBe('reason.group.taken');
    expect(count(roles(s, 'infantry'), 'line/hold')).toBe(9); // (the assault's reserve takes the ground that was won with the rest)
    expect(roles(s, 'mg')).toEqual(['support/denyFoot', 'support/denyFoot']);
    expect(roles(s, 'tank')).toEqual(['reserve/standBy', 'reserve/standBy']);
  });

  it('with go false it waits for go, however long; a second echelon says what it waits for', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: -50, z: 0 });
    attack(s, { go: false });
    look(s);
    arrive(s);
    s.now.t = 50;
    look(s);
    expect(s.g.state).toBe('ready');
    expect(groupPhase(s.g)).toBe('gather');
    s.now.t = 1000;
    look(s);
    expect(groupPhase(s.g)).toBe('gather');
    s.g.task!.go = true;
    look(s);
    expect(groupPhase(s.g)).toBe('assault');

    const e = scene({ infantry: 6, mg: 1 }, { x: -50, z: 0 });
    attack(e, { echelon: 1, go: false });
    look(e);
    arrive(e);
    e.now.t = 500;
    look(e);
    expect(e.g.state).toBe('ready');
    expect(e.g.reason).toBe('reason.group.waitsEchelon');
    e.g.task!.go = true; // (the force plan lets it through: the same task, no new revision needed)
    look(e);
    expect(groupPhase(e.g)).toBe('approach'); // (it goes up the axis as a body first: see the second-echelon case)
    // go also starts a group that is not yet gathered
    const u = scene({ infantry: 6 }, { x: -300, z: 0 });
    attack(u, { go: true });
    look(u);
    expect(groupPhase(u.g)).toBe('assault');
  });

  it('on an axis with a bend the assembly moves back along its FIRST leg, not along the line to the objective, which runs along the front', () => {
    // (as it was in a scene: the entry at 2807,822, first leg to the east, the junction to the south-east; the group went to 2519,296)
    const s = scene({ rifle: 8 }, { x: 2570, z: 1316 });
    const entry = { x: 2807, z: 822 };
    const brk = { x: 3115, z: 734 };
    s.enemy.push({ at: { x: 2950, z: 800 }, value: 500 });
    s.g.task = task('attack', { a: { x: 3175, z: 1400 }, b: { x: 3175, z: 1590 }, depthM: 100 }, { axis: [entry, brk, { x: 3175, z: 1496 }], go: false });
    look(s);
    const a = s.g.exec!.assembly!;
    const at = { x: (a.a.x + a.b.x) / 2 - entry.x, z: (a.a.z + a.b.z) / 2 - entry.z };
    const d = Math.hypot(brk.x - entry.x, brk.z - entry.z);
    const u = { x: (brk.x - entry.x) / d, z: (brk.z - entry.z) / d };
    expect(at.x * u.x + at.z * u.z).toBeLessThan(-GROUP_EXEC.backStepM + 1);
    expect(Math.abs(at.x * u.z - at.z * u.x)).toBeLessThan(1);
  });
  it('gathers out of the enemy\'s fire when it has yet to come up: the assembly moves back from a start line the enemy stands near; a group that stands there already does not walk back to begin', () => {
    const s = scene({ infantry: 6 }, { x: -700, z: 0 });
    s.enemy.push({ at: { x: 250, z: 0 }, value: 100 });
    attack(s);
    look(s);
    const asm = s.g.exec!.assembly!;
    expect(asm.a.x).toBeLessThanOrEqual(-150);
    expect(s.view.enemyOn(0, asm, GROUP_EXEC.enemyClearM)).toBe(0);
    // at the start line, the enemy 350 m off: it assembles where it stands, never further back
    expect(EXEC_RULES.noWalkBack).toBe(true); // (the game's own setting)
    const n = scene({ infantry: 6 }, { x: -100, z: 0 });
    n.enemy.push({ at: { x: 250, z: 0 }, value: 100 });
    attack(n);
    look(n);
    expect(n.g.exec!.assembly!.a.x).toBeGreaterThanOrEqual([...n.ms.values()].reduce((q, m) => q + m.pos.x, 0) / n.ms.size - 1);
    // and so does a later echelon
    const e = scene({ infantry: 6 }, { x: -100, z: 0 });
    e.enemy.push({ at: { x: 250, z: 0 }, value: 100 });
    attack(e, { echelon: 1, go: false });
    look(e);
    expect(e.g.exec!.assembly!.a.x).toBeGreaterThanOrEqual([...e.ms.values()].reduce((q, m) => q + m.pos.x, 0) / e.ms.size - 1);
  });

  it('blocked (half the assault pinned) or spent (half of it lost): it goes over to holding the ground it has and stays so', () => {
    const s = scene({ infantry: 9, mg: 1 }, { x: -50, z: 0 });
    attack(s, { go: true });
    for (const m of s.ms.values()) m.contact = true;
    look(s);
    const assault = [...tasks(s)].filter(([, t]) => t.role === 'assault').map(([id]) => id);
    expect(assault.length).toBe(8);
    for (const m of s.ms.values()) m.pos = { x: 300, z: m.pos.z }; // half way
    look(s);
    expect(s.g.state).toBe('engaged');
    // pinned once is not blocked; pinned again with no ground gained in between is
    for (const id of assault.slice(0, 4)) s.ms.get(id)!.stuck = true;
    look(s);
    look(s);
    expect(s.g.state).toBe('engaged');
    for (const id of assault) s.ms.get(id)!.stuck = false;
    look(s);
    for (const m of s.ms.values()) m.pos = { x: 420, z: m.pos.z }; // 120 m gained
    for (const id of assault.slice(0, 4)) s.ms.get(id)!.stuck = true;
    look(s);
    expect(s.g.state).toBe('engaged'); // headway was made
    for (const id of assault) s.ms.get(id)!.stuck = false;
    look(s);
    for (const m of s.ms.values()) m.pos = { x: 300, z: m.pos.z };
    for (const id of assault.slice(0, 4)) s.ms.get(id)!.stuck = true;
    look(s);
    // first the assault's own reserve goes into the lane that is stuck
    expect(s.g.state).toBe('engaged');
    expect([...tasks(s).values()].filter((t) => t.role === 'assault').length).toBe(9);
    for (const m of s.ms.values()) m.stuck = false;
    look(s);
    // (headway is counted anew with the reserve in: pinned, free, pinned again on the same ground)
    for (const id of [...s.ms.keys()].slice(0, 6)) s.ms.get(id)!.stuck = true;
    look(s);
    expect(s.g.state).toBe('engaged');
    for (const m of s.ms.values()) m.stuck = false;
    look(s);
    for (const id of [...s.ms.keys()].slice(0, 6)) s.ms.get(id)!.stuck = true;
    look(s);
    expect(s.g.state).toBe('blocked');
    expect(s.g.reason).toBe('reason.group.pinned');
    expect(groupPhase(s.g)).toBe('held');
    // everyone holds round where the group stands, not on the objective
    for (const [id, t] of tasks(s)) { expect(t.purpose).not.toBe('take'); expect(Math.abs(t.area.a.x - 300)).toBeLessThanOrEqual(GROUP_EXEC.areaMaxM + GROUP_EXEC.rearBackM); expect(id).toBeGreaterThan(0); }
    expect(count(roles(s, 'infantry'), 'line/hold')).toBe(9);
    // it does not go on by itself when the fire lifts: the force plan gives the next task
    const r0 = revs(s);
    for (const id of assault) s.ms.get(id)!.stuck = false;
    s.now.t = 100;
    look(s);
    expect(s.g.state).toBe('blocked');
    expect(revs(s)).toBe(r0);

    const d = scene({ infantry: 9, mg: 1 }, { x: -50, z: 0 });
    attack(d, { go: true });
    look(d);
    const a2 = [...tasks(d)].filter(([, t]) => t.role === 'assault').map(([id]) => id);
    for (const id of a2.slice(0, 6)) { d.ms.delete(id); d.g.members = d.g.members.filter((m) => m !== id); }
    look(d);
    expect(d.g.state).toBe('spent');
    expect(d.g.reason).toBe('reason.group.losses');
    expect(groupPhase(d.g)).toBe('held');
    arrive(d);
    look(d);
    expect(d.g.state).toBe('spent');
  });

  it('who has gathered has gathered: a few who break, rally or step out do not take the report back; most of them gone do', () => {
    const s = scene({ infantry: 9 }, { x: 0, z: 0 });
    attack(s, { go: false });
    look(s); arrive(s); look(s);
    expect([s.g.state, s.g.reason]).toEqual(['ready', 'reason.group.waitsGo']);
    const all = [...s.ms.values()];
    for (const m of all.slice(0, 4)) m.pos = { x: m.pos.x, z: m.pos.z + 160 };
    look(s);
    expect(s.g.state).toBe('ready');
    s.g.task = { ...s.g.task!, revision: 2 };
    look(s);
    expect(s.g.state).toBe('ready');
    for (const m of all.slice(4, 6)) m.pos = { x: m.pos.x, z: m.pos.z + 160 };
    look(s);
    expect(s.g.state).toBe('gathering');
    // (and not by those four alone: it has to gather anew)
    for (const m of all.slice(4, 6)) m.pos = { x: m.pos.x, z: m.pos.z - 160 };
    look(s);
    expect(s.g.state).toBe('gathering');
  });

  it("the player's attack that stopped for its losses goes on by itself when it is refilled and not the weaker, and says for what it waits", () => {
    const stopped = (byPlayer: boolean): Scene => {
      const d = scene({ infantry: 9, mg: 1 }, { x: -50, z: 0 });
      attack(d, { go: true, byPlayer });
      look(d);
      for (const id of [...tasks(d)].filter(([, t]) => t.role === 'assault').map(([id]) => id).slice(0, 6)) { d.ms.delete(id); d.g.members = d.g.members.filter((m) => m !== id); }
      look(d);
      arrive(d);
      look(d);
      return d;
    };
    const refill = (d: Scene, n: number): void => {
      const at = d.ms.get([...tasks(d)].find(([id]) => d.ms.get(id)!.cls === 'infantry')![0])!.pos;
      for (let k = 0; k < n; k++) { const id = Math.max(...d.ms.keys()) + 1; d.ms.set(id, { ...[...d.ms.values()][0], id, pos: { ...at }, cls: 'infantry' }); d.g.members.push(id); }
      look(d); arrive(d); look(d);
    };
    const p = stopped(true);
    expect([p.g.state, p.g.reason, groupPhase(p.g)]).toEqual(['spent', 'reason.group.waitsMen', 'held']);
    // (time alone changes nothing)
    const r0 = revs(p);
    for (let t = 1; t < 100; t++) { p.now.t = t; look(p); }
    expect(revs(p)).toBe(r0);
    // refilled, but more stands before it than it has: it waits and says so
    p.enemy.push({ at: { x: 100, z: 0 }, value: 5000 });
    refill(p, 6);
    expect([p.g.state, p.g.reason, groupPhase(p.g)]).toEqual(['blocked', 'reason.group.waitsOdds', 'held']);
    // he goes: it goes on, under the same order
    const id = p.g.task!.id;
    p.enemy.length = 0;
    look(p);
    expect([groupPhase(p.g), p.g.task!.id]).toEqual(['assault', id]);
    expect([...tasks(p).values()].filter((t) => t.role === 'assault').length).toBeGreaterThanOrEqual(5);
    // the plan's own group waits for the plan, however full it is
    const q = stopped(false);
    refill(q, 6);
    expect([q.g.reason, groupPhase(q.g)]).toEqual(['reason.group.losses', 'held']);
  });

  it('a saved game goes on where it stopped: plan and tasks are plain data on the group and the units', () => {
    const run = (saveAt: number): string => {
      let s = scene({ infantry: 9, mg: 2, at_gun: 1, mortar: 1 }, { x: -100, z: 0 });
      attack(s, { id: 500 });
      const log: string[] = [];
      for (let t = 0; t < 12; t++) {
        s.now.t = t;
        look(s);
        if (t === 3 || t === 7) arrive(s); // gathered; later on the objective
        if (t === 5) { const id = [...tasks(s)].find(([, x]) => x.role === 'assault')![0]; s.ms.delete(id); s.g.members = s.g.members.filter((m) => m !== id); }
        if (t === saveAt) {
          // save and load: everything through JSON, into a fresh scene
          const saved = JSON.parse(JSON.stringify({ g: s.g, orders: [...s.orders], ms: [...s.ms] })) as { g: BattleGroup; orders: [number, UnitTask][]; ms: [number, Member][] };
          const n = scene({});
          for (const [id, m] of saved.ms) n.ms.set(id, m);
          for (const [id, o] of saved.orders) n.orders.set(id, o);
          n.g = saved.g;
          s = n;
        }
        log.push(`${t} ${s.g.state} ${groupPhase(s.g)} ${revs(s)} ${[...tasks(s)].map(([id, x]) => `${id}${x.role}${x.purpose}${Math.round(x.area.a.x)},${Math.round(x.area.a.z)}`).join('|')}`);
      }
      expect(s.g.state).toBe('done');
      return log.join('\n');
    };
    const plain = run(-1);
    expect(run(4)).toBe(plain); // saved in the assault
    expect(run(1)).toBe(plain); // saved while gathering
    expect(run(8)).toBe(plain); // saved after the objective fell
  });

  it('a group that stands nearer its objective than the assembly gathers where it stands', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: 400, z: 0 });
    attack(s);
    look(s);
    // (no march back to the start line at x = 0: it is together already, so it goes at once)
    expect(groupPhase(s.g)).toBe('assault');
    for (const t of tasks(s).values()) expect(t.area.a.x).toBeGreaterThan(250);
  });

  it('take: walks into an empty place and stays; a held one is reported blocked. pin: a row of fire, nobody assaults', () => {
    const s = scene({ infantry: 5, mg: 1 }, { x: 0, z: 0 });
    s.g.task = task('take', { a: { x: 300, z: 0 }, b: { x: 300, z: 0 }, depthM: 150 });
    look(s);
    expect([...tasks(s).values()].some((t) => t.role === 'assault')).toBe(false);
    arrive(s);
    look(s);
    expect(s.g.state).toBe('done');
    // (a place that is not ours yet: it stands on it and is done only when it has changed hands)
    let ours = false;
    s.view = { ...s.view, time: 0, member: s.view.member, prize: () => (ours ? null : { pos: { x: 300, z: 0 }, r: 40 }) };
    look(s); arrive(s); look(s);
    expect(s.g.state).toBe('ready');
    expect(s.g.reason).toBe('reason.group.taking');
    expect([...tasks(s).values()].filter((t) => t.purpose === 'take' && t.area.depthM === 40).length).toBe(2);
    ours = true;
    look(s); arrive(s); look(s);
    expect(s.g.state).toBe('done');
    s.enemy.push({ at: { x: 320, z: 0 }, value: 100 });
    look(s);
    expect(s.g.state).toBe('blocked');
    expect(s.g.reason).toBe('reason.group.placeHeld');

    const p = scene({ infantry: 6, mg: 1, mortar: 1, light_tank: 1 }, { x: 0, z: 0 });
    p.enemy.push({ at: { x: 400, z: 0 }, value: 100 });
    p.g.task = task('pin', line(400, 200, 100));
    look(p);
    expect([...tasks(p).values()].some((t) => t.role === 'assault' || t.purpose === 'take')).toBe(false);
    expect(count(roles(p, 'infantry'), 'base/fireSupport')).toBe(6);
    // short of the enemy, in reach of the shortest direct weapon (the squads' 180 m)
    for (const [id, t] of tasks(p)) if (t.role === 'base') { expect(t.area.a.x).toBeLessThanOrEqual(400 - 100); expect(400 - t.area.a.x, `unit ${id}`).toBeLessThanOrEqual(180); }
    arrive(p);
    look(p);
    expect(p.g.state).toBe('ready');
    expect(p.g.reason).toBe('reason.group.pins');
    for (const m of p.ms.values()) m.contact = true;
    look(p);
    expect(p.g.state).toBe('engaged');
    // (a start line on the area itself invents no direction: the row faces as the task does)
    const q = scene({ infantry: 6 }, { x: 0, z: 0 });
    q.g.task = task('pin', line(400, 200, 100), { facing: 0, axis: [{ x: 400, z: 0 }, { x: 400, z: 0 }] });
    look(q);
    for (const t of tasks(q).values()) if (t.role === 'base') expect(t.area.a.x).toBeLessThanOrEqual(300);
  });

  it('an echelon that clears (echelon > 0), lane clear: a squad whose lane is empty goes for the nearest enemy still on the objective; the others keep their lanes', () => {
    const s = scene({ infantry: 6 }, { x: -50, z: 0 });
    const foe = { at: { x: 600, z: -120 }, value: 100 };
    s.enemy.push(foe);
    s.view = { ...s.view, time: 0, member: s.view.member, enemyNearest: (_o, _from, area, margin) => s.enemy.find((e) => inArea(e.at, { ...area, depthM: area.depthM + margin }))?.at ?? null };
    attack(s, { go: true, echelon: 1 });
    look(s);
    for (let k = 0; k < 6 && groupPhase(s.g) !== 'assault'; k++) { arrive(s); look(s); }
    const before = new Map([...tasks(s)].map(([id, t]) => [id, JSON.stringify(t.area)]));
    arrive(s);
    look(s);
    const moved = [...tasks(s)].filter(([id, t]) => t.role === 'assault' && JSON.stringify(t.area) !== before.get(id));
    const kept = [...tasks(s)].filter(([id, t]) => JSON.stringify(t.area) === before.get(id));
    expect(moved.length).toBeGreaterThanOrEqual(1);
    expect(kept.length).toBeGreaterThanOrEqual(1); // (the squad whose lane the enemy stands in, and the base of fire)
    for (const [, t] of moved) { expect(t.area.a).toEqual(foe.at); expect(t.purpose).toBe('take'); }
    const r0 = revs(s);
    look(s);
    expect(revs(s)).toBe(r0);
    s.enemy.length = 0;
    look(s);
    expect(s.g.state).toBe('done');
  });

  it('an echelon that clears SWEEPS its area: the base is laid on an enemy met before it, the lanes stay on the area; every known enemy on it is an objective, one lane each, the nearest first; none left is done', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: -50, z: 0 });
    const before = { at: { x: 250, z: 30 }, value: 100 };
    s.enemy.push(before);
    const on = (area: Area, margin = 0): V2[] => s.enemy.filter((e) => inArea(e.at, { ...area, depthM: area.depthM + margin })).map((e) => e.at);
    s.view = { ...s.view, time: 0, member: s.view.member, enemyNearest: (_o, from, area, margin) => on(area, margin).sort((p, q) => Math.hypot(p.x - from.x, p.z - from.z) - Math.hypot(q.x - from.x, q.z - from.z))[0] ?? null, enemiesOn: (_o, area) => on(area) };
    attack(s, { go: true, echelon: 1 });
    look(s);
    for (let k = 0; k < 6 && groupPhase(s.g) !== 'assault'; k++) { arrive(s); look(s); }
    for (const t of tasks(s).values()) if (t.role === 'assault') expect(t.area.a.x).toBeCloseTo(600);
    for (const t of tasks(s).values()) if (t.role === 'base') expect(t.area.a.x).toBeLessThan(250);
    // two enemies are known on the area: two squads go for them, each for the one nearest to it; the others keep their lanes
    s.enemy.length = 0;
    const e1 = { at: { x: 600, z: -140 }, value: 100 };
    const e2 = { at: { x: 640, z: 120 }, value: 100 };
    s.enemy.push(e1, e2);
    arrive(s, (id) => s.orders.get(id)!.role === 'assault');
    look(s);
    const hunters = [...tasks(s)].filter(([, t]) => t.role === 'assault' && t.area.depthM === GROUP_EXEC.areaMinM && t.area.a.x === t.area.b.x && t.area.a.z === t.area.b.z && (Math.hypot(t.area.a.x - 600, t.area.a.z + 140) < 1 || Math.hypot(t.area.a.x - 640, t.area.a.z - 120) < 1));
    // (every assault squad hunts: each enemy has its lane, the others go with the nearest)
    expect(hunters.length).toBeGreaterThanOrEqual(2);
    expect(new Set(hunters.map(([, t]) => t.area.a.z)).size).toBe(2);
    expect(s.g.state).not.toBe('done');
    const r = revs(s);
    look(s);
    expect(revs(s)).toBe(r);
    // one is gone: its hunter goes back to its lane; both gone: swept, done
    s.enemy.splice(0, 1);
    look(s);
    expect([...tasks(s).values()].filter((t) => t.role === 'assault' && Math.hypot(t.area.a.x - 600, t.area.a.z + 140) < 1 && t.area.a.z === t.area.b.z).length).toBe(0);
    s.enemy.length = 0;
    look(s); arrive(s); look(s);
    expect(s.g.state).toBe('done');
  });

  it('a new revision of the area does not send an assaulting group back to gather', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: -50, z: 0 });
    s.enemy.push({ at: { x: 600, z: 0 }, value: 100 });
    const t = attack(s);
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    for (const m of s.ms.values()) m.pos = { x: 300, z: m.pos.z };
    s.g.task = { ...t, area: line(650, 150, 100), revision: t.revision + 1 };
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    for (const o of tasks(s).values()) if (o.role === 'assault') expect(Math.min(Math.abs(o.area.a.x - 750), Math.abs(o.area.a.x - 630))).toBeLessThan(5);
  });

  it('a holding group: reports spent at half its seats; with a fallback it goes there by bounds when half its line is gone, and says so', () => {
    const s = scene({ infantry: 8, mg: 2 });
    s.g.task = task('hold', line(0, 300), { fallback: line(-500, 300) });
    look(s);
    const lineIds = [...tasks(s)].filter(([, t]) => t.role === 'line').map(([id]) => id);
    for (const [, t] of tasks(s)) if (t.role === 'line') expect(t.frontageM).toBeGreaterThanOrEqual(60); // the width it digs over
    // one line squad is driven out and the enemy stands on its seat: the group's reserve takes it back
    const lostId = lineIds[0];
    const seat = s.orders.get(lostId)!.area;
    s.ms.get(lostId)!.fit = false;
    s.ms.get(lostId)!.pos = { x: -200, z: 0 };
    s.enemy.push({ at: { x: (seat.a.x + seat.b.x) / 2, z: (seat.a.z + seat.b.z) / 2 }, value: 100 });
    look(s);
    const hunter = [...tasks(s).values()].filter((t) => t.role === 'reserve' && t.purpose === 'take');
    expect(hunter.length).toBe(1);
    expect(inArea(hunter[0].area.a, seat)).toBe(true);
    expect(groupPhase(s.g)).toBe('stand');
    // more than half the line is broken: it goes back
    for (const id of lineIds.slice(0, Math.floor(lineIds.length / 2) + 1)) { s.ms.get(id)!.fit = false; const a = s.orders.get(id)!.area; s.enemy.push({ at: { x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }, value: 100 }); s.ms.get(id)!.pos = { x: -250, z: 0 }; }
    look(s);
    expect(groupPhase(s.g)).toBe('boundA');
    expect(s.g.state).toBe('moving');
    expect(s.g.reason).toBe('reason.group.outweighed');
    for (const m of s.ms.values()) m.fit = true;
    arrive(s); look(s); arrive(s); look(s);
    expect(groupPhase(s.g)).toBe('over');
    expect(s.g.reason).toBe('reason.group.fellBack');
    for (const [, t] of tasks(s)) if (t.role === 'line') expect(t.area.a.x).toBeCloseTo(-500);
    // the same area in a new revision: it stays back. The plan recuts the line: the NEW area is the new position, no ratchet
    const t0 = s.g.task!;
    s.enemy.length = 0;
    s.g.task = { ...t0, level: 2, revision: t0.revision + 1 };
    look(s);
    for (const [, t] of tasks(s)) if (t.role === 'line') expect(t.area.a.x).toBeCloseTo(-500);
    s.g.task = { ...t0, area: line(-500, 300), fallback: line(-900, 300), revision: t0.revision + 2 };
    look(s);
    expect(groupPhase(s.g)).toBe('stand');
    for (const [, t] of tasks(s)) if (t.role === 'line') expect(t.area.a.x).toBeCloseTo(-500);
    arrive(s); look(s);
    expect(s.g.state).toBe('ready');
    // a holder that is pinned for a moment is engaged, not blocked; one whose seat is lost with nothing to send and nowhere to go is
    const h = scene({ infantry: 3 });
    h.g.task = task('hold', line(0, 150));
    look(h); arrive(h); look(h);
    for (const m of h.ms.values()) { m.contact = true; m.stuck = true; }
    look(h);
    expect(h.g.state).toBe('engaged');
    const hid = [...tasks(h)].find(([, t]) => t.role === 'line')![0];
    const ha = h.orders.get(hid)!.area;
    h.ms.get(hid)!.fit = false; h.ms.get(hid)!.pos = { x: -300, z: 0 };
    h.enemy.push({ at: { x: (ha.a.x + ha.b.x) / 2, z: (ha.a.z + ha.b.z) / 2 }, value: 100 });
    look(h);
    expect(h.g.state).toBe('blocked');
    // without a fallback: it stays and says spent when half its seats are gone
    const d = scene({ infantry: 8, mg: 2 });
    d.g.task = task('hold', line(0, 300));
    look(d);
    for (const id of [...d.ms.keys()].slice(0, 6)) { d.ms.delete(id); d.g.members = d.g.members.filter((m) => m !== id); }
    look(d);
    expect(d.g.state).toBe('spent');
    expect(groupPhase(d.g)).toBe('stand');
    // the strength it is judged against survives the task it mends under: still spent in reserve, fit again when refilled
    d.g.task = task('reserve', { a: { x: -600, z: 0 }, b: { x: -600, z: 0 }, depthM: 150 });
    look(d);
    for (let k = 0; k < 6; k++) { arrive(d); look(d); }
    expect(groupPhase(d.g)).toBe('stand');
    expect(d.g.state).toBe('spent');
    for (let id = 101; id <= 103; id++) { d.ms.set(id, { id, pos: { x: -600, z: 0 }, cls: 'infantry', rangeM: 180, fit: true, stuck: false }); d.g.members.push(id); }
    look(d); arrive(d); look(d);
    expect(d.g.state).toBe('ready');
  });

  it('a recruit still on its way from the capital has its seat, and nobody waits for it', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: -100, z: 0 });
    const far = [...s.ms.values()][2];
    far.pos = { x: -3000, z: 0 };
    attack(s);
    look(s);
    expect(s.orders.has(far.id)).toBe(true);
    for (const m of s.ms.values()) if (m !== far) { const a = s.orders.get(m.id)!.area; m.pos = { x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }; }
    expect(groupPhase(s.g)).toBe('assault'); // gathered without it
    expect(Math.abs(s.g.centre.x)).toBeLessThan(500); // the centre is the body's
    look(s);
    for (const m of s.ms.values()) if (m !== far) { const a = s.orders.get(m.id)!.area; m.pos = { x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }; }
    look(s);
    expect(s.g.state).toBe('done');
  });

  it('a marching body does not wait for replacements that stand at the muster, near as they may be', () => {
    const s = scene({ infantry: 9 }, { x: 0, z: 0 });
    s.g.task = task('hold', line(3000, 300));
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    const leg0 = [...tasks(s).values()][0].area.a;
    // five heavy weapons are enrolled 300 m from the body and never move
    for (let k = 0; k < 5; k++) { const id = 100 + k; s.ms.set(id, { id, pos: { x: -300, z: k * 10 }, cls: k < 3 ? 'mg' : 'mortar', rangeM: 320, fit: true, stuck: false, value: 100 }); s.g.members.push(id); }
    look(s);
    expect(s.orders.get(100)!.purpose).toBe('move'); // they have their task
    arrive(s, (id) => id < 100);
    look(s);
    const leg1 = s.orders.get(1)!.area.a;
    expect(leg1.x).toBeGreaterThan(leg0.x); // the body went on
    // one of them comes up and stands on the leg: from then it is of the body
    s.ms.get(100)!.pos = { ...leg1 };
    look(s);
    expect(s.g.exec!.with![100]).toBe(true);
    expect(s.g.exec!.with![101]).toBeUndefined();
  });

  it('raid: there as a body, on the target, and back the way it came; it holds nothing', () => {
    const s = scene({ infantry: 4, light_tank: 2 }, { x: 0, z: 0 });
    s.g.task = task('raid', { a: { x: 1500, z: 0 }, b: { x: 1500, z: 0 }, depthM: 150 });
    s.enemy.push({ at: { x: 1500, z: 0 }, value: 100 });
    let depot = true;
    s.view = { ...s.view, time: 0, member: s.view.member, unfinished: () => depot };
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    for (let k = 0; k < 20 && groupPhase(s.g) === 'march'; k++) { arrive(s); look(s); }
    expect(groupPhase(s.g)).toBe('assault');
    expect(new Set([...tasks(s).values()].map((t) => t.purpose))).toEqual(new Set(['take']));
    arrive(s);
    look(s);
    expect(groupPhase(s.g)).toBe('assault'); // the target still stands
    s.enemy.length = 0;
    look(s);
    // no enemy unit left, but what it came to destroy still stands: it stays on the target
    expect(groupPhase(s.g)).toBe('assault');
    const r0 = revs(s);
    look(s);
    expect(revs(s)).toBe(r0);
    depot = false;
    look(s);
    expect(groupPhase(s.g)).toBe('return');
    expect(s.g.reason).toBe('reason.group.returns');
    for (let k = 0; k < 20 && groupPhase(s.g) === 'return'; k++) { expect([...tasks(s).values()][0].purpose).toBe('move'); arrive(s); look(s); }
    expect(s.g.state).toBe('done');
    expect(s.g.reason).toBe('reason.group.raidBack');
    for (const t of tasks(s).values()) expect(Math.hypot(t.area.a.x, t.area.a.z)).toBeLessThan(500);
  });

  it('raid: on its target, not back to an enemy it has driven round', () => {
    const s = scene({ light_tank: 6 }, { x: 0, z: 0 });
    s.view = { ...s.view, time: 0, member: s.view.member, unfinished: () => true, enemyNearest: (_o, _from, area, margin) => s.enemy.find((e) => inArea(e.at, { ...area, depthM: area.depthM + margin }))?.at ?? null };
    s.g.task = task('raid', { a: { x: 1500, z: 0 }, b: { x: 1500, z: 0 }, depthM: 150 });
    s.enemy.push({ at: { x: 700, z: 40 }, value: 100 }); // (between its home and the road)
    look(s);
    for (let k = 0; k < 20 && groupPhase(s.g) === 'march'; k++) { arrive(s); look(s); }
    expect(groupPhase(s.g)).toBe('assault');
    for (let k = 0; k < 3; k++) { for (const t of tasks(s).values()) expect(t.area.a.x).toBeGreaterThan(1300); look(s); }
  });

  it('detachments: the depth mans the towns inside the area; the reserve hunts what slipped through, and comes back', () => {
    const s = scene({ infantry: 10, mg: 1 });
    const town = { x: -120, z: 60 };
    let intruder: { x: number; z: number } | null = null;
    s.view = { ...s.view, time: 0, member: s.view.member, sites: () => [{ pos: town, r: 60 }], intruder: () => intruder, enemyOn: (_o, a) => (intruder && inArea(intruder, a) ? 1 : 0) };
    s.g.task = task('hold', line(0, 300, 250));
    look(s);
    const depth = [...tasks(s).values()].filter((t) => t.role === 'depth');
    expect(depth.length).toBeGreaterThanOrEqual(1);
    expect(depth.some((t) => t.area.a.x === town.x && t.area.a.z === town.z && t.purpose === 'hold')).toBe(true);
    const r0 = revs(s);
    look(s);
    expect(revs(s)).toBe(r0);
    intruder = { x: -150, z: -100 };
    look(s);
    const hunters = [...tasks(s).values()].filter((t) => t.purpose === 'take');
    expect(hunters.length).toBe(1);
    expect(hunters[0].role).toBe('reserve');
    expect(hunters[0].area.a).toEqual(intruder);
    expect(s.g.reason).toBe('reason.group.hunts');
    expect([...tasks(s).values()].filter((t) => t.role === 'line').length).toBeGreaterThanOrEqual(3); // the line stays
    intruder = null;
    look(s);
    expect([...tasks(s).values()].filter((t) => t.purpose === 'take').length).toBe(0);
  });

  it('the enemy in the circle of a post draws the nearest squads in, also while the group is still on its way; they come back when he is gone', () => {
    const s = scene({ infantry: 8, mg: 1 }, { x: -700, z: 0 });
    const post = { x: 0, z: 0 };
    s.view = { ...s.view, time: 0, member: s.view.member, sites: () => [{ pos: post, r: 60 }] };
    s.g.task = task('hold', line(0, 200, 250));
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    const inside = (): number[] => [...tasks(s)].filter(([, t]) => t.purpose === 'take' && t.area.a.x === post.x && t.area.a.z === post.z).map(([id]) => id);
    s.enemy.push({ at: { x: 10, z: 10 }, value: 200 });
    look(s);
    expect(inside()).toEqual([]); // (still 700 m off: the body goes there anyway)
    for (const m of s.ms.values()) { m.pos = { x: m.pos.x + 350, z: m.pos.z }; m.contact = true; }
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    const who = inside();
    expect(who.length).toBe(3); // (more than the 200 that stand there, no more than that)
    const far = (id: number): number => Math.hypot(s.ms.get(id)!.pos.x, s.ms.get(id)!.pos.z);
    for (const id of s.g.members) if (!who.includes(id) && s.ms.get(id)!.cls === 'infantry') expect(far(id)).toBeGreaterThanOrEqual(Math.max(...who.map(far)));
    const r0 = revs(s);
    look(s);
    expect(revs(s)).toBe(r0);
    s.enemy[0].value = 5000;
    look(s);
    expect(inside().length).toBe(4); // (never more than half)
    s.enemy.length = 0;
    look(s);
    expect(inside()).toEqual([]);
  });

  it('a bent axis is followed leg by leg by the first echelon too; a lane is two deep and its second takes over', () => {
    const s = scene({ infantry: 4 }, { x: 0, z: 0 });
    s.g.task = task('attack', line(600, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 300, z: 300 }, { x: 600, z: 0 }], go: true });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    for (const t of tasks(s).values()) expect(Math.hypot((t.area.a.x + t.area.b.x) / 2 - 300, (t.area.a.z + t.area.b.z) / 2 - 300)).toBeLessThanOrEqual(125);
    arrive(s, (id) => s.g.exec!.seats[id].rank === 0);
    look(s);
    // through the bend: now for the far edge of the objective, along the second leg
    const lead = [...tasks(s)].filter(([id]) => s.g.exec!.seats[id].rank === 0).map(([, t]) => t.area);
    for (const a of lead) expect(Math.hypot((a.a.x + a.b.x) / 2 - (600 + 100 * Math.SQRT1_2), (a.a.z + a.b.z) / 2 - -100 * Math.SQRT1_2)).toBeLessThan(40);
    const firstId = [...tasks(s)].find(([id]) => s.g.exec!.seats[id].rank === 0 && s.g.exec!.seats[id].lane === 0)![0];
    s.ms.get(firstId)!.stuck = true;
    look(s);
    expect(s.g.exec!.seats[firstId].rank).toBe(1);
  });

  it('outmatched counts what goes in together: with more of its side on its strip a group is not beaten alone; only what faces its lanes as far as its next point counts', () => {
    const s = scene({ infantry: 4 }, { x: -50, z: 0 });
    let friends = 0;
    const asked: Area[] = [];
    s.view = { ...s.view, time: 0, member: s.view.member, strength: (_o, area) => { asked.push(area); return { foe: s.enemy.filter((e) => inArea(e.at, area)).reduce((n, e) => n + e.value, 0), own: friends }; } };
    s.enemy.push({ at: { x: 600, z: 0 }, value: 300 });
    attack(s, { go: true });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    // far off the strip to the side: not its business
    s.enemy.push({ at: { x: 500, z: 900 }, value: 5000 });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    // more on its strip than the group has, but the effort there is stronger still: it goes on
    friends = 2000;
    s.enemy.push({ at: { x: 450, z: -20 }, value: 400 });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(s.g.exec!.odds).toBeGreaterThan(1);
    // alone it is beaten
    friends = 0;
    look(s);
    expect(groupPhase(s.g)).toBe('held');
    expect(s.g.reason).toBe('reason.group.outmatched');
    // given the attack again: it goes from where it stands at the odds it reported, and stays in it while they are no worse
    attack(s, { go: true });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    look(s); look(s);
    expect(groupPhase(s.g)).toBe('assault');
    s.enemy.push({ at: { x: 470, z: 10 }, value: 100 });
    look(s);
    expect(groupPhase(s.g)).toBe('held');
    // the strip asked ends at its next point: never the whole axis beyond it
    for (const a of asked) expect(Math.max(a.a.x, a.b.x)).toBeLessThanOrEqual(1000);
  });

  it('the lanes go when the base STANDS; the strip then moves only when none of its weapons has an enemy in reach, one half at a time', () => {
    const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
    let set = false;
    let reach = true;
    const inner = s.view.member;
    s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); return m ? { ...m, set, reach } : null; } };
    attack(s);
    look(s); arrive(s); look(s); look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(s.g.exec!.baseUp).toBe(false);
    const lanes = (): UnitTask[] => [...tasks(s).values()].filter((t) => t.role === 'assault');
    for (const t of lanes()) expect(t.purpose).toBe('standBy'); // the lanes wait at the assembly
    set = true;
    look(s);
    expect(s.g.exec!.baseUp).toBe(true);
    for (const t of lanes()) expect(t.purpose).not.toBe('standBy');
    // the lanes go on; the base has enemies in reach: the strip stays
    const strip = JSON.stringify(s.g.exec!.base);
    for (let k = 0; k < 4; k++) { arrive(s, (id) => s.orders.get(id)!.role === 'assault'); look(s); }
    expect(JSON.stringify(s.g.exec!.base)).toBe(strip);
    // nobody in reach any more: it moves, the even seats first, the odd ones fire from the old strip until those stand
    reach = false;
    look(s);
    if (JSON.stringify(s.g.exec!.base) !== strip) {
      expect(JSON.stringify(s.g.exec!.baseOld)).toBe(strip);
      look(s);
      expect(s.g.exec!.baseOld).toBeUndefined();
    }
  });

  it('the base of fire is laid by reach: in front of the lanes, 430 m short of nothing; a weapon standing out of reach where it gathered does not let the lanes go; a mortar that reaches stays', () => {
    const s = scene({ infantry: 6, mg: 2, mortar: 1 }, { x: -100, z: 0 });
    const inner = s.view.member;
    const mortarId = [...s.ms].find(([, m]) => m.cls === 'mortar')![0];
    const at0 = { ...s.ms.get(mortarId)!.pos };
    // (every weapon says it stands, as a crew set up at the assembly does; none reaches from there)
    s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); return m ? { ...m, set: true, reach: false, rangeM: m.cls === 'mortar' ? 2000 : m.rangeM } : null; } };
    attack(s);
    look(s);
    // the mortar reaches the objective from where it is: it does not gather, it stays
    expect(Math.hypot(tasks(s).get(mortarId)!.area.a.x - at0.x, tasks(s).get(mortarId)!.area.a.z - at0.z)).toBeLessThan(1);
    arrive(s, (id) => id !== mortarId); look(s); look(s); look(s);
    expect(groupPhase(s.g)).toBe('assault');
    const x = s.g.exec!;
    const mgs = [...tasks(s)].filter(([, t]) => t.role === 'base');
    expect(mgs.length).toBe(2);
    const range = Math.min(...mgs.map(([id]) => s.ms.get(id)!.rangeM));
    // the strip: within the weapons' reach of the objective, ahead of the assembly the lanes wait in
    for (const [, t] of mgs) { expect(600 - t.area.a.x).toBeLessThanOrEqual(range); expect(t.area.a.x).toBeGreaterThan(x.assembly!.a.x + GROUP_EXEC.areaMinM); }
    expect(x.baseUp).toBe(false); // (they stand, but where they gathered: out of reach)
    for (const t of [...tasks(s).values()].filter((o) => o.role === 'assault')) expect(t.purpose).toBe('standBy');
    arrive(s, (id) => s.orders.get(id)!.role === 'base');
    look(s);
    expect(x.baseUp).toBe(true); // (on their seats of the strip)
    for (const t of [...tasks(s).values()].filter((o) => o.role === 'assault')) expect(t.purpose).not.toBe('standBy');
    expect(Math.hypot(tasks(s).get(mortarId)!.area.a.x - at0.x, tasks(s).get(mortarId)!.area.a.z - at0.z)).toBeLessThan(1);
  });

  it('the strip is laid by sight within range: the farthest strip from which its seats see a known enemy; a weapon on a seat that sees waits until it can fire', () => {
    const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
    s.enemy.push({ at: { x: 600, z: 0 }, value: 10 });
    const inner = s.view.member;
    let reach = false;
    // (the ground hides him from farther than 150 m)
    s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); return m ? { ...m, set: true, reach } : null; }, sees: (_o, from) => from.x >= 450, enemyNearest: (_o, _from, area, margin) => s.enemy.find((e) => inArea(e.at, { ...area, depthM: area.depthM + margin }))?.at ?? null };
    attack(s);
    look(s); arrive(s); look(s); look(s);
    expect(groupPhase(s.g)).toBe('assault');
    const mgs = [...tasks(s)].filter(([, t]) => t.role === 'base');
    for (const [, t] of mgs) { expect(t.area.a.x).toBeGreaterThanOrEqual(450); expect(t.area.a.x).toBeLessThan(450 + GROUP_EXEC.areaMinM); }
    expect(s.g.exec!.baseUp).toBe(false);
    arrive(s, (id) => s.orders.get(id)!.role === 'base');
    look(s);
    expect(s.g.exec!.baseUp).toBe(false); // (on its seat, the seat sees him, but the weapon cannot fire yet)
    reach = true;
    look(s);
    expect(s.g.exec!.baseUp).toBe(true);
  });

  it('by sight: each weapon counts from when it has come into action once, not all at one look; nothing known to be seen from its seat: it is not waited for', () => {
    const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
    s.enemy.push({ at: { x: 600, z: 0 }, value: 10 });
    const inner = s.view.member;
    const reach: Record<number, boolean> = {};
    let seen = true;
    s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); return m ? { ...m, set: false, reach: reach[id] } : null; }, sees: () => seen, enemyNearest: (_o, _from, area, margin) => s.enemy.find((e) => inArea(e.at, { ...area, depthM: area.depthM + margin }))?.at ?? null };
    attack(s);
    look(s); arrive(s); look(s); look(s);
    const [a, b] = [...tasks(s)].filter(([, t]) => t.role === 'base').map(([id]) => id);
    expect(s.g.exec!.baseUp).toBe(false);
    reach[a] = true; look(s);
    expect(s.g.exec!.baseUp).toBe(false);
    // (the first shifts while the second opens fire)
    reach[a] = false; reach[b] = true; look(s);
    expect(s.g.exec!.baseUp).toBe(true);
    // the same group, nobody in action, and what it knew is out of sight
    const n = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
    n.enemy.push({ at: { x: 600, z: 0 }, value: 10 });
    const inner2 = n.view.member;
    n.view = { ...n.view, time: 0, member: (id) => { const m = inner2(id); return m ? { ...m, set: false } : null; }, sees: () => seen, enemyNearest: s.view.enemyNearest };
    attack(n);
    look(n); arrive(n); look(n); look(n);
    expect(n.g.exec!.baseUp).toBe(false);
    seen = false; look(n);
    expect(n.g.exec!.baseUp).toBe(true);
  });

  it('while the group gathers one squad goes to look at the objective and the base goes to its seats; ready does not wait for them; at the go the lanes leave when the base has come into action, at once if it has', () => {
    for (const early of [true, false]) {
      const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
      const inner = s.view.member;
      const known: { x: number; z: number }[] = [];
      const up: Record<number, boolean> = {};
      s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); return m ? { ...m, set: !!up[id], reach: !!up[id] } : null; }, lookout: () => ({ x: 510, z: 20 }),
        sees: (_id, from, area) => known.some((e) => inArea(e, area) && Math.hypot(e.x - from.x, e.z - from.z) <= 150), enemyNearest: (_o, _from, area, margin) => known.find((e) => inArea(e, { ...area, depthM: area.depthM + margin })) ?? null };
      attack(s, { go: false });
      look(s); look(s);
      const x = s.g.exec!;
      expect(groupPhase(s.g)).toBe('gather');
      const eye = x.look!.id;
      expect(x.seats[eye].role).toBe('reserve'); // (no lane is thinned for it)
      expect(Math.hypot(tasks(s).get(eye)!.area.a.x - 510, tasks(s).get(eye)!.area.a.z - 20)).toBeLessThan(1);
      const mgs = [...tasks(s)].filter(([, o]) => o.role === 'base').map(([id]) => id);
      for (const id of mgs) expect(tasks(s).get(id)!.area.a.x).toBeGreaterThan(x.assembly!.a.x + GROUP_EXEC.areaMinM);
      // the lanes formed up, base and lookout still on their way: ready
      arrive(s, (id) => id !== eye && !mgs.includes(id));
      look(s); look(s);
      expect(s.g.state).toBe('ready');
      const lanes = (): string[] => [...tasks(s).values()].filter((o) => o.role === 'assault').map((o) => o.purpose);
      for (const p of lanes()) expect(p).toBe('standBy');
      // the lookout stands and he is known
      known.push({ x: 600, z: 0 });
      arrive(s, (id) => id === eye); up[eye] = true;
      look(s);
      expect(x.looked).toBe(true);
      if (early) { for (const id of mgs) up[id] = true; look(s); expect(x.baseUp).toBe(true); }
      s.g.task!.go = true; look(s); look(s);
      expect(groupPhase(s.g)).toBe('assault');
      if (!early) { for (const p of lanes()) expect(p).toBe('standBy'); for (const id of mgs) up[id] = true; look(s); look(s); }
      for (const p of lanes()) expect(p).toBe('take');
      // (a new revision of the same task does not take it back)
      s.g.task = { ...s.g.task!, revision: s.g.task!.revision + 1 };
      look(s); look(s);
      for (const p of lanes()) expect(p).toBe('take');
    }
  });

  it('the lookout that is lost, pinned or shot at on its way has done what it could: the objective counts as looked at', () => {
    for (const how of ['gone', 'stuck', 'contact'] as const) {
      const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
      const inner = s.view.member;
      let eye = -1;
      let hit = false;
      s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); if (!m || (id === eye && hit && how === 'gone')) return null; return { ...m, set: id !== eye, reach: false, stuck: id === eye && hit && how === 'stuck', contact: id === eye && hit && how === 'contact' }; }, lookout: () => ({ x: 510, z: 20 }), sees: () => false, enemyNearest: () => null };
      attack(s, { go: false });
      look(s); eye = s.g.exec!.look!.id; look(s);
      expect(s.g.exec!.looked, how).not.toBe(true);
      hit = true; look(s);
      expect(s.g.exec!.looked, how).toBe(true);
    }
  });

  it('a base weapon that never settles does not hold the attack for ever: pinned, broken or away to mend it is given up', () => {
    for (const how of ['stuck', 'unfit', 'away'] as const) {
      const s = scene({ infantry: 6, mg: 2 }, { x: -100, z: 0 });
      const inner = s.view.member;
      let never = -1;
      let gone = false;
      s.view = { ...s.view, time: 0, member: (id) => { const m = inner(id); if (!m) return null; const bad = id === never; return { ...m, set: !bad, reach: true, stuck: bad && gone && how === 'stuck' ? true : m.stuck, fit: bad && gone && how === 'unfit' ? false : m.fit, away: bad && gone && how === 'away' }; } };
      attack(s);
      look(s);
      never = [...Object.entries(s.g.exec!.seats)].find(([, st]) => st.role === 'base')![0] as unknown as number;
      never = Number(never);
      arrive(s); look(s); look(s);
      expect(groupPhase(s.g), how).toBe('assault');
      expect(s.g.exec!.baseUp, how).toBe(false);
      look(s); look(s);
      expect(s.g.exec!.baseUp, how).toBe(false); // it waits for the weapon that is still coming
      gone = true;
      look(s);
      expect(s.g.exec!.baseUp, how).toBe(true);
    }
  });

  it('the player may override: his own attack is not outmatched; the warning stands on its plate and the group presses on until it is spent', () => {
    const s = scene({ infantry: 4 }, { x: -50, z: 0 });
    s.enemy.push({ at: { x: 600, z: 0 }, value: 300 });
    attack(s, { go: true, byPlayer: true });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    s.enemy.push({ at: { x: 450, z: -20 }, value: 4000 });
    look(s); look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(s.g.state).not.toBe('blocked');
    expect(s.g.reason).toBe('reason.group.outmatched');
  });

  it('head-on before the assault: an attack that meets more than itself on its way holds where it is and reports outmatched; a holder sends its detachments before it stands', () => {
    const s = scene({ infantry: 4 }, { x: -1500, z: 0 });
    attack(s, { go: true });
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    // a weaker enemy beside the column: it marches on
    s.enemy.push({ at: { x: -1450, z: 60 }, value: 300 });
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    s.enemy.push({ at: { x: -1480, z: -60 }, value: 200 });
    look(s);
    expect(groupPhase(s.g)).toBe('held');
    expect(s.g.state).toBe('blocked');
    expect(s.g.reason).toBe('reason.group.outmatched');
    for (const t of tasks(s).values()) expect(Math.abs(t.area.a.x + 1500)).toBeLessThan(400);
    // a holder far from its line: the squad for the place leaves at the first look
    const h = scene({ infantry: 8 }, { x: -1500, z: 0 });
    const open = [{ pos: { x: 0, z: 200 }, r: 80 }];
    h.view = { ...h.view, time: 0, member: h.view.member, prizes: (_o, area) => open.filter((q) => inArea(q.pos, area)) };
    h.g.task = task('hold', line(0, 300, 250));
    look(h);
    expect(groupPhase(h.g)).toBe('march');
    expect([...tasks(h).values()].filter((t) => t.purpose === 'take' && t.area.a.z === 200).length).toBe(1);
  });

  it('outmatched: what it now knows on its axis outweighs its lanes and the odds are worse than at commitment; it holds and says so', () => {
    const s = scene({ infantry: 4 }, { x: -50, z: 0 });
    s.enemy.push({ at: { x: 600, z: 0 }, value: 300 });
    attack(s, { go: true });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(s.g.exec!.odds0).toBeCloseTo(400 / 300);
    // more is found on the axis, still weaker than the lanes: it goes on
    s.enemy.push({ at: { x: 500, z: 20 }, value: 50 });
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    // now it outweighs them
    s.enemy.push({ at: { x: 450, z: -20 }, value: 200 });
    look(s);
    expect(s.g.state).toBe('blocked');
    expect(s.g.reason).toBe('reason.group.outmatched');
    const r = revs(s);
    look(s);
    expect(revs(s)).toBe(r);
    // (it reads the scale on while it holds, for the plan to see; it goes on only by the plan's word)
    expect(s.g.exec!.foe!).toBeGreaterThan(s.g.exec!.own!);
    s.enemy.length = 0;
    look(s);
    expect(s.g.exec!.foe).toBe(0);
    expect(groupPhase(s.g)).toBe('held');
    expect(revs(s)).toBe(r);
    // an enemy beside the axis does not count
    const q = scene({ infantry: 4 }, { x: -50, z: 0 });
    q.enemy.push({ at: { x: 400, z: 600 }, value: 900 });
    attack(q, { go: true });
    look(q); look(q);
    expect(groupPhase(q.g)).toBe('assault');
  });

  it('an assault that stands on its ground takes the place itself while enemies are known elsewhere on that ground, not while one stands at the place', () => {
    const s = scene({ infantry: 6 }, { x: 0, z: 0 });
    s.view = { ...s.view, time: 0, member: s.view.member, prize: () => ({ pos: { x: 400, z: 0 }, r: 40 }) };
    s.g.task = { ...task('attack', { a: { x: 400, z: -50 }, b: { x: 400, z: 50 }, depthM: 250 }), go: true };
    s.enemy.push({ at: { x: 620, z: 0 }, value: 100 });
    look(s);
    // (they stand about the place, short of the far edge of the ground, which is where they go)
    for (const m of s.ms.values()) m.pos = { x: 440, z: m.pos.z };
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    const takers = (): number => [...tasks(s).values()].filter((t) => t.purpose === 'take' && t.area.depthM === 40 && Math.abs(t.area.a.x - 400) < 1).length;
    expect(takers()).toBeGreaterThanOrEqual(2);
    s.enemy.push({ at: { x: 410, z: 0 }, value: 100 });
    look(s);
    expect(takers()).toBe(0);
  });

  it('engineers of a take stay where the group set out until the place is ours, then follow; those of a pin stay behind the row of fire', () => {
    const s = scene({ infantry: 4, engineer: 1 }, { x: 0, z: 0 });
    let ours = false;
    s.view = { ...s.view, time: 0, member: s.view.member, prize: () => (ours ? null : { pos: { x: 600, z: 0 }, r: 40 }) };
    s.g.task = task('take', { a: { x: 600, z: 0 }, b: { x: 600, z: 0 }, depthM: 150 });
    const eng = [...s.ms.values()].find((m) => m.cls === 'engineer')!.id;
    look(s);
    for (let k = 0; k < 6; k++) { arrive(s); look(s); }
    expect(s.g.state).toBe('ready');
    expect(s.orders.get(eng)!.purpose).toBe('build');
    expect(Math.abs(s.orders.get(eng)!.area.a.x)).toBeLessThan(60); // (still at the start)
    ours = true;
    look(s);
    expect(inArea(s.orders.get(eng)!.area.a, { a: { x: 600, z: 0 }, b: { x: 600, z: 0 }, depthM: 150 })).toBe(true);
    const p = scene({ infantry: 4, engineer: 1 }, { x: 0, z: 0 });
    p.enemy.push({ at: { x: 400, z: 0 }, value: 100 });
    p.g.task = task('pin', line(400, 200, 100));
    look(p);
    const pe = [...p.ms.values()].find((m) => m.cls === 'engineer')!.id;
    expect(p.orders.get(pe)!.purpose).toBe('build');
    expect(p.orders.get(pe)!.area.a.x).toBeLessThanOrEqual(0); // (300 m behind the row, which is short of the enemy's ground)
  });

  it('detachments to places: one squad to each undefended place on its ground, back when it is ours; the body is judged and marches without them; a take over a run of places deals one squad each', () => {
    const s = scene({ infantry: 8, mg: 1 });
    const open = [{ pos: { x: -100, z: 200 }, r: 80 }, { pos: { x: 50, z: -250 }, r: 80 }];
    s.view = { ...s.view, time: 0, member: s.view.member, prizes: (_o, area) => open.filter((p) => inArea(p.pos, area)) };
    s.g.task = task('hold', line(0, 300, 250));
    look(s); arrive(s); look(s);
    const out = (): [number, UnitTask][] => [...tasks(s)].filter(([, t]) => t.purpose === 'take' && t.area.depthM === 80);
    expect(out().length).toBe(2);
    expect(new Set(out().map(([, t]) => t.area.a.z))).toEqual(new Set([200, -250]));
    // (the depth and the reserve go first, the line stays)
    for (const [id] of out()) expect(['depth', 'reserve']).toContain(s.g.exec!.seats[id].role);
    arrive(s); look(s);
    expect(s.g.state).toBe('ready'); // in place, though two are out
    // a new task far away: the body marches and arrives without them; they finish their places
    const away = out().map(([id]) => id);
    s.g.task = task('hold', line(2000, 300, 100));
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    for (const id of away) expect(s.orders.get(id)!.purpose).toBe('take');
    for (let k = 0; k < 12 && groupPhase(s.g) === 'march'; k++) { arrive(s, (id) => !away.includes(id)); look(s); }
    expect(groupPhase(s.g)).toBe('stand');
    // an enemy no stronger than the squad on its place: a small fight, it stays; more: it is called back
    s.enemy.push({ at: { ...open[0].pos }, value: 100 });
    look(s);
    expect([...tasks(s).values()].filter((t) => t.purpose === 'take' && t.area.depthM === 80).length).toBe(2);
    s.enemy.push({ at: { x: open[0].pos.x + 10, z: open[0].pos.z }, value: 100 });
    look(s);
    expect([...tasks(s).values()].filter((t) => t.purpose === 'take' && t.area.depthM === 80).length).toBe(1);
    s.enemy.length = 0;
    // the places are ours: they come back to their seats
    open.length = 0;
    look(s);
    for (const id of away) { expect(s.orders.get(id)!.purpose).not.toBe('take'); expect(s.orders.get(id)!.area.a.x).toBeGreaterThan(1500); }
    // take over a run of three places: one squad each, done when none is left
    const t = scene({ infantry: 5 });
    const run = [{ pos: { x: 500, z: -300 }, r: 80 }, { pos: { x: 500, z: 0 }, r: 80 }, { pos: { x: 500, z: 300 }, r: 80 }];
    t.view = { ...t.view, time: 0, member: t.view.member, prizes: (_o, area) => run.filter((p) => inArea(p.pos, area)), prize: (_o, area) => run.find((p) => inArea(p.pos, area)) ?? null };
    t.g.task = task('take', { a: { x: 500, z: -300 }, b: { x: 500, z: 300 }, depthM: 150 });
    look(t);
    for (let k = 0; k < 8; k++) { arrive(t); look(t); }
    expect([...tasks(t).values()].filter((o) => o.purpose === 'take' && o.area.depthM === 80).length).toBe(3);
    expect(t.g.state).toBe('ready');
    expect(t.g.reason).toBe('reason.group.taking');
    run.length = 0;
    look(t); arrive(t); look(t);
    expect(t.g.state).toBe('done');
  });

  it('exploit waits for go like an attack and gathers short of the objective; it does not march up to it in column', () => {
    const s = scene({ infantry: 6, light_tank: 2 }, { x: -900, z: 0 });
    s.g.task = task('exploit', line(600, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 600, z: 0 }], go: false });
    look(s);
    expect(groupPhase(s.g)).toBe('march');
    for (let k = 0; k < 8 && groupPhase(s.g) === 'march'; k++) { for (const t of tasks(s).values()) expect(t.area.a.x).toBeLessThanOrEqual(1); arrive(s); look(s); }
    expect(groupPhase(s.g)).toBe('gather');
    arrive(s); look(s);
    expect(s.g.state).toBe('ready');
    s.g.task.go = true;
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(roles(s, 'tank')).toEqual(['assault/take', 'assault/take']);
  });

  it('second echelon: gathers behind the first, passes up the axis as one body, opens into lanes only beyond', () => {
    const first = scene({ infantry: 6, mg: 1 }, { x: -100, z: 0 });
    first.g.task = task('attack', line(600, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 600, z: 0 }], opId: 3, echelon: 0 });
    look(first);
    const second = scene({ infantry: 6, mg: 1 }, { x: -500, z: 0 });
    second.enemy.push({ at: { x: 1300, z: 0 }, value: 100 });
    second.g.task = task('attack', line(1300, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 600, z: 0 }, { x: 1300, z: 0 }], opId: 3, echelon: 1, go: false });
    look(second);
    const a1 = [...tasks(first).values()][0].area;
    const a2 = [...tasks(second).values()][0].area;
    // the assemblies do not touch
    expect(a1.a.x - a2.a.x).toBeGreaterThanOrEqual(a1.depthM + a2.depthM);
    arrive(second);
    look(second);
    expect(second.g.state).toBe('ready');
    expect(second.g.reason).toBe('reason.group.waitsEchelon');
    second.g.task!.go = true;
    look(second);
    expect(groupPhase(second.g)).toBe('approach');
    expect(second.g.state).toBe('moving');
    expect(second.g.reason).toBe('reason.group.passes');
    // through the first's ground it is one column on the axis: one place for all, purpose move, never the first's lanes
    let passed = false;
    for (let k = 0; k < 30 && groupPhase(second.g) === 'approach'; k++) {
      const set = new Set([...tasks(second).values()].map((t) => JSON.stringify(t.area)));
      expect(set.size).toBe(1);
      const t = [...tasks(second).values()][0];
      expect(t.purpose).toBe('move');
      expect(Math.abs(t.area.a.z)).toBeLessThan(20); // (from where it stands onto the axis)
      expect(t.area.depthM).toBeLessThanOrEqual(GROUP_EXEC.legR);
      if (Math.abs(t.area.a.x - 600) < 1) passed = true;
      arrive(second);
      look(second);
    }
    expect(passed).toBe(true);
    expect(groupPhase(second.g)).toBe('assault');
    for (const t of tasks(second).values()) if (t.role === 'assault') expect(t.area.a.x).toBeCloseTo(1300);
  });

  it('breakout: everyone goes, no gathering; exploit: no base of fire', () => {
    const s = scene({ infantry: 6, mg: 1, engineer: 1 }, { x: 0, z: 0 });
    s.g.task = task('breakout', line(400, 100));
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    expect(count(roles(s, 'infantry'), 'assault/take')).toBe(6);
    expect(roles(s, 'engineer')).toEqual(['assault/take']);
    s.g.task = task('exploit', line(400, 100));
    look(s);
    expect(count(roles(s, 'infantry'), 'assault/take')).toBe(6);
  });

  it('once in, an attack stops as the weaker only below its side\'s `stay`; a breakout never', () => {
    const run = (kind: 'attack' | 'breakout', stay: number): string => {
      const s = scene({ infantry: 6 }, { x: 0, z: 0 });
      let foe = 1;
      const v = s.view as ExecView & { strength: ExecView['strength']; stay: ExecView['stay'] };
      v.strength = () => ({ own: 1000, foe });
      v.stay = () => stay;
      s.g.task = { ...task(kind, line(400, 100)), go: true };
      for (let i = 0; i < 12 && groupPhase(s.g) !== 'assault'; i++) { arrive(s); look(s); }
      expect(groupPhase(s.g)).toBe('assault');
      look(s);
      foe = 1300;
      look(s); look(s);
      return groupPhase(s.g)!;
    };
    expect(run('attack', 1)).toBe('held');
    expect(run('attack', 0.65)).toBe('assault');
    expect(run('breakout', 1)).toBe('assault');
  });
});

describe('6.0 groupExec: marching and withdrawing', () => {
  it('a far group marches as a body: one place for all, the next only when the body is in; a river adds its two places', () => {
    const s = scene({ infantry: 6, mg: 1, at_gun: 1 }, { x: -2000, z: 0 });
    s.river = { near: { x: -1100, z: 0 }, far: { x: -900, z: 0 } };
    s.g.task = task('hold', line(0, 300));
    look(s);
    expect(s.g.state).toBe('moving');
    expect(groupPhase(s.g)).toBe('march');
    const leg = (): Area => { const set = new Set([...tasks(s).values()].map((t) => JSON.stringify(t.area))); expect(set.size).toBe(1); return [...tasks(s).values()][0].area; };
    const first = leg();
    expect(new Set([...tasks(s).values()].map((t) => t.purpose))).toEqual(new Set(['move']));
    expect(first.a.x).toBeGreaterThan(-2000);
    expect(first.a.x).toBeLessThanOrEqual(-2000 + GROUP_EXEC.legM + 1);
    // the squads are in, the towed gun is not: the body waits for it
    const gun = [...s.ms.values()].find((m) => m.cls === 'at_gun')!;
    const mg = [...s.ms.values()].find((m) => m.cls === 'mg')!;
    // (it waits for a member that still comes on; one that stands is not waited for: see the muster case)
    arrive(s, (id) => id !== gun.id && id !== mg.id);
    gun.pos = { x: gun.pos.x + 20, z: gun.pos.z }; mg.pos = { x: mg.pos.x + 20, z: mg.pos.z };
    look(s);
    expect(leg()).toEqual(first);
    gun.pos = { x: gun.pos.x + 20, z: gun.pos.z }; mg.pos = { x: mg.pos.x + 20, z: mg.pos.z };
    look(s);
    expect(leg()).toEqual(first);
    arrive(s);
    look(s);
    expect(leg().a.x).toBeGreaterThan(first.a.x);
    // walk it through: the staging point and the far side are places of the march
    const seen: number[] = [];
    for (let k = 0; k < 40 && groupPhase(s.g) === 'march'; k++) { seen.push(Math.round(leg().a.x)); arrive(s); look(s); }
    expect(seen).toContain(-1100);
    expect(seen).toContain(-900);
    expect(groupPhase(s.g)).toBe('stand');
    expect(count(roles(s, 'infantry'), 'line/hold')).toBe(5);
  });

  it('withdraws by bounds: one half goes while the other covers, then the other; done when all are back', () => {
    const s = scene({ infantry: 6, mg: 1 }, { x: 0, z: 0 });
    s.g.task = task('withdraw', line(-400, 150), { facing: 0 });
    look(s);
    expect(groupPhase(s.g)).toBe('boundA');
    const inf = [...tasks(s)].filter(([id]) => s.ms.get(id)!.cls === 'infantry');
    const covers = inf.filter(([, t]) => t.purpose === 'hold').map(([id]) => id);
    const goes = inf.filter(([, t]) => t.purpose === 'withdraw').map(([id]) => id);
    expect(covers.length).toBe(3);
    expect(goes.length).toBe(3);
    for (const id of covers) expect(inArea(s.ms.get(id)!.pos, s.orders.get(id)!.area)).toBe(true); // they cover from where they stand
    expect([...tasks(s)].find(([id]) => s.ms.get(id)!.cls === 'mg')![1].purpose).toBe('withdraw'); // the gun goes with the first bound
    arrive(s, (id) => !covers.includes(id));
    look(s);
    expect(groupPhase(s.g)).toBe('boundB');
    for (const id of covers) expect(s.orders.get(id)!.purpose).toBe('withdraw');
    for (const id of goes) expect(s.orders.get(id)!.purpose).toBe('hold');
    expect(s.g.state).toBe('moving');
    arrive(s);
    look(s);
    expect(s.g.state).toBe('done');
    expect(s.g.reason).toBe('reason.group.withdrawn');
    expect(count(roles(s, 'infantry'), 'line/hold')).toBe(6);
  });

  it('a group with a task is a party at a crossing; cut and broken go up as states', () => {
    const u = { id: 5, manual: null, routing: false, behavior: 'advance', def: { id: 'infantry', arm: 'infantry', kind: 'infantry' } } as unknown as Unit;
    expect(rowOf(u)).toBe('other');
    GROUP_PARTY.of = (x) => (x.id === 5 ? 7 : null);
    expect(rowOf(u)).toBe('party');
    const s = scene({ infantry: 4 });
    s.g.task = task('hold', line(0, 150));
    s.view = { ...s.view, time: 0, cut: () => true };
    look(s);
    expect(s.g.state).toBe('cut');
    s.view = { ...s.view, cut: () => false };
    for (const m of s.ms.values()) m.fit = false;
    look(s);
    expect(s.g.state).toBe('spent');
    expect(s.g.reason).toBe('reason.group.broken');
  });
});

describe('6.0 groupExec: tanks and the foot of their echelon go together', () => {
  const tanks = (foot: { at: V2[]; stopped: string | null } | null, kind: 'armour' | 'infantry' = 'armour'): { s: Scene; f: { v: typeof foot } } => {
    const s = scene({ light_tank: 5 }, { x: 0, z: 0 });
    s.g.kind = kind;
    const f = { v: foot };
    s.view = { ...s.view, foot: () => f.v };
    s.g.task = task('attack', line(900, 150, 100), { axis: [{ x: 0, z: 0 }, { x: 900, z: 0 }], go: true });
    look(s);
    look(s);
    expect(groupPhase(s.g)).toBe('assault');
    return { s, f };
  };
  const goal = (s: Scene): number => Math.max(...[...tasks(s).values()].map((t) => (t.area.a.x + t.area.b.x) / 2));
  const at = (s: Scene, x: number): void => { for (const m of s.ms.values()) m.pos.x = x; };
  const rifles = (x: number): V2[] => [x - 30, x, x + 30, x + 10].map((q, i) => ({ x: q, z: i * 40 }));

  it('they stay where they are while the foot is a ground behind, and go on when it is up with them', () => {
    const { s, f } = tanks({ at: rifles(0), stopped: null });
    const far = goal(s);
    at(s, 120); look(s);
    expect(goal(s)).toBe(far); // (a little ahead is together)
    at(s, 300); look(s);
    expect(goal(s)).toBeLessThan(300 + GROUP_EXEC.areaMaxM);
    const was = revs(s);
    for (let i = 0; i < 5; i++) look(s);
    expect(revs(s)).toBe(was); // (one order for the wait, not one a look)
    expect(s.g.state).not.toBe('blocked');
    f.v = { at: rifles(200), stopped: null }; look(s);
    expect(goal(s)).toBeLessThan(300 + GROUP_EXEC.areaMaxM); // (not yet up)
    f.v = { at: rifles(280), stopped: null }; look(s);
    expect(goal(s)).toBe(far);
  });

  it('the foot is stopped: so are the tanks that wait for it, with its reason, until it goes on; those abreast of it are not', () => {
    const { s, f } = tanks({ at: rifles(0), stopped: null });
    at(s, 300); look(s);
    f.v = { at: rifles(0), stopped: 'reason.group.pinned' }; look(s); look(s);
    expect(s.g.state).toBe('blocked');
    expect(s.g.reason).toBe('reason.group.pinned');
    f.v = { at: rifles(280), stopped: null }; look(s);
    expect(s.g.state).not.toBe('blocked'); // (it goes on: so do they, under the same task)
    expect(groupPhase(s.g)).toBe('assault');
    const o = tanks({ at: rifles(0), stopped: 'reason.group.pinned' });
    at(o.s, 60); look(o.s);
    expect(o.s.g.state).not.toBe('blocked');
  });

  it('without foot in the echelon, and for a group that is not armour, nothing changes', () => {
    const a = tanks(null); const far = goal(a.s); at(a.s, 400); look(a.s);
    expect(goal(a.s)).toBe(far);
    const b = tanks({ at: rifles(0), stopped: null }, 'infantry'); const farB = goal(b.s); at(b.s, 400); look(b.s);
    expect(goal(b.s)).toBe(farB);
  });
});
