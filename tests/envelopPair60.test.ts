import { describe, expect, it } from 'vitest';
import { pairRate, pairTime, type PairEnemy, type PairGroup } from '../src/sim/groups/envelopPair';

/** Entries `apart` metres apart on the line x = 0, break-ins 260 m in, the junction `deep` metres in between them. */
const pair = (apart: number, deep: number) => ({
  tails: [{ x: 0, z: -apart / 2 }, { x: 0, z: apart / 2 }],
  breaks: [{ x: 260, z: -apart / 2 }, { x: 260, z: apart / 2 }],
  junction: { x: deep, z: 0 },
});
const tank = (id: number, z: number): PairGroup => ({ id, armour: true, at: { x: -300, z }, mps: 11, standM: 400 });
const foot = (id: number, z: number): PairGroup => ({ id, armour: false, at: { x: -300, z }, mps: 2.7, standM: 750 });
const man = (x: number, z: number, held = false): PairEnemy => ({ at: { x, z }, mps: 2.7, worth: 100, held });
const heads = [tank(1, -400), tank(2, 400)];

describe('the time of a pair of entries (envelopPair.pairTime)', () => {
  it('two spearheads are asked for, and a ring that somebody stands on', () => {
    expect(pairTime(pair(1000, 700), [tank(1, 0)], [man(100, 0)]).ringS).toBe(Infinity);
    const r = pairTime(pair(1000, 700), heads, [man(100, 0)]);
    expect(Number.isFinite(r.meetS)).toBe(true);
    expect(r.ringS).toBe(Infinity);
    expect(r.shortM).toBeGreaterThan(0);
    expect(r.caught).toBe(0);
  });
  it('a ring of armour stands sooner than one of foot, and catches more', () => {
    const body = [man(100, 0), man(300, 0), man(100, 0, true)];
    const a = pairTime(pair(1000, 700), [...heads, tank(3, -300), tank(4, 300), tank(5, -200), tank(6, 200)].map((g) => ({ ...g, standM: 750 })), body);
    const b = pairTime(pair(1000, 700), [...heads, foot(3, -300), foot(4, 300), foot(5, -200), foot(6, 200)], body);
    expect(a.ringS).toBeLessThan(b.ringS);
    expect(a.caught).toBeGreaterThan(b.caught);
  });
  it('the same ring farther from where the groups stand is closed later', () => {
    const gs = [...heads, foot(3, -300), foot(4, 300), foot(5, 0), foot(6, 0)];
    const far = gs.map((g) => ({ ...g, at: { x: g.at.x - 1000, z: g.at.z } }));
    expect(pairTime(pair(1000, 700), far, []).ringS).toBeGreaterThan(pairTime(pair(1000, 700), gs, []).ringS + 300);
  });
  it('who is held by our line is caught whole where the free man beside him is caught for half', () => {
    const p = pair(1000, 700);
    const gs = [...heads, foot(3, -300), foot(4, 300), foot(5, 0), foot(6, 0)];
    const t = pairTime(p, gs, []);
    const at = { x: 60, z: 0 };
    // a man whose way out takes half of the time until he is shut in is caught for half; the pins hold his like for the whole
    const m = { at, mps: 640 / ((t.shutS(at) - t.knowS) * 0.5), worth: 100, held: false };
    expect(pairTime(p, gs, [m]).caught).toBeCloseTo(50, 3);
    expect(pairTime(p, gs, [{ ...m, held: true }]).caught).toBeCloseTo(100, 3);
  });
  it('a man is shut in by the ring behind him: the deeper he stands the sooner; what is open behind him lets him out', () => {
    const gs = [...heads, tank(3, -300), tank(4, 300), foot(5, 0), foot(6, 0), foot(7, 100)];
    const t = pairTime(pair(1000, 700), gs, []);
    expect(t.shutS({ x: 650, z: 0 })).toBeLessThan(t.shutS({ x: 50, z: 0 }));
    expect(t.shutS({ x: 50, z: 0 })).toBeLessThanOrEqual(t.ringS);
    const open = pairTime(pair(1000, 700), [...heads, tank(3, -300), tank(4, 300)], []);
    expect(open.shutS({ x: 650, z: 0 })).toBeLessThan(Infinity);
    expect(open.shutS({ x: 50, z: 0 })).toBe(Infinity);
  });
  it('the order the groups are given in changes nothing', () => {
    const gs = [...heads, foot(3, -300), tank(4, 300), foot(5, 0), foot(6, 100)];
    const a = pairTime(pair(1000, 700), gs, [man(100, 0)]);
    const b = pairTime(pair(1000, 700), [...gs].reverse(), [man(100, 0)]);
    expect(b.ringS).toBeCloseTo(a.ringS, 6);
    expect(b.caught).toBe(a.caught);
  });
  it('of two pairs that catch as much for as much, the one that is closed sooner is worth more; one never closed is worth nothing', () => {
    expect(pairRate({ caught: 1000, ringS: 400 }, 5000)).toBeGreaterThan(pairRate({ caught: 1000, ringS: 800 }, 5000));
    expect(pairRate({ caught: 1000, ringS: Infinity }, 5000)).toBe(0);
  });
  it('foot that rides to its entry stands sooner; the farthest group has the trucks', () => {
    const gs = [...heads, { ...foot(3, -300), squads: 16, at: { x: -3000, z: -300 } }, { ...foot(4, 300), squads: 16, at: { x: -2500, z: 300 } }, foot(5, 0), foot(6, 0)];
    const lift = { trucks: 20, mps: 8, loadS: 15, minTripM: 1000, clearM: 450 };
    const walk = pairTime(pair(1000, 700), gs, []);
    const ride = pairTime(pair(1000, 700), gs, [], lift);
    expect(ride.riders).toEqual([3]);
    expect(pairTime(pair(1000, 700), gs, [], { ...lift, trucks: 40 }).riders).toEqual([3, 4]);
    expect(pairTime(pair(1000, 700), gs, [], { ...lift, trucks: 40 }).ringS).toBeLessThan(walk.ringS);
  });
});
