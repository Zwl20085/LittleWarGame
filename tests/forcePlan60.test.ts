import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState, GroupTask } from '../src/sim/groups/contracts';
import { applyPlan, FORCE, newPlanMemory, planForce, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { matchStretches, newStretchBook } from '../src/sim/groups/stretches';

/**
 * 6.0 the HQ's force plan (docs/ARCHITECTURE_6.md 3.2): hand-made groups, no World.
 * The line runs north - south at x = 0, the enemy is in the east (facing 0). Stretches of 400 m.
 */
const W = 100; // a group's worth
const grp = (id: number, x: number, z: number, o: Partial<BattleGroup> = {}): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x, z }, strength: 1, have: {}, refill: 1, merged: [], ...o });
const stretch = (id: number, o: Partial<Stretch> = {}): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 0.3 * W, hold: W, enemy: W, threat: 0, ...o });
const single = (id: number, s: number, enemy: number, worth = 1): OpOption => ({ id, kind: 'single', entry: { x: 0, z: s * 400 + 200 }, axis: [{ x: -100, z: s * 400 + 200 }, { x: 900, z: s * 400 + 200 }], enemy, worth });
const line = (n: number, perStretch = 1, extra = 0): BattleGroup[] => {
  const out: BattleGroup[] = [];
  let id = 1;
  for (let s = 0; s < n; s++) for (let k = 0; k < perStretch; k++) out.push(grp(id++, -50 - k * 60, s * 400 + 200));
  for (let k = 0; k < extra; k++) out.push(grp(id++, -600, (n * 400) / 2 + k * 30));
  return out;
};
const input = (groups: BattleGroup[], stretches: Stretch[], options: OpOption[] = [], o: Partial<PlanInput> = {}): PlanInput => ({ owner: 0, now: 0, groups, stretches, options, bold: 0, worth: () => W, ...o });
const kinds = (p: { tasks: Map<number, GroupTask> }): Record<string, number> => { const r: Record<string, number> = {}; for (const t of p.tasks.values()) r[t.kind] = (r[t.kind] ?? 0) + 1; return r; };
const table = (p: { tasks: Map<number, GroupTask> }): string => [...p.tasks].sort((a, b) => a[0] - b[0]).map(([g, t]) => `${g}:${t.kind}#${t.id}r${t.revision}`).join(' ');
const step = (inp: PlanInput, m: PlanMemory) => { const p = planForce(inp, m); applyPlan(inp.groups, p); return p; };

describe('the force plan: the whole table', () => {
  it('every group has exactly one task, every stretch an owner, and a reserve is kept by calculation', () => {
    const groups = [...line(6, 1, 3), grp(50, -900, 800, { kind: 'artillery' }), grp(51, -1500, 800, { kind: 'guard' })];
    const p = planForce(input(groups, [0, 1, 2, 3, 4, 5].map((i) => stretch(i))), newPlanMemory());
    expect(p.tasks.size).toBe(groups.length);
    expect(kinds(p)).toEqual({ hold: 6, reserve: 3, support: 1, garrison: 1 });
    expect(p.tasks.get(50)!.supports).toBeDefined();
    expect(p.reserve.length).toBe(3);
    expect(p.idle).toBe('none offered');
  });
  it('fewer groups than stretches: the neighbour widens to a screen over the uncovered stretch', () => {
    const groups = [grp(1, -50, 200), grp(2, -50, 1000)];
    const p = planForce(input(groups, [0, 1, 2].map((i) => stretch(i))), newPlanMemory());
    const t = [...p.tasks.values()];
    expect(t.map((x) => x.kind).sort()).toEqual(['hold', 'screen']);
    const scr = t.find((x) => x.kind === 'screen')!;
    expect(Math.abs(scr.area.a.z - scr.area.b.z)).toBe(800);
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
    const owned = new Set([...p.tasks.values()].filter((t) => t.kind === 'hold' || t.kind === 'screen').map((t) => t.id));
    expect(owned.size).toBeGreaterThanOrEqual(3);
    expect(p.reserve.length + p.main!.second.length).toBeGreaterThanOrEqual(2);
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
  it('without guns the assault has no go: its groups start as soon as they stand ready; the second echelon waits for the first to be through', () => {
    const { groups, stretches } = scene();
    const m = newPlanMemory();
    const p = step(input(groups, stretches, [single(1, 2, 2 * W)]), m);
    const t = p.tasks.get(p.main!.first[0][0])!;
    expect(t.go).toBeUndefined();
    expect(t.startAt).toBeUndefined();
    expect(p.tasks.get(p.main!.second[0])!.go).toBe(false);
  });
  it('with guns behind it the assault waits for the preparation, startAt at the latest; the guns\' task names whom they support and where they stand', () => {
    const groups = [...scene().groups, grp(40, -900, 1000, { kind: 'artillery' })];
    const { stretches } = scene();
    const m = newPlanMemory();
    let prep = 'none';
    const o = { preparation: () => prep, firingArea: () => ({ a: { x: -700, z: 1000 }, b: { x: -700, z: 1000 }, depthM: 120 }) };
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts, { ...o, now: 10 }), m);
    const lead = p.main!.first[0][0];
    expect(p.tasks.get(lead)!.go).toBe(false);
    expect(p.tasks.get(lead)!.startAt).toBeUndefined();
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
    const on5 = [...q.tasks].filter(([, t]) => t.kind === 'hold' && t.area.a.z === 2000).map(([g]) => g);
    expect(on5.length).toBe(2); // its hold is 200 now: a second group
    const added = on5.find((g) => !firsts.includes(g) && p.tasks.get(g)!.kind !== 'hold')!;
    expect(['reserve', 'exploit']).toContain(p.tasks.get(added)!.kind);
  });
  it('it ends for a reason in itself: objective reached, or its first echelon blocked; then the groups go back to the line', () => {
    const { groups, stretches } = scene();
    const m = newPlanMemory();
    const opts = [single(1, 2, 2 * W)];
    const p = step(input(groups, stretches, opts), m);
    for (const id of p.main!.first[0]) groups.find((g) => g.id === id)!.state = 'blocked';
    const q = step(input(groups, stretches, [], { now: 50 }), m);
    expect(q.main).toBeNull();
    expect(q.tasks.size).toBe(12);
    expect(kinds(q).hold).toBe(6);
    // not begun again against as much; again when the defender can bring clearly less
    for (const g of groups) g.state = 'ready';
    expect(step(input(groups, stretches, opts, { now: 60 }), m).main).toBeNull();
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
    const screens = [...p.tasks.values()].filter((t) => t.kind === 'screen');
    expect(screens.length).toBeGreaterThanOrEqual(1);
    expect([...p.why.values()].some((w) => w === 'plan.screen' || w.startsWith('plan.hold.risk:'))).toBe(true);
  });
  it('with no operation every stretch gets its hold; the quiet stretches beside an entry held in full make holding attacks', () => {
    const p0 = planForce(input(line(6, 1, 2), [0, 1, 2, 3, 4, 5].map((i) => stretch(i))), newPlanMemory());
    expect([...p0.risk.values()].every((r) => r === 0)).toBe(true);
    const p = planForce(input(line(6, 1, 8), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [single(1, 2, 2 * W)]), newPlanMemory());
    const pins = [...p.tasks.values()].filter((t) => t.kind === 'attack' && t.level === 0);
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
    const loaded = planForce(input(saved.groups, st, opts, { now: 20, preparation: () => 'firing' }), saved.m);
    expect(applyPlan(saved.groups, loaded)).toBe(0);
    expect(table(loaded)).toBe(table(live));
    expect(loaded.main!.option.id).toBe(live.main!.option.id);
    expect(loaded.tasks.get(loaded.main!.first[0][0])!.go).toBe(true);
    expect(JSON.stringify(saved.m)).toBe(JSON.stringify(ma));
  });
});

describe('the force plan: places, the siege, the counter-attack', () => {
  it('places nobody holds are taken by one group each, many at once, from the first minute (no line yet); taken, the group is free again', () => {
    const groups = [1, 2, 3, 4, 5].map((i) => grp(i, 0, i * 100));
    const takes = [{ id: 1, pos: { x: 500, z: 100 } }, { id: 2, pos: { x: 500, z: 300 } }, { id: 3, pos: { x: 500, z: 500 } }];
    const m = newPlanMemory();
    const p = step(input(groups, [], [], { takes }), m);
    expect(p.tasks.size).toBe(5);
    const on = [...p.tasks].filter(([, t]) => t.kind === 'attack');
    expect(on.length).toBe(3);
    expect(new Set(on.map(([, t]) => t.id)).size).toBe(3);
    expect(p.why.get(on[0][0])).toBe('plan.take');
    expect(step(input(groups, [], [], { takes, now: 5 }), m).tasks.get(on[0][0])!.id).toBe(on[0][1].id);
    const q = step(input(groups, [], [], { takes: takes.slice(1), now: 30 }), m);
    expect([...q.tasks.values()].filter((t) => t.kind === 'attack').length).toBe(2);
    // and an operation can be begun with no line at all
    const o: OpOption = { id: 7, kind: 'single', entry: { x: 0, z: 200 }, axis: [{ x: 0, z: 200 }, { x: 900, z: 200 }], enemy: W, worth: 1 };
    expect(planForce(input([1, 2, 3, 4, 5].map((i) => grp(i, 0, i * 100)), [], [o]), newPlanMemory()).main!.first[0].length).toBe(2);
  });
  it('a siege: the storm in echelons, and block tasks on the ring from what is left', () => {
    const ring = [{ a: { x: 1200, z: 700 }, b: { x: 1200, z: 700 }, depthM: 150 }, { a: { x: 1200, z: 1300 }, b: { x: 1200, z: 1300 }, depthM: 150 }];
    const p = planForce(input(line(6, 1, 8), [0, 1, 2, 3, 4, 5].map((i) => stretch(i)), [{ ...single(1, 2, 2 * W), ring }]), newPlanMemory());
    expect(p.main!.first[0].length).toBe(4);
    expect(p.main!.second.length).toBeGreaterThanOrEqual(1);
    expect(kinds(p).block).toBe(2);
  });
  it('on a break-in the reserve attacks into it when it outweighs it, else it stays; a cut group is relieved', () => {
    const st = [0, 1, 2, 3, 4, 5].map((i) => stretch(i));
    const m = newPlanMemory();
    const groups = line(6, 1, 3);
    const p = step(input(groups, st), m);
    expect(p.reserve.length).toBe(3);
    const q = step(input(groups, st, [], { now: 10, counter: { pos: { x: -200, z: 1000 }, enemy: 2 * W } }), m);
    const t = q.tasks.get(p.reserve[0])!;
    expect(t.kind).toBe('attack');
    expect(t.id).toBe(p.tasks.get(p.reserve[0])!.id);
    expect(q.why.get(p.reserve[0])).toBe('plan.counter');
    const weak = step(input(groups, st, [], { now: 20, counter: { pos: { x: -200, z: 1000 }, enemy: 5 * W } }), m);
    expect(weak.tasks.get(p.reserve[0])!.kind).toBe('reserve');
    expect(step(input(groups, st, [], { now: 30, counter: { pos: { x: 900, z: 1000 }, enemy: W, relief: true } }), m).why.get(p.reserve[0])).toBe('plan.relief');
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
      const p = planForce(input(groups, st, opts, { now: k * 5, worth: () => W * (1 + rnd() * 0.05) }), m);
      expect(applyPlan(groups, p)).toBe(0);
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
    // stretch 1 lost its group to the player: somebody else owns it
    expect([...step(input(groups, st, [], { now: 40 }), m).tasks.values()].filter((t) => !t.byPlayer && (t.kind === 'hold' || t.kind === 'screen')).length).toBeGreaterThanOrEqual(3);
  });
});

describe('the force plan: superiority', () => {
  const st = () => [0, 1, 2, 3, 4, 5, 6].map((i) => stretch(i));
  const env = (enemy: number, enemy2: number): OpOption => ({ id: 9, kind: 'envelop', entry: { x: 0, z: 600 }, axis: [{ x: -100, z: 600 }, { x: 900, z: 1400 }], enemy, entry2: { x: 0, z: 2200 }, axis2: [{ x: -100, z: 2200 }, { x: 900, z: 1400 }], enemy2, ring: [{ a: { x: 900, z: 1000 }, b: { x: 900, z: 1400 }, depthM: 150 }, { a: { x: 900, z: 1400 }, b: { x: 900, z: 1800 }, depthM: 150 }], worth: 3 });

  it('a second arm only when BOTH arms have their local superiority, and only when superior in total', () => {
    const rich = line(7, 1, 12);
    const p = planForce(input(rich, st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)], { bold: 1 }), newPlanMemory());
    expect(p.main!.option.kind).toBe('envelop');
    expect(p.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
    expect(p.main!.ratio[1]).toBeGreaterThanOrEqual(FORCE.minRatio);
    // at parity: the single effort
    expect(planForce(input(line(7, 1, 12), st(), [env(2 * W, 2 * W), single(1, 3, 2 * W)], { bold: 0.2 }), newPlanMemory()).main!.option.kind).toBe('single');
    // superior, but only one arm could be fed: the single effort, concentrated
    const poor = planForce(input(line(7, 1, 6), st(), [env(2 * W, 4 * W), single(1, 3, 2 * W)], { bold: 1 }), newPlanMemory());
    expect(poor.main!.option.kind).toBe('single');
    expect(poor.main!.ratio[0]).toBeGreaterThanOrEqual(FORCE.minRatio);
  });
  it('when both arms are through the ring is held by block tasks and the pocket is reduced', () => {
    const groups = line(7, 1, 12);
    const m = newPlanMemory();
    const opts = [env(2 * W, 2 * W)];
    const p = step(input(groups, st(), opts, { bold: 1 }), m);
    const [a, b] = p.main!.first;
    groups.find((g) => g.id === a[0])!.state = 'done';
    expect(step(input(groups, st(), opts, { bold: 1, now: 60 }), m).main!.phase).toBe('assault');
    groups.find((g) => g.id === b[0])!.state = 'done';
    const q = step(input(groups, st(), opts, { bold: 1, now: 90 }), m);
    expect(q.main!.phase).toBe('sealed');
    expect(kinds(q).block).toBeGreaterThanOrEqual(2);
    expect([...q.tasks.values()].some((t) => t.kind === 'attack')).toBe(true);
    expect(q.tasks.size).toBe(19);
    // the ring is held by groups of the arms that closed it
    const blockers = [...q.tasks].filter(([, t]) => t.kind === 'block').map(([g]) => g);
    expect(blockers.every((g) => a.includes(g) || b.includes(g))).toBe(true);
    // the pocket is gone (no longer offered): everybody back to the line and the reserve
    const r = step(input(groups, st(), [], { bold: 1, now: 200 }), m);
    expect(r.main).toBeNull();
    expect(kinds(r).block).toBeUndefined();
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
