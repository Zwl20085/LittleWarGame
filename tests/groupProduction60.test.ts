import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { GROUPS, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup, type GroupKind } from '../src/sim/groups/contracts';
import { newPlanMemory } from '../src/sim/groups/forcePlan';
import { groupDemand, newGroups, PRODUCTION6 } from '../src/sim/groups/groupProduction';
import { normalizedWeights } from '../src/sim/production';
import type { Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 6.0 what a side builds, from its battle groups (src/sim/groups/groupProduction.ts). */
type G = Pick<BattleGroup, 'kind' | 'have' | 'refill'>;
const g = (kind: GroupKind, have: Record<string, number>, refill = 1): G => ({ kind, have, refill });
const est = GROUPS.establishment;
const fullInf = (): G => g('infantry', { ...est.infantry, mortar: 1 });
const many = <T>(n: number, f: () => T): T[] => Array.from({ length: n }, f);
const armour = (n: number): G[] => many(n, () => g('armour', { tank: est.armour.tank }));
const none = {};

describe('groupDemand', () => {
  it('asks for what the groups miss, more for the group the force plan fills first', () => {
    const lost = (refill: number): G => g('infantry', { ...est.infantry, infantry: est.infantry.infantry - 3 }, refill);
    const usual = groupDemand({ groups: [fullInf(), lost(1)], ordered: none }).get('infantry')!;
    const main = groupDemand({ groups: [fullInf(), lost(3)], ordered: none }).get('infantry')!;
    const rest = groupDemand({ groups: [fullInf(), lost(0)], ordered: none }).get('infantry')!;
    const growth = est.infantry.infantry * PRODUCTION6.growth;
    expect(usual).toBeCloseTo(3 + growth, 6);
    expect(main).toBeCloseTo(9 + growth, 6);
    expect(rest).toBeCloseTo(growth, 6);
  });

  it('takes off what is on order, replacements first', () => {
    const groups = [g('infantry', { ...est.infantry, mg: 0 })];
    const at = (n: number): number => groupDemand({ groups, ordered: { mg: n } }).get('mg') ?? 0;
    const growth = est.infantry.mg * PRODUCTION6.growth;
    expect(at(0)).toBeCloseTo(est.infantry.mg + growth, 6);
    expect(at(est.infantry.mg)).toBeCloseTo(growth, 6);
    expect(at(est.infantry.mg + 5)).toBe(0);
  });

  it('a surplus is there for the next group: no slot grows without end', () => {
    const at = (engineer: number): number => groupDemand({ groups: many(4, () => g('infantry', { ...est.infantry, mortar: 1, engineer })), ordered: none }).get('engineer') ?? 0;
    expect(at(1)).toBeGreaterThan(0);
    expect(at(2)).toBe(0);
  });

  it('batteries follow the armour groups, not the infantry and not the clock', () => {
    const guns = (inf: number, arm: number, have = 0): number => groupDemand({ groups: [...many(inf, fullInf), ...armour(arm), ...(have ? [g('artillery', { howitzer: have })] : [])], ordered: none }).get('howitzer') ?? 0;
    expect(guns(21, 0)).toBe(0);
    expect(guns(40, 1)).toBe(0);
    expect(guns(21, PRODUCTION6.armourPerBattery)).toBe(est.artillery.howitzer);
    expect(guns(21, 2 * PRODUCTION6.armourPerBattery)).toBe(2 * est.artillery.howitzer);
    expect(guns(21, 2 * PRODUCTION6.armourPerBattery, 3)).toBe(2 * est.artillery.howitzer - 3);
    expect(guns(21, PRODUCTION6.armourPerBattery, 9)).toBe(0); // (more than the ratio: the lost ones are not replaced)
  });

  it('early in a game it asks for armour and no howitzer', () => {
    const d = groupDemand({ groups: many(20, () => g('infantry', { infantry: 9, engineer: 1 })), ordered: none });
    expect(d.has('howitzer')).toBe(false);
    expect(d.get('tank')).toBe(Math.ceil(20 / PRODUCTION6.infantryPerArmour) * est.armour.tank);
  });

  it('mortars: a number for the side, whatever groups have them', () => {
    const with2 = g('infantry', { ...est.infantry, mortar: 2 });
    const without = (): G => g('infantry', { ...est.infantry, mortar: 0 });
    const want = est.infantry.mortar * (PRODUCTION6.fill.mortar ?? 1);
    const growth = want * PRODUCTION6.growth;
    expect(groupDemand({ groups: [with2, ...many(3, without)], ordered: none }).get('mortar')).toBeCloseTo(Math.max(0, 4 * want - 2) + growth, 6);
    expect(groupDemand({ groups: many(4, without), ordered: none }).get('mortar')).toBeCloseTo(4 * want + growth, 6);
  });

  it('the force plan\'s wish for new groups comes on top, also for guns beyond the ratio', () => {
    const groups = many(4, fullInf);
    const plain = groupDemand({ groups, ordered: none });
    const d = groupDemand({ groups, ordered: none, wish: { artillery: 1, armour: 1, infantry: 1 } });
    expect(d.get('howitzer')).toBe(est.artillery.howitzer);
    expect(d.get('tank')! - plain.get('tank')!).toBe(est.armour.tank);
    expect(d.get('infantry')! - plain.get('infantry')!).toBeCloseTo(est.infantry.infantry, 6);
  });
});

describe('the hook in production.normalizedWeights', () => {
  const data = loadGameData();
  const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2100, z: 800 }, kind: 'town', owner: 1 }];
  const map = labMap({ id: 'lab_groupprod60', width: 3000, depth: 1600, capitals: [{ x: 60, z: 800 }, { x: 2940, z: 800 }], places, roads: [], rivers: [] });
  const side = (): { world: World; f: Faction } => {
    const world = emptyMatch(data, map, places, 10, 300, 1).world;
    const f = world.factions[1];
    for (let i = 0; i < 18; i++) world.spawnUnit(1, 'infantry', { x: 2000 + (i % 6) * 14, z: 700 + Math.floor(i / 6) * 14 }, f.fronts[0].id);
    return { world, f };
  };
  const shares = (w: Map<string, number>): number => [...w.values()].reduce((a, b) => a + b, 0);
  beforeEach(() => { COMMAND6_AB.on = true; });
  afterEach(() => { COMMAND6_AB.on = false; });

  it('shares of the demand, summing to one; trucks keep theirs; off, or without groups, the old weights', () => {
    const { world, f } = side();
    const old = normalizedWeights(world, f);
    expect(old.has('howitzer')).toBe(true);
    thinkGroups(world, f);
    const now = normalizedWeights(world, f);
    expect(shares(now)).toBeCloseTo(1, 9);
    expect(now.has('howitzer')).toBe(false);
    expect(now.get('supply_truck')).toBeCloseTo(old.get('supply_truck')!, 9);
    expect(now.get('light_tank')!).toBeGreaterThan(old.get('light_tank')!);
    COMMAND6_AB.on = false;
    expect(normalizedWeights(world, f)).toEqual(old);
  });

  it('caps, pauses and locks still hold; the wish reaches the scheduler', () => {
    const { world, f } = side();
    thinkGroups(world, f);
    const before = normalizedWeights(world, f).get('infantry') ?? 0;
    const have = f.groups!.list.filter((g) => g.kind === 'infantry').length;
    // (the plan's wish is a total: what there is already is not built again; saved with the faction)
    f.forcePlan = { ...newPlanMemory(), wish: { infantry: have, armour: 5, artillery: 1 } };
    expect(newGroups(f, f.groups!.list)).toEqual({ infantry: 0 });
    expect(normalizedWeights(world, f).get('infantry') ?? 0).toBeCloseTo(before, 9);
    f.forcePlan = structuredClone({ ...f.forcePlan, wish: { infantry: have + 4 } });
    expect(newGroups(f, f.groups!.list)).toEqual({ infantry: 4 });
    expect(normalizedWeights(world, f).get('infantry')!).toBeGreaterThan(before);
    f.paused.mortar = true;
    f.caps.light_tank = 0;
    const w = normalizedWeights(world, f);
    expect(w.has('mortar')).toBe(false);
    expect(w.has('light_tank')).toBe(false);
    expect(w.has('heavy_tank')).toBe(false); // (locked until minute 10)
    expect(shares(w)).toBeCloseTo(1, 9);
  });

  it('the player\'s side is never touched', () => {
    const { world, f } = side();
    const old = normalizedWeights(world, f);
    thinkGroups(world, f);
    expect(normalizedWeights(world, { ...f, isPlayer: true })).toEqual(old);
  });
});
