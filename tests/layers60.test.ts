import { describe, expect, it } from 'vitest';
import type { Area, BattleGroup, GroupKind, GroupState, GroupTask, UnitTask } from '../src/sim/groups/contracts';
import { FORCE, newPlanMemory, type OpOption, type PlanInput, type Stretch } from '../src/sim/groups/forcePlan';
import { GROUP_EXEC, groupPhase, inArea, type ExecView, type Member } from '../src/sim/groups/groupExec';
import type { V2 } from '../src/sim/vec';
import { execute, handWorld, planAndTell, tell } from './helpers/command6';

/**
 * 6.0: DO THE LAYERS MEAN THE SAME BY THE SAME WORDS? Each case goes the whole way down: the plan's table, the real hand-over
 * (tests/helpers/command6.ts) and, where the executor's reading is the question, the executor. The line runs north - south at
 * x = 0, the enemy is in the east (facing 0), stretches of 400 m.
 */
const W = 100;
const grp = (id: number, x: number, z: number, o: Partial<BattleGroup> = {}): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, exec: null, have: {}, strength: 1, centre: { x, z }, refill: 1, merged: [], ...o }) as unknown as BattleGroup;
const stretch = (id: number, o: Partial<Stretch> = {}): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 0.3 * W, hold: W, enemy: W, threat: 0, ...o });
const single = (id: number, s: number, enemy: number): OpOption => ({ id, kind: 'single', entry: { x: 0, z: s * 400 + 200 }, axis: [{ x: -100, z: s * 400 + 200 }, { x: 900, z: s * 400 + 200 }], ground: { x: 300, z: s * 400 + 200 }, enemy, worth: 1 });
const line = (n: number, extra = 0): BattleGroup[] => [...Array.from({ length: n }, (_, s) => grp(s + 1, -50, s * 400 + 200)), ...Array.from({ length: extra }, (_, k) => grp(n + 1 + k, -600, n * 200 + k * 30))];
const input = (groups: BattleGroup[], stretches: Stretch[], options: OpOption[] = [], o: Partial<PlanInput> = {}): PlanInput => ({ owner: 0, now: 0, groups, stretches, options, worth: () => W, ...o });
const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const env: OpOption = { id: 9, kind: 'envelop', object: 10 * W, entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 300, z: 600 }, { x: 900, z: 1400 }], enemy: 2 * W, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 300, z: 2200 }, { x: 900, z: 1400 }], enemy2: 2 * W, ring: [{ a: { x: 0, z: 600 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 0, z: 2200 }, depthM: 150 }], worth: 3 };

/** The groups' units: 9 squads and 2 machine guns each, standing in a row about the group's centre; every order is obeyed at once. */
function field(groups: BattleGroup[], enemy: { at: V2; value: number }[] = []) {
  const ms = new Map<number, Member>();
  const orders = new Map<number, UnitTask>();
  const now = { t: 0 };
  let id = 1000;
  for (const g of groups) g.members = Array.from({ length: 11 }, (_, i) => { const k = id++; ms.set(k, { id: k, pos: { x: g.centre.x - 20 * (i % 3), z: g.centre.z + (i - 5) * 25 }, cls: i < 9 ? 'infantry' : 'mg', rangeM: i < 9 ? 180 : 320, fit: true, stuck: false } as unknown as Member); return k; });
  const on = (a: Area, m = 0): { at: V2; value: number }[] => enemy.filter((e) => inArea(e.at, { ...a, depthM: a.depthM + m }));
  const view: ExecView = {
    get time() { return now.t; },
    member: (m: number) => ms.get(m) ?? null, order: (m: number) => orders.get(m), setOrder: (m: number, t: UnitTask | null) => { if (t) orders.set(m, t); else orders.delete(m); },
    enemyOn: (_o: number, a: Area, m: number) => on(a, m).reduce((s, e) => s + e.value, 0),
    enemyNearest: (_o: number, p: V2, a: Area, m: number) => on(a, m).map((e) => e.at).sort((x, y) => Math.hypot(x.x - p.x, x.z - p.z) - Math.hypot(y.x - p.x, y.z - p.z))[0] ?? null,
    enemiesOn: (_o: number, a: Area) => on(a).map((e) => e.at),
    crossing: () => null, cut: () => false,
  } as unknown as ExecView;
  const look = (): void => { now.t += 1; execute(() => view, groups); for (const [k, t] of orders) ms.get(k)!.pos = mid(t.area); for (const g of groups) { const p = g.members.map((m) => ms.get(m)!.pos); g.centre = { x: p.reduce((s, q) => s + q.x, 0) / p.length, z: p.reduce((s, q) => s + q.z, 0) / p.length }; } };
  return { ms, orders, look, enemy, now };
}

describe('the ground', () => {
  it('a sector that slides under one number and one revision reaches its group and its squads', () => {
    const groups = line(3);
    const f = field(groups);
    const [w, m] = [handWorld(), newPlanMemory()];
    let rev = '';
    // (back by 590 m, sideways by 118: ground is a place now, so a line that slides 590 m along itself leaves its first holder without any)
    for (let t = 0; t < 60; t++) {
      const st = [0, 1, 2].map((i) => stretch(i, { area: { a: { x: -10 * t, z: i * 400 + 2 * t }, b: { x: -10 * t, z: i * 400 + 400 + 2 * t }, depthM: 200 } }));
      const p = planAndTell(w, input(groups, st, [], { now: t }), m, 'real');
      f.look();
      if (t === 0) rev = groups.map((g) => `${g.task!.id}r${g.task!.revision}`).join();
      for (const g of groups) { expect(g.task!.area).toEqual(p.tasks.get(g.id)!.area); expect(g.task!.fallback).toEqual(p.tasks.get(g.id)!.fallback); }
    }
    expect(groups.map((g) => `${g.task!.id}r${g.task!.revision}`).join()).toBe(rev);
    f.look();
    for (const g of groups) expect(Math.abs(g.centre.x - g.task!.area.a.x)).toBeLessThan(150); // (590 m from where it began)
  });

  it('a hold that becomes a pin is a new revision with the enemy\'s ground and an axis, and the line beside the entry stays manned: whoever pins stands along the whole of his sector, not behind it', () => {
    for (let k = 0; k < 24; k++) {
      // (turned, so that no rounding decides whether it is the same ground)
      const f0 = (k * Math.PI) / 12 + 0.001;
      const rot = (p: V2): V2 => ({ x: p.x * Math.cos(f0) - p.z * Math.sin(f0) + 5000, z: p.x * Math.sin(f0) + p.z * Math.cos(f0) + 5000 });
      const st = [0, 1, 2, 3, 4, 5].map((i) => { const s = stretch(i); return { ...s, facing: f0, area: { a: rot(s.area.a), b: rot(s.area.b), depthM: 200 } }; });
      const groups = line(6, 8);
      for (const g of groups) g.centre = rot(g.centre);
      const o = single(1, 2, W);
      const opt: OpOption = { ...o, entry: rot(o.entry), axis: o.axis.map(rot), ground: rot(o.ground!) };
      const fld = field(groups, [0, 1, 2, 3, 4, 5].map((i) => ({ at: rot({ x: 330, z: i * 400 + 200 }), value: W })));
      const [w, m] = [handWorld(), newPlanMemory()];
      for (let t = 0; t < 4; t++) { planAndTell(w, input(groups, st, [], { now: t }), m, 'real'); fld.look(); }
      const before = new Map(groups.map((g) => [g.id, { ...g.task! }]));
      let pins = 0;
      for (let t = 4; t < 8; t++) {
        const p = planAndTell(w, input(groups, st, [opt], { now: t }), m, 'real');
        fld.look();
        for (const g of groups) if (g.task!.kind === 'pin') {
          const was = before.get(g.id)!;
          if (was.kind === 'hold' || was.kind === 'screen') { pins++; expect(g.task!.revision).toBeGreaterThan(was.revision); }
          expect(g.task!.area).toEqual(p.tasks.get(g.id)!.area);
          expect(g.task!.axis).toBeDefined();
          if (g.exec?.phase === 'march') continue; // (sent from the reserve just now for one who went forward: he is on his way to the sector)
          // in the plan's frame: where its squads are sent, against its own sector
          const sec = m.own!.mids[g.id];
          const ahead = g.members.map((u) => { const c = mid(fld.orders.get(u)!.area); return (c.x - sec.x) * Math.cos(f0) + (c.z - sec.z) * Math.sin(f0); });
          expect(Math.min(...ahead)).toBeGreaterThan(-GROUP_EXEC.areaMinM);
          const along = g.members.map((u) => { const c = mid(fld.orders.get(u)!.area); return (c.z - sec.z) * Math.cos(f0) - (c.x - sec.x) * Math.sin(f0); });
          expect(Math.max(...along) - Math.min(...along)).toBeGreaterThan(200);
        }
      }
      expect(pins).toBeGreaterThan(0);
    }
  });

  it('a group of a joined row that fell back: ITS ground is given up, everybody else keeps his', () => {
    const st = (): Stretch[] => [0, 1, 2, 3].map((i) => stretch(i, { floor: 0.95 * W, hold: 0.95 * W }));
    const groups = line(4);
    const [w, m] = [handWorld(), newPlanMemory()];
    for (let t = 0; t < 3; t++) planAndTell(w, input(groups, st(), [], { now: t }), m);
    expect(new Set(groups.map((g) => m.given[g.id])).size).toBe(1); // (one row for the run)
    const g = groups[2];
    const to = mid(g.task!.fallback!);
    g.reason = 'reason.group.fellBack';
    g.centre = { ...to };
    for (let t = 3; t < 8; t++) {
      const p = planAndTell(w, input(groups, st(), [], { now: t }), m);
      expect(mid(p.tasks.get(3)!.area).x).toBe(-FORCE.fallbackM);
      expect(Math.abs(mid(p.tasks.get(3)!.area).z - to.z)).toBeLessThan(120);
      if (process.env.SHOW) console.log(t, [...p.tasks].map(([i, x]) => `${i} ${m.given[i]} ${Math.round(x.area.a.x)},${Math.round(x.area.a.z)}-${Math.round(x.area.b.x)},${Math.round(x.area.b.z)}`).join(' | '), JSON.stringify(m.fell));
      for (const id of [1, 2, 4]) expect(mid(p.tasks.get(id)!.area).x).toBe(0);
      g.reason = '';
    }
  });

  it('relief in place: who leaves the line waits until the one whose sector takes in his ground stands there', () => {
    const [a, b, c] = [grp(1, 0, 200), grp(2, -900, 200), grp(3, 0, 1400)];
    const hold = (id: number, z: number, revision = 1): GroupTask => ({ id, revision, kind: 'hold', area: { a: { x: 0, z }, b: { x: 0, z: z + 400 }, depthM: 200 }, facing: 0, level: 1, byPlayer: false });
    const rear: GroupTask = { id: 50, revision: 1, kind: 'reserve', area: { a: { x: -900, z: 200 }, b: { x: -900, z: 200 }, depthM: 300 }, facing: 0, level: 0, byPlayer: false };
    const [w, m] = [handWorld(), newPlanMemory()];
    const groups = [a, b, c];
    tell(w, groups, new Map([[1, hold(1, 0)], [2, rear], [3, hold(3, 1200)]]), m);
    const next = new Map([[1, { ...rear, id: 51 }], [2, hold(2, 0)], [3, hold(3, 1200)]]);
    b.state = 'moving';
    tell(w, groups, next, m);
    expect([a.task!.kind, b.task!.kind]).toEqual(['hold', 'hold']);
    b.state = 'ready'; // (it says so, but it is not there)
    tell(w, groups, next, m);
    expect(a.task!.kind).toBe('hold');
    b.centre = { x: 0, z: 200 };
    tell(w, groups, next, m);
    expect(a.task!.kind).toBe('reserve');
  });
});

describe('an operation always has an end', () => {
  const st = (): Stretch[] => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const begin = () => {
    const groups = line(7, 34);
    const [w, m] = [handWorld(), newPlanMemory()];
    const look = (t: number, o: Partial<PlanInput> = {}) => planAndTell(w, input(groups, st(), [env], { now: t, ...o }), m);
    const p = look(0);
    look(1);
    return { groups, m, look, arms: p.main!.first, of: (id: number) => groups.find((g) => g.id === id)! };
  };
  it('a planned envelopment is judged at its events: outweighed after the go', () => {
    const { m, look, arms } = begin();
    const q = look(2);
    expect(arms.flat().every((id) => q.tasks.get(id)!.go)).toBe(true);
    look(3, { opAxis: { id: 9, enemy: 2 * W, enemy2: 2 * W } });
    expect(m.op).not.toBeNull();
    look(4, { opAxis: { id: 9, enemy: 100 * W, enemy2: 2 * W } });
    expect(m.ended!.map((e) => e.reason)).toEqual(['outweighed']);
  });
  it('… both arms stopped: once more together, then it ends', () => {
    const { m, look, groups } = begin();
    look(2);
    // (who is fed in from behind is stopped with them)
    const stop = (t: number): void => { for (const g of groups) if (/^(attack|feed):9:/.test(m.given[g.id] ?? '')) Object.assign(g, { state: 'blocked', reason: 'reason.group.outmatched', stateAt: t }); };
    const sent = m.op!.option.enemy * 2 * FORCE.minRatio;
    let t = 3;
    for (; t < 40 && !m.ended?.length; t++) { if (t % 6 === 3) stop(t); look(t); }
    expect(m.ended!.map((e) => e.reason)).toEqual(['stopped']);
    // (begun again, as any effort, only with more than was stopped)
    if (m.op) { expect(m.op.since).toBe(t - 1); expect(m.op.force).toBeGreaterThan(sent); }
  });
  it('… an arm lost before the go does not leave the other waiting for ever', () => {
    const groups = line(7, 34);
    for (const g of groups) g.state = 'moving';
    const [w, m] = [handWorld(), newPlanMemory()];
    const look = (t: number) => planAndTell(w, input(groups, st(), [env], { now: t, worth: (g) => (g.state === 'spent' ? 0.4 * W : W) }), m);
    const [a, b] = look(0).main!.first;
    look(1);
    for (const id of a) groups.find((g) => g.id === id)!.state = 'ready';
    for (const id of b) groups.find((g) => g.id === id)!.state = 'spent';
    for (let t = 2; t < 10; t++) look(t);
    expect(m.ended![0].reason).toBe('stopped');
  });
  it('… both arms done and a way still open: it is neither sealed nor taken for an entry that is through', () => {
    const { m, look, arms, of } = begin();
    look(2);
    for (const id of arms.flat()) of(id).state = 'done';
    look(3, { closed: { id: 9, closed: false } });
    look(4, { closed: { id: 9, closed: false } });
    expect([m.op!.phase, !!m.op!.through]).toEqual(['assault', false]);
    look(5, { closed: { id: 9, closed: true } });
    expect(m.op!.phase).toBe('sealed');
    // the clearing goes where a known body stands
    const p = look(6, { closed: { id: 9, closed: true }, options: [{ ...env, clearAt: { x: 500, z: 900 } }] });
    const cl = [...p.tasks.values()].filter((t) => t.kind === 'attack');
    expect(cl.length).toBeGreaterThan(0);
    for (const t of cl) { expect(t.echelon).toBe(1); expect(Math.hypot(mid(t.area).x - 500, mid(t.area).z - 900)).toBeLessThan(1000); }
  });
  it('the counter-attack clears: it is not done while an enemy stands on the ground, and nobody is sent behind where it stood to begin', () => {
    const groups = [...line(4), ...[0, 1, 2, 3].map((k) => grp(10 + k, -650, 700 + k * 60))];
    // (worth 40 to the plan, which counts a group as 100; the executor counts these groups as 11 men, so he is 4. The blow comes from the line beside him now, and is
    // weighed against him at once)
    const foe = [{ at: { x: -120, z: 700 }, value: 2 }, { at: { x: -200, z: 900 }, value: 2 }];
    const f = field(groups, foe);
    const [w, m] = [handWorld(), newPlanMemory()];
    const s4 = (hot: boolean): Stretch[] => [0, 1, 2, 3].map((i) => stretch(i, hot && i === 1 ? { attacked: true, threat: 3 } : {}));
    const look = (t: number, c: boolean): void => { planAndTell(w, input(groups, s4(c), [], { now: t, ...(c ? (((m.entered ??= {})[1] ??= { area: stretch(1).area, facing: 0, at: t }), { entered: [{ stretch: 1, pos: { x: -150, z: 800 }, stand: 40, comes: [] }] }) : {}) }), m, 'real'); f.look(); };
    for (let t = 0; t < 4; t++) look(t, false);
    const at = new Map(groups.map((g) => [g.id, g.centre.x]));
    look(4, true);
    const blow = groups.filter((g) => g.task!.kind === 'attack');
    expect(blow.length).toBeGreaterThan(0);
    for (const g of blow) { expect(g.task!.echelon).toBe(1); expect(g.exec!.assembly && mid(g.exec!.assembly).x).toBeGreaterThanOrEqual(at.get(g.id)! - 1); }
    for (let t = 5; t < 30; t++) { look(t, true); for (const g of blow) expect(g.state).not.toBe('done'); }
    foe.length = 0;
    for (let t = 30; t < 40; t++) look(t, true);
    expect(blow.some((g) => g.state === 'done')).toBe(true);
    expect(groupPhase(blow[0])).toBe('over');
  });
});

describe('nobody is lost to the plan', () => {
  it('a spent group refits where replacements reach it, at one place', () => {
    const groups = [...line(3), grp(8, -300, 600, { state: 'spent' })];
    const [w, m] = [handWorld(), newPlanMemory()];
    const base = { at: { x: -4300, z: 600 }, reachM: 1200 };
    const st = [0, 1, 2].map((i) => stretch(i));
    const p = planAndTell(w, input(groups, st, [], { base }), m);
    expect(mid(p.tasks.get(8)!.area)).toEqual({ x: -3100, z: 600 });
    groups[3].centre = { x: -2000, z: 650 };
    expect(planAndTell(w, input(groups, st, [], { base, now: 5 }), m).tasks.get(8)!.area.a).toEqual({ x: -3100, z: 600 });
    // (near enough: where it stands)
    expect(mid(planAndTell(handWorld(), input([...line(3), grp(8, -300, 600, { state: 'spent' })], st, [], { base: { at: { x: -900, z: 600 }, reachM: 1200 } }), newPlanMemory()).tasks.get(8)!.area)).toEqual({ x: -300, z: 600 });
  });
  it('one place nobody can take does not cost the side its reserve', () => {
    const groups = line(6, 3);
    const [w, m] = [handWorld(), newPlanMemory()];
    const takes = [{ id: 1, pos: { x: 600, z: 300 } }];
    const look = (t: number) => { for (const g of groups) if ((m.given[g.id] ?? '').startsWith('take:')) g.state = 'blocked'; return planAndTell(w, input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.3 * W })), [single(1, 2, 2 * W)], { now: t, takes }), m); };
    let p = look(0);
    for (let t = 5; t < 60; t += 5) p = look(t);
    expect(p.reserve.length).toBeGreaterThan(0);
    expect([...p.tasks.values()].filter((t) => t.kind === 'take').length).toBe(1); // (its row stays)
  });
});
