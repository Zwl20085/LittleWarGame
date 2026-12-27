import { describe, expect, it } from 'vitest';
import { directivePrefer } from '../src/sim/groups/directiveInput';
import type { OpOption, PlanMemory } from '../src/sim/groups/forcePlan';
import { opNews } from '../src/sim/groups/opNews';
import type { Directive, Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';

const option = (id: number, kind: 'single' | 'envelop' = 'single'): OpOption => ({ id, kind, entry: { x: 100, z: 0 }, axis: [{ x: 400, z: 0 }, { x: 900, z: 0 }], enemy: 10, worth: 1, ...(kind === 'envelop' ? { entry2: { x: 100, z: 300 }, axis2: [{ x: 900, z: 300 }], enemy2: 10 } : {}) }) as OpOption;

function stub(): { w: World; f: Faction; m: PlanMemory; log: { key: string; params: Record<string, string | number>; faction: number }[] } {
  const log: { key: string; params: Record<string, string | number>; faction: number }[] = [];
  const m = { seq: 1, tasks: {}, went: {}, failed: {}, op: null } as unknown as PlanMemory;
  const f = { id: 1, forcePlan: m } as unknown as Faction;
  const w = { note: (faction: number, key: string, params: Record<string, string | number> = {}) => { log.push({ key, params, faction }); }, hqPos: () => ({ x: 0, z: 0 }) } as unknown as World;
  return { w, f, m, log };
}

describe('6.0 the HQ operation told to its own side (opNews)', () => {
  it('one message per event: begun with its ratio, entry taken, pocket closed, pocket destroyed; nothing twice', () => {
    const { w, f, m, log } = stub();
    opNews(w, f);
    expect(log).toEqual([]);
    m.op = { option: option(3, 'envelop'), phase: 'assault', since: 50, force: 30 } as PlanMemory['op'];
    for (let i = 0; i < 5; i++) opNews(w, f);
    expect(log.map((l) => l.key)).toEqual(['log.op.begun.envelop']);
    expect(log[0].params).toMatchObject({ ratio: '1.5', x: 100, z: 0 });
    expect(log[0].faction).toBe(1);
    m.op!.through = true;
    for (let i = 0; i < 3; i++) opNews(w, f);
    m.ended = [{ id: 3, kind: 'envelop', reason: 'sealed', at: 120, age: 70 }];
    m.op!.phase = 'sealed';
    m.op!.since = 120; // (the plan's clock starts anew with the pocket: no new operation)
    for (let i = 0; i < 3; i++) opNews(w, f);
    m.ended.push({ id: 3, kind: 'envelop', reason: 'pocket empty', at: 300, age: 250 });
    m.op = null;
    for (let i = 0; i < 3; i++) opNews(w, f);
    expect(log.map((l) => l.key)).toEqual(['log.op.begun.envelop', 'log.op.through', 'log.op.sealed', 'log.op.done.pocketEmpty']);
    // the end is told at the operation's objective
    expect(log[3].params).toMatchObject({ x: 900, z: 0 });
  });

  it('given up, with why; what ended before the first look is not news', () => {
    const { w, f, m, log } = stub();
    m.ended = [{ id: 1, kind: 'single', reason: 'reached', at: 10, age: 5 }];
    opNews(w, f);
    expect(log).toEqual([]);
    m.op = { option: option(2), phase: 'assault', since: 20 } as PlanMemory['op'];
    opNews(w, f);
    m.ended.push({ id: 2, kind: 'single', reason: 'outweighed', at: 90, age: 70 });
    m.op = null;
    opNews(w, f);
    opNews(w, f);
    expect(log.map((l) => l.key)).toEqual(['log.op.begun.single.bare', 'log.op.end.outweighed']);
  });
});

describe('6.0 强制执行 reaches the plan', () => {
  const d = (over: Partial<Directive>): Directive => ({ kind: 'offensive', axis: { x: 400, z: 10 }, line: null, issuedAt: 0, manual: true, forced: false, ...over }) as Directive;
  it('a forced manual directive with a direction names its option with force; unforced, or the HQ own, without', () => {
    const opts = [option(1), { ...option(2), entry: { x: 100, z: 2000 }, axis: [{ x: 900, z: 2000 }] } as OpOption];
    expect(directivePrefer(d({ forced: true }), opts, [])).toEqual({ option: 1, force: true });
    expect(directivePrefer(d({}), opts, [])).toEqual({ option: 1 });
    expect(directivePrefer(d({ manual: false, forced: true }), opts, [])).toEqual({ option: 1 });
  });
});
