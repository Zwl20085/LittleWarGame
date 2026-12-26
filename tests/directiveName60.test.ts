import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { applySetDirective } from '../src/sim/commands/directive';
import { leading, planName } from '../src/sim/groups/directiveName';
import type { ForcePlan, OpOption, PlanMemory } from '../src/sim/groups/forcePlan';
import { newPlanMemory } from '../src/sim/groups/forcePlan';
import { createMatch, step } from '../src/sim/sim';

/** 6.0: with automatic command the directive is the name of what the force plan does (groups/directiveName.ts). */
const option = { id: 4, kind: 'single', entry: { x: 0, z: 0 }, axis: [{ x: 0, z: 0 }, { x: 900, z: 0 }], enemy: 1, worth: 1 } as OpOption;
const memory = (over: Partial<PlanMemory>): PlanMemory => ({ ...newPlanMemory(), ...over });
const op = (over: Partial<NonNullable<PlanMemory['op']>> = {}): Partial<PlanMemory> => ({ op: { option, phase: 'assault', since: 0, ...over } as PlanMemory['op'] });
const plan = (go: boolean | null): Pick<ForcePlan, 'main' | 'tasks'> => (go === null ? { main: null, tasks: new Map() }
  : { main: { option, phase: 'assault', ratio: [1], first: [[7]], second: [], entries: [1] }, tasks: new Map([[7, { go }]]) as unknown as ForcePlan['tasks'] });
const out = (homeAlert: boolean): Partial<PlanMemory> => ({ out: { finishTarget: null, aggression: 0, homeAlert, homeEnemy: 0 } });

describe('the name of what the plan does', () => {
  it('an operation is an offensive from its go on, with its objective, also while a later step waits for its own go', () => {
    expect(planName('advance', memory(op()), plan(false))).toEqual({ kind: 'advance', axis: null });
    expect(planName('advance', memory(op()), plan(true))).toEqual({ kind: 'offensive', axis: { x: 900, z: 0 } });
    expect(planName('advance', memory(op({ through: true })), plan(false)).kind).toBe('offensive');
    expect(planName('advance', memory(op({ again: 1 })), plan(false)).kind).toBe('offensive');
    expect(planName('advance', memory({ ...op(), ...out(true) }), plan(true)).kind).toBe('offensive');
    // (the next operation after one that ended: still the offensive while it gathers, unless the capital is threatened)
    expect(planName('advance', memory(op()), plan(false), 'offensive').kind).toBe('offensive');
    expect(planName('advance', memory({ ...op(), ...out(true) }), plan(false), 'offensive').kind).toBe('defend');
    expect(planName('advance', memory({}), plan(null), 'offensive').kind).toBe('advance');
    expect(planName('advance', memory({ ...op(), ...out(true) }), plan(false)).kind).toBe('defend'); // (one that only gathers does not hide the alarm)
  });

  it('no operation: advance; the enemy inside the line or at the capital: defend; the shortened line: contract; attacks forbidden by the doctrine: its own word', () => {
    expect(planName('advance', memory({}), plan(null)).kind).toBe('advance');
    expect(planName('offensive', memory({}), plan(null)).kind).toBe('advance'); // (it wants to, and does not)
    expect(planName('advance', memory({ entered: { 1: { area: { a: { x: 0, z: 0 }, b: { x: 0, z: 400 }, depthM: 200 }, facing: 0, at: 0 } } }), plan(null)).kind).toBe('defend');
    expect(planName('advance', memory(out(true)), plan(null)).kind).toBe('defend');
    expect(planName('contract', memory({ line: {} as PlanMemory['line'], entered: { 1: { area: { a: { x: 0, z: 0 }, b: { x: 0, z: 400 }, depthM: 200 }, facing: 0, at: 0 } } }), plan(null)).kind).toBe('contract');
    expect(planName('fortify', memory({}), plan(null)).kind).toBe('fortify');
  });
});

describe('in the game', () => {

  it('a directive of the player leads and is not written over; without one the plan names itself', () => {
    const m = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 8, difficulty: 'normal', playerSlot: 0, spectate: false });
    const w = m.world;
    const [f, e] = w.factions;
    const go = (s: number): void => { for (let i = 0; i < s * w.tickHz; i++) { step(m); w.fx.length = 0; } };
    go(12);
    expect([f.directive.kind, f.directive.manual, e.directive.kind]).toEqual(['advance', false, 'advance']);
    expect(applySetDirective(m, f, { type: 'setDirective', kind: 'fortify' })).toEqual({ ok: true });
    go(12);
    expect([f.directive.kind, f.directive.manual, leading(f).kind]).toEqual(['fortify', true, 'fortify']);
    expect(e.stance?.kind).toBe('advance');
  }, 120_000);
});
