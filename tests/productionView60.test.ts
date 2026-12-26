import { describe, expect, it } from 'vitest';
import type { Faction, ProductionOrder } from '../src/sim/types';
import { orderGroups, spreadShares, typedNumber, typeState } from '../src/ui/productionView';

const order = (id: number, unitId: string, remaining: number, more: Partial<ProductionOrder> = {}): ProductionOrder => ({ id, unitId, facility: 'barracks', slot: 0, manual: false, remaining, total: 10, costP: 1, costM: 1, blocked: false, spawn: { x: 0, z: 0 }, placeId: 'cap', ...more });
const side = (orders: ProductionOrder[], manualQueue: unknown[] = []): Pick<Faction, 'orders' | 'manualQueue'> => ({ orders, manualQueue: manualQueue as Faction['manualQueue'] });

describe('the production queue as it is shown', () => {
  it('his own orders stand first, one group for each type, however many the automatic has running', () => {
    const f = side([...Array.from({ length: 17 }, (_, i) => order(i, 'mg', 5)), order(50, 'infantry', 5, { manual: true })], [{ id: 60, unitId: 'mg' }, { id: 61, unitId: 'mg' }, { id: 62, unitId: 'infantry', placeId: 'town' }]);
    expect(orderGroups(f).map((g) => [g.kind, g.unitId, g.n])).toEqual([['waiting', 'mg', 2], ['waiting', 'infantry', 1], ['own', 'infantry', 1], ['auto', 'mg', 17]]);
    expect(orderGroups(f, 'town').map((g) => g.key)).toEqual(['waiting|infantry']);
  });
  it('a click takes the one queued last, or the one least far on; the bar shows the furthest', () => {
    const [w, a] = orderGroups(side([order(1, 'mg', 2), order(2, 'mg', 9), order(3, 'mg', 0)], [{ id: 7, unitId: 'mg' }, { id: 8, unitId: 'mg', why: { k: 'noP' } }]));
    expect([w.takeId, w.why]).toEqual([8, { k: 'noP' }]);
    expect([a.takeId, a.done]).toEqual([2, 1]);
  });
  it('a card tells those being built from those that wait at the gate', () => {
    expect(typeState(side([order(1, 'mg', 4), order(2, 'mg', 7), order(3, 'mg', 0), order(4, 'mg', -1)]), 'mg')).toMatchObject({ building: 0.6, ready: 2, besieged: false, waiting: 0 });
    expect(typeState(side([order(3, 'mg', 0, { besieged: true })], [{ id: 7, unitId: 'mg', why: { k: 'locked' } }]), 'mg')).toMatchObject({ building: null, ready: 1, besieged: true, waiting: 1, why: { k: 'locked' } });
  });
});

describe('beyond the number', () => {
  it('only what the automatic builds over it is surplus, not his own orders', () => {
    const own = order(1, 'mg', 5, { manual: true });
    expect(typeState(side([order(2, 'mg', 5)]), 'mg', 1).surplus).toBe(true);
    expect(typeState(side([order(2, 'mg', 5)]), 'mg', 0).surplus).toBe(false);
    expect(typeState(side([own]), 'mg', 1).surplus).toBe(false);
    expect(typeState(side([own, order(2, 'mg', 5)]), 'mg', 1).surplus).toBe(false);
    expect(typeState(side([own, order(2, 'mg', 5)]), 'mg', 2).surplus).toBe(true);
  });
});

describe('what he types', () => {
  it('an empty field, a word and a negative number are no value; 0 is one', () => {
    expect(['', ' ', '-5', 'x', 'Infinity', '0', '34.4'].map(typedNumber)).toEqual([null, null, null, null, null, 0, 34.4]);
  });
});

describe('the labour shares', () => {
  const near = (a: readonly number[] | null, b: number[]): void => b.forEach((v, i) => expect(a![i]).toBeCloseTo(v, 9));
  it('the others give in their proportion, a locked one stays', () => {
    near(spreadShares([0.35, 0.45, 0.2], [false, false, false], 2, 0.6), [0.175, 0.225, 0.6]);
    near(spreadShares([0.15, 0.25, 0.6], [false, false, true], 0, 0.3), [0.3, 0.1, 0.6]);
    near(spreadShares([0.15, 0.25, 0.6], [false, false, true], 0, 0.9), [0.4, 0, 0.6]);
    near(spreadShares([1, 0, 0], [false, false, false], 0, 0.5), [0.5, 0.25, 0.25]);
  });
  it('nothing moves when both others are locked', () => expect(spreadShares([0.3, 0.3, 0.4], [false, true, true], 0, 0.5)).toBeNull());
});
