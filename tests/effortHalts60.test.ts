import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState } from '../src/sim/groups/contracts';
import { newPlanMemory, type OpOption, type PlanInput, type Stretch } from '../src/sim/groups/forcePlan';
import { handWorld, planAndTell } from './helpers/command6';

/**
 * 6.0 an effort that is stopped goes on, halts or ends by its events (docs/ARCHITECTURE_6.md 3.2): one go for all of it, judged by who assaults,
 * and who was stopped as the weaker is sent on when he is it no more. Hand-made groups, no World: he is in the east.
 */
const W = 100;
const KNOWN = 300;
const grp = (id: number, z: number): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x: -60, z }, strength: 1, have: {}, refill: 1, merged: [] }) as unknown as BattleGroup;
const stretch = (id: number): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 30, hold: W, enemy: W, threat: 0 });
const option: OpOption = { id: 1, kind: 'single', entry: { x: 0, z: 1000 }, axis: [{ x: -100, z: 1000 }, { x: 900, z: 1000 }], ground: { x: 300, z: 1000 }, enemy: KNOWN, worth: 1, forward: true };

const start = (o: OpOption = option) => {
  const groups = Array.from({ length: 24 }, (_, i) => grp(i + 1, 200 + (i * 1700) / 24));
  const m = newPlanMemory();
  const w = handWorld();
  const c = { now: 0, known: KNOWN, there: 0, ahead: {} as Record<number, { own: number; foe: number }> };
  const look = () => {
    c.now += 1;
    const inp: PlanInput = { owner: 0, now: c.now, groups, stretches: [0, 1, 2, 3, 4].map(stretch), options: [o], worth: () => W, frontage: () => 200, opAxis: { id: 1, enemy: c.known, there: c.there }, ahead: (g) => c.ahead[g.id] ?? null };
    return planAndTell(w, inp, m);
  };
  const row = (r: string): BattleGroup[] => groups.filter((g) => (m.given[g.id] ?? '').startsWith(r));
  const set = (gs: readonly BattleGroup[], state: GroupState, reason = ''): void => { for (const g of gs) { g.state = state; g.reason = reason; g.stateAt = c.now + 0.5; } };
  look(); look(); look();
  set(row('attack:'), 'engaged');
  look();
  return { groups, m, c, look, row, set };
};
const WEAKER = 'reason.group.outmatched';
/** All of the first echelon stopped: the second is fed in, and is on the road. */
const fed = () => {
  const s = start();
  s.set(s.row('attack:'), 'blocked', WEAKER);
  s.look(); s.look();
  s.set(s.row('feed:'), 'moving', 'reason.group.march');
  return s;
};

describe('one go for the whole effort', () => {
  it('who is fed in after the go has it from the first look on which he has his task, on the road or not', () => {
    const s = fed();
    expect(s.row('feed:').length).toBeGreaterThan(0);
    const p = s.look();
    for (const g of s.row('attack:')) expect(p.tasks.get(g.id)!.go).toBe(true);
    for (const g of s.row('feed:')) expect(p.tasks.get(g.id)!.go).toBe(true);
  });
});

describe('an effort is judged by who assaults', () => {
  it('those fed in and still on the road do not carry it: at the next event it halts, once more together', () => {
    const s = fed();
    s.c.known = KNOWN + 1;
    s.look();
    expect(s.m.op?.again).toBe(1);
  });
  it('those fed in who have gone in carry it: it neither halts nor ends', () => {
    const s = fed();
    s.set(s.row('feed:'), 'engaged');
    expect(s.row('feed:').length * W).toBeGreaterThan(KNOWN);
    s.c.known = KNOWN + 1;
    s.look();
    expect(s.m.op?.option.id).toBe(1);
    expect(s.m.op?.again ?? 0).toBe(0);
  });
});

describe('an effort through its entry, a part of it done and the rest pinned', () => {
  /** Through: its ground is the objective, which is still his. Two are pinned, the others report it taken. */
  const held = (there: number) => {
    const s = start({ ...option, forward: false });
    s.set(s.row('attack:'), 'done', 'reason.group.taken');
    s.look();
    expect(s.m.op?.through).toBe(true);
    s.look();
    s.c.there = there;
    const report = (): void => {
      const all = [...s.row('attack:'), ...s.row('feed:')];
      s.set(all.slice(0, 2), 'blocked', 'reason.group.pinned');
      s.set(all.slice(2), 'done', 'reason.group.taken');
    };
    report();
    return { ...s, report };
  };
  it('he stands on the objective: what was reported taken carries nothing. It goes once more together, and then it ends', () => {
    const s = held(200);
    const op = s.m.op;
    // (first who stands behind it is fed in; they too come to a stand)
    s.look();
    s.report(); s.look();
    expect(s.m.op).toBe(op);
    expect(s.m.op?.again).toBe(1);
    for (let k = 0; k < 4 && s.m.op === op; k++) { s.report(); s.look(); }
    expect(s.m.ended?.map((e) => e.reason)).toEqual(['stopped']);
  });
  it('nobody of his on it: they are taking it, and the effort lasts', () => {
    const s = held(0);
    const op = s.m.op;
    for (let k = 0; k < 6; k++) { s.report(); s.look(); }
    expect(s.m.op).toBe(op);
    expect(s.m.op?.again ?? 0).toBe(0);
  });
});

describe('who was stopped as the weaker goes on when he is it no more', () => {
  const one = () => {
    const s = start();
    const g = s.row('attack:')[0];
    s.c.ahead[g.id] = { own: 100, foe: 200 };
    s.set([g], 'blocked', WEAKER);
    s.look();
    const rev = (): number => g.task!.revision;
    return { ...s, g, rev, was: rev(), others: s.row('attack:').slice(1).map((x) => [x, x.task!.revision] as const) };
  };
  it('while he is still outweighed, or no longer by a hair, he holds on the same task', () => {
    const s = one();
    for (const foe of [200, 150, 101]) { s.c.ahead[s.g.id] = { own: 100, foe }; s.look(); s.look(); }
    expect(s.rev()).toBe(s.was);
  });
  it('those before him gone: his task is given anew, once, and nobody else\'s', () => {
    const s = one();
    s.c.ahead[s.g.id] = { own: 100, foe: 0 };
    s.look(); s.look(); s.look();
    expect(s.rev()).toBe(s.was + 1);
    for (const [x, r] of s.others) expect(x.task!.revision).toBe(r);
  });
  it('a scale that swings about even sends nobody to and fro on the same ground', () => {
    const s = one();
    for (let k = 0; k < 10; k++) {
      s.c.ahead[s.g.id] = { own: 100, foe: 95 };
      s.look();
      s.c.ahead[s.g.id] = { own: 100, foe: 110 };
      s.set([s.g], 'blocked', WEAKER);
      s.look();
    }
    expect(s.rev()).toBe(s.was + 1);
  });
  it('stopped again on other ground, he is judged by what stopped him there', () => {
    const s = one();
    s.c.ahead[s.g.id] = { own: 100, foe: 0 };
    s.look(); s.look();
    s.g.centre = { x: s.g.centre.x + 300, z: s.g.centre.z };
    s.c.ahead[s.g.id] = { own: 100, foe: 300 };
    s.set([s.g], 'blocked', WEAKER);
    s.look();
    s.c.ahead[s.g.id] = { own: 100, foe: 50 };
    s.look(); s.look();
    expect(s.rev()).toBe(s.was + 2);
  });
  it('stopped by its losses or by fire he is not sent on by it', () => {
    const s = start();
    const g = s.row('attack:')[0];
    s.c.ahead[g.id] = { own: 100, foe: 200 };
    s.set([g], 'blocked', 'reason.group.pinned');
    s.look();
    const was = g.task!.revision;
    s.c.ahead[g.id] = { own: 100, foe: 0 };
    s.look(); s.look();
    expect(g.task!.revision).toBe(was);
  });
});
