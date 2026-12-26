import { describe, expect, it } from 'vitest';
import { chooseGoal, dearest, goalOver, legNow, passesAll, placesOn, type CampaignGoal, type GoalOffer, type Leg } from '../src/sim/groups/campaignGoal';
import type { BattleGroup, GroupKind, GroupState } from '../src/sim/groups/contracts';
import { newPlanMemory, type OpOption, type PlanInput, type Stretch } from '../src/sim/groups/forcePlan';
import { handWorld, planAndTell } from './helpers/command6';

/** 6.0 the goal of the war (docs/ARCHITECTURE_6.md 3.3): priced by its dearest leg, ended by events only, and what every operation is for. */
const leg = (id: number, enemy: number, o: Partial<Leg> = {}): Leg => ({ id, from: { x: 0, z: 1000 }, to: { x: id * 300, z: 1000 }, enemy, seen: true, ...o });
const offer = (id: number, legs: Leg[], o: Partial<GoalOffer> = {}): GoalOffer => ({ enemy: 1, kind: 'capital', id, place: { x: 900, z: 1000 }, legs, cuts: { places: 0, force: 0 }, has: 3, ...o });

describe('the choice of the goal', () => {
  it('the dearest leg decides, not the sum of the legs', () => {
    const o = offer(200001, [leg(1, 500), leg(2, 600), leg(200001, 550)]);
    expect(dearest(o.legs, 100)).toBe(600);
    expect(chooseGoal([o], 1000, 1.6, 100)?.id).toBe(200001);
    expect(chooseGoal([o], 900, 1.6, 100)).toBeNull();
  });
  it('his capital when it can be paid; else the cut that takes most from him; else none', () => {
    const cap = offer(200001, [leg(1, 5000)]);
    const cuts = [offer(4, [leg(4, 300)], { kind: 'cut', cuts: { places: 2, force: 900 } }), offer(5, [leg(5, 300)], { kind: 'cut', cuts: { places: 3, force: 0 } }), offer(6, [leg(6, 3000)], { kind: 'cut', cuts: { places: 9, force: 0 } })];
    expect(chooseGoal([cap, ...cuts], 1000, 1.6, 100)?.id).toBe(5);
    expect(chooseGoal([cap, ...cuts], 9000, 1.6, 100)?.id).toBe(200001);
    expect(chooseGoal([cap, ...cuts], 400, 1.6, 100)).toBeNull();
  });
  it('of two capitals the one whose dearest leg is cheaper; the enemy our pacts are made against before both', () => {
    const a = offer(200001, [leg(1, 500)]);
    const b = offer(200002, [leg(2, 300)], { enemy: 2 });
    expect(chooseGoal([a, b], 5000, 1.6, 100)?.id).toBe(200002);
    expect(chooseGoal([{ ...a, common: true }, b], 5000, 1.6, 100)?.id).toBe(200001);
  });
  it('a leg from which a look did not come back is held by at least a group', () => {
    expect(dearest([leg(1, 0, { lost: true })], 100)).toBe(100);
  });
});

describe('the end of the goal', () => {
  const g: CampaignGoal = { ...offer(200001, [leg(1, 1000)]), n: 1, since: 0, chosenOn: { own: 1600, dearest: 1000 } };
  it('between what begins it and what ends it nothing changes; outweighed, it is given up; the player\'s own is not', () => {
    for (const own of [1600, 1200, 1000]) expect(goalOver(g, 'stands', own, 1, 100)).toBeNull();
    expect(goalOver(g, 'stands', 999, 1, 100)).toBe('outweighed');
    expect(goalOver({ ...g, byPlayer: true }, 'stands', 999, 1, 100)).toBeNull();
    expect(goalOver(g, 'done', 5000, 1, 100)).toBe('done');
  });
});

describe('the way', () => {
  const path = [0, 200, 400, 600, 800, 1000].map((x) => ({ x, z: 0 }));
  it('its legs end at his places on the road, in the order they are met; what lies aside is none', () => {
    const places = [{ id: 3, pos: { x: 620, z: 100 } }, { id: 2, pos: { x: 210, z: -80 } }, { id: 9, pos: { x: 500, z: 900 } }];
    expect(placesOn(path, places, { id: 200001, pos: { x: 1000, z: 0 } }, 250).map((p) => p.id)).toEqual([2, 3, 200001]);
  });
  it('a place cuts another off when no way to that one goes round it', () => {
    const round = [{ x: 0, z: 0 }, { x: 400, z: 900 }, { x: 1000, z: 0 }];
    expect(passesAll([path], { x: 400, z: 50 }, 250)).toBe(true);
    expect(passesAll([path, round], { x: 400, z: 50 }, 250)).toBe(false);
    expect(passesAll([], { x: 400, z: 50 }, 250)).toBe(false);
  });
  it('a leg that is walked into needs no operation: the next one is the leg of now', () => {
    expect(legNow({ legs: [leg(1, 0, { walk: true }), leg(2, 500)] })?.id).toBe(2);
  });
});

const W = 100;
const grp = (id: number, z: number): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x: -60, z }, strength: 1, have: {}, refill: 1, merged: [] }) as unknown as BattleGroup;
const stretch = (id: number): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 30, hold: W, enemy: W, threat: 0 });
/** Two places of his: 1 lies near and is cheap, 2 is on the way of the goal. */
const single = (id: number, z: number, enemy: number, worth: number): OpOption => ({ id, kind: 'single', entry: { x: 0, z }, axis: [{ x: -100, z }, { x: 600, z }], ground: { x: 300, z }, enemy, axisEnemy: enemy, worth });
const war = () => {
  const groups = Array.from({ length: 24 }, (_, i) => grp(i + 1, 200 + (i * 1700) / 24));
  const m = newPlanMemory();
  const w = handWorld();
  const c = { passed: [] as number[], now: 0, options: [single(1, 600, 300, 10), single(2, 1400, 400, 1)], goal: undefined as PlanInput['goal'], gone: [] as number[], common: undefined as PlanInput['common'], asked: 0, legs: [leg(2, 400), leg(200001, 500)] };
  const look = () => {
    c.now += 1;
    return planAndTell(w, { owner: 0, now: c.now, groups, stretches: [0, 1, 2, 3, 4].map((id) => (c.passed.includes(id) ? { ...stretch(id), floor: 0, hold: 0, passed: true } : stretch(id))), options: c.options, worth: () => W, frontage: () => 200, gone: c.gone, goal: c.goal, common: c.common, goals: () => { c.asked++; return [offer(200001, c.legs)]; }, opAxis: m.op ? { id: m.op.option.id, enemy: m.op.option.enemy } : undefined }, m);
  };
  const row = (r: string): BattleGroup[] => groups.filter((g) => (m.given[g.id] ?? '').startsWith(r));
  return { groups, m, c, look, row };
};

describe('operations serve the goal', () => {
  it('the goal is chosen with the first operation, and that one goes for its next leg, not for the nearer place', () => {
    const s = war();
    s.look();
    expect(s.m.goal?.id).toBe(200001);
    expect(s.m.op?.option.id).toBe(2);
  });
  it('his capital is not stormed past the legs before it, though its way crosses the same men', () => {
    const s = war();
    s.c.options = [single(200001, 600, 300, 10), single(2, 1400, 400, 1)];
    s.c.common = () => 400;
    s.look();
    expect(s.m.op?.option.id).toBe(2);
    // (its own leg is next: now it is what serves)
    const t = war();
    t.c.options = [single(200001, 600, 300, 1), single(2, 1400, 400, 10)];
    t.c.legs = [leg(200001, 500)];
    t.look();
    expect(t.m.op?.option.id).toBe(200001);
  });
  it('a smaller blow that serves the goal ends with its ground: taken, it is not begun again there at every look', () => {
    const s = war();
    s.c.common = () => 400;
    s.c.options = [{ ...single(300001, 1400, 400, 1), forward: true }];
    s.look();
    expect(s.m.op?.option.id).toBe(300001);
    s.m.op = null;
    s.m.takenAt = { 300001: { x: 300, z: 1400, forward: true } };
    s.c.goal = 'stands';
    for (let k = 0; k < 5; k++) { s.look(); expect(s.m.op ?? null).toBeNull(); }
  });
  it('nothing that serves it can be paid: that one choice is open, and the goal stays', () => {
    const s = war();
    s.c.options = [single(1, 600, 300, 1), single(2, 1400, 9000, 10)];
    s.look();
    expect(s.m.op?.option.id).toBe(1);
    expect(s.m.goal?.id).toBe(200001);
  });
  it('an operation over and no next one yet: its groups stay on the ground, in the row of the goal, and nobody goes home', () => {
    const s = war();
    s.look(); s.look();
    const first = s.row('attack:');
    expect(first.length).toBeGreaterThan(3);
    for (const g of first) { g.centre = { x: 300, z: g.centre.z }; g.state = 'engaged'; g.stateAt = s.c.now + 0.5; }
    s.c.goal = 'stands'; s.c.gone = [2]; s.c.options = [];
    s.look();
    expect(s.m.op).toBeNull();
    const waits = s.row('goal:');
    expect(waits.length).toBeGreaterThan(first.length / 2);
    for (const g of waits.filter((x) => first.includes(x))) expect(Math.hypot(g.task!.area.a.x - g.centre.x, g.task!.area.a.z - g.centre.z)).toBeLessThan(1);
    // (and it is one task: nobody is dealt again while they wait)
    const was = waits.map((g) => `${g.task!.id}/${g.task!.revision}`).join();
    s.look(); s.look();
    expect(waits.map((g) => `${g.task!.id}/${g.task!.revision}`).join()).toBe(was);
  });
  it('while it stands no other is asked for; when it is done the next is', () => {
    const s = war();
    s.look();
    const n = s.c.asked;
    s.c.goal = 'stands';
    for (let k = 0; k < 5; k++) s.look();
    expect(s.c.asked).toBe(n);
    s.c.goal = 'done'; s.c.gone = [2]; s.c.options = [];
    s.look();
    expect(s.c.asked).toBe(n + 1);
    expect(s.m.goalLog!.map((x) => x.what)).toEqual(['chosen', 'done', 'chosen']);
  });
  it('what follows the effort is priced by the leg after it: more is known there, more stands behind', () => {
    const behind = (next: number): number => {
      const s = war();
      s.c.legs = [leg(2, 400), leg(200001, next)];
      s.look(); s.c.goal = 'stands'; s.look();
      expect(s.m.op?.leg).toBe(2);
      return s.row('exploit:').length;
    };
    expect(behind(1000)).toBeGreaterThan(behind(100));
  });
  it('the ground before the entry is taken: it goes on when those who are there outweigh what is left on the way, else it is won as far as this', () => {
    const at = (left: number) => {
      const s = war();
      s.look(); s.look();
      const first = s.row('attack:');
      for (const g of first) { g.centre = { x: 300, z: g.centre.z }; g.state = 'done'; g.stateAt = s.c.now + 0.5; }
      s.c.goal = 'stands'; s.m.op!.option.enemy = left; s.c.options = [single(2, 1400, left, 1)];
      const id = s.m.op;
      s.look();
      return { on: s.m.op === id && !!s.m.op?.through, why: s.m.ended?.at(-1)?.reason };
    };
    expect(at(200).on).toBe(true);
    expect(at(9000)).toEqual({ on: false, why: 'taken' });
  });
  it('who stood on the line our forward troops have passed goes behind the effort, to no other row of the line, and nobody comes back while it lasts', () => {
    const s = war();
    s.look();
    s.c.goal = 'stands';
    s.look();
    const on = s.row('hold:0').concat(s.row('hold:1')).map((g) => g.id);
    expect(on.length).toBeGreaterThan(0);
    s.c.passed = [0, 1];
    s.look();
    for (const g of on) expect(s.m.given[g]).toMatch(/^(exploit|attack|feed|shoulder):/);
    for (let k = 0; k < 4; k++) { s.look(); expect(s.row('hold:0').concat(s.row('hold:1')).filter((g) => g.id)).toEqual([]); }
    // (the ground is not passed any more: somebody stands on it again)
    s.c.passed = [];
    s.look();
    expect(s.m.op).not.toBeNull();
  });
  it('without an effort he stays where he stands', () => {
    const s = war();
    s.c.options = []; s.c.legs = [];
    for (let k = 0; k < 3; k++) s.look();
    const at = (): string => JSON.stringify(s.groups.map((g) => [g.id, g.task?.kind, g.task?.revision, g.task?.area]));
    const was = at();
    s.c.passed = [0, 1];
    for (let k = 0; k < 3; k++) s.look();
    expect(at()).toBe(was);
  });
});
