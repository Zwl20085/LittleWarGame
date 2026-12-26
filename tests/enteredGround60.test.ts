import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState } from '../src/sim/groups/contracts';
import { bodiesOn, keepEntered, onGround, shielded, strikeBy, type Entered } from '../src/sim/groups/enteredGround';
import { newPlanMemory, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { handWorld, planAndTell } from './helpers/command6';

/** 6.0: ground of ours he has entered is kept by the ground, and taken back like any other (docs/ARCHITECTURE_6.md). */
const W = 100;
const area = (z: number) => ({ a: { x: 0, z }, b: { x: 0, z: z + 400 }, depthM: 200 });
const entry = (z: number, o: Partial<Entered> = {}): Entered => ({ area: area(z), facing: 0, at: 0, ...o });

describe('the ground he entered', () => {
  it('is a stretch as it lay and what is behind it', () => {
    const e = entry(400);
    expect([{ x: -10, z: 500 }, { x: -390, z: 790 }, { x: 10, z: 500 }, { x: -10, z: 380 }, { x: -410, z: 500 }].map((p) => onGround(p, e, 400))).toEqual([true, true, false, false, false]);
    expect(onGround({ x: 150, z: 500 }, e, 400, 200)).toBe(true);
    // (no gap at a joint: past the end by no more than he is behind it, or by half the widest joint)
    expect([{ x: -60, z: 350 }, { x: -60, z: 330 }, { x: 60, z: 390 }].map((p) => onGround(p, e, 400, 200))).toEqual([true, false, false]);
    expect([{ x: -5, z: 310 }, { x: -5, z: 290 }].map((p) => onGround(p, e, 400, 0, 100))).toEqual([true, false]);
  });
  it('a joint is no hole in the line: two nearest to either stretch are a body of four, and open one ground', () => {
    const gs = [{ ...entry(0), id: 0 }, { ...entry(400), id: 1 }, { ...entry(800), id: 2 }];
    const on = (p: { x: number; z: number }, g: Entered) => onGround(p, g, 400, 0, 100);
    const at = [370, 390, 410, 430].map((z) => ({ x: -20, z }));
    expect(bodiesOn(at, gs, 4, on).map((g) => g.id)).toEqual([0]);
    expect(bodiesOn(at.slice(1), gs, 4, on)).toEqual([]);
    expect(bodiesOn([...at, ...[1000, 1010, 1020, 1030, 1040].map((z) => ({ x: -20, z }))], gs, 4, on).map((g) => g.id)).toEqual([2, 0]);
  });
  it('a blow that cannot be paid says where it fails: who stands there, or who is there behind them before ours are', () => {
    const miss = () => ({ t: 0, his: 0, ours: 0, later: false, near: 0 });
    const a = miss();
    expect(strikeBy({ stand: 300, comes: [] }, [{ id: 1, t: 20, worth: 100 }], 1.6, 1.6, [], a)).toBeNull();
    expect(a).toMatchObject({ t: 20, his: 300, ours: 100, later: false });
    const b = miss();
    expect(strikeBy({ stand: 100, comes: [{ t: 60, worth: 900 }] }, [{ id: 1, t: 30, worth: 200 }, { id: 2, t: 400, worth: 50 }], 1.6, 1.6, [], b)).toBeNull();
    expect(b).toMatchObject({ later: true, his: 900, ours: 200, t: 60 });
  });
  it('is behind our own forward troops when every known enemy comes to it past one of them', () => {
    const e = entry(400);
    const ours = [{ x: 500, z: 600 }];
    expect(shielded(e, ours, [], 200)).toBe(true);
    expect(shielded(e, ours, [{ x: 900, z: 650 }], 200)).toBe(true);
    // (one who comes round the side, one who stands between, one who is behind it already; and nobody of ours before it)
    for (const p of [{ x: 600, z: 1500 }, { x: 200, z: 600 }, { x: -50, z: 600 }]) expect(shielded(e, ours, [{ x: 900, z: 650 }, p], 200)).toBe(false);
    expect(shielded(e, [{ x: 100, z: 600 }], [], 200)).toBe(false);
  });
  it('opens once, follows a merge as one ground, outlives the number of its stretch, and is over only when it is ours', () => {
    const none = () => false;
    let m = keepEntered({}, [], [{ stretch: 1, area: area(400), facing: 0 }], none, 5);
    m = keepEntered(m, [], [{ stretch: 1, area: area(9000), facing: 1 }], none, 6);
    expect(m[1]).toMatchObject({ at: 5, area: area(400) });
    m = keepEntered(m, [{ kind: 'gone', id: 1 }], [{ stretch: 2, area: area(800), facing: 0 }], none, 7);
    expect(Object.keys(m)).toEqual(['1', '2']);
    m = keepEntered({ ...m, 1: { ...m[1], by: [7] } }, [{ kind: 'merge', from: 1, into: 2 }], [], none, 8);
    expect(Object.keys(m)).toEqual(['2']);
    expect([m[2].by, m[2].at, Math.min(m[2].area.a.z, m[2].area.b.z), Math.max(m[2].area.a.z, m[2].area.b.z)]).toEqual([[7], 5, 400, 1200]);
    expect(keepEntered(m, [], [], () => true, 9)).toEqual({});
  });
  it('is paid in two acts: who stands there when we come is thrown out, who still comes finds us holding it; the few ahead of his next win what the many behind them do not', () => {
    const his = { stand: 100, comes: [{ t: 60, worth: 300 }] };
    expect(strikeBy(his, [{ id: 1, t: 30, worth: 100 }, { id: 2, t: 40, worth: 100 }], 1.6, 1.6)).toEqual([1, 2]);
    expect(strikeBy(his, [{ id: 1, t: 70, worth: 100 }, { id: 2, t: 80, worth: 100 }, { id: 3, t: 90, worth: 100 }], 1.6, 1.6)).toBeNull();
    // (the second act: against 600 still on the way, two are too few to hold it, 600 / 1.6; those who hold beside it count, and one of them who goes counts once)
    const late = { stand: 100, comes: [{ t: 60, worth: 600 }] };
    const two = [{ id: 1, t: 30, worth: 100 }, { id: 2, t: 40, worth: 100 }];
    expect(strikeBy(late, two, 1.6, 1.6)).toBeNull();
    expect(strikeBy(late, two, 1.6, 1.6, [{ id: 8, worth: 100 }, { id: 9, worth: 100 }])).toEqual([1, 2]);
    expect(strikeBy(late, two, 1.6, 1.6, [{ id: 2, worth: 100 }, { id: 9, worth: 100 }])).toBeNull();
    // (nobody on it: a group walks in, whatever may come)
    expect(strikeBy({ ...his, stand: 0 }, [{ id: 2, t: 80, worth: 1 }, { id: 1, t: 70, worth: 1 }], 1.6, 1.6)).toEqual([1]);
    expect(strikeBy({ stand: 0, comes: [] }, [], 1.6, 1.6)).toBeNull();
  });
});

const grp = (id: number, x: number, z: number): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, strength: 1, centre: { x, z }, have: {}, refill: 1, merged: [] });
const stretch = (id: number): Stretch => ({ id, area: area(id * 400), facing: 0, floor: 0.3 * W, hold: W, enemy: W, threat: 0 });
describe('several grounds at once', () => {
  const begin = () => {
    const groups = [...[0, 1, 2, 3, 4, 5].map((s) => grp(s + 1, -50, s * 400 + 200)), ...[0, 1, 2, 3].map((k) => grp(10 + k, -600, 1000 + k * 60))];
    const [w, m] = [handWorld(), newPlanMemory()];
    let now = 0;
    const look = (o: Partial<PlanInput> = {}) => planAndTell(w, { owner: 0, now: now++, groups, stretches: [0, 1, 2, 3, 4, 5].map(stretch), options: [], worth: () => W, ...o }, m);
    look(); look();
    return { groups, m, look };
  };
  const on = (m: PlanMemory, xs: [number, number][]): Partial<PlanInput> => {
    for (const [i] of xs) (m.entered ??= {})[i] ??= entry(i * 400);
    return { entered: xs.map(([i, stand]) => ({ stretch: i, pos: { x: -150, z: i * 400 + 200 }, stand, comes: [] })) };
  };
  const at = (m: PlanMemory, i: number): number[] => Object.keys(m.given).map(Number).filter((g) => m.given[g] === `counter:${i}`);
  it('each has its own blow; when he is the weaker or the stronger at the other one, nobody is called away', () => {
    const { m, look } = begin();
    const a = look(on(m, [[1, 60]]));
    const first = at(m, 1);
    expect(first.length).toBe(1);
    const id = a.tasks.get(first[0])!.id;
    // (before, the weakest body was THE break-in: a weaker one elsewhere took the blow off this one)
    const b = look(on(m, [[1, 90], [4, 50]]));
    expect(at(m, 1)).toEqual(first);
    expect(b.tasks.get(first[0])!.id).toBe(id);
    expect(at(m, 4).length).toBe(1);
  });
  it('counts who stands on the way alike before it begins and while it goes', () => {
    const { m, look } = begin();
    const o = (met: number): Partial<PlanInput> => { const q = on(m, [[1, 0.6 * W]]); return { entered: q.entered!.map((x) => ({ ...x, way: () => met })) }; };
    look(o(12 * W));
    expect([at(m, 1), m.counterLog!.at(-1)!.struck]).toEqual([[], false]);
    const n = begin();
    const p = (met: number): Partial<PlanInput> => { const q = on(n.m, [[1, 0.6 * W]]); return { entered: q.entered!.map((x) => ({ ...x, way: () => met })) }; };
    n.look(p(3.4 * W)); // (5.4 to pay: the three who hold there and beside it, and three more)
    const by = at(n.m, 1);
    expect(by.length).toBe(3);
    n.look(p(4.5 * W));
    expect(at(n.m, 1)).toEqual(by);
  });
  it('comes to a stand as any attack does: when those of it that still go no longer outweigh him, not when the last one stops', () => {
    const { groups, m, look } = begin();
    look(on(m, [[1, 3.4 * W]]));
    look(on(m, [[1, 3.4 * W]]));
    const by = at(m, 1);
    expect(by.length).toBe(3);
    groups.find((g) => g.id === by[0])!.state = 'blocked';
    look(on(m, [[1, 3.4 * W]]));
    expect(at(m, 1)).toEqual(by); // (two still go, and three hold there, against 3.4)
    groups.find((g) => g.id === by[2])!.state = 'blocked'; // (by[1] is still being relieved on its ground)
    look(on(m, [[1, 3.4 * W]]));
    // (before, eight stood 250 s for one ground, six of them stopped)
    expect(at(m, 1)).toEqual([]);
    expect(m.counterLog!.at(-1)!.why).toMatch(/^the blow was blocked/);
  });
  it('he comes in at the second line too: that is entered as well, and is not opened and closed at every look; one that only lies before the line now is over', () => {
    const { groups, m, look } = begin();
    for (const g of groups.slice(3)) g.state = 'spent';
    look(on(m, [[1, 9 * W]]));
    expect([Object.keys(m.entered!), m.fell![1]?.a.x]).toEqual([[], -400]);
    m.entered = { 1: { area: m.fell![1], facing: 0, at: 9 } };
    look(on(m, [[1, 9 * W]]));
    expect([Object.keys(m.entered!), m.fell![1]?.a.x]).toEqual([[], -800]);
    m.entered = { 1: entry(400) };
    look(on(m, [[1, 9 * W]]));
    expect([Object.keys(m.entered!), m.fell![1]?.a.x]).toEqual([[], -800]); // (the line is behind it already)
  });
  it('he has gone on: the blow goes on to the empty ground; empty and nobody on the way, one group walks in', () => {
    const { m, look } = begin();
    look(on(m, [[1, 60]]));
    const first = at(m, 1);
    look(on(m, [[1, 0]]));
    expect(at(m, 1)).toEqual(first);
    const n = begin();
    n.look(on(n.m, [[4, 0]]));
    expect(at(n.m, 4).length).toBe(1);
  });
});

describe('ground lost goes before ground wished for', () => {
  const st = [0, 1, 2, 3, 4, 5].map(stretch);
  const o = (enemy: number): PlanInput['options'] => [{ id: 1, kind: 'single', entry: { x: 0, z: 1000 }, axis: [{ x: -100, z: 1000 }, { x: 900, z: 1000 }], ground: { x: 300, z: 1000 }, enemy, worth: 1 }];
  const start = (enemy: number, x: Partial<PlanInput> = {}) => {
    const groups = [...[0, 1, 2, 3, 4, 5].map((s) => grp(s + 1, -50, s * 400 + 200)), ...Array.from({ length: 8 }, (_, k) => grp(10 + k, -900, 600 + k * 100))];
    const [w, m] = [handWorld(), newPlanMemory()];
    let now = 0;
    const look = (y: Partial<PlanInput> = {}) => planAndTell(w, { owner: 0, now: now++, groups, stretches: st, options: o(enemy), worth: () => W, ...x, ...y }, m);
    look();
    expect(m.op).not.toBeNull();
    expect(Object.keys(m.went)).toEqual([]);
    return { groups, m, look };
  };
  // (entered in the look after the attack was chosen: only that may take from it)
  const his = (m: PlanMemory, stand: number, since = 1): Partial<PlanInput> => { (m.entered ??= {})[1] ??= entry(400, { at: since }); return { entered: [{ stretch: 1, pos: { x: -150, z: 600 }, stand, comes: [] }] }; };
  const strike = (m: PlanMemory): number => Object.values(m.given).filter((k) => k === 'counter:1').length;
  const goes = (m: PlanMemory): number => Object.values(m.given).filter((k) => k.startsWith('attack:1')).length;
  it('an attack that has not gone in gives what those in hand cannot pay, and is off below its least, with no lesson about its place', () => {
    const { m, look } = start(2 * W);
    const his0 = Object.keys(m.given).filter((g) => m.given[Number(g)].startsWith('attack:1'));
    look(his(m, 3.2 * W));
    // (who of it was taken, not how many it has: an attack is chosen after this from what is left, in the same look)
    expect(his0.filter((g) => m.given[Number(g)] === 'counter:1').length).toBeGreaterThan(0);
    expect(m.op === null || goes(m) * W >= 2 * 1.6 * W - 1e-9).toBe(true);
    expect(m.failed).toEqual({});
  });
  it('the attack chosen after it cannot be found its first echelon, and the table is made again: the blow stands, and no line goes back', () => {
    const { m, look } = start(2 * W);
    // (another one that could be paid by the sum, and that no group has a way to)
    const other = { ...o(2 * W)[0], id: 2, entry: { x: 0, z: 1800 }, axis: [{ x: -100, z: 1800 }, { x: 900, z: 1800 }], ground: { x: 300, z: 1800 }, worth: 2 };
    const p = look({ ...his(m, 5 * W), options: [...o(2 * W), other], way: (_g, q) => q.a.z < 1700 || q.a.x < -50 });
    expect(p.refused.some((r) => r.includes('its first echelon cannot be found'))).toBe(true);
    expect((m.counterLog ?? []).filter((x) => !x.struck)).toEqual([]);
    expect(strike(m)).toBeGreaterThan(4);
  });
  it('ground that was open when the attack was chosen takes nobody from it: it was paid first, and the attack chosen from what was left', () => {
    const { m, look } = start(2 * W);
    const had = goes(m);
    look(his(m, 3.2 * W, 0));
    look(his(m, 3.2 * W, 0));
    expect(goes(m)).toBe(had);
    // in one look: the blow is paid and nobody of it is in the attack chosen beside it, which outlives the next look
    const n = start(2 * W);
    n.m.op = null;
    n.look(his(n.m, 1.2 * W));
    expect(strike(n.m)).toBeGreaterThan(0);
    const since = (n.m as PlanMemory).op?.since;
    n.look(his(n.m, 1.2 * W));
    expect((n.m as PlanMemory).op?.since).toBe(since);
    expect(n.m.ended ?? []).toEqual([]);
  });
  it('an attack chosen at this look is not judged by who still has the name of the last one', () => {
    const { m, look } = start(2 * W);
    m.op = null;
    look(his(m, 3.2 * W));
    expect(m.op).not.toBeNull();
    expect(m.ended ?? []).toEqual([]);
  });
  it('one that has gone in, and the attack the player ordered, give nobody', () => {
    const a = start(2 * W);
    a.m.went['attack:1:0'] = true;
    const had = goes(a.m);
    a.look(his(a.m, 3.2 * W));
    expect(goes(a.m)).toBeGreaterThanOrEqual(had);
    const b = start(2 * W, { prefer: { option: 1 } });
    const was = goes(b.m);
    b.look(his(b.m, 3.2 * W));
    expect(goes(b.m)).toBeGreaterThanOrEqual(was);
  });
});

describe('somebody is in hand', () => {
  it('with those out at a race one group stands at the post, and an effort chosen then leaves it there', () => {
    const groups = [...[0, 1, 2, 3, 4, 5].map((s) => grp(s + 1, -50, s * 400 + 200)), ...Array.from({ length: 8 }, (_, k) => grp(10 + k, -600, 600 + k * 100))];
    const [w, m] = [handWorld(), newPlanMemory()];
    const st = [0, 1, 2, 3, 4, 5].map(stretch);
    const o: PlanInput['options'] = [{ id: 1, kind: 'single', entry: { x: 0, z: 1000 }, axis: [{ x: -100, z: 1000 }, { x: 900, z: 1000 }], ground: { x: 300, z: 1000 }, enemy: 3 * W, worth: 1 }];
    const race = { stretch: 5, comes: [1, 2, 3, 4].map(() => ({ t: 900, worth: 0.9 * W })), worth: 3.6 * W };
    const look = (now: number, x: Partial<PlanInput> = {}) => planAndTell(w, { owner: 0, now, groups, stretches: st, options: [], worth: () => W, ...x }, m);
    look(0);
    look(1, { races: [race] });
    const sent = Object.keys(m.given).filter((g) => m.given[Number(g)] === 'meet:5');
    expect(sent.length).toBeGreaterThan(0);
    const p = look(2, { races: [race], options: o });
    expect(p.main).not.toBeNull();
    expect(p.reserve.length).toBeGreaterThan(0); // (all who stood in reserve were out: the effort took everybody else, and nobody was in hand while it lasted)
    expect(Object.keys(m.given).filter((g) => m.given[Number(g)] === 'meet:5')).toEqual(sent);
  });
});

describe('who holds the entered stretch strikes himself', () => {
  const st = [0, 1, 2, 3, 4, 5].map(stretch);
  const start = () => {
    const groups = [...[0, 1, 2, 3, 4, 5].map((s) => grp(s + 1, -50, s * 400 + 200)), ...[7, 8, 9].map((id) => grp(id, -900, 2000))];
    const [w, m] = [handWorld(), newPlanMemory()];
    let now = 0;
    const look = (front?: number) => planAndTell(w, { owner: 0, now: now++, groups, stretches: st, options: [], worth: () => W, ...(front === undefined ? {} : { entered: [{ stretch: 1, pos: { x: -150, z: 600 }, stand: 0.6 * W, comes: [], front }] }) }, m);
    look();
    expect(m.given[2]).toBe('hold:1');
    m.entered = { 1: entry(400, { at: 1 }) };
    return { m, look };
  };
  it('also the only one there: nobody else is sent, and it goes on at the next look', () => {
    const { m, look } = start();
    look(0);
    look(0);
    expect(Object.keys(m.given).filter((g) => m.given[Number(g)] === 'counter:1')).toEqual(['2']);
  });
  it('engaged from the front, only what is not needed there: here nobody', () => {
    const { m, look } = start();
    look(3 * W);
    expect(m.given[2]).not.toBe('counter:1');
  });
});
