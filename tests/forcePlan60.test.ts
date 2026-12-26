import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState, GroupTask } from '../src/sim/groups/contracts';
import { FORCE, newPlanMemory, planForce, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { handWorld, planAndTell, tell, type HandWorld } from './helpers/command6';
import { matchStretches, newStretchBook } from '../src/sim/groups/stretches';

/**
 * 6.0 the HQ's force plan (docs/ARCHITECTURE_6.md 3.2): hand-made groups, no World.
 * The line runs north - south at x = 0, the enemy is in the east (facing 0). Stretches of 400 m.
 */
const W = 100; // a group's worth
const grp = (id: number, x: number, z: number, o: Partial<BattleGroup> = {}): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x, z }, strength: 1, have: {}, refill: 1, merged: [], ...o });
const stretch = (id: number, o: Partial<Stretch> = {}): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 0.3 * W, hold: W, enemy: W, threat: 0, ...o });
const single = (id: number, s: number, enemy: number, worth = 1): OpOption => ({ id, kind: 'single', entry: { x: 0, z: s * 400 + 200 }, axis: [{ x: -100, z: s * 400 + 200 }, { x: 900, z: s * 400 + 200 }], ground: { x: 300, z: s * 400 + 200 }, enemy, worth });
const line = (n: number, perStretch = 1, extra = 0): BattleGroup[] => {
  const out: BattleGroup[] = [];
  let id = 1;
  for (let s = 0; s < n; s++) for (let k = 0; k < perStretch; k++) out.push(grp(id++, -50 - k * 60, s * 400 + 200));
  for (let k = 0; k < extra; k++) out.push(grp(id++, -600, (n * 400) / 2 + k * 30));
  return out;
};
const input = (groups: BattleGroup[], stretches: Stretch[], options: OpOption[] = [], o: Partial<PlanInput> = {}): PlanInput => ({ owner: 0, now: 0, groups, stretches, options, worth: () => W, ...o });
const kinds = (p: { tasks: Map<number, GroupTask> }): Record<string, number> => { const r: Record<string, number> = {}; for (const t of p.tasks.values()) r[t.kind] = (r[t.kind] ?? 0) + 1; return r; };
const table = (p: { tasks: Map<number, GroupTask> }): string => [...p.tasks].sort((a, b) => a[0] - b[0]).map(([g, t]) => `${g}:${t.kind}#${t.id}r${t.revision}`).join(' ');
const mid2 = (a: { a: { x: number; z: number }; b: { x: number; z: number } }) => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
/** He has entered the ground of stretch `i` (`open`: at this look) and stands on it with `stand`. */
const inside = (m: PlanMemory, i: number, stand: number, open = true): Partial<PlanInput> => {
  if (open) (m.entered ??= {})[i] ??= { area: stretch(i).area, facing: 0, at: 0 };
  return { entered: [{ stretch: i, pos: { x: -200, z: i * 400 + 200 }, stand, comes: [] }] };
};
/** One look, told to the groups the real way (tests/helpers/command6.ts); one register per memory. */
const worlds = new WeakMap<PlanMemory, HandWorld>();
const step = (inp: PlanInput, m: PlanMemory) => { const w = worlds.get(m) ?? handWorld(); worlds.set(m, w); return planAndTell(w, inp, m); };

describe('the force plan: the whole table', () => {
  it('every group has exactly one task, every stretch an owner, and a reserve is kept by calculation', () => {
    const groups = [...line(6, 1, 3), grp(50, -900, 800, { kind: 'artillery' }), grp(51, -1500, 800, { kind: 'guard' })];
    const p = planForce(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i))), newPlanMemory());
    expect(p.tasks.size).toBe(groups.length);
    // (THE RESERVE IS ITS SHARE, 15 %: it had been everybody whom no row asked for, up to four fifths of an army at its capital. The two beyond it stand on the line)
    expect(kinds(p)).toEqual({ hold: 8, reserve: 1, support: 1, garrison: 1 });
    expect(p.tasks.get(50)!.supports).toBeDefined();
    expect(p.reserve.length).toBe(1);
    expect(p.idle).toBe('none offered');
  });
  it('fewer groups than stretches: the line is theirs all the same, each a sector, side by side; who has more than he can stand on screens it', () => {
    const groups = [grp(1, -50, 200), grp(2, -50, 1000)];
    const p = planForce(input(groups, [0, 1, 2].map((i) => stretch(i)), [], { standM: () => 500 }), newPlanMemory());
    const [a, b] = [p.tasks.get(1)!, p.tasks.get(2)!];
    expect([a.kind, b.kind]).toEqual(['screen', 'screen']);
    expect([a.area.a.z, a.area.b.z, b.area.a.z, b.area.b.z]).toEqual([0, 600, 600, 1200]);
    // (wide enough to stand on it: they hold)
    const q = planForce(input(groups, [0, 1, 2].map((i) => stretch(i)), [], { standM: () => 700 }), newPlanMemory());
    expect([...q.tasks.values()].map((t) => t.kind)).toEqual(['hold', 'hold']);
  });
  it('a sector is one task for as long as its group holds the line: the cut of the line changes, the number and the revision stay; a group in contact keeps its kind', () => {
    const groups = [grp(1, -50, 200), grp(2, -50, 1000)];
    const m = newPlanMemory();
    const st = (o: (i: number) => Partial<Stretch> = () => ({})): Stretch[] => [0, 1, 2].map((i) => stretch(i, o(i)));
    const p = step(input(groups, st(), [], { standM: () => 500 }), m);
    expect([p.tasks.get(1)!.kind, p.tasks.get(2)!.kind]).toEqual(['screen', 'screen']);
    const ids = [1, 2].map((g) => `${p.tasks.get(g)!.id}r${p.tasks.get(g)!.revision}`).join();
    // (the cut is one stretch longer by 90 m: the same two tasks, the ground of the one at that end longer)
    const q = step(input(groups, st((i) => (i === 2 ? { area: { a: { x: 0, z: 800 }, b: { x: 0, z: 1290 }, depthM: 200 } } : {})), [], { now: 1, standM: () => 500 }), m);
    expect([1, 2].map((g) => `${q.tasks.get(g)!.id}r${q.tasks.get(g)!.revision}`).join()).toBe(ids);
    expect([q.tasks.get(1)!.area.b.z, q.tasks.get(2)!.area.a.z, q.tasks.get(2)!.area.b.z]).toEqual([600, 600, 1290]);
    // (2 is in contact and its stretch is attacked, then quiet again: it holds, and goes on holding while it fights)
    groups[1].state = 'engaged';
    const hot = step(input(groups, st((i) => (i === 2 ? { attacked: true, threat: 3 } : {})), [], { now: 2, standM: () => 500 }), m);
    expect(hot.tasks.get(2)!.kind).toBe('hold');
    const after = step(input(groups, st(), [], { now: 3, standM: () => 500 }), m);
    expect(after.tasks.get(2)!.kind).toBe('hold');
    expect(after.tasks.get(2)!.id).toBe(p.tasks.get(2)!.id);
    groups[1].state = 'ready';
    expect(step(input(groups, st(), [], { now: 4, standM: () => 500 }), m).tasks.get(2)!.kind).toBe('screen');
  });
  it('spent groups refit where they are, cut ones break out toward the line; neither is counted as force', () => {
    const groups = [...line(3, 1), grp(8, -300, 600, { state: 'spent' }), grp(9, 1200, 600, { state: 'cut' })];
    const p = planForce(input(groups, [0, 1, 2].map((i) => stretch(i))), newPlanMemory());
    expect(p.tasks.get(8)!.kind).toBe('reserve');
    expect(p.tasks.get(8)!.area.a).toEqual({ x: -300, z: 600 });
    expect(p.tasks.get(9)!.kind).toBe('breakout');
    expect(p.tasks.get(9)!.level).toBe(3);
  });
});

describe('the force plan: the main effort', () => {
  // 6 stretches of need 100 held by one group each, 6 more groups behind; the enemy can bring 200 to stretch 2
  const scene = () => ({ groups: line(6, 1, 6), stretches: [0, 1, 2, 3, 4, 5].map((i) => stretch(i)) });

  it('2 : 1 at the entry, a second echelon behind it, the line still owned, the reserve kept', () => {
    const { groups, stretches } = scene();
    const p = planForce(input(groups, stretches, [single(1, 2, 2 * W)]), newPlanMemory());
    expect(p.main).not.toBeNull();
    expect(p.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.ratio - 0.01);
    expect(p.main!.first[0].length).toBe(4);
    expect(p.main!.second.length).toBeGreaterThanOrEqual(1);
    // replacements go to the first echelon first
    expect(p.refill.get(p.main!.first[0][0])).toBe(FORCE.refillMain);
    expect(p.refill.get(p.reserve[0] ?? p.main!.second[0])).toBeLessThan(FORCE.refillMain);
    expect(p.tasks.size).toBe(12);
    // the five other stretches are owned (held or screened), the entry by the effort
    // (by the ground, not by the head: the line is owned in sectors, and it gives what is beyond its floors — 5 x 30, two groups)
    const onLine = [...p.tasks.values()].filter((t) => t.kind === 'hold' || t.kind === 'screen' || t.kind === 'pin').map((t) => [t.area.a.z, t.area.b.z].sort((a, b) => a - b));
    for (const i of [0, 1, 3, 4, 5]) expect(onLine.some(([a, b]) => a <= i * 400 + 200 && b >= i * 400 + 200)).toBe(true);
    expect(onLine.length * W).toBeGreaterThanOrEqual(5 * 0.3 * W);
    expect(p.reserve.length).toBeGreaterThanOrEqual(1); // set aside before anything is raised above its floor
    expect(p.reserve.length + p.main!.second.length).toBeGreaterThanOrEqual(2);
  });

  it('replacements go by the kind and level of the task, whoever gave it; who is out of the fight comes with the main effort until he is fit', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const order = (kind: 'attack' | 'hold', level: number): GroupTask => ({ id: 900, kind, area: { a: { x: 300, z: 900 }, b: { x: 300, z: 1100 }, depthM: 200 }, facing: 0, level, byPlayer: true, revision: 1 }) as GroupTask;
    const groups = [...line(6, 1, 4), grp(60, -100, 1000, { task: order('attack', 3) }), grp(61, -100, 1300, { task: order('hold', 1) }), grp(62, -100, 700, { task: order('hold', 1), state: 'spent', strength: 0.3 }), grp(63, -300, 700, { state: 'spent', strength: 0.3 })];
    const m = newPlanMemory();
    const p = planForce(input(groups, st), m);
    expect([60, 61, 62, 63].map((id) => p.refill.get(id))).toEqual([FORCE.refillMain, 1, FORCE.refillMain, FORCE.refillMain]);
    // (his order stays his: it is not taken for a refit)
    expect(p.tasks.get(62)!.id).toBe(900);
    // the HQ's own is a refit until its strength is back
    groups[groups.length - 1].state = 'ready';
    groups[groups.length - 1].strength = 0.6;
    expect(planForce(input(groups, st, [], { now: 1 }), m).refill.get(63)).toBe(FORCE.refillMain);
    groups[groups.length - 1].strength = 0.9;
    expect(planForce(input(groups, st, [], { now: 2 }), m).refill.get(63)).toBeLessThan(FORCE.refillMain);
  });
  it('the doctrine sets how superior the first echelon must be and how much is kept in reserve (PlanInput.style)', () => {
    const go = (ratio: number, reserve: number) => { const { groups, stretches } = scene(); return planForce(input(groups, stretches, [single(1, 2, 2 * W)], { style: { ratio, reserve } }), newPlanMemory()); };
    const first = (r: number): number => go(r, 1).main!.first[0].length;
    expect([first(0.85), first(1), first(1.13)]).toEqual([3, 4, 5]);
    expect(go(1, 0.3).reserve.length).toBeLessThan(go(1, 1.7).reserve.length);
  });
  it('at 1 : 1 in total with nothing to spare it is not begun: no 10 of 27, no split', () => {
    const groups = line(6, 1, 1);
    const p = planForce(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [single(1, 2, 4 * W)]), newPlanMemory());
    expect(p.main).toBeNull();
    expect(p.idle).toBe('no force');
    expect(kinds(p).attack).toBeUndefined();
  });
  it('the weaker entry is taken when the stronger cannot be given its least', () => {
    const { groups, stretches } = scene();
    const p = planForce(input(groups, stretches, [single(1, 2, 9 * W, 5), single(2, 4, 2 * W, 1)]), newPlanMemory());
    expect(p.main!.option.id).toBe(2);
  });
  it('groups attacking side by side share one go: given when all stand ready, or when one of them is stuck; the second echelon waits for the first to be through', () => {
    const { stretches } = scene();
    const groups = scene().groups.map((g) => ({ ...g, state: 'moving' as GroupState }));
    const m = newPlanMemory();
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts), m);
    const firsts = p.main!.first[0];
    expect(p.tasks.get(firsts[0])!.go).toBe(false);
    expect(p.tasks.get(p.main!.second[0])!.go).toBe(false);
    for (const id of firsts.slice(0, 3)) groups.find((g) => g.id === id)!.state = 'ready';
    expect(step(input(groups, stretches, opts, { now: 10 }), m).tasks.get(firsts[0])!.go).toBe(false);
    groups.find((g) => g.id === firsts[3])!.state = 'blocked'; // one is stuck: the others do not wait for it
    const q = step(input(groups, stretches, opts, { now: 20 }), m);
    expect(q.tasks.get(firsts[0])!.go).toBe(true);
    expect(q.tasks.get(firsts[0])!.revision).toBe(p.tasks.get(firsts[0])!.revision);
  });
  it('an operation is a commitment: its ground and first echelon stay through a new cut and a swinging estimate; it ends only by an event, and the reason is kept', () => {
    const { groups, stretches } = scene();
    const m = newPlanMemory();
    const p = step(input(groups, stretches, [single(1, 2, 2 * W)]), m);
    const firsts = p.main!.first[0];
    const area = p.tasks.get(firsts[0])!.area;
    // the line is cut anew 150 m forward and the estimate swings by a third either way: nothing of the effort changes
    for (let k = 1; k <= 6; k++) {
      const moved = stretches.map((s) => ({ ...s, area: { ...s.area, a: { x: 150, z: s.area.a.z }, b: { x: 150, z: s.area.b.z } } }));
      const q = step(input(groups, moved, [single(1, 2, (k % 2 ? 2.6 : 1.4) * W)], { now: k * 10 }), m);
      expect(q.main!.first[0]).toEqual(firsts);
      expect(q.tasks.get(firsts[0])!.area).toEqual(area);
      expect(q.tasks.get(firsts[0])!.revision).toBe(p.tasks.get(firsts[0])!.revision);
    }
    // the defender brings 5 x: between the decision points no estimate is looked at, and dropping off the list ends nothing
    expect(step(input(groups, stretches, [single(1, 2, 5 * W)], { now: 90 }), m).main).not.toBeNull();
    expect(step(input(groups, stretches, [], { now: 95 }), m).main).not.toBeNull();
    // a group reports blocked (decision c): the rest is weighed against what he can bring now, and it ends as outweighed
    groups.find((g) => g.id === firsts[0])!.state = 'blocked';
    // (9 x: more than the side can pay at all, so it is not begun again on the spot)
    const r = step(input(groups, stretches, [single(1, 2, 9 * W)], { now: 100 }), m);
    expect(r.main).toBeNull();
    for (const g of groups) g.state = 'ready';
    expect(m.ended![m.ended!.length - 1]).toMatchObject({ id: 1, reason: 'outweighed', at: 100 });
    expect(step(input(groups, stretches, [single(1, 2, 2 * W)], { now: 110 }), m).main).not.toBeNull(); // (clearly less than 900 again)
    // objective reached
    groups.find((g) => g.id === m.op!.first![0][0])!.state = 'done';
    // the entry is taken: a step, not the end. The first echelon gets the objective as its ground in a NEW task and goes
    const lead = m.op!.first![0][0];
    const before = m.tasks[`attack:1:0`]?.id;
    const on = step(input(groups, stretches, [single(1, 2, 2 * W)], { now: 150 }), m);
    expect(on.main).not.toBeNull();
    expect(m.op!.through).toBe(true);
    const t = on.tasks.get(lead)!;
    expect(t.kind).toBe('attack');
    expect(t.id).not.toBe(before);
    // (a new task is judged anew: `done` of the last task says nothing; it goes when its groups stand ready for THIS one)
    expect(t.go).toBe(false);
    // (its ground is the objective, as wide as the force on it: each group of the first echelon its own part across the axis)
    const parts = m.op!.first![0].map((id) => on.tasks.get(id)!.area);
    expect(new Set(parts.map((a) => `${a.a.z}:${a.b.z}`)).size).toBe(parts.length);
    expect(parts.every((a) => Math.abs(a.a.x - 900) < 1 && Math.abs(Math.abs(a.b.z - a.a.z) - 200) < 1)).toBe(true);
    // (the objective lies in the middle of ONE part, not on the joint of two; the parts lie side by side without a gap)
    expect(parts.filter((a) => Math.abs(mid2(a).z - 1000) < 1).length).toBe(1);
    const ends = parts.flatMap((a) => [a.a.z, a.b.z]);
    expect(Math.max(...ends) - Math.min(...ends)).toBeCloseTo(parts.length * 200, 0);
    expect(Math.abs((Math.max(...ends) + Math.min(...ends)) / 2 - 1000)).toBeLessThanOrEqual(100 + 1e-6);
    for (const g of groups) g.state = 'ready';
    expect(step(input(groups, stretches, [single(1, 2, 2 * W)], { now: 152 }), m).tasks.get(lead)!.go).toBe(true);
    // standing done at the objective does not end it either; the objective fallen does
    expect(step(input(groups, stretches, [single(1, 2, 2 * W)], { now: 155 }), m).main).not.toBeNull();
    step(input(groups, stretches, [], { now: 158, gone: [1] }), m);
    expect(m.ended![m.ended!.length - 1]).toMatchObject({ reason: 'reached', at: 158 });
    // the directive forbids attacks
    for (const g of groups) g.state = 'ready';
    step(input(groups, stretches, [single(2, 4, 2 * W)], { now: 160 }), m);
    expect(m.op).not.toBeNull();
    const d = step(input(groups, stretches, [single(2, 4, 2 * W)], { now: 170, noAttack: true }), m);
    expect(d.idle).toBe('directive');
    expect(m.ended![m.ended!.length - 1].reason).toBe('directive');
  });
  it('defence: every hold has its fallback ground behind it (a second line that joins up); a shoulder gives nothing away; a take ends when the place is ours', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i, i === 3 ? { shoulder: true } : {}));
    const p = planForce(input(line(6, 1, 2), st), newPlanMemory());
    const holds = [...p.tasks.values()].filter((t) => t.kind === 'hold');
    expect(holds.length).toBe(7); // (eight groups: one is the reserve's share, the one beyond it stands on the line)
    for (const t of holds) { expect(t.fallback!.a.x).toBe(t.area.a.x - FORCE.fallbackM); expect(t.fallback!.a.z).toBe(t.area.a.z); }
    expect([...p.why.values()].filter((w) => w === 'plan.shoulder').length).toBe(1);
    const groups = [1, 2, 3].map((i) => grp(i, 0, i * 100));
    const takes = [{ id: 1, pos: { x: 500, z: 100 } }];
    const m = newPlanMemory();
    const a = step(input(groups, [], [], { takes }), m);
    const who = [...a.tasks].find(([, t]) => t.kind === 'take')![0];
    groups.find((g) => g.id === who)!.state = 'done';
    // (`done` for a take is: the place is ours. Until the adapter stops offering it the group stays and the need stands)
    const b = step(input(groups, [], [], { takes, now: 10 }), m);
    expect(b.tasks.get(who)!.kind).toBe('take');
    const c = step(input(groups, [], [], { takes: [], now: 20 }), m);
    expect([...c.tasks.values()].some((t) => t.kind === 'take')).toBe(false);
  });
  it('with guns behind it the assault waits for the preparation, and for nothing else; the guns\' task names whom they support and where they stand', () => {
    const groups = [...scene().groups, grp(40, -900, 1000, { kind: 'artillery' })];
    const { stretches } = scene();
    const m = newPlanMemory();
    let prep = 'none';
    const o = { preparation: () => prep, firingArea: () => ({ a: { x: -700, z: 1000 }, b: { x: -700, z: 1000 }, depthM: 120 }) };
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts, { ...o, now: 10 }), m);
    const lead = p.main!.first[0][0];
    expect(p.tasks.get(lead)!.go).toBe(false);
    const gt = p.tasks.get(40)!;
    expect(gt.kind).toBe('support');
    expect(gt.supports).toBe(lead);
    expect(gt.area.a).toEqual({ x: -700, z: 1000 });
    prep = 'firing';
    expect(step(input(groups, stretches, opts, { ...o, now: 20 }), m).tasks.get(lead)!.go).toBe(false);
    prep = 'over';
    const q = step(input(groups, stretches, opts, { ...o, now: 40 }), m);
    expect(q.tasks.get(lead)!.go).toBe(true);
    expect(q.tasks.get(lead)!.id).toBe(p.tasks.get(lead)!.id);
    expect(q.tasks.get(lead)!.revision).toBe(p.tasks.get(lead)!.revision); // go is a flag, not a new task
    prep = 'firing';
    expect(step(input(groups, stretches, opts, { ...o, now: 50 }), m).tasks.get(lead)!.go).toBe(true); // gone stays gone
    // guns that fire nothing ('none' once they have been told) do not hold it
    const m2 = newPlanMemory();
    const g2 = [...scene().groups, grp(40, -900, 1000, { kind: 'artillery' })];
    prep = 'none';
    expect(step(input(g2, stretches, opts, o), m2).tasks.get(lead)!.go).toBe(false);
    expect(step(input(g2, stretches, opts, { ...o, now: 5 }), m2).tasks.get(lead)!.go).toBe(true);
  });
  it('its only battery at a line under attack, the assault goes without it, and does not wait for it', () => {
    const groups = [...scene().groups, grp(40, -900, 1000, { kind: 'artillery' })];
    const { stretches } = scene();
    const hot = stretches.map((s) => (s.id === 5 ? { ...s, attacked: true, threat: 3 as const } : s));
    const m = newPlanMemory();
    const line = stretches.find((s) => s.id === 5)!.area;
    const middle = { x: (line.a.x + line.b.x) / 2, z: (line.a.z + line.b.z) / 2 };
    // (the enemy is in reach of that stretch only; nobody has fired a preparation)
    const o = { preparation: () => 'none', firingArea: (t: { area: { a: { x: number; z: number }; b: { x: number; z: number } } }) => ({ a: { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 }, b: { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 }, depthM: 120 }), inReach: (a: { a: { x: number; z: number } }) => (Math.hypot(a.a.x - middle.x, a.a.z - middle.z) < 400 ? W : 0) };
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, hot, opts, { ...o, now: 10 }), m);
    const lead = p.main!.first[0][0];
    expect(p.tasks.get(40)!.supports).not.toBe(lead);
    expect(p.tasks.get(p.tasks.get(40)!.supports!)!.kind).toMatch(/hold|screen/);
    expect(p.tasks.get(40)!.area.a).toEqual(middle); // (before the stretch the enemy threatens, though its group holds two more)
    expect(p.tasks.get(lead)!.go).toBe(false);
    expect(step(input(groups, hot, opts, { ...o, now: 20 }), m).tasks.get(lead)!.go).toBe(true);
  });
  it('a battery with no ground to fire from, or no way there, stays where it is under one task: no new revision while it stands', () => {
    const { stretches } = scene();
    const to = { a: { x: -700, z: 1000 }, b: { x: -700, z: 1000 }, depthM: 120 };
    for (const o of [{ firingArea: () => null }, { firingArea: () => to, gunsWay: () => false }]) {
      const m = newPlanMemory();
      const at = (x: number, now: number) => step(input([...scene().groups, grp(40, x, 1000, { kind: 'artillery' })], stretches, [], { ...o, preparation: () => 'none', inReach: () => 100, now }), m).tasks.get(40)!;
      const first = at(-900, 10);
      expect([first.kind, first.area.a]).toEqual(['support', { x: -900, z: 1000 }]);
      for (let k = 1; k < 6; k++) { const t = at(-900 + (k % 2) * 40, 10 + k); expect([t.id, t.revision, t.area.a]).toEqual([first.id, first.revision, first.area.a]); }
    }
  });
  it('a threat at home does not recall the attack: it is met from the reserve, then the second echelon, then quiet stretches', () => {
    const { groups, stretches } = scene();
    const m = newPlanMemory();
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts), m);
    const firsts = [...p.main!.first[0]];
    const hot = stretches.map((s) => (s.id === 5 ? { ...s, threat: 3 as const, enemy: 3 * W, hold: 2 * W } : s));
    const q = step(input(groups, hot, opts, { now: 30 }), m);
    expect(q.main).not.toBeNull();
    expect(q.main!.first[0]).toEqual(firsts);
    // its hold is 200 now, and the reserve can bring that much: the stretch keeps its group and nobody is taken from the effort
    const on5 = [...q.tasks].filter(([, t]) => (t.kind === 'hold' || t.kind === 'screen') && Math.max(t.area.a.z, t.area.b.z) === 2400).map(([g]) => g);
    expect(on5.length).toBeGreaterThanOrEqual(1);
    // it comes from the second echelon or a quiet stretch; the reserve is not touched, the first echelon never
    for (const g of on5) expect(firsts).not.toContain(g);
    expect(q.reserve).toEqual(p.reserve);
  });
  it('it ends for a reason in itself: objective reached, or its first echelon blocked; then the groups go back to the line', () => {
    const { groups, stretches } = scene();
    const m = newPlanMemory();
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts), m);
    for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.state = 'blocked';
    for (const g of groups) if ((m.given[g.id] ?? '').startsWith('exploit:') || (m.given[g.id] ?? '').startsWith('shoulder:')) g.state = 'spent'; // (nothing behind to feed with)
    // stopped one after the other while the whole still outweighs what is known there: committed again TOGETHER (a new revision for all, one go)
    const again = step(input(groups, stretches, [], { now: 50 }), m);
    expect(again.main).not.toBeNull();
    expect(p.main!.first[0].every((id) => again.tasks.get(id)!.id === p.tasks.get(id)!.id && again.tasks.get(id)!.revision > p.tasks.get(id)!.revision)).toBe(true);
    for (const g of groups) if ((m.given[g.id] ?? '').startsWith('exploit:') || (m.given[g.id] ?? '').startsWith('shoulder:')) g.state = 'spent';
    expect(step(input(groups, stretches, [], { now: 51 }), m).main).not.toBeNull(); // (the old reports are not read again)
    for (const g of groups) if ((m.given[g.id] ?? '').startsWith('exploit:') || (m.given[g.id] ?? '').startsWith('shoulder:')) g.state = 'spent';
    // stopped again after the common go: it has gained no ground and ends as stopped
    for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.stateAt = 55;
    step(input(groups, stretches, [], { now: 56 }), m); // (stopped for good: a second arm is asked for, the ground gives none)
    const q = step(input(groups, stretches, [], { now: 57 }), m);
    expect(q.main).toBeNull();
    expect(m.ended![m.ended!.length - 1]).toMatchObject({ id: 1, reason: 'stopped' });
    expect(m.ended![m.ended!.length - 1].detail).toMatch(/^ours \d+ of \d+ groups/);
    expect(q.tasks.size).toBe(12);
    expect(kinds(q).hold).toBe(6);
    // not begun again against as much; again when the defender can bring clearly less
    for (const g of groups) g.state = 'ready';
    // (… with as MUCH, that is: against the same enemy the next first echelon is clearly stronger than the one that was stopped, or there is none)
    const next = step(input(groups, stretches, opts, { now: 60 }), m);
    if (next.main) expect(next.main.first.flat().length * W * FORCE.againShare).toBeGreaterThanOrEqual(p.main!.first.flat().length * W);
    expect(step(input(groups, stretches, [single(1, 2, 1.4 * W)], { now: 70 }), m).main).not.toBeNull();
  });
});

describe('the force plan: need is a risk budget', () => {
  it('at parity a side can attack by taking risk elsewhere: floors first, the risk written down per stretch and in the reason', () => {
    // 6 stretches (floor 30, hold 100), 8 groups, the defender can bring 200 to stretch 2: 4 groups go, 4 are left for 5 stretches
    const groups = line(6, 1, 2);
    const p = planForce(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [single(1, 2, 2 * W)]), newPlanMemory());
    expect(p.main).not.toBeNull();
    expect(p.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.ratio - 0.01);
    expect(p.tasks.size).toBe(8);
    const risky = [...p.risk].filter(([, r]) => r > 0);
    expect(risky.length).toBeGreaterThanOrEqual(1);
    expect(p.risk.get(2)).toBe(0);
    // an empty stretch is watched by a held neighbour, never two empty side by side without one
    const on = [...p.tasks.values()].filter((t) => t.kind === 'hold' || t.kind === 'screen' || t.kind === 'pin').sort((x, y) => x.area.a.z - y.area.a.z);
    expect(on[0].area.a.z).toBe(0);
    expect(on[on.length - 1].area.b.z).toBe(2400);
    for (let i = 1; i < on.length; i++) expect(on[i].area.a.z === on[i - 1].area.b.z || (on[i - 1].area.b.z <= 800 && on[i].area.a.z >= 1200)).toBe(true);
  });
  it('with no operation every stretch gets its hold; the quiet stretches beside an entry held in full make holding attacks', () => {
    const p0 = planForce(input(line(6, 1, 2), [0, 1, 2, 3, 4, 5].map((i) => stretch(i))), newPlanMemory());
    expect([...p0.risk.values()].every((r) => r === 0)).toBe(true);
    const p = planForce(input(line(6, 1, 8), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [single(1, 2, 2 * W)]), newPlanMemory());
    const pins = [...p.tasks.values()].filter((t) => t.kind === 'pin');
    expect(pins.length).toBe(2);
    expect(pins.every((t) => t.opId === 1 && t.axis!.length === 2)).toBe(true);
  });
  it('against known armour no infantry group without anti-tank weapons goes first; over a river the effort is stronger', () => {
    const groups = line(6, 1, 6);
    for (const g of groups) g.have = { infantry: 8, at_gun: g.id % 2 }; // (the register's slot names: battleGroups.slotOf)
    const p = planForce(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [{ ...single(1, 2, 1.5 * W), armour: true }]), newPlanMemory());
    expect(p.main!.first[0].length).toBeGreaterThanOrEqual(3);
    for (const id of p.main!.first[0]) expect(id % 2).toBe(1);
    const dry = planForce(input(line(6, 1, 6), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [single(1, 2, 1.6 * W)]), newPlanMemory());
    const wet = planForce(input(line(6, 1, 6), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [{ ...single(1, 2, 1.6 * W), river: true }]), newPlanMemory());
    expect(wet.main!.first[0].length).toBeGreaterThan(dry.main!.first[0].length);
  });
});

describe('the force plan: lasting stretches and the save', () => {
  it('a new cut of the line keeps the ids by the ground shared; split and merge are told; the operation keeps its entry as a place', () => {
    const book = newStretchBook();
    const cut = (z0: number, z1: number) => ({ a: { x: 0, z: z0 }, b: { x: 0, z: z1 }, facing: 0 });
    const first = matchStretches(book, [cut(0, 400), cut(400, 800), cut(800, 1200)]);
    expect(first.ids).toEqual([1, 2, 3]);
    // the same line cut a little differently, and moved 40 m forward: the same stretches
    const again = matchStretches(book, [{ ...cut(0, 430), a: { x: 40, z: 0 }, b: { x: 40, z: 430 } }, cut(430, 790), cut(790, 1200)]);
    expect(again.ids).toEqual([1, 2, 3]);
    expect(again.events).toEqual([]);
    // the middle one is split, then two are merged
    const split = matchStretches(book, [cut(0, 430), cut(430, 640), cut(640, 790), cut(790, 1200)]);
    expect(split.ids.slice(0, 2)).toEqual([1, 2]);
    expect(split.ids[3]).toBe(3);
    expect(split.events).toEqual([{ kind: 'split', from: 2, to: split.ids[2] }]);
    const merged = matchStretches(book, [cut(0, 640), cut(640, 790), cut(790, 1200)]);
    expect(merged.events).toEqual([{ kind: 'merge', from: 2, into: 1 }]);
    // the plan: the group of the merged stretch stays with the ground, and the operation lives through a re-cut
    const groups = line(6, 1, 6);
    const m = newPlanMemory();
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), opts), m);
    const firsts = p.main!.first[0];
    const recut = [0, 1, 2, 3, 4, 5].map((i) => ({ ...stretch(i), id: i + 10 })); // every id new, the ground the same
    const q = step(input(groups, recut, opts, { now: 10 }), m);
    expect(q.main!.first[0]).toEqual(firsts);
    expect(q.main!.entries).toEqual([12]);
    expect(q.tasks.get(firsts[0])!.id).toBe(p.tasks.get(firsts[0])!.id);
  });
  it('the memory is plain data: saved in the middle of an operation and loaded, the plan goes on as if nothing had happened', () => {
    const mk = () => [...line(6, 1, 6), grp(40, -900, 1000, { kind: 'artillery' })];
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const opts = [single(1, 2, 2 * W), single(2, 4, 2 * W, 3)];
    const a = mk();
    const ma = newPlanMemory();
    step(input(a, st, opts, { preparation: () => 'firing' }), ma);
    step(input(a, st, opts, { now: 10, preparation: () => 'over' }), ma);
    const saved = JSON.parse(JSON.stringify({ m: ma, groups: a })) as { m: PlanMemory; groups: BattleGroup[] };
    const live = step(input(a, st, opts, { now: 20, preparation: () => 'firing' }), ma);
    const loaded = planForce(input(saved.groups, st, opts, { now: 20, preparation: () => 'firing', taskIds: saved.m.regIds }), saved.m);
    expect(tell(handWorld(), saved.groups, loaded, saved.m)).toBe(0);
    expect(table(loaded)).toBe(table(live));
    expect(loaded.main!.option.id).toBe(live.main!.option.id);
    expect(loaded.tasks.get(loaded.main!.first[0][0])!.go).toBe(true);
    expect(JSON.stringify(saved.m)).toBe(JSON.stringify(ma));
  });
});

describe('the force plan: places, the siege, the counter-attack', () => {
  it('places nobody defends are a detachment\'s job: neighbouring ones are ONE take row, one task with its area over all of them; a defended place is a row of its own and wants a body', () => {
    const groups = [1, 2, 3, 4, 5].map((i) => grp(i, 0, i * 100));
    const takes = [{ id: 1, pos: { x: 500, z: 100 } }, { id: 2, pos: { x: 500, z: 300 } }, { id: 3, pos: { x: 500, z: 500 } }, { id: 4, pos: { x: 3000, z: 300 } }];
    const m = newPlanMemory();
    const p = step(input(groups, [], [], { takes }), m);
    expect(p.tasks.size).toBe(5);
    const on = [...p.tasks].filter(([, t]) => t.kind === 'take');
    // (the three neighbours are one run, the far one is a run of its own. IN THE OPENING WHO IS LEFT TAKES TOO: a run
    // has as many groups as it has places at most, each a part of its ground; the fifth group is the reserve)
    expect(on.length).toBe(4);
    const parts = on.map(([, t]) => t).filter((t) => t.area.a.x === 500);
    expect(parts.length).toBe(3);
    const run = parts[0];
    expect([Math.min(...parts.flatMap((t) => [t.area.a.z, t.area.b.z])), Math.max(...parts.flatMap((t) => [t.area.a.z, t.area.b.z]))]).toEqual([100, 500]);
    expect([...p.tasks.values()].filter((t) => t.kind === 'reserve').length).toBe(1);
    expect(p.why.get(on[0][0])).toBe('plan.take');
    expect(step(input(groups, [], [], { takes, now: 5 }), m).tasks.get(on[0][0])!.id).toBe(on[0][1].id);
    // one of the run is ours: the same row, the same task, for the places that are left
    const q = step(input(groups, [], [], { takes: takes.slice(1), now: 30 }), m);
    expect([...q.tasks.values()].some((t) => t.kind === 'take' && t.id === run.id)).toBe(true);
    // a place with a known defender is a row of its own, and wants a body that outweighs him
    const d = step(input([1, 2, 3, 4, 5].map((i) => grp(i, 0, i * 100)), [], [], { takes: [...takes.slice(1), { id: 9, pos: { x: 500, z: 900 }, enemy: 1.5 * W }], now: 40 }), newPlanMemory());
    const body = [...d.tasks].filter(([, t]) => t.kind === 'take' && t.area.a.z === 900 && t.area.b.z === 900);
    expect(body.length).toBeGreaterThanOrEqual(2);
    expect(d.why.get(body[0][0])).toBe('plan.take.defended');
    // and an operation can be begun with no line at all
    const o: OpOption = { id: 7, kind: 'single', entry: { x: 0, z: 200 }, axis: [{ x: 0, z: 200 }, { x: 900, z: 200 }], enemy: W, worth: 1 };
    expect(planForce(input([1, 2, 3, 4, 5].map((i) => grp(i, 0, i * 100)), [], [o]), newPlanMemory()).main!.first[0].length).toBe(2);
  });
  it('a place is taken by foot: tanks go to one only behind infantry of the same task, and never alone', () => {
    const tank = (id: number, x: number, z: number): BattleGroup => grp(id, x, z, { kind: 'armour' });
    const onTake = (p: { tasks: Map<number, GroupTask> }): number[] => [...p.tasks].filter(([, t]) => t.kind === 'take').map(([g]) => g).sort((x, y) => x - y);
    // (open places, the tanks much nearer: the foot goes)
    const open = [{ id: 1, pos: { x: 600, z: 200 } }, { id: 2, pos: { x: 3000, z: 200 } }];
    expect(onTake(planForce(input([tank(1, 500, 200), tank(2, 2900, 200), grp(3, -300, 200), grp(4, -300, 300)], [], [], { takes: open }), newPlanMemory()))).toEqual([3, 4]);
    // (an army of tanks alone takes its places with them)
    expect(onTake(planForce(input([tank(1, 500, 200), tank(2, 2900, 200)], [], [], { takes: open }), newPlanMemory()))).toEqual([1, 2]);
    // a defended place wants two groups; the tanks are nearer: they wait until the foot is there before them, then both have the one task
    const takes = [{ id: 9, pos: { x: 600, z: 200 }, enemy: 1.8 * W }];
    const groups = [tank(1, 300, 200), grp(2, -400, 200)];
    expect(onTake(planForce(input(groups, [], [], { takes }), newPlanMemory()))).toEqual([2]);
    groups[1].centre = { x: 400, z: 200 };
    const m = newPlanMemory();
    const both = step(input(groups, [], [], { takes, now: 10 }), m);
    expect(onTake(both)).toEqual([1, 2]);
    expect(both.tasks.get(1)!.id).toBe(both.tasks.get(2)!.id);
    // (the foot is spent: the tanks do not stay on the task alone)
    groups[1].state = 'spent';
    expect(onTake(step(input([...groups, grp(3, -3000, 200)], [], [], { takes, now: 20 }), m))).toEqual([3]);
  });
  it('THE OPENING: while a place is left that nobody owns, nobody defends and no group of ours goes to, no operation begins; a threat alone ends nothing; a body inside our ground does', () => {
    // 6 stretches, 9 groups; two runs of places before the line, one of them nearer to a hostile capital (`far`)
    const takes = [{ id: 1, pos: { x: 600, z: 300 } }, { id: 2, pos: { x: 600, z: 700 } }, { id: 3, pos: { x: 2500, z: 2000 }, far: true }];
    const opt = [single(1, 2, 2 * W)];
    const st = (o: (i: number) => Partial<Stretch> = () => ({})): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.3 * W, ...o(i) }));
    const groups = line(6, 1, 3);
    const m = newPlanMemory();
    const p = step(input(groups, st(), opt, { takes }), m);
    expect(p.main).toBeNull();
    expect(p.idle).toBe('opening');
    // (the far place has its group too, and nobody stands in reserve while a run has more places than groups)
    const on = [...p.tasks.values()].filter((t) => t.kind === 'take');
    expect(on.some((t) => t.area.a.x === 2500)).toBe(true);
    expect(on.length).toBe(3);
    // (stretches are threatened — his own parties walk out: the places stay, the far one too, no group is given back)
    const q = step(input(groups, st((i) => (i < 3 ? { threatened: true, threat: 1 } : {})), opt, { takes, now: 1 }), m);
    expect([...q.tasks.values()].filter((t) => t.kind === 'take').map((t) => t.id).sort()).toEqual(on.map((t) => t.id).sort());
    // (every place has a group going to it: the opening is over for the choice, an operation may begin with who is not taking)
    expect(q.idle).not.toBe('opening');
    const takers = [...q.tasks].filter(([, t]) => t.kind === 'take').map(([g]) => g);
    if (q.main) for (const g of takers) expect(q.main.first.flat().includes(g)).toBe(false);
    // (a body inside our ground: the far place is no longer ours to race for)
    const m2 = newPlanMemory();
    const r = step(input(line(6, 1, 3), st((i) => (i === 4 ? { attacked: true, threat: 3, hold: W, enemy: 2 * W } : {})), opt, { takes }), m2);
    expect(r.idle).not.toBe('opening');
    expect([...r.tasks.values()].some((t) => t.kind === 'take' && t.area.a.x === 2500)).toBe(false);
    // (no place left: no opening)
    expect(planForce(input(line(6, 1, 3), st(), opt), newPlanMemory()).idle).not.toBe('opening');
  });
  it('a siege: the storm in echelons, and block tasks on the ring from what is left', () => {
    const ring = [{ a: { x: 1200, z: 700 }, b: { x: 1200, z: 700 }, depthM: 150 }, { a: { x: 1200, z: 1300 }, b: { x: 1200, z: 1300 }, depthM: 150 }];
    const p = planForce(input(line(6, 1, 8), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [{ ...single(1, 2, 2 * W), ring }]), newPlanMemory());
    expect(p.main!.first[0].length).toBe(4);
    expect(p.main!.second.length).toBeGreaterThanOrEqual(1);
    // (nobody stands in a ring behind an enemy line that still holds: the blocks come when the entry is taken)
    expect(kinds(p).block).toBeUndefined();
    const m = newPlanMemory();
    const groups = line(6, 1, 8);
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const a = step(input(groups, st, [{ ...single(1, 2, 2 * W), ring }]), m);
    step(input(groups, st, [{ ...single(1, 2, 2 * W), ring }], { now: 5 }), m);
    groups.find((g) => g.id === a.main!.first[0][0])!.state = 'done';
    expect(kinds(step(input(groups, st, [{ ...single(1, 2, 2 * W), ring }], { now: 10 }), m)).block).toBe(2);
    // with nothing known before the objective the effort goes for the objective itself, and the ring stands at once
    const { ground: _g, ...bare } = single(1, 2, 2 * W);
    expect(kinds(planForce(input(line(6, 1, 8), st, [{ ...bare, ring }]), newPlanMemory())).block).toBe(2);
  });
  it('ground he entered is attacked by the reserve and the surplus beside it at the price of throwing him out, who holds there counted; more of him than they can stand against ends it; a cut group is relieved', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const groups = line(6, 1, 3);
    const p = step(input(groups, st), m);
    expect(p.reserve.length).toBe(1);
    const q = step(input(groups, st, [], { now: 10, ...inside(m, 2, 3 * W) }), m); // (thrown out at 1.6: 4.8, four of it by those who hold there and beside)
    // (a row of its own, the soonest there: here of the line itself, who stands there beyond what his stretch needs)
    const strike = [...q.tasks].filter(([, t]) => t.kind === 'attack').map(([g]) => g);
    expect(strike.length).toBe(2);
    expect(strike.every((g) => q.why.get(g) === 'plan.counter')).toBe(true);
    expect(m.held).toEqual([0, 1, 2, 3, 4, 5]); // (no stretch is emptied for it)
    // its groups keep it while the ground is not ours, twice his first strength or not: they stand against 4.5 with those who hold, and with who is free after them not against 12
    const again = step(input(groups, st, [], { now: 15, ...inside(m, 2, 4.5 * W) }), m);
    expect(strike.every((g) => again.tasks.get(g)!.id === q.tasks.get(g)!.id)).toBe(true);
    const weak = step(input(groups, st, [], { now: 20, ...inside(m, 2, 12 * W) }), m);
    expect(strike.every((g) => weak.tasks.get(g)!.kind !== 'attack')).toBe(true);
    expect([...step(input(groups, st, [], { now: 30, relief: { pos: { x: 900, z: 1000 }, enemy: W, of: 99 } }), m).why.values()]).toContain('plan.relief');
  });
});

describe('the force plan: attack and defence in one judgement', () => {
  it('only an ATTACKED stretch is raised before the effort; to one that is being lost the reserve is sent before he is there, as many as win it, and stays until that race is over', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i, i === 5 ? { threat: 1, threatened: true, enemy: 2 * W, hold: W } : {}));
    const race = { stretch: 5, comes: [1, 2, 3, 4].map(() => ({ t: 900, worth: W / 2 })), worth: 2 * W };
    const m = newPlanMemory();
    const groups = line(6, 1, 10);
    const a = step(input(groups, st, [single(1, 2, 2 * W)]), m);
    expect(a.main).not.toBeNull();
    expect(a.reserve.length).toBeGreaterThanOrEqual(2);
    const sent = (p: typeof a): number[] => [...p.tasks].filter(([g]) => m.given[g] === 'meet:5').map(([g]) => g);
    const b = step(input(groups, st, [single(1, 2, 2 * W)], { now: 1, races: [race] }), m);
    expect(sent(b).length).toBe(1); // (the holder and one more are as many as he)
    expect(a.reserve).toContain(sent(b)[0]);
    const at = b.tasks.get(sent(b)[0])!;
    expect([at.kind, at.area.a.x, at.area.a.z]).toEqual(['reserve', -100, 2200]);
    expect(b.main!.first).toEqual(a.main!.first); // (the effort goes on)
    // the same race at the next looks: the same group, the same task; over: it is the reserve again
    const c = step(input(groups, st, [single(1, 2, 2 * W)], { now: 2, races: [race] }), m);
    expect(c.tasks.get(sent(b)[0])!.id).toBe(at.id);
    const d = step(input(groups, st, [single(1, 2, 2 * W)], { now: 3 }), m);
    expect(sent(d)).toEqual([]);
    // a race nobody of it can win: nobody is sent
    step(input(groups, st, [single(1, 2, 2 * W)], { now: 4, races: [{ ...race, comes: race.comes.map((c) => ({ ...c, worth: 5 * W })) }] }), m);
    expect(Object.values(m.given).some((k) => k.startsWith('meet:'))).toBe(false);
  });
  it('when the hold of an attacked stretch and the effort cannot both be had: the effort goes when what it pins outweighs the hold left uncovered, else the stretch', () => {
    // 9 groups, 6 stretches; stretch 5 is attacked by 800 and wants 400; the entry is held by 200 (effort: 400, least 320)
    const mk = (hold5: number, enemy: number) => planForce(input(line(6, 1, 3), [0, 1, 2, 3, 4, 5].map((i) => stretch(i, i === 5 ? { threat: 3, attacked: true, enemy: 2 * hold5, hold: hold5 } : {})), [single(1, 2, enemy)]), newPlanMemory());
    const a = mk(4 * W, 2 * W);
    expect(a.main).not.toBeNull(); // pins 200 and takes the initiative against 200 uncovered
    expect(a.risk.get(5)).toBeGreaterThan(0);
    const d = mk(9 * W, 2 * W);
    expect(d.main).toBeNull(); // 700 uncovered is more than the effort is worth
    expect(d.idle).toBe('no force');
  });
  it('ground he entered that cannot be had back, its holders outweighed: the line goes back behind it, once and logged, and that is the end of it', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const groups = line(6, 1, 3);
    step(input(groups, st), m);
    // 5 x a group on stretch 2 against three in hand: no blow; the line goes back there
    const a = step(input(groups, st, [], { now: 5, ...inside(m, 2, 5 * W) }), m);
    expect(m.entered).toEqual({});
    expect([...a.tasks.values()].some((t) => t.kind === 'attack')).toBe(false);
    const held = [...a.tasks.values()].find((t) => t.kind !== 'reserve' && Math.min(t.area.a.z, t.area.b.z) === 800)!;
    expect(held.area.a.x).toBe(-400);
    expect(a.reserve.some((id) => a.tasks.get(id)!.area.a.x < -600 && Math.abs(a.tasks.get(id)!.area.a.z - 1000) < 1)).toBe(true); // (one behind the NEW line; the others behind other parts of the line)
    expect(m.counterLog).toMatchObject([{ at: 5, stretch: 2, enemy: 500, struck: false, why: 'outweighed: the line goes back behind it' }]);
    for (let k = 1; k <= 5; k++) step(input(groups, st, [], { now: 5 + k, ...inside(m, 2, 5 * W, false) }), m);
    expect(m.counterLog!.length).toBe(1);
    // the player named that stretch: there they hold, and the ground stays open
    const m1 = newPlanMemory();
    const g1 = line(6, 1, 3);
    step(input(g1, st), m1);
    step(input(g1, st, [], { now: 5, prefer: { stretches: [2] }, ...inside(m1, 2, 5 * W) }), m1);
    expect([Object.keys(m1.entered!), m1.fell]).toEqual([['2'], {}]);
    expect(m1.counterLog![0].why).toBe('outweighed: held');
    // a small one is struck, by as many as it needs; when the blow is blocked the line goes back
    const m2 = newPlanMemory();
    const g2 = line(6, 1, 3);
    step(input(g2, st), m2);
    const b = step(input(g2, st, [], { now: 5, ...inside(m2, 2, 3 * W) }), m2);
    const blow = [...b.tasks].filter(([, t]) => t.kind === 'attack').map(([g]) => g);
    expect(blow.length).toBe(2);
    step(input(g2, st, [], { now: 6, ...inside(m2, 2, 3 * W) }), m2);
    for (const id of blow) g2.find((g) => g.id === id)!.state = 'blocked';
    step(input(g2, st, [], { now: 7, ...inside(m2, 2, 5 * W) }), m2); // (more than those who hold there and beside it: against 3 they hold)
    expect(m2.fell![2]).toBeDefined();
    expect(m2.counterLog!.map((c) => [c.struck, c.why])).toEqual([[true, 'struck'], [false, 'the blow was blocked: the line goes back behind it']]);
  });
});

describe('the force plan: what a failure teaches', () => {
  it('where the first echelon was blocked it is begun again only with clearly more, when that can be had', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 8);
    const m = newPlanMemory();
    const p = step(input(groups, st, [single(1, 2, W)]), m);
    const was = p.main!.first[0];
    const force = was.length * W;
    step(input(groups, st, [single(1, 2, W)], { now: 10 }), m);
    // decision (c) with a second echelon: it feeds the first, in a row of its own; those that were stopped keep their task
    for (const id of was) groups.find((g) => g.id === id)!.state = 'blocked';
    const fedLook = step(input(groups, st, [single(1, 2, W)], { now: 50 }), m);
    expect(fedLook.main).not.toBeNull();
    expect(m.ended ?? []).toEqual([]);
    const fed = [...fedLook.why].filter(([, y]) => y === 'plan.main.fed').map(([g]) => g);
    expect(fed.length).toBe(2);
    expect(was.every((id) => fedLook.tasks.get(id)!.id === p.tasks.get(id)!.id)).toBe(true);
    expect(fed.every((id) => fedLook.tasks.get(id)!.kind === 'attack' && fedLook.tasks.get(id)!.go === false && !was.map((x) => p.tasks.get(x)!.id).includes(fedLook.tasks.get(id)!.id))).toBe(true);
    // the fed groups are stopped too and nothing stands behind that could carry it: broken off, and the lesson is the price
    step(input(groups, st, [single(1, 2, W)], { now: 55 }), m);
    for (const g of groups) if ((m.given[g.id] ?? '').startsWith('exploit:') || (m.given[g.id] ?? '').startsWith('shoulder:')) g.state = 'spent';
    for (const id of fed) groups.find((g) => g.id === id)!.state = 'blocked';
    step(input(groups, st, [single(1, 2, W)], { now: 60 }), m); // (all stopped, the whole still outweighs: once more together)
    expect(m.ended ?? []).toEqual([]);
    // whoever is put in is stopped as well, and nothing stands behind: after the common go it ends as stopped
    let q = step(input(groups, st, [single(1, 2, W)], { now: 61 }), m);
    for (let t = 62; t < 80 && !(m.ended ?? []).length; t++) {
      for (const g of groups) { const k = m.given[g.id] ?? ''; if (k.startsWith('exploit:') || k.startsWith('shoulder:')) g.state = 'spent'; else if (k.startsWith('attack:') || k.startsWith('feed:')) { g.state = 'blocked'; g.stateAt = t - 0.5; } }
      q = step(input(groups, st, [single(1, 2, W)], { now: t }), m);
    }
    expect(m.ended![m.ended!.length - 1].reason).toBe('stopped');
    for (const g of groups) g.state = 'ready';
    const again = step(input(groups, st, [single(1, 2, W)], { now: 70 }), m);
    expect(q.main === null || q.main.first[0].length * W >= force / 0.75).toBe(true);
    expect(again.main).not.toBeNull();
    expect(again.main!.first[0].length * W).toBeGreaterThanOrEqual(force / 0.75);
    // with nothing more to bring it is not begun again
    const st2 = [0, 1].map((i) => stretch(i, { floor: W }));
    const few = line(2, 1, 0);
    const m2 = newPlanMemory();
    const p2 = step(input(few, st2, [single(1, 1, 0.5 * W)]), m2);
    expect(p2.main).not.toBeNull();
    for (const id of p2.main!.first[0]) few.find((g) => g.id === id)!.state = 'blocked';
    expect(step(input(few, st2, [single(1, 1, 0.5 * W)], { now: 50 }), m2).main).not.toBeNull(); // (once more, together)
    for (const id of p2.main!.first[0]) few.find((g) => g.id === id)!.stateAt = 55;
    step(input(few, st2, [single(1, 1, 0.5 * W)], { now: 56 }), m2);
    const r = step(input(few, st2, [single(1, 1, 0.5 * W)], { now: 57 }), m2);
    expect(r.main).toBeNull();
    expect(r.refused.join(' ')).toMatch(/failed with|cannot be found/);
  });
});

describe('the force plan: one meaning per word (6.10)', () => {
  it('a group that fell back holds the line it went to: the stretch is no longer held in its old place, and has a new fallback', () => {
    const st = [0, 1, 2].map((i) => stretch(i));
    const groups = line(3, 1, 0);
    const m = newPlanMemory();
    const p = step(input(groups, st), m);
    const g = groups[1];
    const was = p.tasks.get(g.id)!;
    step(input(groups, st, [], { now: 5 }), m);
    g.state = 'ready';
    g.reason = 'reason.group.fellBack';
    const q = step(input(groups, st, [], { now: 10 }), m);
    const t = q.tasks.get(g.id)!;
    expect(t.id).toBe(was.id);
    expect(t.revision).toBe(was.revision + 1);
    expect(Math.hypot(t.area.a.x - was.fallback!.a.x, t.area.a.z - was.fallback!.a.z)).toBeLessThanOrEqual(30);
    expect(t.fallback!.a.x).toBeLessThan(t.area.a.x - 300);
    // it stays there while the report stands and after it (no ratchet: one withdrawal, then that is the position)
    g.reason = '';
    const r = step(input(groups, st, [], { now: 20 }), m);
    expect(r.tasks.get(g.id)!.revision).toBe(t.revision);
    expect(r.tasks.get(g.id)!.area.a).toEqual(t.area.a);
  });
  it('refit ends on strength, not on a state: a spent group is given no line until it is strong again', () => {
    const st = [0, 1, 2].map((i) => stretch(i));
    const groups = line(3, 1, 1);
    const m = newPlanMemory();
    step(input(groups, st), m);
    const g = groups[0];
    g.state = 'spent';
    g.strength = 0.3;
    expect(step(input(groups, st, [], { now: 5 }), m).why.get(g.id)).toBe('plan.refit');
    g.state = 'ready'; // (it stands where it refits: that says nothing)
    expect(step(input(groups, st, [], { now: 10 }), m).why.get(g.id)).toBe('plan.refit');
    g.strength = 0.8;
    expect(step(input(groups, st, [], { now: 15 }), m).why.get(g.id)).not.toBe('plan.refit');
  });
  it('the state of the last task says nothing about the new one: go is not given at the look a task is given', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 6);
    for (const g of groups) g.state = 'ready';
    const m = newPlanMemory();
    const p = step(input(groups, st, [single(1, 2, 2 * W)]), m);
    expect(p.main!.first[0].every((id) => p.tasks.get(id)!.go === false)).toBe(true);
    const q = step(input(groups, st, [single(1, 2, 2 * W)], { now: 1 }), m);
    expect(q.main!.first[0].every((id) => q.tasks.get(id)!.go === true)).toBe(true);
  });
  it('a pin names the enemy ground opposite; its way starts on our stretch', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const p = planForce(input(line(6, 2, 6), st, [single(1, 2, 2 * W)]), newPlanMemory());
    const pins = [...p.tasks.values()].filter((t) => t.kind === 'pin');
    expect(pins.length).toBeGreaterThan(0);
    for (const t of pins) { expect(t.area.a.x).toBeGreaterThan(250); expect(t.axis![0].x).toBeLessThan(50); }
  });
});

describe('the force plan: the entry and its shoulders', () => {
  it('the first echelon is as wide as its force; one group of the second echelon clears and holds each shoulder beside it, and goes with it', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 8);
    const m = newPlanMemory();
    const frontage = () => 120;
    const a = step(input(groups, st, [single(1, 2, 2 * W)], { frontage }), m);
    const firsts = a.main!.first[0];
    const parts = firsts.map((id) => a.tasks.get(id)!.area);
    expect(parts.every((p) => Math.abs(Math.abs(p.b.z - p.a.z) - 120) < 1 && Math.abs(p.a.x - 300) < 1)).toBe(true);
    const sh0 = [...a.tasks].filter(([, t]) => t.kind === 'attack' && t.echelon === 1);
    const b = step(input(groups, st, [single(1, 2, 2 * W)], { frontage, now: 1 }), m);
    const sh = [...b.tasks].filter(([, t]) => t.kind === 'attack' && t.echelon === 1);
    expect(sh.length).toBe(2);
    expect(sh0.map(([g, t]) => `${g}:${t.id}`).sort()).toEqual(sh.map(([g, t]) => `${g}:${t.id}`).sort()); // (there from the first look)
    const half = (firsts.length * 120) / 2;
    const zs = sh.map(([, t]) => [Math.min(t.area.a.z, t.area.b.z), Math.max(t.area.a.z, t.area.b.z)]).sort((p, q) => p[0] - q[0]);
    expect(zs[0][1]).toBeCloseTo(1000 - half, 0);
    expect(zs[1][0]).toBeCloseTo(1000 + half, 0);
    expect(zs[0][1] - zs[0][0]).toBeCloseTo(300, 0);
    expect(sh.every(([, t]) => t.go === b.tasks.get(firsts[0])!.go)).toBe(true);
    expect(sh.every(([g]) => !firsts.includes(g))).toBe(true);
    // they keep their shoulders when the effort goes on to the objective
    groups.find((g) => g.id === firsts[0])!.state = 'done';
    const c = step(input(groups, st, [single(1, 2, 2 * W)], { frontage, now: 5 }), m);
    expect(m.op!.through).toBe(true);
    for (const [g, t] of sh) { expect(c.tasks.get(g)!.id).toBe(t.id); expect(c.tasks.get(g)!.go).toBe(true); }
  });
  it('the entry taken: the part with the objective is an infantry group\'s, who keeps it until it is blocked or out; nobody is sent off the map', () => {
    for (const size of [undefined, { x: 2400, z: 2400 }, { x: 2400, z: 1080 }]) {
      const groups = line(6, 1, 6);
      groups.push(grp(60, -100, 1000, { kind: 'armour' }));
      const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
      const m = newPlanMemory();
      const look = (now: number) => step(input(groups, st, [single(1, 2, 3 * W)], { frontage: () => 200, now, ...(size ? { size } : {}) }), m);
      const a = look(0);
      const firsts = a.main!.first[0];
      expect(firsts.length).toBeGreaterThanOrEqual(3);
      const of = (id: number): BattleGroup => groups.find((g) => g.id === id)!;
      // (the armour, if it is of them, stands on the axis; the infantry beside it)
      firsts.forEach((id, i) => { of(id).centre = { x: 300, z: of(id).kind === 'armour' ? 1000 : 1000 + (i - 1) * 150 + 40 }; });
      of(firsts[0]).state = 'done';
      look(1);
      expect(m.op!.through).toBe(true);
      const has = (p: { tasks: Map<number, GroupTask> }): number[] => firsts.filter((id) => { const t = p.tasks.get(id)!.area; return Math.min(t.a.z, t.b.z) < 999 && Math.max(t.a.z, t.b.z) > 1001 && Math.abs(t.a.x - 900) < 1; });
      const b = look(2);
      const who = has(b);
      expect(who.length).toBe(1);
      expect(of(who[0]).kind).toBe('infantry');
      if (size) for (const id of firsts) for (const e of [b.tasks.get(id)!.area.a, b.tasks.get(id)!.area.b]) expect(e.z >= 0 && e.z <= size.z).toBe(true);
      // (another comes nearer: nothing changes)
      const others = firsts.filter((id) => id !== who[0] && of(id).kind === 'infantry');
      of(others[0]).centre = { x: 880, z: 1000 };
      const c = look(3);
      expect(has(c)).toEqual(who);
      expect(c.tasks.get(who[0])!.revision).toBe(b.tasks.get(who[0])!.revision);
      // (it is blocked: the nearest that can takes over, the others keep theirs, and it does not come back when the first is free again)
      of(who[0]).state = 'blocked';
      const d = look(4);
      expect(has(d)).toEqual([others[0]]);
      of(who[0]).state = 'moving';
      expect(has(look(5))).toEqual([others[0]]);
    }
  });
});

describe('the force plan: the direction the player named', () => {
  it('the named option is begun first; the named stretches are held in full before the others', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const p = planForce(input(line(6, 1, 6), st, [single(1, 2, 2 * W, 9), single(2, 4, 2 * W, 1)], { prefer: { option: 2 } }), newPlanMemory());
    expect(p.main!.option.id).toBe(2);
    const q = planForce(input(line(6, 1, 1), st.map((x) => ({ ...x, hold: 2 * W })), [], { prefer: { stretches: [4] } }), newPlanMemory());
    expect(q.risk.get(4)).toBe(0);
    expect([...q.risk.values()].some((r) => r > 0)).toBe(true);
  });
});

describe('the force plan: steadiness', () => {
  it('the same situation with small noise gives the same table: no task changes, no revision counts up', () => {
    const groups = line(6, 1, 6);
    const base = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const first = table(step(input(groups, base, [single(1, 2, 2 * W), single(2, 4, 2.1 * W)]), m));
    let seed = 7;
    const rnd = (): number => ((seed = (seed * 1103515245 + 12345) & 0x7fffffff) / 0x7fffffff) * 2 - 1;
    for (let k = 1; k <= 30; k++) {
      for (const g of groups) { g.centre = { x: g.centre.x + rnd() * 15, z: g.centre.z + rnd() * 15 }; g.state = rnd() > 0.3 ? 'engaged' : 'ready'; }
      const st = base.map((s) => ({ ...s, hold: s.hold * (1 + rnd() * 0.1), enemy: s.enemy * (1 + rnd() * 0.1), area: { ...s.area, a: { x: rnd() * 20, z: s.area.a.z + rnd() * 20 } } }));
      // (the other option is now the better one by a little: the operation under way goes on)
      const opts = [single(1, 2, 2 * W * (1 + rnd() * 0.1), 1), single(2, 4, 2 * W, 1.2)];
      const p = planForce(input(groups, st, opts, { now: k * 5, worth: () => W * (1 + rnd() * 0.05), taskIds: m.regIds }), m);
      expect(tell(worlds.get(m)!, groups, p, m)).toBe(0);
      expect(table(p)).toBe(first);
    }
  });
  it('a player\'s task is never touched and its group is not planned with', () => {
    const groups = line(4, 1, 2);
    const mine: GroupTask = { id: 999, kind: 'attack', area: { a: { x: 500, z: 0 }, b: { x: 500, z: 0 }, depthM: 100 }, facing: 0, level: 3, byPlayer: true, revision: 4 };
    groups[1].task = mine;
    groups[5].task = { ...mine, id: 998, kind: 'hold' };
    const m = newPlanMemory();
    const st = [0, 1, 2, 3].map((i) => stretch(i));
    for (let k = 0; k < 3; k++) {
      const p = step(input(groups, st, [single(1, 2, W)], { now: k * 10 }), m);
      expect(p.tasks.get(groups[1].id)).toBe(mine);
      expect(groups[1].task).toBe(mine);
      expect(groups[5].task!.id).toBe(998);
      expect(p.main?.first.flat() ?? []).not.toContain(groups[1].id);
      expect(p.tasks.size).toBe(6);
    }
    // the guns, without a main effort of the plan's own: behind the player's attack before any stretch that is held
    const g2 = [...groups, grp(60, -900, 1000, { kind: 'artillery' })];
    expect(step(input(g2, st, []), newPlanMemory()).tasks.get(60)).toMatchObject({ kind: 'support', supports: groups[1].id, level: 3 });
    // stretch 1 lost its group to the player: somebody else owns it
    // (by the ground: a sector of ours lies over its middle)
    expect([...step(input(groups, st, [], { now: 40 }), m).tasks.values()].some((t) => !t.byPlayer && (t.kind === 'hold' || t.kind === 'screen') && t.area.a.z <= 600 && t.area.b.z >= 600)).toBe(true);
  });
});

describe('the force plan: superiority', () => {
  const st = () => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const env = (enemy: number, enemy2: number, object = 10 * W): OpOption => ({ id: 9, kind: 'envelop', object, entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 3 });

  it('the form follows from ground and force: a second arm when BOTH arms have their local superiority, with even sides too; refused when one has not', () => {
    const rich = line(7, 1, 34);
    const p = planForce(input(rich, st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)]), newPlanMemory());
    expect(p.main!.option.kind).toBe('envelop');
    expect(p.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
    expect(p.main!.ratio[1]).toBeGreaterThanOrEqual(FORCE.minRatio);
    // sides even on the whole (no boldness): the same choice, because each arm has its superiority at its entry
    expect(planForce(input(line(7, 1, 34), st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)]), newPlanMemory()).main!.option.kind).toBe('envelop');
    // superior, but only one arm could be fed: the single effort, concentrated
    const poor = planForce(input(line(7, 1, 6), st(), [env(2 * W, 4 * W), single(1, 3, 2 * W)]), newPlanMemory());
    expect(poor.main!.option.kind).toBe('single');
    expect(poor.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
  });
  it('when both arms are through the ring is held by block tasks and the pocket is reduced', () => {
    const groups = line(7, 1, 34);
    const m = newPlanMemory();
    const opts = [env(2 * W, 2 * W)];
    const p = step(input(groups, st(), opts), m);
    const [a, b] = p.main!.first;
    groups.find((g) => g.id === a[0])!.state = 'done';
    expect(step(input(groups, st(), opts, { now: 60 }), m).main!.phase).toBe('assault');
    groups.find((g) => g.id === b[0])!.state = 'done';
    const q = step(input(groups, st(), opts, { now: 90 }), m);
    expect(q.main!.phase).toBe('sealed');
    expect(kinds(q).block).toBeGreaterThanOrEqual(2);
    expect([...q.tasks.values()].some((t) => t.kind === 'attack')).toBe(true);
    expect(q.tasks.size).toBe(groups.length);
    // the ring is held by groups of the arms that closed it
    const blockers = [...q.tasks].filter(([, t]) => t.kind === 'block').map(([g]) => g);
    // (the ring was filled behind the spearheads by the second echelon from the go on; it stands)
    expect(blockers.length).toBeGreaterThanOrEqual(2);
    // the pocket is gone (no longer offered): everybody back to the line and the reserve
    expect(step(input(groups, st(), [], { now: 150 }), m).main).not.toBeNull(); // (not offered: nothing ends)
    const r = step(input(groups, st(), [], { now: 200, gone: [9] }), m);
    expect(r.main).toBeNull();
    expect(kinds(r).block).toBeUndefined();
  });
});

describe('the force plan: arrival is a quantity of the plan', () => {
  // (seconds at the default pace: straight way / FORCE.footMps)
  const S = (): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
  it('the effort grows out of where the mass stands: of two entries alike the one the groups are at; and it is made with those who are there first', () => {
    const groups = [...line(6, 1), ...[0, 1, 2, 3, 4, 5].map((k) => grp(20 + k, -500, 2100 + k * 40))];
    const p = planForce(input(groups, S(), [single(1, 0, 2 * W), single(2, 5, 2 * W)]), newPlanMemory());
    expect(p.main!.option.id).toBe(2);
    expect(p.main!.first[0].every((id) => groups.find((g) => g.id === id)!.centre.z >= 1700)).toBe(true);
  });
  it('a group on its way is a commitment: no need takes it for being a little nearer, an attacked stretch does', () => {
    const m = newPlanMemory();
    const st = S().map((x) => ({ ...x, hold: 0.3 * W }));
    const groups = [...line(6, 1), grp(30, -2500, 1000), grp(31, -2500, 1400)];
    const p = step(input(groups, st), m);
    const walker = groups.find((g) => g.id === 30)!; // (it goes to the line: the reserve is one group, and nearer)
    const post = p.tasks.get(walker.id)!;
    walker.state = 'moving';
    // (an operation is offered: who marches to his ground is not redirected into it)
    const q = step(input(groups, st, [single(1, 2, W)], { now: 1 }), m);
    expect(q.tasks.get(walker.id)!.id).toBe(post.id);
    expect(q.main?.first.flat() ?? []).not.toContain(walker.id);
  });
  it('the reserve stays at its post while nothing is being lost that it wins from another: a threat alone moves nobody', () => {
    const m = newPlanMemory();
    const groups = line(6, 1, 3);
    const at = (_p: ReturnType<typeof step>) => ({ ...m.resAt!.p });
    const a = at(step(input(groups, S()), m));
    const i0 = Math.floor(a.z / 400);
    const thr = (i: number): Stretch[] => S().map((x) => (x.id === i ? { ...x, threat: 1, threatened: true } : x));
    for (const [k, i] of [i0 + 1, i0, i0 > 2 ? 0 : 5].entries()) expect(at(step(input(groups, thr(i), [], { now: 1 + k }), m))).toEqual(a);
  });
});

describe('the force plan: the reserve and the general attack', () => {
  const S = (): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.3 * W }));
  it('several reserve groups have a post each, behind different parts of the line, and keep it at the next look', () => {
    const m = newPlanMemory();
    const groups = line(6, 3, 0); // (a share of 15 % of eighteen is three)
    const p = step(input(groups, S(), [], { home: { x: -3000, z: 1200 } }), m);
    expect(p.reserve.length).toBeGreaterThanOrEqual(3);
    const at = (q: typeof p): string[] => q.reserve.map((id) => { const a = q.tasks.get(id)!.area.a; return `${id}:${Math.round(a.x)},${Math.round(a.z)}`; }).sort();
    expect(new Set(at(p).map((x) => x.split(':')[1])).size).toBe(Math.min(6, p.reserve.length));
    for (const id of p.reserve) expect(p.tasks.get(id)!.area.a.x).toBeLessThanOrEqual(-200);
    for (let k = 1; k < 4; k++) expect(at(step(input(groups, S(), [], { now: k, home: { x: -3000, z: 1200 } }), m))).toEqual(at(p));
  });
  it('no post lies behind the capital, however close behind the line that is', () => {
    const p = planForce(input(line(6, 1, 6), S(), [], { home: { x: -150, z: 1200 } }), newPlanMemory());
    expect(p.reserve.length).toBeGreaterThan(1);
    // (no farther from any stretch than the capital is)
    for (const id of p.reserve) expect(p.tasks.get(id)!.area.a.x).toBeGreaterThanOrEqual(-150 - 1);
  });
  it('a general attack the player orders takes everything that the floors do not need; the same direction not forced leaves a reserve', () => {
    const groups = line(6, 1, 12);
    const run = (force: boolean) => { const m = newPlanMemory(); const o = { prefer: { option: 1, force } }; step(input(groups, S(), [single(1, 2, 2 * W)], o), m); return step(input(groups, S(), [single(1, 2, 2 * W)], { ...o, now: 1 }), m); };
    const plain = run(false);
    const all = run(true);
    expect(plain.reserve.length).toBeGreaterThan(0);
    expect(all.reserve.length).toBe(0);
    const going = (p: typeof all): number => [...p.tasks.values()].filter((t) => t.kind === 'attack' || t.kind === 'exploit').length;
    expect(going(all)).toBeGreaterThan(going(plain));
    expect(going(all)).toBeGreaterThanOrEqual(12);
  });
  it('… and an effort under way there gets everybody by the order; repeated, taken back or repeated again, the order moves nobody', () => {
    const groups = line(6, 1, 12);
    const m = newPlanMemory();
    const o = (): OpOption[] => [single(1, 2, 3 * W)];
    step(input(groups.slice(0, 8), S(), o()), m);
    const on = (p: ReturnType<typeof step>): number => [...p.tasks.values()].filter((t) => t.opId === 1).length;
    const small = on(step(input(groups.slice(0, 8), S(), o(), { now: 1 }), m));
    const p = step(input(groups, S(), o(), { now: 2, prefer: { option: 1, force: true } }), m);
    expect(p.reserve.length).toBe(0);
    expect(on(p)).toBeGreaterThan(small + 3);
    const table = (q: typeof p): string => [...q.tasks].map(([id, t]) => `${id}:${t.kind}:${t.id}`).sort().join();
    const at = table(p);
    [undefined, true, undefined, true].forEach((force, k) => expect(table(step(input(groups, S(), o(), { now: 3 + k, prefer: { option: 1, force } }), m))).toBe(at));
  });
  it('an army of two groups does not go with both: who is left holds the line', () => {
    const m = newPlanMemory();
    const low = [0, 1, 2].map((i) => stretch(i, { floor: 0.3 * W, hold: 0.3 * W }));
    const p = step(input([grp(1, -60, 200), grp(2, -60, 700), grp(3, -60, 1000)], low, [single(1, 1, 1.4 * W)], { worth: (g) => (g.id === 3 ? 0.08 * W : W) }), m);
    expect([...p.tasks.values()].filter((t) => t.kind === 'attack').length).toBeLessThan(2);
  });
});

describe('the force plan: a cut group', () => {
  const S = (): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.3 * W }));
  const cut = grp(99, 900, 1000, { state: 'cut' });
  const c = { pos: { x: 900, z: 1000 }, enemy: W, of: 99 };
  it('holds while the reserve is on its way to it, breaks out when that is in the fight, and goes on with it', () => {
    const m = newPlanMemory();
    const groups = [...line(6, 1, 6), cut];
    step(input(groups.slice(0, -1), S(), []), m); // (the reserve stands: who goes is taken from those in hand)
    const p = step(input(groups, S(), [], { relief: c }), m);
    const to = [...p.why].filter(([, y]) => y === 'plan.relief').map(([id]) => id);
    expect(to.length).toBeGreaterThan(0);
    expect(p.tasks.get(99)!.kind).toBe('hold');
    expect(step(input(groups, S(), [], { relief: c, now: 1 }), m).tasks.get(99)!.kind).toBe('hold');
    groups.filter((g) => to.includes(g.id)).forEach((g) => { g.state = 'engaged'; });
    expect(step(input(groups, S(), [], { relief: c, now: 2 }), m).tasks.get(99)!.kind).toBe('breakout');
    groups.filter((g) => to.includes(g.id)).forEach((g) => { g.state = 'moving'; });
    expect(step(input(groups, S(), [], { relief: c, now: 3 }), m).tasks.get(99)!.kind).toBe('breakout');
  });
  it('nobody can come: it breaks out at once', () => {
    expect(step(input([...line(6), cut], S(), []), newPlanMemory()).tasks.get(99)!.kind).toBe('breakout');
  });
});

describe('the force plan: the smaller blow', () => {
  const S = (): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.3 * W }));
  const blow = (over: Partial<OpOption> = {}): OpOption => ({ ...single(300002, 2, W), forward: true, ground: { x: 200, z: 1000 }, ...over });
  it('is turned to only when nothing else can be paid, and has no shoulders: it ends with its ground', () => {
    const groups = line(6, 1, 12);
    const m = newPlanMemory();
    step(input(groups, S(), [blow(), single(1, 4, W)]), m);
    expect(m.op!.option.id).toBe(1);
    const n = newPlanMemory();
    step(input(groups, S(), [blow(), single(1, 4, 100 * W)]), n);
    expect(n.op!.option.id).toBe(300002);
    expect(Object.values(n.given).some((k) => k.startsWith('shoulder:'))).toBe(false);
  });
  it('its ground taken, it is not begun again there at the next look; the body gone and come again, it is', () => {
    const groups = line(6, 1, 12);
    const m = newPlanMemory();
    step(input(groups, S(), [blow()]), m);
    expect(m.op?.option.id).toBe(300002);
    m.op = null;
    m.takenAt = { 300002: { x: 200, z: 1000, forward: true } };
    for (let k = 1; k < 5; k++) { step(input(groups, S(), [blow({ ground: { x: 220, z: 1020 } })], { now: k }), m); expect(m.op ?? null).toBeNull(); }
    step(input(groups, S(), [], { now: 5 }), m);
    step(input(groups, S(), [blow()], { now: 6 }), m);
    expect((m.op as PlanMemory["op"])?.option.id).toBe(300002);
  });
});

describe('the force plan: who holds keeps his ground', () => {
  const S = (hot: number | null): Stretch[] => [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { hold: 0.9 * W, ...(i === hot ? { attacked: true, threat: 2 as const, enemy: W } : {}) }));
  const ground = (p: ReturnType<typeof planForce>, id: number): { x: number; z: number } => { const a = p.tasks.get(id)!.area; return { x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 }; };
  it('a stretch is attacked, and is quiet again: the rows are cut anew and every holder stays on his ground', () => {
    const m = newPlanMemory();
    const groups = line(6);
    const p0 = step(input(groups, S(null)), m);
    const held = [...p0.tasks].filter(([, x]) => x.kind === 'hold').map(([id]) => id);
    expect(held.length).toBeGreaterThanOrEqual(5);
    const at0 = new Map(held.map((id) => [id, ground(p0, id)]));
    [null, 2, 2, null, 4, null].forEach((hot, k) => {
      const p = step(input(groups, S(hot), [], { now: k + 1 }), m);
      for (const id of held) {
        expect(p.tasks.get(id)!.kind).toBe('hold');
        expect(Math.hypot(ground(p, id).x - at0.get(id)!.x, ground(p, id).z - at0.get(id)!.z)).toBeLessThan(200); // (half a stretch at most: a border may slide)
      }
    });
  });
  it('a far stretch loses its people: no holder from a row that does not touch it goes there', () => {
    const m = newPlanMemory();
    const groups = line(6);
    const p0 = step(input(groups, S(null)), m);
    const far = [...p0.tasks].filter(([, x]) => x.kind === 'hold').map(([id]) => id).filter((id) => ground(p0, id).z < 900);
    expect(far.length).toBeGreaterThan(0);
    const left = groups.filter((g) => !(p0.tasks.get(g.id)?.kind === 'hold' && ground(p0, g.id).z > 2000));
    expect(left.length).toBeLessThan(groups.length);
    const p = step(input(left, S(5), [], { now: 1 }), m);
    for (const id of far) { expect(p.tasks.get(id)!.kind).toBe('hold'); expect(ground(p, id).z).toBeLessThan(1300); }
  });
});

describe('the force plan: equal chance for all four sides', () => {
  it('the same situation turned by a quarter gives the same table for any owner and any numbering of the groups', () => {
    const turn = (p: { x: number; z: number }, q: number): { x: number; z: number } => { let v = { ...p }; for (let i = 0; i < q; i++) v = { x: -v.z, z: v.x }; return v; };
    const shapes: string[] = [];
    for (let q = 0; q < 4; q++) {
      const groups = line(6, 1, 6).map((g) => ({ ...g, owner: q, id: g.id + q * 100, centre: turn(g.centre, q) }));
      const stretches = [0, 1, 2, 3, 4, 5].map((i) => stretch(i)).map((s) => ({ ...s, facing: s.facing + (q * Math.PI) / 2, area: { a: turn(s.area.a, q), b: turn(s.area.b, q), depthM: s.area.depthM } }));
      const opts = [single(1, 2, 2 * W), single(2, 4, 2 * W)].map((o) => ({ ...o, entry: turn(o.entry, q), axis: o.axis.map((v) => turn(v, q)) }));
      const p = planForce(input(groups, stretches, opts, { owner: q }), newPlanMemory());
      shapes.push([...p.tasks].sort((a, b) => a[0] - b[0]).map(([g, t]) => `${g - q * 100}:${t.kind}${t.go === false ? '-' : ''}`).join(' ') + ` | ${p.main!.option.id} ${p.main!.ratio[0].toFixed(2)}`);
    }
    expect(new Set(shapes).size).toBe(1);
  });
});

describe('the force plan: economy of force on the line', () => {
  it('a run of quiet stretches that want only their floor is one row of the table: its groups screen it in sectors; an attacked stretch is a mark on the sectors it lies in', () => {
    const quiet = (i: number, o: Partial<Stretch> = {}): Stretch => stretch(i, { hold: 0.3 * W, ...o });
    const groups = [grp(1, -50, 300), grp(2, -50, 900), grp(3, -50, 1500), grp(4, -50, 2100), grp(5, -200, 1300)]; // (one of the five is the reserve; whoever is beyond it stands on the line, so few groups for a screen)
    const frontage = (): number => 120; // (600 m is more than one of them can stand on)
    const m = newPlanMemory();
    const p = step(input(groups, [0, 1, 2, 3, 4, 5].map((i) => quiet(i)), [], { frontage }), m);
    const screens = [...p.tasks.values()].filter((t) => t.kind === 'screen');
    expect(new Set(screens.map((t) => t.id)).size).toBeGreaterThanOrEqual(1);
    // (their parts lie end to end over the whole line, 0 .. 2400)
    const zs = screens.flatMap((t) => [t.area.a.z, t.area.b.z]);
    expect(Math.min(...zs)).toBe(0);
    expect(Math.max(...zs)).toBe(2400);
    expect([...p.tasks.values()].filter((t) => t.kind === 'hold').length).toBe(0);
    // looked at again nothing changes
    const told = (x: typeof p): string => [...x.tasks].map(([g, t]) => `${g}:${t.id}:${t.revision}`).sort().join(); // (the order of the map says nothing)
    const ids = told(p);
    expect(told(step(input(groups, [0, 1, 2, 3, 4, 5].map((i) => quiet(i)), [], { now: 1, frontage }), m))).toBe(ids);
    // (the key of a group names the first stretch of its row only; all six are held, so the enemy opposite them is pinned)
    expect(new Set(Object.values(m.given).filter((k) => k.startsWith('hold:'))).size).toBe(1);
    expect(m.held).toEqual([0, 1, 2, 3, 4, 5]);
    // stretch 3 is attacked: a row of its own with its hold, the runs on either side stay screens
    const q = step(input(groups, [0, 1, 2, 3, 4, 5].map((i) => quiet(i, i === 3 ? { attacked: true, threat: 3, hold: 2 * W, enemy: 2 * W } : {})), [], { now: 2, frontage }), m);
    // (its hold is carried by the reserve, which stands behind it; the screens beside it stay screens)
    expect(q.reserve.length).toBeGreaterThan(0);
    expect(q.reserve.some((id) => q.tasks.get(id)!.area.a.z === 1400)).toBe(true);
    expect(m.held).toEqual([0, 1, 2, 3, 4, 5]);
    // (THE ATTACKED STRETCH IS A MARK ON THE SECTOR IT LIES IN: the same two tasks on the same ground, the one it lies
    // in held now. Before, the boundary went toward the equal load and both sectors moved for it)
    const on = [...q.tasks.values()].filter((t) => t.kind === 'hold' || t.kind === 'screen').sort((x, y) => x.area.a.z - y.area.a.z); // (the order of the map says nothing)
    screens.sort((x, y) => x.area.a.z - y.area.a.z);
    expect(on.map((t) => `${t.area.a.z}-${t.area.b.z}:${t.level}`)).toEqual(['0-600:1', '600-1200:1', '1200-1800:2', '1800-2400:1']);
    expect(on.map((t) => `${t.id}:${t.revision}`).join()).toBe(screens.map((t) => `${t.id}:${t.revision}`).join());
  });
});

describe('the force plan: an operation is judged on its own axis', () => {
  it('it is not given up while its force outweighs what is known on its axis, offered or not; and a fresh one is not judged on states from before it', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 8);
    const m = newPlanMemory();
    // chosen at a price of 1.5 groups (reach and what he raises are in it)
    const p = step(input(groups, st, [single(1, 2, 1.5 * W)]), m);
    const firsts = p.main!.first[0];
    expect(firsts.length).toBeGreaterThanOrEqual(3);
    // the option drops off the list and the price of the neighbourhood swings up; on the axis itself little is known
    for (let t = 1; t <= 5; t++) expect(step(input(groups, st, [], { now: t, opAxis: { id: 1, enemy: 0.2 * W } }), m).main).not.toBeNull();
    // one group of the first echelon reports blocked: the rest outweighs what is known on the axis, so it goes on
    groups.find((g) => g.id === firsts[0])!.state = 'blocked';
    for (const g of groups) if ((m.given[g.id] ?? '').startsWith('exploit:') || (m.given[g.id] ?? '').startsWith('shoulder:')) g.state = 'spent'; // (nothing to feed with)
    const q = step(input(groups, st, [], { now: 10, opAxis: { id: 1, enemy: 0.2 * W } }), m);
    expect(q.main).not.toBeNull();
    expect(m.ended ?? []).toEqual([]);
    // ... and it IS given up when what is known on the axis outweighs those that still stand
    groups.find((g) => g.id === firsts[1])!.state = 'blocked';
    step(input(groups, st, [], { now: 20, opAxis: { id: 1, enemy: 50 * W } }), m);
    expect(m.ended![m.ended!.length - 1]).toMatchObject({ id: 1, reason: 'outweighed' });
  });
});

describe('the force plan: the player insists (强制执行)', () => {
  it('the insisted option is begun under the minimum, and is not given up as outweighed or stopped while the order stands; without the order it is', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 3);
    const m = newPlanMemory();
    const big = single(1, 2, 6 * W); // (3 groups above the line cannot give 1.6 : 1 against 6)
    expect(step(input(line(6, 1, 3), st, [big]), newPlanMemory()).main).toBeNull();
    const p = step(input(groups, st, [big], { prefer: { option: 1, force: true } }), m);
    expect(p.main).not.toBeNull();
    for (const id of p.main!.first[0]) { const g = groups.find((x) => x.id === id)!; g.state = 'blocked'; }
    for (let t = 1; t <= 3; t++) {
      for (const id of p.main!.first[0]) groups.find((x) => x.id === id)!.stateAt = t - 0.5;
      expect(step(input(groups, st, [big], { now: t, prefer: { option: 1, force: true }, opAxis: { id: 1, enemy: 50 * W } }), m).main).not.toBeNull();
    }
    // the order is taken back: judged like any other
    for (const id of p.main!.first[0]) groups.find((x) => x.id === id)!.stateAt = 9.5;
    step(input(groups, st, [big], { now: 10, opAxis: { id: 1, enemy: 50 * W } }), m);
    expect(m.ended![m.ended!.length - 1].reason).toMatch(/outweighed|stopped/);
  });
});

describe('the force plan: the second arm of an operation under way', () => {
  it('when the entry is taken a second arm is asked for once: given a second entry that can be paid, the operation becomes a pincer; without one it goes on as it is', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const run = (arm: boolean): { m: PlanMemory; kinds: string[]; second: number } => {
      const groups = line(6, 1, 10);
      const m = newPlanMemory();
      const o = single(1, 2, W);
      const p = step(input(groups, st, [o]), m);
      step(input(groups, st, [o], { now: 1 }), m);
      for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.state = 'done';
      step(input(groups, st, [o], { now: 2 }), m); // (the entry is taken: through, and the second arm is asked for)
      expect(m.op!.through).toBe(true);
      expect(m.op!.wantArm).toBe('through');
      for (const g of groups) g.state = 'ready';
      const arm2 = arm ? { id: 1, entry: { x: 0, z: 2200 }, axis: [{ x: -100, z: 2200 }, { x: 500, z: 2200 }, { x: 900, z: 1000 }], enemy: W, object: 6 * W, ring: [{ a: { x: 300, z: 1000 }, b: { x: 900, z: 1000 }, depthM: 150 }, { a: { x: 900, z: 1000 }, b: { x: 500, z: 2200 }, depthM: 150 }], pocket: { x: 300, z: 1600 } } : null;
      const q = step(input(groups, st, [o], { now: 3, arm2, arm2Why: arm ? undefined : 'noEntries' }), m);
      const r = step(input(groups, st, [o], { now: 4 }), m);
      expect(m.op!.wantArm).toBeUndefined();
      return { m, kinds: [m.op!.option.kind, q.main!.option.kind], second: r.main!.first[1]?.length ?? 0 };
    };
    const with2 = run(true);
    expect(with2.kinds[0]).toBe('envelop');
    expect(with2.second).toBeGreaterThanOrEqual(1);
    expect(with2.m.armLog![0]).toMatchObject({ id: 1, on: 'through' });
    expect(with2.m.armLog![0].why).toMatch(/^second arm: /);
    const without = run(false);
    expect(without.kinds[0]).toBe('single');
    expect(without.m.armLog![0].why).toBe('no second entry: noEntries');
  });
  it('a second arm has an object too: with nothing known between the arms worth more than they face, the operation stays single', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 10);
    const m = newPlanMemory();
    const o = single(1, 2, W);
    const p = step(input(groups, st, [o]), m);
    step(input(groups, st, [o], { now: 1 }), m);
    for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.state = 'done';
    step(input(groups, st, [o], { now: 2 }), m);
    for (const g of groups) g.state = 'ready';
    step(input(groups, st, [o], { now: 3, arm2: { id: 1, entry: { x: 0, z: 2200 }, axis: [{ x: -100, z: 2200 }, { x: 900, z: 1000 }], enemy: W, object: 1.5 * W } }), m);
    expect(m.op!.option.kind).toBe('single');
    expect(m.armLog![0].why).toMatch(/^nothing to cut off: 150 known between the arms, the arms face 200/);
  });
  it('a pincer made by a second arm is sealed when BOTH arms are at the junction: ring inward and outward, the pocket cleared by the second echelon', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const groups = line(6, 1, 12);
    const m = newPlanMemory();
    const o = single(1, 2, W);
    const p = step(input(groups, st, [o]), m);
    step(input(groups, st, [o], { now: 1 }), m);
    const arm1 = p.main!.first[0];
    for (const id of arm1) groups.find((g) => g.id === id)!.state = 'done';
    step(input(groups, st, [o], { now: 2 }), m); // (through; the second arm is asked for)
    for (const g of groups) g.state = 'ready';
    const jn = { x: 900, z: 1000 };
    const arm2 = { id: 1, entry: { x: 0, z: 2200 }, axis: [{ x: -100, z: 2200 }, { x: 500, z: 2200 }, jn], enemy: W, object: 6 * W, ring: [{ a: { x: 300, z: 1000 }, b: jn, depthM: 150 }, { a: jn, b: { x: 500, z: 2200 }, depthM: 150 }], pocket: { x: 300, z: 1600 } };
    step(input(groups, st, [o], { now: 3, arm2 }), m);
    const r = step(input(groups, st, [o], { now: 4 }), m);
    const second = r.main!.first[1];
    expect(second.length).toBeGreaterThanOrEqual(1);
    // (the second echelon has the ring's rows from the choice on)
    const behind = [...r.tasks.keys()].filter((g) => (m.given[g] ?? '').startsWith('block:'));
    expect(behind.length).toBeGreaterThanOrEqual(1);
    // the first arm alone at the junction: half a pincer, not sealed
    for (const id of arm1) groups.find((g) => g.id === id)!.state = 'done';
    expect(step(input(groups, st, [o], { now: 5 }), m).main!.phase).toBe('assault');
    // both arms there: sealed
    for (const id of second) groups.find((g) => g.id === id)!.state = 'done';
    const q = step(input(groups, st, [o], { now: 6 }), m);
    expect(q.main!.phase).toBe('sealed');
    expect(m.ended![m.ended!.length - 1].reason).toBe('sealed');
    const blocks = [...q.tasks].filter(([, t]) => t.kind === 'block');
    // (two runs of the ring looking in, one post at the junction looking out)
    expect(blocks.length).toBeGreaterThanOrEqual(3);
    const outward = blocks.map(([, t]) => t).find((t) => t.area.a.x === jn.x && t.area.a.z === jn.z && t.area.b.x === jn.x && t.area.b.z === jn.z)!;
    expect(outward).toBeDefined();
    // (looking away from the pocket)
    expect(Math.cos(outward.facing) * (jn.x - 300) + Math.sin(outward.facing) * (jn.z - 1600)).toBeGreaterThan(0);
    const inward = blocks.map(([, t]) => t).filter((t) => t !== outward);
    for (const t of inward) { const c = mid2(t.area); expect(Math.cos(t.facing) * (300 - c.x) + Math.sin(t.facing) * (1600 - c.z)).toBeGreaterThan(0); }
    // the pocket is cleared by the second echelon
    const reducers = [...q.tasks].filter(([, t]) => t.kind === 'attack').map(([g]) => g);
    expect(reducers.length).toBeGreaterThanOrEqual(1);
    // the pocket empty: it ends
    step(input(groups, st, [], { now: 60, gone: [1] }), m);
    expect(m.op).toBeNull();
    expect(m.ended![m.ended!.length - 1].reason).toBe('pocket empty');
  });
});

describe('the force plan: an envelopment has an object', () => {
  const st = () => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const env = (object: number | undefined, enemy = 2 * W): OpOption => ({ id: 9, kind: 'envelop', ...(object === undefined ? {} : { object }), entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2: enemy, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 3 });
  it('nothing known between the arms, or less than the arms face: no envelopment, the reason printed; a known body worth more: chosen', () => {
    const none = planForce(input(line(7, 1, 34), st(), [env(undefined)]), newPlanMemory());
    expect(none.main).toBeNull();
    expect(none.refused.join(' ')).toMatch(/nothing to cut off: 0 known between the arms, the arms face 400/);
    const less = planForce(input(line(7, 1, 34), st(), [env(4 * W), single(1, 3, 2 * W)]), newPlanMemory());
    expect(less.main!.option.kind).toBe('single');
    expect(planForce(input(line(7, 1, 34), st(), [env(4 * W + 1)]), newPlanMemory()).main!.option.kind).toBe('envelop');
  });
  it('an envelopment that ended is not begun again on the same knowledge; a body clearly greater between the arms is new', () => {
    const groups = line(7, 1, 34);
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env(8 * W)]), m);
    expect(p.main!.option.kind).toBe('envelop');
    step(input(groups, st(), [env(8 * W)], { now: 1 }), m);
    // it is taken back (the directive forbids attacks for a look)
    step(input(groups, st(), [env(8 * W)], { now: 2, noAttack: true }), m);
    expect(m.op).toBeNull();
    expect(m.envSeen).toMatchObject({ object: 8 * W, faced: 4 * W });
    const again = step(input(groups, st(), [env(8 * W)], { now: 3 }), m);
    expect(again.main).toBeNull();
    expect(again.refused.join(' ')).toMatch(/nothing new since the envelopment that ended at 2 s/);
    // a little more is not new
    expect(step(input(groups, st(), [env(9 * W)], { now: 4 }), m).main).toBeNull();
    // clearly more known between the arms: new
    expect(step(input(groups, st(), [env(11 * W)], { now: 5 }), m).main!.option.kind).toBe('envelop');
  });
});

describe('the force plan: the envelopment closes', () => {
  const st = () => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const env: OpOption = { id: 9, kind: 'envelop', object: 10 * W, entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy: 2 * W, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2: 2 * W, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 3 };
  it('the plan deals the arms: armour to BOTH spearheads; the held stretches between the entries pin from the first look; the foot of the ring is named to ride, the farthest first', () => {
    const groups = line(7, 1, 34);
    // four armour groups, all standing near the first entry; each entry is held by 200: two groups of armour outweigh it
    const tanks = groups.filter((g) => g.id > 7).slice(0, 4);
    tanks.forEach((g, i) => { g.kind = 'armour'; g.centre = { x: -300, z: 500 + i * 40 }; });
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env]), m);
    const [a, b] = p.main!.first;
    expect(a.filter((id) => tanks.some((g) => g.id === id)).length).toBe(2);
    expect(b.filter((id) => tanks.some((g) => g.id === id)).length).toBe(2);
    // entries at stretches 1 and 5: stretches 2, 3, 4 lie between and pin
    const pins = [...p.tasks.values()].filter((t) => t.kind === 'pin');
    expect(pins.length).toBeGreaterThanOrEqual(3);
    expect(pins.every((t) => t.go !== false)).toBe(true);
    expect([...a, ...b].every((id) => p.tasks.get(id)!.go === false)).toBe(true);
    const foot = groups.filter((g) => (m.given[g.id] ?? '').startsWith('block:') && g.kind === 'infantry');
    expect(foot.length).toBeGreaterThanOrEqual(1);
    expect([...(m.riders ?? [])].sort((x, y) => x - y)).toEqual(foot.map((g) => g.id).sort((x, y) => x - y));
    const wayOf = (id: number): number => { const g = groups.find((x) => x.id === id)!; const c = mid2(p.tasks.get(id)!.area); return Math.hypot(g.centre.x - c.x, g.centre.z - c.z); };
    const row = (id: number): string => m.given[id];
    for (const [i, id] of m.riders!.entries()) if (i > 0 && row(id) === row(m.riders![i - 1])) expect(wayOf(id)).toBeLessThanOrEqual(wayOf(m.riders![i - 1]) + 601);
    // no envelopment on its way: nobody is named
    const m2 = newPlanMemory();
    step(input(line(7, 1, 34), st(), []), m2);
    expect(m2.riders).toEqual([]);
  });
  it('both arms get ONE go: the later arm sets it', () => {
    const groups = line(7, 1, 34);
    for (const g of groups) g.state = 'moving';
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env]), m);
    const [a, b] = p.main!.first;
    step(input(groups, st(), [env], { now: 1 }), m);
    for (const id of a) groups.find((g) => g.id === id)!.state = 'ready';
    const q = step(input(groups, st(), [env], { now: 2 }), m);
    // arm 0 stands ready, arm 1 is still on its way: nobody goes
    expect([...a, ...b].map((id) => q.tasks.get(id)!.go)).toEqual([...a, ...b].map(() => false));
    for (const id of b) groups.find((g) => g.id === id)!.state = 'ready';
    const r = step(input(groups, st(), [env], { now: 3 }), m);
    expect([...a, ...b].every((id) => r.tasks.get(id)!.go === true)).toBe(true);
  });
  it('the ring sets out when the operation is chosen: it gathers behind the entries, as the pair was rated, and nobody is dealt again at the go', () => {
    const groups = line(7, 1, 34);
    const gather = [{ a: { x: -300, z: 400 }, b: { x: -300, z: 800 }, depthM: 250 }, { a: { x: -300, z: 2000 }, b: { x: -300, z: 2400 }, depthM: 250 }];
    const m = newPlanMemory();
    const probe = newPlanMemory();
    step(input(groups, st(), [{ ...env, gather }]), probe);
    // (two groups of the second echelon, dealt by the rating to the arm they would not have been given by nearness)
    const some = groups.filter((g) => probe.given[g.id] === 'block:9:0').slice(0, 2).map((g) => g.id);
    expect(some.length).toBe(2);
    const deal = some.map((id) => ({ id, arm: 1 as const }));
    const o = { ...env, gather, deal };
    const p = step(input(groups, st(), [o]), m);
    for (const id of some) expect(m.given[id]).toBe('block:9:1');
    const ring = groups.filter((g) => (m.given[g.id] ?? '').startsWith('block:')).map((g) => g.id);
    // behind the entry of its row, standing by; the arms do not wait for it
    for (const id of ring) {
      const t = p.tasks.get(id)!;
      expect(t.kind).toBe('reserve');
      expect(mid2(t.area).x).toBe(-300);
    }
    const was = Object.fromEntries(ring.map((id) => [id, m.given[id]]));
    for (const id of ring) groups.find((g) => g.id === id)!.state = 'moving';
    step(input(groups, st(), [o], { now: 1 }), m);
    const q = step(input(groups, st(), [o], { now: 2 }), m);
    expect(p.main!.first.flat().every((id) => q.tasks.get(id)!.go === true)).toBe(true);
    for (const id of ring) { expect(m.given[id]).toBe(was[id]); expect(q.tasks.get(id)!.kind).toBe('block'); }
  });
  describe('an arm that is held after the go', () => {
    const axes = { axis: [{ x: -100, z: 600 }, { x: 300, z: 600 }, { x: 900, z: 1400 }], axis2: [{ x: -100, z: 2200 }, { x: 300, z: 2200 }, { x: 900, z: 1400 }] };
    const o: OpOption = { ...env, ...axes, ring: [{ a: { x: 300, z: 600 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 300, z: 2200 }, b: { x: 900, z: 1400 }, depthM: 150 }] };
    /** The pincer has gone; `look` is the next look, with what stands on an arm's ground. */
    const gone = () => {
      const groups = line(7, 1, 34);
      const m = newPlanMemory();
      const p = step(input(groups, st(), [o]), m);
      for (const now of [1, 2]) step(input(groups, st(), [o], { now }), m);
      expect(m.op!.ringAt).toBeDefined();
      const arms = p.main!.first;
      const of = (k: number) => groups.filter((g) => arms[k].includes(g.id));
      let now = 3;
      const look = (own: number, foe: number) => { now += 1; const q = step(input(groups, st(), [o], { now, ahead: () => ({ own, foe }) }), m); return q; };
      const put = (k: number, state: BattleGroup['state'], centre?: { x: number; z: number }): void => { for (const g of of(k)) Object.assign(g, { state, stateAt: now, ...(centre ? { centre: { ...centre } } : {}) }); };
      const rev = (q: ReturnType<typeof step>, k: number) => q.tasks.get(arms[k][0])!.revision;
      return { m, look, put, rev, arms, groups };
    };
    it('it is sent again when what is known in front of it is no longer more than what stands with it, and not before', () => {
      const { m, look, put, rev } = gone();
      const r0 = rev(look(100, 50), 0);
      put(0, 'blocked');
      for (let i = 0; i < 4; i++) expect(rev(look(100, 120), 0)).toBe(r0);
      expect(rev(look(110, 120), 0)).toBe(r0); // (better, and still outweighed)
      const q = look(130, 120);
      expect(rev(q, 0)).toBe(r0 + 1);
      expect(q.tasks.get(m.op!.option.id === 9 ? Number(Object.keys(m.given).find((g) => m.given[Number(g)].startsWith('attack:9:0'))) : -1)!.go).toBe(true);
      // stopped again with nothing changed since: not sent again at every look
      put(0, 'blocked');
      for (let i = 0; i < 4; i++) expect(rev(look(130, 120), 0)).toBe(r0 + 1);
      // … nor by a scale that only swings
      for (let i = 0; i < 12; i++) { put(0, 'blocked'); look(130, i % 2 ? 120 : 135); }
      expect(m.op!.armAgain).toEqual([1, 0]);
      expect(m.op).not.toBeNull();
    });
    it('the arm that came to meet it is there, the held one still stands and nobody is coming up: the pincer ends', () => {
      const { m, look, put } = gone();
      look(100, 50);
      put(1, 'blocked', { x: 500, z: 1900 });
      put(0, 'done', { x: 900, z: 1400 });
      look(100, 120);
      look(100, 120);
      expect(m.op!.meet).toBeDefined();
      look(100, 120);
      expect(m.op).not.toBeNull();
      put(0, 'done', { x: 500, z: 1900 });
      look(100, 120);
      look(100, 120);
      expect(m.op).toBeNull();
      expect(m.ended!.at(-1)!.reason).toBe('stopped');
    });
    it('what follows it through its break-in is on the scale with it: it is not broken off for what the whole of them outweighs', () => {
      const { m, groups } = gone();
      const head = () => groups.filter((g) => /^(attack|feed):9:0/.test(m.given[g.id] ?? '')).length;
      const all = () => head() + groups.filter((g) => m.given[g.id] === 'block:9:0').length;
      expect(all()).toBeGreaterThan(head());
      const w1 = 100;
      const read = (n: number, now: number) => step(input(groups, st(), [], { now, worth: () => w1, opAxis: { id: 9, enemy: n * w1, enemy2: 1 } }), m);
      // (the option is not offered at these looks: that ends nothing, and what has ended is not begun again at the same look)
      read(all() - 0.5, 10); // (more than the head alone, less than all of them)
      expect(m.op).not.toBeNull();
      read(all() + 0.5, 11);
      expect(m.op).toBeNull();
      expect(m.ended!.at(-1)!.reason).toBe('outweighed');
    });
    it('while it cannot, the other arm comes on from the junction to meet it; when neither gets on, the pincer ends', () => {
      const { m, look, put, arms } = gone();
      look(100, 50);
      put(1, 'blocked', { x: 500, z: 1900 });
      look(100, 120);
      expect(m.op!.meet).toBeUndefined();
      put(0, 'done', { x: 900, z: 1400 });
      look(100, 120);
      const q = look(100, 120);
      const t = q.tasks.get(arms[0][0])!;
      const cs = arms[0].map((id) => mid2(q.tasks.get(id)!.area)); // (its groups go side by side)
      expect(Math.hypot(cs.reduce((n, c) => n + c.x, 0) / cs.length - 500, cs.reduce((n, c) => n + c.z, 0) / cs.length - 1900)).toBeLessThan(200);
      expect(t.axis!.map((x) => [x.x, x.z])).toEqual([[900, 1400], [500, 1900]]);
      expect(t.go).toBe(true);
      put(0, 'blocked');
      look(100, 120);
      look(100, 120);
      expect(m.op).toBeNull();
      expect(m.ended!.at(-1)!.reason).toBe('stopped');
    });
  });
  it('at the go the ring is dealt to everybody of the second echelon, armour too; when foot stands on every row the armour is free again', () => {
    // (as the adapter gives it: each arm tail - break-in - junction, the ring's rows along the arms from break-in to junction)
    const env3: OpOption = { ...env, axis: [{ x: -100, z: 600 }, { x: 300, z: 600 }, { x: 900, z: 1400 }], axis2: [{ x: -100, z: 2200 }, { x: 300, z: 2200 }, { x: 900, z: 1400 }], ring: [{ a: { x: 300, z: 600 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 300, z: 2200 }, depthM: 150 }] };
    const groups = line(7, 1, 34);
    const tanks = groups.filter((g) => g.id > 7).slice(0, 14);
    tanks.forEach((g) => { g.kind = 'armour'; });
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env3]), m);
    const first = p.main!.first.flat();
    const behind = [...p.tasks.keys()].filter((g) => (m.given[g] ?? '').startsWith('block:'));
    expect(behind.length).toBeGreaterThanOrEqual(2);
    step(input(groups, st(), [env3], { now: 1 }), m); // (all stand ready: the go)
    const q = step(input(groups, st(), [env3], { now: 2 }), m);
    expect(first.every((id) => q.tasks.get(id)!.go === true)).toBe(true);
    // nobody waits behind: every group of the second echelon has a row of the ring
    expect([...q.tasks.values()].filter((t) => t.kind === 'exploit').length).toBe(0);
    const ring = [...q.tasks].filter(([, t]) => t.kind === 'block').map(([g]) => g);
    expect(behind.every((g) => ring.includes(g))).toBe(true);
    const ringTanks = ring.filter((g) => tanks.some((x) => x.id === g));
    // THE WAY of every ring task: in at its arm's break-in and along the arm's axis to its own ground; no way crosses
    // the body's ground (the inside of the ring between the two arms)
    const seg = (p: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number => { const l2 = (b.x - a.x) ** 2 + (b.z - a.z) ** 2; const u = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / Math.max(1e-9, l2))); return Math.hypot(p.x - (a.x + (b.x - a.x) * u), p.z - (a.z + (b.z - a.z) * u)); };
    const arms = [env3.axis, env3.axis2!];
    for (const id of ring) {
      const t = q.tasks.get(id)!;
      expect(t.axis, `group ${id}`).toBeDefined();
      const k = arms.findIndex((ax) => ax[0].x === t.axis![0].x && ax[0].z === t.axis![0].z);
      expect(k, `group ${id} starts at an arm's entry`).toBeGreaterThanOrEqual(0);
      // (every point of its way lies on that arm's own line)
      for (const p of t.axis!) expect(Math.min(...arms[k].slice(1).map((b, i) => seg(p, arms[k][i], b))), `group ${id}`).toBeLessThan(1);
      // (… and ends on its own ground)
      expect(seg(t.axis![t.axis!.length - 1], t.area.a, t.area.b)).toBeLessThan(1);
    }
    // dealt from the junction back: on each row the armour (first there) has the ground nearest the junction
    const jn = env3.axis[env3.axis.length - 1];
    for (const k of [0, 1]) {
      const row = ring.filter((id) => { const ax = q.tasks.get(id)!.axis!; return ax[0].z === arms[k][0].z; });
      const byJ = [...row].sort((x, y) => Math.hypot(mid2(q.tasks.get(x)!.area).x - jn.x, mid2(q.tasks.get(x)!.area).z - jn.z) - Math.hypot(mid2(q.tasks.get(y)!.area).x - jn.x, mid2(q.tasks.get(y)!.area).z - jn.z));
      const firstFoot = byJ.findIndex((id) => !tanks.some((x) => x.id === id));
      if (firstFoot >= 0) expect(byJ.slice(firstFoot).every((id) => !tanks.some((x) => x.id === id))).toBe(true);
    }
    // (still marching: they keep their rows, look after look)
    for (const id of ring) groups.find((g) => g.id === id)!.state = 'moving';
    const r = step(input(groups, st(), [env3], { now: 3 }), m);
    expect([...r.tasks].filter(([, t]) => t.kind === 'block').map(([g]) => g).sort()).toEqual([...ring].sort());
    expect(ringTanks.length).toBeGreaterThanOrEqual(1);
    // one foot group in contact somewhere on each row is not a ring: the armour stays
    const at = (id: number, p: { x: number; z: number }): void => { Object.assign(groups.find((g) => g.id === id)!, { state: 'engaged', stateAt: 3.2, centre: { ...p } }); };
    const footOf = (k: number): number[] => ring.filter((id) => m.given[id] === `block:9:${k}` && !tanks.some((x) => x.id === id));
    for (const k of [0, 1]) at(footOf(k)[0], arms[k][0]);
    const early = step(input(groups, st(), [env3], { now: 3.4, standM: () => 400 }), m);
    for (const id of ringTanks) expect(early.tasks.get(id)!.kind).toBe('block');
    // foot stands on both rows, on the whole of them: the armour is free for the clearing
    for (const id of ring) Object.assign(groups.find((g) => g.id === id)!, { state: 'ready', stateAt: 3.5, centre: mid2(early.tasks.get(id)!.area) }); // (reported on the ring, after the go)
    step(input(groups, st(), [env3], { now: 4 }), m);
    const t = step(input(groups, st(), [env3], { now: 5 }), m);
    for (const id of ringTanks) expect(t.tasks.get(id)!.kind).not.toBe('block');
  });
  it('one go also when the lead arm waits for its guns: the other arm does not go alone', () => {
    const groups = [...line(7, 1, 34), grp(60, -900, 800, { kind: 'artillery' })];
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env], { preparation: () => 'firing' }), m);
    const [a, b] = p.main!.first;
    const q = step(input(groups, st(), [env], { now: 1, preparation: () => 'firing' }), m);
    expect([...a, ...b].map((id) => q.tasks.get(id)!.go)).toEqual([...a, ...b].map(() => false));
    const r = step(input(groups, st(), [env], { now: 2, preparation: () => 'over' }), m);
    expect([...a, ...b].every((id) => r.tasks.get(id)!.go === true)).toBe(true);
  });
  it('sealed when the ways out are held, not when a group of each arm says done; an open way gets a group at its gate; the ring is a floor until the pocket is empty', () => {
    const groups = line(7, 1, 34);
    const m = newPlanMemory();
    const p = step(input(groups, st(), [env]), m);
    const [a, b] = p.main!.first;
    step(input(groups, st(), [env], { now: 1 }), m);
    for (const id of [...a, ...b]) groups.find((g) => g.id === id)!.state = 'done';
    const gate = { area: { a: { x: 1000, z: 1300 }, b: { x: 1000, z: 1500 }, depthM: 150 }, facing: Math.PI };
    const q = step(input(groups, st(), [env], { now: 2, closed: { id: 9, closed: false, why: 'one way open', open: gate } }), m);
    expect(q.main!.phase).toBe('assault');
    const atGate = [...q.tasks].filter(([, t]) => t.kind === 'block' && t.area.a.x === 1000);
    expect(atGate.length).toBe(1);
    // (the arms stay where they are: the gate is shut by somebody else)
    expect([...a, ...b]).not.toContain(atGate[0][0]);
    const r = step(input(groups, st(), [env], { now: 3, closed: { id: 9, closed: true, why: 'no way open', body: 500 } }), m);
    expect(r.main!.phase).toBe('sealed');
    expect(m.ended![m.ended!.length - 1]).toMatchObject({ reason: 'sealed', detail: 'no way open; inside 500' });
    const ring = [...r.tasks].filter(([, t]) => t.kind === 'block').map(([g, t]) => `${g}:${t.id}`).sort();
    expect(ring.length).toBeGreaterThanOrEqual(3);
    // a stretch is attacked hard: the ring's groups keep their tasks all the same
    const hot = st().map((s) => (s.id === 5 ? { ...s, attacked: true, threat: 2 as const, hold: 8 * W, enemy: 8 * W } : s));
    const t = step(input(groups, hot, [env], { now: 4, closed: { id: 9, closed: true } }), m);
    expect([...t.tasks].filter(([, x]) => x.kind === 'block').map(([g, x]) => `${g}:${x.id}`).sort()).toEqual(ring);
    // the one named event: the enemy stands at our capital
    const home = [...st(), stretch(-1, { area: { a: { x: -1500, z: 1200 }, b: { x: -1500, z: 1400 }, depthM: 200 }, attacked: true, threat: 2 as const, hold: 3 * W })];
    step(input(groups, home, [env], { now: 5, closed: { id: 9, closed: true } }), m);
    expect(m.ended![m.ended!.length - 1].reason).toBe('ring broken off');
  });
});

describe('the force plan: events of an operation under way', () => {
  const st = () => [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
  const begin = (n = 10) => {
    const groups = line(6, 1, n);
    const m = newPlanMemory();
    const o = single(1, 2, W);
    const p = step(input(groups, st(), [o]), m);
    step(input(groups, st(), [o], { now: 1 }), m);
    return { groups, m, o, first: p.main!.first[0] };
  };
  it('a group that went on after its report and is stopped again is news again', () => {
    const { groups, m, o, first } = begin();
    const g = groups.find((x) => x.id === first[0])!;
    const others = first.slice(1).map((id) => groups.find((x) => x.id === id)!);
    const look = (now: number) => step(input(groups, st(), [o], { now, opAxis: { id: 1, enemy: W } }), m);
    g.state = 'blocked'; g.reason = 'reason.group.outmatched'; g.stateAt = 2;
    look(3);
    expect(m.op!.reported).toContain(g.id);
    // it resumes of itself: the report is struck
    g.state = 'engaged'; g.reason = ''; g.stateAt = 4;
    look(5);
    expect(m.op!.reported ?? []).not.toContain(g.id);
    // stopped again, and the others with it: judged again (once more together), not passed over as already reported
    g.state = 'blocked'; g.reason = 'reason.group.outmatched'; g.stateAt = 6;
    for (const x of others) { x.state = 'blocked'; x.reason = 'reason.group.outmatched'; x.stateAt = 6; }
    look(7);
    expect(m.op === null || (m.op.again ?? 0) === 1 || m.op.fed === true).toBe(true);
    if (others.length === 0 && m.op) expect(m.op.reported).toContain(g.id);
  });
  it('a place of ours lost beside the effort is weighed once: the effort that has won nothing is broken off when the attacked line is short; it stands when it is through', () => {
    const lost = [{ id: 7, pos: { x: -300, z: 200 } }];
    const hot = () => st().map((s) => (s.id === 0 ? { ...s, attacked: true, threat: 2 as const, hold: 30 * W, floor: 30 * W } : s)); // (its FLOOR cannot be filled: the must, not the wish above it)
    {
      const { groups, m, o, first } = begin(6);
      const g = groups.find((x) => x.id === first[0])!;
      g.state = 'blocked'; g.reason = 'reason.group.outmatched'; g.stateAt = 2;
      step(input(groups, hot(), [o], { now: 3, opAxis: { id: 1, enemy: W } }), m);
      const had = m.op !== null;
      step(input(groups, hot(), [o], { now: 4, opAxis: { id: 1, enemy: W }, lost }), m);
      if (had) {
        expect(m.lostLog![0]).toMatchObject({ place: 7, op: 1 });
        expect(m.lostLog![0].answer).toMatch(/broken off for the line$/);
        expect(m.ended!.some((e) => e.reason === 'line')).toBe(true);
      }
      // the same loss is not weighed again: no further entry without a new event
      const n = m.lostLog?.length ?? 0;
      step(input(groups, hot(), [o], { now: 5 }), m);
      expect(m.lostLog?.length ?? 0).toBe(n);
    }
    {
      const { groups, m, o, first } = begin(6);
      for (const id of first) groups.find((x) => x.id === id)!.state = 'done';
      step(input(groups, st(), [o], { now: 2 }), m);
      expect(m.op!.through).toBe(true);
      step(input(groups, hot(), [o], { now: 3, lost }), m);
      expect(m.op).not.toBeNull();
      expect(m.lostLog![0].answer).toMatch(/through its entry: it stands$/);
    }
    {
      // a place on the effort's own ground is the effort's business, reported by its groups: no judgement
      const { groups, m, o } = begin(6);
      step(input(groups, hot(), [o], { now: 3, lost: [{ id: 8, pos: { x: 300, z: 1000 } }] }), m);
      expect(m.lostLog).toBeUndefined();
    }
  });
  it('the go is judged again when what is known on the axis changes: down, those that stand ready go; up, it is given up', () => {
    const mk = () => {
      const groups = line(6, 1, 10);
      const m = newPlanMemory();
      const o = single(1, 2, 2 * W);
      for (const g of groups) g.state = 'moving';
      const p = step(input(groups, st(), [o]), m);
      const first = p.main!.first[0];
      step(input(groups, st(), [o], { now: 1, opAxis: { id: 1, enemy: 2 * W } }), m);
      // one of the first echelon stands ready: alone it does not carry the least against 200
      groups.find((x) => x.id === first[0])!.state = 'ready';
      step(input(groups, st(), [o], { now: 2, opAxis: { id: 1, enemy: 2 * W } }), m);
      return { groups, m, o, first };
    };
    {
      const { groups, m, o, first } = mk();
      expect(first.length).toBeGreaterThan(1);
      expect(m.op!.judgedReady).toBeFalsy();
      // nothing changes: not judged again
      step(input(groups, st(), [o], { now: 3, opAxis: { id: 1, enemy: 2 * W } }), m);
      expect(m.op!.judgedReady).toBeFalsy();
      // the reading falls: the one that stands carries it
      step(input(groups, st(), [o], { now: 4, opAxis: { id: 1, enemy: 0.5 * W } }), m);
      expect(m.op!.judgedReady).toBe(true);
    }
    {
      const { groups, m, o } = mk();
      step(input(groups, st(), [o], { now: 4, opAxis: { id: 1, enemy: 30 * W } }), m);
      // (given up at that look; the option as it is OFFERED still reads 200, so it may be chosen anew: that is a new choice)
      expect(m.ended![m.ended!.length - 1]).toMatchObject({ reason: 'outweighed', at: 4 });
    }
  });
});

describe('tanks do not go in alone, and nobody goes where there is no way', () => {
  const tanks = (id: number, x: number, z: number): BattleGroup => grp(id, x, z, { kind: 'armour' });
  it('two tank groups nearest to the entry: a group of foot goes with them; with only tanks on the side they go as they are', () => {
    const groups = [...line(4, 1), tanks(20, -100, 610), tanks(21, -100, 640), tanks(22, -100, 670), grp(30, -900, 600), grp(31, -950, 600)];
    const st = [0, 1, 2, 3].map((i) => stretch(i, { enemy: 0.2 * W }));
    const p = planForce(input(groups, st, [single(1, 1, 1.2 * W, 5)]), newPlanMemory());
    expect(p.main).not.toBeNull();
    const first = p.main!.first[0].map((id) => groups.find((g) => g.id === id)!.kind);
    expect(first).toContain('armour');
    expect(first).toContain('infantry');
    const only = [1, 2, 3, 4, 5, 6, 7].map((i) => tanks(i, -100, i * 220));
    const q = planForce(input(only, st, [single(1, 1, 1.2 * W, 5)]), newPlanMemory());
    expect(q.main).not.toBeNull();
  });
  it('a row a group has no way to is not given to it, however near it is; nobody has one: the place rests and the plan says so', () => {
    const groups = [...line(3, 1), grp(8, 900, 500), grp(9, -400, 500)];
    const takes = [{ id: 1, pos: { x: 1000, z: 500 }, far: false, enemy: 0 }];
    const p = planForce(input(groups, [0, 1, 2].map((i) => stretch(i)), [], { takes, way: (g, a) => !(g.id === 8 && a.a.x === 1000) } as Partial<PlanInput>), newPlanMemory());
    expect(p.tasks.get(8)!.kind).not.toBe('take');
    expect([...p.tasks.values()].filter((t) => t.kind === 'take').length).toBe(1);
    expect(planForce(input(groups, [0, 1, 2].map((i) => stretch(i)), [], { takes: [], noWay: [1] }), newPlanMemory()).refused).toContain('take 1: no way');
  });
});
