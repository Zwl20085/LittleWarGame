import { describe, expect, it } from 'vitest';
import { FxEventQueue } from '../src/render/fx/eventQueue';

/** A fake clock the handler advances: each handled event costs `cost` ms. */
const fake = (cost: number): { now: () => number; spend: () => void } => {
  let t = 0;
  return { now: () => t, spend: () => { t += cost; } };
};

describe('fx event queue (budgeted spawning)', () => {
  it('hands events over oldest first, with their arrival effect time, tick and index', () => {
    const q = new FxEventQueue<string>(16);
    q.push('a', 10, 0, 5.0, 100);
    q.push('b', 10, 1, 5.0, 100);
    q.push('c', 11, 0, 5.1, 116);
    const got: [string, number, number, number][] = [];
    const n = q.drain(116, 10, 50, () => 0, (e, tick, i, at) => got.push([e, tick, i, at]));
    expect(n).toBe(3);
    expect(got).toEqual([['a', 10, 0, 5.0], ['b', 10, 1, 5.0], ['c', 11, 0, 5.1]]);
    expect(q.size).toBe(0);
  });

  it('stops at the per-frame budget and resumes next frame where it stopped', () => {
    const q = new FxEventQueue<number>(64);
    for (let i = 0; i < 20; i++) q.push(i, 1, i, 1, 0);
    const c = fake(0.1);
    const got: number[] = [];
    const n = q.drain(10, 0.35, 50, c.now, (e) => { got.push(e); c.spend(); });
    // At least one event per frame; then stop once 0.35 ms are spent.
    expect(n).toBeGreaterThanOrEqual(1);
    expect(n).toBeLessThanOrEqual(5);
    expect(q.size).toBe(20 - n);
    q.drain(26, 0.35, 50, c.now, (e) => { got.push(e); c.spend(); });
    expect(got).toEqual([...Array(got.length).keys()]);
  });

  it('never lets an event wait longer than the max age: overdue events are spawned past the budget', () => {
    const q = new FxEventQueue<number>(64);
    for (let i = 0; i < 10; i++) q.push(i, 1, i, 1, 0);
    q.push(99, 2, 0, 2, 60);
    const c = fake(1);
    const got: number[] = [];
    // Wall time 60 ms: the first ten arrived at 0 (60 ms ago, over the 50 ms limit), the last one now.
    q.drain(60, 0.5, 50, c.now, (e) => { got.push(e); c.spend(); });
    expect(got.slice(0, 10)).toEqual([...Array(10).keys()]);
    expect(got).not.toContain(99);
    expect(q.size).toBe(1);
  });

  it('when full, refuses the push so the caller spawns the event at once (nothing is lost)', () => {
    const q = new FxEventQueue<number>(4);
    for (let i = 0; i < 4; i++) expect(q.push(i, 1, i, 1, 0)).toBe(true);
    expect(q.push(4, 1, 4, 1, 0)).toBe(false);
    expect(q.size).toBe(4);
    const got: number[] = [];
    q.drain(0, 100, 50, () => 0, (e) => got.push(e));
    expect(got).toEqual([0, 1, 2, 3]);
    expect(q.push(5, 1, 5, 1, 0)).toBe(true);
  });

  it('clear forgets everything', () => {
    const q = new FxEventQueue<number>(8);
    q.push(1, 1, 0, 1, 0);
    q.clear();
    expect(q.size).toBe(0);
    expect(q.drain(0, 1, 50, () => 0, () => { throw new Error('no'); })).toBe(0);
  });
});
