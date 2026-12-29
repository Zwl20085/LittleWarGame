import type { V2 } from '../src/sim/vec';
import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState, GroupTask } from '../src/sim/groups/contracts';
import { FORCE, newPlanMemory, mendsAtPost, planForce, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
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
  it('the template sets how superior the first echelon must be and how much is kept in reserve (PlanInput.style)', () => {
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

describe('the force plan: the line strikes too', () => {
  it('who holds a stretch, with who is in hand, goes for a weaker body before it, and goes on against more than it began with; stopped or outweighed he does not try the same again', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const groups = [...line(6), grp(7, -300, 1200), grp(8, -300, 1300), grp(9, -900, 1400)]; // (the last from too far)
    let foe = W;
    const before = { before: [{ stretch: 3, from: { x: 0, z: 1400 }, pos: { x: 200, z: 1400 } }], stands: () => foe };
    step(input(groups, st), m);
    const out = (p: ReturnType<typeof step>): number[] => [...p.why].filter(([, w]) => w === 'plan.sally').map(([g]) => g).sort((x, y) => x - y);
    const a = step(input(groups, st, [], { now: 5, ...before }), m);
    const by = out(a);
    expect(by.length).toBe(2); // (at 1.6)
    expect(by).not.toContain(9);
    expect(by.every((g) => a.tasks.get(g)!.kind === 'attack')).toBe(true);
    foe = 1.9 * W;
    const b = step(input(groups, st, [], { now: 10, ...before }), m);
    expect(by.every((g) => b.tasks.get(g)!.id === a.tasks.get(g)!.id)).toBe(true);
    foe = 4 * W;
    expect(out(step(input(groups, st, [], { now: 15, ...before }), m))).toEqual([]);
    foe = 0.9 * W;
    // (a stance of defence keeps them in; a clearly weaker body draws them out again)
    expect(out(step(input(groups, st, [], { now: 20, noAttack: true, ...before }), m))).toEqual([]);
    expect(out(step(input(groups, st, [], { now: 25, ...before }), m)).length).toBeGreaterThan(0);
  });
  describe('the stronger side by far (press)', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i, { floor: 0.3 * W, hold: 0.3 * W }));
    const at5 = { stretch: 5, from: { x: 0, z: 2200 }, pos: { x: 700, z: 2200 }, place: 9 };
    const at4 = { stretch: 4, from: { x: 0, z: 1800 }, pos: { x: 700, z: 2000 }, place: 10 };
    const sent = (p: ReturnType<typeof step>): number[] => [...p.why].filter(([, w]) => w === 'plan.sally').map(([g]) => g);
    const press = { ratio: 1, reserve: 1, press: true };
    const op = [single(1, 1, W)];
    const run = (groups: BattleGroup[], over: Partial<PlanInput> = {}, before = [at5, at4]) => {
      const m = newPlanMemory();
      const o = { style: press, before, stands: () => 0, hisPlace: () => true, ...over };
      step(input(groups, st, op, { style: o.style }), m);
      const look = (now: number, x: Partial<PlanInput> = {}, options = op) => step(input(groups, st, options, { now, ...o, ...x }), m);
      return { m, look, p: look(5) };
    };
    const many = (): BattleGroup[] => line(6, 2, 4);

    it('goes for his next place where nobody stands, with who is not needed, one body for one place, until it is ours', () => {
      // (a side no stronger than the other does it too)
      expect(sent(run(many(), { style: { ratio: 1, reserve: 1 } }).p).length).toBeGreaterThan(0);
      const r = run(many());
      const n = sent(r.p);
      expect(n.length).toBeGreaterThan(0);
      expect(Object.keys(r.m.sallies!)).toEqual(['5']);
      // (begun it goes on, the stronger by far or not)
      expect(sent(r.look(10, { style: { ratio: 1, reserve: 1 } }))).toEqual(n);
      expect(sent(r.look(15, { noAttack: true }))).toEqual([]);
      const q = run(many());
      expect(sent(q.look(10, { hisPlace: () => false, before: [] }))).toEqual([]);
    });
    it('a group of tanks goes along for a place, and no foot beyond what it asks for', () => {
      const m = newPlanMemory();
      const groups = [...many(), grp(99, -300, 2100, { kind: 'armour' })];
      const o = { style: press, before: [at5], stands: () => 0, hisPlace: () => true };
      step(input(groups, st, op, { style: press }), m);
      // (the tanks hold a quiet stretch, with foot beside them)
      delete m.own;
      m.given[8] = 'hold:5';
      m.given[99] = 'hold:5';
      const kinds = sent(step(input(groups, st, op, { now: 5, ...o }), m)).map((id) => groups.find((g) => g.id === id)!.kind).sort();
      expect(kinds).toEqual(['armour', 'infantry']);
    });
    it('the only group of a row nobody stands before goes when one who holds beside it watches the row, and he stays; not from a row somebody stands before', () => {
      const one = (enemy: number): number[] => {
        const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => stretch(i, { floor: 0.1 * W, hold: 0.1 * W, enemy }));
        const m = newPlanMemory();
        const groups = line(10);
        const o = { style: { ratio: 1, reserve: 0 }, stands: () => 0, hisPlace: () => true, before: [at5, at4] };
        step(input(groups, rows, op, { style: o.style }), m);
        // (one group each on two rows side by side; who else is in hand is stuck)
        delete m.own;
        m.given[5] = 'hold:4';
        m.given[6] = 'hold:5';
        for (const g of groups) if (g.id > 6) g.state = 'blocked';
        return sent(step(input(groups, rows, op, { now: 5, ...o, before: [at5] }), m));
      };
      expect(one(0)).toEqual([6]);
      expect(one(2 * W)).toEqual([]);
    });
    it('two rows of one group side by side do not empty together, in one look or the next: who watches stays while the other is gone', () => {
      const rows = [0, 1, 2, 3, 4, 5, 6, 7, 8, 9].map((i) => stretch(i, { floor: 0.1 * W, hold: 0.1 * W, enemy: 0 }));
      const m = newPlanMemory();
      const groups = line(10);
      const o = { style: { ratio: 1, reserve: 0 }, stands: () => 0, hisPlace: () => true, before: [at5, at4] };
      step(input(groups, rows, op, { style: o.style }), m);
      delete m.own;
      m.given[5] = 'hold:4';
      m.given[6] = 'hold:5';
      for (const g of groups) if (g.id !== 5 && g.id !== 6) g.state = 'blocked';
      const one = sent(step(input(groups, rows, op, { now: 5, ...o }), m));
      expect(one.length).toBe(1);
      expect(Object.values(m.sallies!).flatMap((s) => s.watch ?? []).length).toBe(1);
      expect(sent(step(input(groups, rows, op, { now: 10, ...o }), m))).toEqual(one);
    });
    it('leaves the line its floors: no more go than stand above them', () => {
      const few = run(line(6, 1, 1));
      const held = line(6, 1, 1).length - sent(few.p).length - [...few.p.tasks.values()].filter((t) => t.kind === 'attack' && t.opId !== undefined).length;
      expect(held * W).toBeGreaterThanOrEqual(6 * 0.3 * W);
      const r = run(many());
      const gone = new Set(sent(r.p));
      expect(many().filter((g) => !gone.has(g.id) && r.p.tasks.get(g.id)?.kind !== 'attack').length).toBeGreaterThanOrEqual(3);
    });
    it('sends no tanks alone, and nobody to the place the main effort goes for', () => {
      expect(sent(run(many().map((g) => ({ ...g, kind: 'armour' as const }))).p)).toEqual([]);
      const aim = op[0].axis[op[0].axis.length - 1];
      expect(sent(run(many(), {}, [{ ...at5, pos: { ...aim } }]).p)).toEqual([]);
    });
    it('is free for the next main effort when there is none; stopped on the way, it is not tried again with as little', () => {
      const r = run(many());
      expect(sent(r.p).length).toBeGreaterThan(0);
      expect(sent(r.look(10, { gone: [1] }, []))).toEqual([]);
      const groups = many();
      const b = run(groups, {}, [at5]);
      const was = sent(b.p);
      for (const g of groups) if (was.includes(g.id)) g.state = 'blocked';
      const next = sent(b.look(10));
      expect(next.length === 0 || next.length > was.length).toBe(true);
      expect(b.m.repelled?.[5]?.place ?? 9).toBe(9);
    });
  });
  it('stopped once, it gathers more for the next try, and tries whenever he is weaker than then', () => {
    for (const foe2 of [0.5 * W, 0.4 * W, 0.3 * W, 0.2 * W]) {
      const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
      const m = newPlanMemory();
      m.repelled = { 3: { own: 2 * W, foe: 1.2 * W } };
      const groups = [...line(6), grp(7, -300, 1200), grp(8, -300, 1300)];
      const o = { before: [{ stretch: 3, from: { x: 0, z: 1400 }, pos: { x: 200, z: 1400 } }], stands: () => foe2 };
      step(input(groups, st), m);
      expect([foe2, [...step(input(groups, st, [], { now: 5, ...o }), m).why].some(([, w]) => w === 'plan.sally')]).toEqual([foe2, true]);
    }
  });
  it('a stretch that is merged takes its strike along: nobody begins a second one', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const groups = [...line(6), grp(7, -300, 1200), grp(8, -300, 1300)];
    const o = (s: number) => ({ before: [{ stretch: s, from: { x: 0, z: 1400 }, pos: { x: 200, z: 1400 } }], stands: () => W });
    const out = (p: ReturnType<typeof step>): number[] => [...p.why].filter(([, w]) => w === 'plan.sally').map(([g]) => g).sort((x, y) => x - y);
    step(input(groups, st), m);
    const by = out(step(input(groups, st, [], { now: 5, ...o(3) }), m));
    expect(by.length).toBeGreaterThan(0);
    m.repelled = { 5: { own: W, foe: W } };
    const p = step(input(groups, st.filter((s) => s.id !== 3 && s.id !== 5), [], { now: 10, events: [{ kind: 'merge', from: 3, into: 2 }], ...o(2) }), m);
    expect(out(p)).toEqual(by);
    expect([Object.keys(m.sallies!), Object.keys(m.repelled!)]).toEqual([['2'], []]);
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
  it('batteries massed for a main effort change nothing about who strikes at ground he entered', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const blow = (guns: number, enemy: number): number => {
      const m = newPlanMemory();
      const groups = [...line(6, 1, 3), ...Array.from({ length: guns }, (_, i) => grp(80 + i, -900, 800 + 40 * i, { kind: 'artillery' }))];
      step(input(groups, st), m);
      return [...step(input(groups, st, [], { now: 5, ...inside(m, 2, enemy) }), m).tasks.values()].filter((t) => t.kind === 'attack').length;
    };
    for (let e = 2; e <= 6; e += 0.25) expect(blow(5, e * W), `${e}`).toBe(blow(0, e * W));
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
  it('of those who refit the nearest does it at the command post; fit again, it is the one who holds it; who is stopped on the way leaves it to another', () => {
    const home = { x: -1500, z: 600 };
    const st = [0, 1, 2].map((i) => stretch(i));
    const post = stretch(-1, { area: { a: home, b: home, depthM: 300 }, floor: 0.3 * W, hold: 0.3 * W, enemy: 0 });
    const groups = [...line(3, 1), grp(10, -500, 600), grp(11, -900, 600)];
    const m = newPlanMemory();
    const [far, near] = [groups[3], groups[4]];
    for (const g of [far, near]) { g.state = 'spent'; g.strength = 0.3; }
    let p = step(input(groups, st, [], { home }), m);
    expect(p.tasks.get(near.id)!.kind).toBe('hold');
    expect(p.tasks.get(near.id)!.area.a).toEqual(home);
    expect(p.tasks.get(far.id)!.area.a).toEqual(far.centre);
    expect(mendsAtPost(m, near, home)).toBe(false); // (on its way)
    near.centre = { ...home };
    expect(mendsAtPost(m, near, home)).toBe(true);
    near.state = 'ready';
    near.strength = 0.8;
    expect(mendsAtPost(m, near, home)).toBe(false);
    p = step(input(groups, [post, ...st], [], { home, now: 5 }), m);
    expect(m.given[near.id]).toBe('hold:-1');
    // the next one, stopped on its way
    const third = groups[0];
    third.state = 'spent';
    third.strength = 0.3;
    step(input(groups, st, [], { home, now: 10 }), m);
    expect(m.refitAt![third.id]).toEqual(home);
    third.state = 'blocked';
    step(input(groups, st, [], { home, now: 15 }), m);
    expect(m.refitAt![third.id]).not.toEqual(home);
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
  it('an effort through its entry with no foot left in it is sent one group of foot to take the place, whoever else is free', () => {
    const groups = line(6, 1, 6);
    groups.push(grp(60, -100, 1000, { kind: 'armour' }), grp(61, -120, 1000, { kind: 'armour' }));
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const a = step(input(groups, st, [single(1, 2, W)], { now: 0 }), m);
    const firsts = a.main!.first[0];
    const of = (id: number): BattleGroup => groups.find((g) => g.id === id)!;
    const foot = firsts.filter((id) => of(id).kind === 'infantry');
    expect(foot.length).toBeGreaterThan(0); // (a place is not chosen for tanks alone)
    for (const id of firsts) of(id).state = 'done';
    step(input(groups, st, [single(1, 2, W)], { now: 1 }), m);
    expect(m.op!.through).toBe(true);
    const fed = (p: { tasks: Map<number, GroupTask> }): number[] => [...p.tasks].filter(([id, t]) => t.kind === 'attack' && !firsts.includes(id) && m.given[id]?.startsWith('feed:')).map(([id]) => id);
    expect(fed(step(input(groups, st, [single(1, 2, W)], { now: 2 }), m))).toEqual([]);
    for (const id of foot) of(id).state = 'spent';
    step(input(groups, st, [single(1, 2, W)], { now: 3 }), m);
    const sent = fed(step(input(groups, st, [single(1, 2, W)], { now: 4 }), m));
    expect(m.op).toBeTruthy();
    expect(sent.length).toBe(1);
    expect(of(sent[0]).kind).toBe('infantry');
    expect(fed(step(input(groups, st, [single(1, 2, W)], { now: 5 }), m))).toEqual(sent); // (one, and he keeps it)
  });
  it('the entry taken: the part with the objective is an infantry group\'s, who keeps it until it is blocked or out; nobody is sent off the map', () => {
    for (const size of [undefined, { x: 2400, z: 2400 }, { x: 2400, z: 1080 }]) {
      const groups = line(6, 1, 6);
      groups.push(grp(60, -100, 1000, { kind: 'armour' }));
      const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
      const m = newPlanMemory();
      const look = (now: number) => step(input(groups, st, [single(1, 2, 3 * W)], { frontage: () => 200, now, ...(size ? { onLand: (p: V2) => ({ x: Math.max(0, Math.min(size.x, p.x)), z: Math.max(0, Math.min(size.z, p.z)) }), roomM: (p: V2, ux: number, uz: number) => Math.max(0, Math.min(...([[p.x, ux, size.x], [p.z, uz, size.z]] as const).map(([q, u, max]) => (Math.abs(u) > 1e-9 ? ((u > 0 ? max : 0) - q) / u : Infinity)))) } : {}) }), m);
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
  const env = (enemy: number, enemy2: number, object = 10 * W): OpOption => ({ id: 9, kind: 'envelop', object, entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 900 });

  it('a pincer needs BOTH arms to have their local superiority, with even sides too; refused when one has not', () => {
    const rich = line(7, 1, 34);
    const p = planForce(input(rich, st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)]), newPlanMemory());
    expect(p.main!.option.kind).toBe('envelop');
    expect(p.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
    expect(p.main!.ratio[1]).toBeGreaterThanOrEqual(FORCE.minRatio);
    // sides even on the whole (no boldness): the same choice, because each arm has its superiority at its entry
    expect(planForce(input(line(7, 1, 34), st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)]), newPlanMemory()).main!.option.kind).toBe('envelop');
    // superior, but only one arm could be fed: the single effort, concentrated
    const poor = planForce(input(line(7, 1, 3), st(), [env(2 * W, 4 * W), single(1, 3, 2 * W)]), newPlanMemory());
    expect(poor.main!.option.kind).toBe('single');
    expect(poor.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
  });
  it('the batteries that mass for the main effort lower the superiority it asks for', () => {
    const guns = (n: number): BattleGroup[] => Array.from({ length: n }, (_, i) => grp(80 + i, -900, 800 + 40 * i, { kind: 'artillery' }));
    // the least force it goes with against 4 W, by the number of batteries
    const least = (n: number): number => { for (let extra = 0; extra < 30; extra++) if (planForce(input([...line(7, 1, extra), ...guns(n)], st(), [single(1, 3, 4 * W)]), newPlanMemory()).main) return extra; return Infinity; };
    expect(least(5)).toBeLessThan(least(0));
    expect(least(20)).toBe(least(5)); // (three count at most)
    // those the player sent elsewhere fire for no effort of the plan's
    const his: GroupTask = { id: 999, kind: 'support', area: { a: { x: -900, z: 0 }, b: { x: -900, z: 0 }, depthM: 100 }, facing: 0, level: 1, byPlayer: true, revision: 1 };
    const without = planForce(input([...line(7, 1, least(5)), ...guns(5).map((g) => ({ ...g, task: his }))], st(), [single(1, 3, 4 * W)]), newPlanMemory());
    expect(without.main).toBeNull();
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
  it('tanks, and foot without a round, do not wait for who comes: they break out at once', () => {
    for (const [g, dry] of [[grp(99, 900, 1000, { state: 'cut', kind: 'armour' }), false], [cut, true]] as const) {
      const m = newPlanMemory();
      const groups = [...line(6, 1, 6), g];
      const o = { dry: (x: BattleGroup) => dry && x.id === 99 };
      step(input(groups.slice(0, -1), S(), [], o), m);
      expect(step(input(groups, S(), [], { ...o, relief: c }), m).tasks.get(99)!.kind).toBe('breakout');
    }
  });
  it('it goes where the least stands before it, not simply to the nearest ground of ours, and keeps to that way', () => {
    const m = newPlanMemory();
    const straight = (foe: number) => (p: readonly (readonly [V2, V2, number?])[]): number => (Math.abs(p[0][1].z - p[0][0].z) < 100 ? foe : 0);
    const t = step(input([...line(6), cut], S(), [], { common: straight(5 * W) }), m).tasks.get(99)!;
    expect(Math.abs(t.area.a.z - 1000)).toBeGreaterThanOrEqual(150);
    expect(t.axis![0]).toEqual({ x: 900, z: 1000 });
    const u = step(input([...line(6), cut], S(), [], { now: 1, common: straight(0) }), m).tasks.get(99)!;
    expect(u.area).toEqual(t.area);
    expect(step(input([...line(6), cut], S(), [], { common: straight(0) }), newPlanMemory()).tasks.get(99)!.area.a.z).toBe(1000);
  });
  it('follows the line when that has moved, asks again when it arrived and is still cut off, and without a line holds where it is', () => {
    const m = newPlanMemory();
    const back = S().map((s) => ({ ...s, area: { ...s.area, a: { ...s.area.a, x: s.area.a.x - 800 }, b: { ...s.area.b, x: s.area.b.x - 800 } } }));
    const at = (g: BattleGroup, st: Stretch[], now: number): V2 => step(input([...line(6), g], st, [], { now }), m).tasks.get(99)!.area.a;
    const first = at(cut, S(), 0).x;
    expect(at(cut, back, 1).x).toBeCloseTo(first - 800, 3);
    const there = { ...cut, centre: at(cut, back, 2) };
    expect(at(there, S(), 3).x).toBeCloseTo(first, 3);
    const alone = newPlanMemory();
    expect(step(input([cut], [], []), alone).tasks.get(99)!.area.a).toEqual(cut.centre);
    expect(alone.outward?.[99]).toBeUndefined();
    expect(step(input([...line(6), cut], S(), [], { now: 1 }), alone).tasks.get(99)!.area.a.x).toBeCloseTo(first, 3);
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

describe('the force plan: the pincer', () => {
  const st = () => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const env: OpOption = { id: 9, kind: 'envelop', object: 10 * W, entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy: 2 * W, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2: 2 * W, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 3 };
  it('it is one more shape of the attack: chosen by the same measure as the single efforts, at any strength; what it is worth decides, not its shape', () => {
    const one = { ...single(1, 3, 2 * W), worth: 0 };
    expect(planForce(input(line(7, 1, 34), st(), [{ ...env, worth: 1500 }, one]), newPlanMemory()).main!.option.kind).toBe('envelop');
    expect(planForce(input(line(7, 1, 34), st(), [{ ...env, worth: -1500 }, one]), newPlanMemory()).main!.option.kind).toBe('single');
  });
  it('the arms are all it takes: nobody is sent to a ring before it is shut; the stretches the body stands before pin him from the first look, with a group where nobody stands', () => {
    const groups = line(7, 1, 34);
    const m = newPlanMemory();
    const p = step(input(groups, st(), [{ ...env, pins: [2, 3, 4] }]), m);
    expect([...p.tasks.values()].filter((t) => t.kind === 'block').length).toBe(0);
    const pins = [...p.tasks.values()].filter((t) => t.kind === 'pin');
    expect(pins.length).toBeGreaterThanOrEqual(3);
    expect(pins.every((t) => t.go !== false)).toBe(true);
    // stretch 3 asks for nobody of itself
    const bare = st().map((s) => (s.id === 3 ? { ...s, floor: 0, hold: 0 } : s));
    const all = groups.filter((g) => Math.abs(g.centre.z - mid2(bare[3].area).z) > 200 || g.centre.x < -300);
    const m2 = newPlanMemory();
    step(input(all, bare, [{ ...env, pins: [3] }]), m2);
    expect(Object.values(m2.given)).toContain('hold:3');
  });
  it('shut: each arm holds the half of the ring it came by, and somebody clears', () => {
    const groups = line(7, 1, 34);
    const m = newPlanMemory();
    const [a, b] = step(input(groups, st(), [env]), m).main!.first;
    step(input(groups, st(), [env], { now: 1 }), m);
    for (const id of [...a, ...b]) groups.find((g) => g.id === id)!.state = 'done';
    const q = step(input(groups, st(), [env], { now: 2, closed: { id: 9, closed: true, why: 'no way open', body: 500 } }), m);
    expect(q.main!.phase).toBe('sealed');
    expect(a.some((id) => m.given[id] === 'block:9:0')).toBe(true);
    expect(b.some((id) => m.given[id] === 'block:9:1')).toBe(true);
    expect(a.every((id) => m.given[id] !== 'block:9:1') && b.every((id) => m.given[id] !== 'block:9:0')).toBe(true);
    expect([...q.tasks.values()].some((t) => t.kind === 'attack')).toBe(true);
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
