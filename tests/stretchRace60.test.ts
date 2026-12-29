import { describe, expect, it } from 'vitest';
import { stretchRaces } from '../src/sim/groups/raceInput';
import type { BattleGroup } from '../src/sim/groups/contracts';
import type { KnownFoe } from '../src/sim/knownFoes';
import type { World } from '../src/sim/world';
import { answerRaces, raceAlarm, raceGap, raceHeir, runsFor, type Race, type RaceInput } from '../src/sim/groups/stretchRace';

const men = (n: number, t: number, worth = 100): { t: number; worth: number }[] => Array.from({ length: n }, () => ({ t, worth }));
/** Stretches lie on a line, 1,000 m apart (id = place); everybody walks 4 m/s. */
const base = (o: Partial<RaceInput> & { at?: Record<number, number> }): RaceInput => {
  const at = o.at ?? {};
  return {
    races: [], holders: () => [], reserve: [], posts: [0, 1, 2, 3].map((s) => ({ stretch: s, at: { x: s * 1000, z: -250 } })),
    arrive: (g, s, from) => Math.hypot((from?.x ?? at[g]) - s * 1000, 250) / 4,
    away: (p) => Math.abs(p.x), post: { x: 0, z: -250 }, sent: {}, units: 4, ...o,
  };
};
const race = (stretch: number, n: number, t: number): Race => ({ stretch, comes: men(n, t), worth: n * 100 });

describe('the race for a stretch', () => {
  it('is lost when more of him is there at one of his arrivals, and only by a body', () => {
    expect(raceGap(men(8, 60), [{ t: 0, worth: 500 }], 4)).toBe(300);
    expect(raceGap(men(8, 60), [{ t: 0, worth: 500 }, { t: 60, worth: 300 }], 4)).toBe(0);
    expect(raceGap(men(8, 60), [{ t: 0, worth: 500 }, { t: 61, worth: 300 }], 4)).toBe(300);
    expect(raceGap(men(2, 60), [], 4)).toBe(0);
  });
  it('a unit runs for one stretch, the first its way meets', () => {
    expect(runsFor([null, 40, 20, 90])).toEqual({ at: 2, t: 20 });
    expect(runsFor([null, null])).toBeNull();
  });
  it('stands while one of those it was raised for still comes or stops on the way, whatever of ours has arrived', () => {
    const p = { x: 0, z: 0 };
    const was = raceAlarm({}, [{ id: 1, pos: p, t: 50, worth: 100 }, { id: 2, pos: p, t: null, worth: 100 }], true);
    expect(Object.keys(was)).toEqual(['1']);
    expect(Object.keys(raceAlarm(was, [{ id: 1, pos: p, t: null, worth: 100 }], false))).toEqual(['1']);
    expect(raceAlarm(was, [{ id: 1, pos: p, t: null, worth: 100, gone: true }], false)).toEqual({});
    expect(raceAlarm(was, [], false)).toEqual({});
  });
  it('who joins them does not keep it up: it ends with those it was raised for, unless the race is lost again', () => {
    const p = { x: 0, z: 0 };
    const one = (id: number, gone = false): { id: number; pos: { x: number; z: number }; t: number | null; worth: number; gone: boolean } => ({ id, pos: p, t: gone ? null : 50, worth: 100, gone });
    const was = raceAlarm({}, [one(1)], true);
    const both = raceAlarm(was, [one(1), one(2)], false);
    expect(both).toEqual({ 1: { pos: p, worth: 100 }, 2: { pos: p, worth: 100, joined: true } });
    expect(raceAlarm(both, [one(1, true), one(2)], false)).toEqual({});
    expect(raceAlarm(both, [one(2), one(3)], false)).toEqual({});
    // (the race goes with those it was raised for, not with who joined them)
    expect(raceHeir(both, [{ stretch: 10, men: [2] }, { stretch: 20, men: [1] }], 10)).toBe(20);
    // (the race lost again: it stands for him now)
    const again = raceAlarm(both, [one(1, true), one(2)], true);
    expect(again).toEqual({ 2: { pos: p, worth: 100 } });
    expect(Object.keys(raceAlarm(again, [one(2)], false))).toEqual(['2']);
  });
});

describe('the answer to the races', () => {
  it('sends the reserve before he is inside, when the race is lost without it and won with it', () => {
    const r = answerRaces(base({ races: [race(1, 10, 300)], holders: () => [{ t: 0, worth: 600 }], reserve: [{ id: 7, worth: 600 }], at: { 7: 0 } }));
    expect(r.sent).toEqual({ 7: 1 });
    expect(r.open).toEqual([]);
  });
  it('sends nobody where the line holds alone', () => {
    expect(answerRaces(base({ races: [race(1, 10, 300)], holders: () => [{ t: 0, worth: 1000 }], reserve: [{ id: 7, worth: 600 }], at: { 7: 0 } })).sent).toEqual({});
  });
  it('sends nobody who comes too late or is too weak, and says that the race is open', () => {
    for (const g of [{ at: 3000, worth: 600 }, { at: 1000, worth: 300 }]) {
      const r = answerRaces(base({ races: [race(1, 10, 100)], holders: () => [{ t: 0, worth: 600 }], reserve: [{ id: 7, worth: g.worth }], at: { 7: g.at } }));
      expect(r.sent).toEqual({});
      expect(r.open).toEqual([1]);
    }
  });
  it('sends no more than win it, the soonest first', () => {
    const r = answerRaces(base({ races: [race(1, 10, 900)], holders: () => [{ t: 0, worth: 600 }], reserve: [{ id: 7, worth: 600 }, { id: 8, worth: 600 }], at: { 7: 3000, 8: 1500 } }));
    expect(r.sent).toEqual({ 8: 1 });
  });
  it('whom it sent stays sent when he has arrived and the race is won, and is free when the race is over', () => {
    const x = base({ races: [race(1, 10, 300)], holders: () => [{ t: 0, worth: 600 }], reserve: [{ id: 7, worth: 600 }], at: { 7: 1000 }, sent: { 7: 1 } });
    expect(answerRaces(x).sent).toEqual({ 7: 1 });
    expect(answerRaces({ ...x, races: [] }).sent).toEqual({});
  });
  it('of several lost races the one worth most is answered first', () => {
    const r = answerRaces(base({ races: [race(0, 6, 900), race(2, 9, 900)], reserve: [{ id: 7, worth: 1000 }], at: { 7: 1000 } }));
    expect(r.sent).toEqual({ 7: 2 });
    expect(r.open).toEqual([0]);
  });
  it('stands where it wins most of what is lost, and stays where it is while no post wins more', () => {
    const lost = base({ races: [race(2, 10, 100)], holders: () => [{ t: 0, worth: 600 }], reserve: [{ id: 7, worth: 600 }], at: { 7: 0 } });
    expect(answerRaces(lost).post).toEqual({ x: 2000, z: -250 });
    expect(answerRaces({ ...lost, races: [] }).post).toEqual({ x: 0, z: -250 });
    expect(answerRaces({ ...lost, races: [], post: null, away: (p) => Math.abs(p.x - 3000) }).post).toEqual({ x: 3000, z: -250 });
  });
});

describe('the races read from the world', () => {
  // two stretches of 400 m on z = 0, side by side, facing +z; everybody reaches 100 m and walks 4 m/s
  const areas = [0, 500].map((x) => ({ a: { x, z: 0 }, b: { x: x + 400, z: 0 }, depthM: 250 }));
  const off = (p: { x: number; z: number }, i: number): number => Math.hypot(Math.max(areas[i].a.x - p.x, 0, p.x - areas[i].b.x), p.z);
  const man = (id: number, x: number, z: number, o: object = {}): object => ({ id, hp: 1, owner: 1, pos: { x, z }, heading: -Math.PI / 2, moving: true, primary: { range: 100 }, def: { id: 'infantry', arm: 'infantry', kind: 'infantry', speed: 4, costP: 100, costM: 0 }, ...o });
  const look = (men: object[], was = {}, groups: object[] = [], o: { hidden?: number[]; given?: Record<number, string> } = {}): ReturnType<typeof stretchRaces> => {
    const units = new Map(men.map((u) => [(u as { id: number }).id, u]));
    const world = { units, aliveUnits: [...units.values()], isHostile: (a: number, b: number) => a !== b, knows: (_: number, u: { id: number }) => !o.hidden?.includes(u.id) } as unknown as World;
    return stretchRaces(world, 0, was, {
      ids: [10, 11], areas, off, groups: groups as BattleGroup[], given: o.given ?? {}, worth: () => 1000, arrive: (g, to) => Math.hypot(g.centre.x - to.x, g.centre.z - to.z) / 4,
      known: Object.fromEntries(men.map((u) => { const v = u as { id: number; pos: { x: number; z: number } }; return [v.id, { x: v.pos.x, z: v.pos.z }]; })) as unknown as Readonly<Record<number, KnownFoe>>,
      meets: (p, cos, sin, i, _off, wide, mps) => { for (let m = 0; m < 3000; m += 10) if (off({ x: p.x + cos * m, z: p.z + sin * m }, i) <= wide) return m / mps; return null; },
      pace: () => 4, wayShare: 1, units: 4,
    });
  };
  const body = (x: number, z: number, o: object = {}): object[] => [1, 2, 3, 4, 5].map((id) => man(id, x, z, o));
  const group = (x: number, z: number, state = 'ready'): object => ({ id: 1, kind: 'infantry', state, centre: { x, z }, members: [] });

  it('a body on the march to a stretch nobody holds raises one race, for that stretch, long before he is there', () => {
    const r = look(body(200, 900));
    expect(r.races.map((x) => x.stretch)).toEqual([10]);
    expect(r.races[0].worth).toBe(500);
    expect(r.races[0].comes[0].t).toBeCloseTo(200, -1);
  });
  it('three men raise none, nor who stands far off or marches past, nor a body the holder outweighs', () => {
    expect(look(body(200, 900).slice(0, 3)).races).toEqual([]);
    expect(look(body(200, 900, { moving: false })).races).toEqual([]);
    expect(look(body(200, 900, { heading: Math.PI / 2 })).races).toEqual([]);
    expect(look(body(200, 900), {}, [group(200, -50)], { given: { 1: 'hold:10' } }).races).toEqual([]);
  });
  it('a hold row that stands for a run of stretches holds each of them: who is on his way to that ground comes to all of it', () => {
    const run = { ...(group(400, -500) as object), task: { kind: 'hold', area: { a: { x: 0, z: 0 }, b: { x: 900, z: 0 }, depthM: 250 } } };
    expect(look(body(700, 900), {}, [run], { given: { 1: 'hold:10' } }).races).toEqual([]);
    expect(look(body(700, 900), {}, [group(400, -500)], { given: { 1: 'hold:10' } }).races).toHaveLength(1);
    // (the neighbour, whose ground ends 250 m short of its middle, holds his own)
    const next = { ...run, task: { kind: 'hold', area: { a: { x: 0, z: 0 }, b: { x: 450, z: 0 }, depthM: 250 } } };
    expect(look(body(700, 900), {}, [next], { given: { 1: 'hold:10' } }).races).toHaveLength(1);
  });
  it('a holder still far off, and a group in reserve on that ground, do not hold it', () => {
    expect(look(body(200, 900), {}, [group(200, -1500)], { given: { 1: 'hold:10' } }).races).toHaveLength(1);
    expect(look(body(200, 900), {}, [group(200, -50)], { given: { 1: 'reserve' } }).races).toHaveLength(1);
  });
  it('is the same race when his men turn to another stretch, or the line was cut anew: it stands there for them and says so', () => {
    const was = look(body(200, 700)).body;
    // (a holder who outweighs them stands at the other stretch: raised anew it would not be)
    const r = look(body(700, 700), was, [group(700, -50)], { given: { 1: 'hold:11' } });
    expect(r.follows).toEqual({ 10: 11 });
    expect(r.races.map((x) => x.stretch)).toEqual([11]);
    expect(look(body(700, 700), {}, [group(700, -50)], { given: { 1: 'hold:11' } }).races).toEqual([]);
    const cut = look(body(200, 700), { 99: was[10] });
    expect(cut.follows).toEqual({ 99: 10 });
    expect(cut.races.map((x) => x.stretch)).toEqual([10]);
    // (while one of them still runs for it, it stays)
    const some = [...body(700, 700).slice(1), ...body(200, 700).slice(0, 1)];
    expect(look(some, was).follows).toEqual({});
  });
  it('who halts or goes out of sight still runs; who turns away does not', () => {
    const was = look(body(200, 900)).body;
    expect(look(body(200, 700, { moving: false }), was).races).toHaveLength(1);
    expect(look(body(200, 700), was, [], { hidden: [1, 2, 3, 4, 5] }).races).toHaveLength(1);
    expect(look(body(200, 700, { heading: Math.PI / 2 }), was).races).toEqual([]);
    expect(look(body(200, 700), was, [group(200, -50)], { given: { 1: 'meet:10' } }).races).toHaveLength(1);
  });
});
