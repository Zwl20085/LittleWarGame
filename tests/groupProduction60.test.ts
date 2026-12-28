import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { lookAround } from './fixtures/known';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { trucksAsked } from '../src/sim/convoy';
import { GROUPS } from '../src/sim/groups/battleGroups';
import { armyTarget, gunsFor, PRODUCTION6, surplus, targetArmy, withinBounds, type ArmyType } from '../src/sim/groups/groupProduction';
import { applyCancelOrder, applyQueueUnit, applyResetProduction, applySetCap, applySetWeight, applyTogglePause } from '../src/sim/commands/production';
import { answerMix, thinkCity } from '../src/sim/cityai';
import { templateWeights } from '../src/sim/template';
import { applyDrawn } from '../src/sim/commands/drawn';
import { planStructures } from '../src/sim/fortplans';
import { createMatch } from '../src/sim/sim';
import { advanceProduction, byNeed, cancelOrder, gatesAsked, populationCap, roomFreed, roomKept, scheduleProduction } from '../src/sim/production';
import { isArmedThreat, isThreat } from '../src/sim/threat';
import type { Match } from '../src/sim/sim';
import type { Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * 6.0 the army a side builds toward (src/sim/groups/groupProduction.ts). These cases took the place of those for the old
 * rule (shares of the money by what the groups miss, for AI sides only): the coordinator asked for one plan of the
 * standing army in population, the same for the player's automatic until he touches a weight.
 */
const est = GROUPS.establishment;
const data = loadGameData();
const type = (id: string, slot: string, base = 1, more: Partial<ArmyType> = {}): ArmyType => ({ id, slot, pop: data.units.get(id)!.population, base, mul: 1, cap: Infinity, ...more });
const all = (): ArmyType[] => [type('infantry', 'infantry'), type('mg', 'mg'), type('at_gun', 'at_gun'), type('mortar', 'mortar'), type('engineer', 'engineer'), type('light_tank', 'tank', 1), type('medium_tank', 'tank', 3), type('howitzer', 'howitzer')];
const pop = (m: ReadonlyMap<string, number>): number => [...m].reduce((n, [id, k]) => n + k * data.units.get(id)!.population, 0);

describe('armyTarget', () => {
  it('fills the room, the kinds in the proportion of the battle groups', () => {
    const a = armyTarget(600, all(), 0);
    expect(pop(a)).toBeCloseTo(600, 6);
    const groups = a.get('infantry')! / est.infantry.infantry;
    expect(a.get('mg')).toBeCloseTo(groups * est.infantry.mg, 6);
    expect(a.get('mortar')).toBeCloseTo(groups * est.infantry.mortar * PRODUCTION6.fill.mortar, 6);
    expect(a.get('light_tank')! + a.get('medium_tank')!).toBeCloseTo((groups / PRODUCTION6.infantryPerArmour) * est.armour.tank, 6);
    expect(a.get('medium_tank')).toBeCloseTo(3 * a.get('light_tank')!, 6);
  });
  it('batteries follow the tanks that stand, not the infantry and not the clock', () => {
    const perBattery = PRODUCTION6.armourPerBattery * est.armour.tank;
    expect(armyTarget(600, all(), 0).get('howitzer')).toBe(0);
    // (was a gun for each armour group: a battery of one gun is none, coordinator's review B; whole batteries, the first at half the tanks)
    expect(armyTarget(600, all(), perBattery / 2 - 1).get('howitzer')).toBe(0);
    expect(armyTarget(600, all(), perBattery / 2).get('howitzer')).toBe(est.artillery.howitzer);
    expect(armyTarget(600, all(), perBattery).get('howitzer')).toBe(est.artillery.howitzer);
    expect(gunsFor(2 * perBattery)).toBe(2 * est.artillery.howitzer);
    expect(pop(armyTarget(600, all(), perBattery))).toBeCloseTo(600, 6);
  });
  it('a type at its cap, or one that may not be built, leaves its room to the others', () => {
    const capped = armyTarget(600, all().map((t) => (t.id === 'infantry' ? { ...t, cap: 20 } : t)), 0);
    expect(capped.get('infantry')).toBe(20);
    expect(pop(capped)).toBeCloseTo(600, 6);
    const none = armyTarget(600, all().filter((t) => t.slot !== 'tank'), 0);
    expect(pop(none)).toBeCloseTo(600, 6);
    expect(none.get('infantry')!).toBeGreaterThan(armyTarget(600, all(), 0).get('infantry')!);
  });
  it('a weight is a multiplier on the number for each group: raising it never lowers the number, 1 changes nothing', () => {
    const at = (id: string, mul: number): Map<string, number> => armyTarget(600, all().map((t) => (t.id === id ? { ...t, mul } : t)), 90);
    const plain = armyTarget(600, all(), 90);
    for (const id of plain.keys()) {
      expect([...at(id, 1)]).toEqual([...plain]);
      let last = -1;
      for (const mul of [0.25, 0.5, 1, 1.5, 3, 10]) {
        const n = at(id, mul).get(id)!;
        // (guns come in whole batteries: a small step of their weight may change nothing)
        if (id === 'howitzer') expect(n).toBeGreaterThanOrEqual(last);
        else expect(n).toBeGreaterThan(last);
        expect(pop(at(id, mul))).toBeCloseTo(600, 6);
        last = n;
      }
      expect(last).toBeGreaterThan(at(id, 0.25).get(id)!);
    }
    // (mg twice as many for each infantry squad)
    expect(at('mg', 2).get('mg')! / at('mg', 2).get('infantry')!).toBeCloseTo((2 * est.infantry.mg) / est.infantry.infantry, 6);
  });
  it('the numbers are read when it is called: the lab can set them', () => {
    const was = PRODUCTION6.fill.mortar;
    const a = armyTarget(600, all(), 0).get('mortar')!;
    PRODUCTION6.fill.mortar = 1;
    const b = armyTarget(600, all(), 0).get('mortar')!;
    PRODUCTION6.fill.mortar = was;
    expect(b).toBeGreaterThan(a * 1.5);
  });
});

describe('room kept for those that come later', () => {
  it('a quiet war keeps all of it; losses that free the room by then keep none', () => {
    const tanks = [{ atS: 120, pop: 6 }, { atS: 180, pop: 6 }, { atS: 360, pop: 6 }];
    const freed = (perS: number) => (s: number): number => roomFreed({ losses: { pop: 0, seen: 0, perMin: perS * 60 } } as unknown as Faction, s);
    expect(roomKept(tanks, freed(0))).toBe(18);
    expect(roomKept(tanks, freed(0.1))).toBe(0);
    expect(roomKept(tanks, freed(0.05))).toBeCloseTo(6, 6);
    // (due within a minute: always)
    expect(roomKept([{ atS: 50, pop: 6 }], freed(1))).toBe(6);
    expect(roomKept([{ atS: 0, pop: 4 }, ...tanks], freed(1))).toBe(4);
    // (a cap that grows frees it as well, a falling one does not)
    const grows = (cap: number) => (s: number): number => roomFreed({ pace: { cap } } as unknown as Faction, s);
    expect(roomKept(tanks, grows(6))).toBe(0);
    expect(roomKept(tanks, grows(-6))).toBe(18);
  });
});

describe('the scheduler builds toward it', () => {
  const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 2100, z: 800 }, kind: 'town', owner: 1 }];
  const map = labMap({ id: 'lab_groupprod60', width: 3000, depth: 1600, capitals: [{ x: 60, z: 800 }, { x: 2940, z: 800 }], places, roads: [], rivers: [] });
  let match: Match;
  let world: World;
  let f: Faction;
  const field = (id: string, n: number): void => { for (let i = 0; i < n; i++) world.spawnUnit(1, id, { x: 2000 + (i % 12) * 14, z: 600 + Math.floor(i / 12) * 14 }); };
  const at = (s: number): void => { world.tick = Math.round(s * world.tickHz); };
  const ordered = (): Record<string, number> => f.orders.reduce<Record<string, number>>((o, x) => ({ ...o, [x.unitId]: (o[x.unitId] ?? 0) + 1 }), {});
  const popOf = (): number => [...world.unitsOf(1)].filter((u) => u.hp > 0 && !u.fixed).reduce((n, u) => n + u.def.population, 0) + f.orders.reduce((n, o) => n + data.units.get(o.unitId)!.population, 0);
  beforeEach(() => {
    match = emptyMatch(data, map, places, 10, 300, 1);
    world = match.world;
    f = world.factions[1];
    f.p = 1e5; f.m = 1e5;
  });

  it('a type that has its number is not built, however free its slots and full the treasury; one below it is', () => {
    at(100);
    field('infantry', Math.ceil(targetArmy(world, f).get('infantry')!) + 5);
    for (let i = 0; i < 5; i++) scheduleProduction(world, f);
    expect(ordered().infantry ?? 0).toBe(0);
    expect(ordered().mortar ?? 0).toBeLessThanOrEqual(Math.round(f.army!.mortar));
    expect(ordered().supply_truck ?? 0).toBeLessThanOrEqual(Math.round(f.truckNeed!));
    expect(ordered().mg).toBeGreaterThan(0);
    expect(ordered().at_gun).toBeGreaterThan(0);
  });
  it('what is on order counts', () => {
    at(100);
    const want = Math.round(targetArmy(world, f).get('engineer')!);
    for (let i = 0; i < 40; i++) scheduleProduction(world, f);
    expect(ordered().engineer ?? 0).toBeLessThanOrEqual(want);
  });
  // (was: room for a minute of building. In a war without losses the cap filled up with infantry and the tanks never came: review of the production.)
  it('a tank soon to be unlocked keeps its room; the rest of the room is used', () => {
    at(1);
    field('infantry', 5);
    for (let i = 0; i < 400; i++) { scheduleProduction(world, f); for (const o of f.orders.splice(0)) world.spawnUnit(1, o.unitId, { x: 2300, z: 900 }); }
    const cap = populationCap(world, f);
    const free = cap - popOf();
    const light = data.units.get('light_tank')!;
    expect(f.army!.light_tank).toBeGreaterThan(0);
    expect(free).toBeGreaterThanOrEqual(Math.floor(f.army!.light_tank) * light.population);
    // (no more than what those still locked at this second will need: everybody else has his number)
    const locked = Object.entries(f.army!).filter(([id]) => data.units.get(id)!.unlockSeconds > world.time);
    expect(free).toBeLessThanOrEqual(locked.reduce((n, [id, k]) => n + Math.ceil(k) * data.units.get(id)!.population, 0) + 2);
    expect(popOf()).toBeGreaterThan(cap * 0.5);
  });
  it('a heavy tank ten minutes off keeps none', () => {
    at(1);
    expect(targetArmy(world, f).has('heavy_tank')).toBe(false);
    at(data.units.get('heavy_tank')!.unlockSeconds - 10);
    expect(targetArmy(world, f).has('heavy_tank')).toBe(true);
  });
  it('trucks: as many as the convoys ask for', () => {
    field('infantry', 30);
    at(100);
    f.truckNeed = undefined;
    expect(targetArmy(world, f).get('supply_truck') ?? 0).toBe(Math.min(f.caps.supply_truck, trucksAsked(world, f)));
    f.truckNeed = 3;
    expect(targetArmy(world, f).get('supply_truck')).toBe(3);
  });
  it('the player\'s automatic plans the same army; a weight he sets is his, a pause and a cap hold', () => {
    at(100);
    const hq = targetArmy(world, f);
    const me: Faction = { ...f, isPlayer: true };
    expect([...targetArmy(world, me)]).toEqual([...hq]);
    applySetWeight(match, me, { type: 'setWeight', unitId: 'mg', weight: 40 });
    const mine = targetArmy(world, me);
    expect(mine.get('mg')!).toBeGreaterThan(hq.get('mg')!);
    expect(mine.get('infantry')!).toBeLessThan(hq.get('infantry')!);
    me.paused = { ...me.paused, mortar: true };
    me.caps = { ...me.caps, infantry: 4 };
    const limited = targetArmy(world, me);
    expect(limited.has('mortar')).toBe(false);
    expect(limited.get('infantry')).toBe(4);
  });

  const run = (seconds: number): void => { for (let i = 0; i < seconds; i++) { world.tick += world.tickHz; scheduleProduction(world, f); for (const o of f.orders.splice(0)) world.spawnUnit(1, o.unitId, { x: 2000 + (i % 40) * 8, z: 300 + (i % 60) * 8 }); } };
  it('a quiet war: the army fills up AND has its tanks', () => {
    at(400);
    run(700);
    expect(popOf()).toBeGreaterThan(populationCap(world, f) * 0.9);
    const army = targetArmy(world, f);
    const n = (id: string): number => [...world.unitsOf(1)].filter((u) => u.def.id === id).length;
    for (const id of ['light_tank', 'medium_tank', 'heavy_tank']) expect(n(id)).toBeGreaterThanOrEqual(Math.round(army.get(id)!) - 1);
  });
  it('losses at a full cap come back as what was lost, not as more infantry', () => {
    at(700);
    run(900);
    const n = (id: string): number => [...world.unitsOf(1)].filter((u) => u.hp > 0 && u.def.id === id).length;
    for (const id of ['engineer', 'light_tank']) {
      const had = n(id);
      let k = Math.ceil(had * 0.7);
      for (const u of world.unitsOf(1)) if (k > 0 && u.hp > 0 && u.def.id === id) { u.hp = 0; k--; (f.losses ??= { pop: 0, seen: 0, perMin: 0 }).pop += u.def.population; }
      run(200);
      expect(n(id), id).toBeGreaterThanOrEqual(Math.min(had, Math.round(f.army![id])) - 1);
    }
  });
  it('back to the automatic: one type, or all of them', () => {
    at(100);
    const auto = [...targetArmy(world, f)];
    const start = { weights: { ...f.weights }, caps: { ...f.caps } };
    f.weights = { ...f.startWeights! };
    const plain = [...targetArmy(world, f)];
    applySetWeight(match, f, { type: 'setWeight', unitId: 'mg', weight: 24 });
    applySetCap(match, f, { type: 'setCap', unitId: 'infantry', cap: 5 });
    applyTogglePause(match, f, { type: 'togglePause', unitId: 'mortar' });
    applyResetProduction(match, f, { type: 'resetProduction', unitId: 'mg' });
    expect(f.weights.mg).toBe(f.startWeights!.mg);
    expect(f.caps.infantry).toBe(5);
    applyResetProduction(match, f, { type: 'resetProduction' });
    expect(f.paused.mortar).toBe(false);
    expect(f.caps).toEqual(start.caps);
    expect([...targetArmy(world, f)]).toEqual(plain);
    expect(auto.length).toBe(plain.length);
  });
  it('trucks: his weight never takes them below the need; his cap and pause do, and the card says so', () => {
    at(100);
    f.truckNeed = 6;
    applySetWeight(match, f, { type: 'setWeight', unitId: 'supply_truck', weight: 0 });
    expect(targetArmy(world, f).get('supply_truck')).toBe(6);
    applySetCap(match, f, { type: 'setCap', unitId: 'supply_truck', cap: 2 });
    expect(targetArmy(world, f).get('supply_truck')).toBe(2);
    for (let i = 0; i < 2; i++) world.spawnUnit(1, 'supply_truck', { x: 2300, z: 900 });
    f.truckNeed = 60;
    scheduleProduction(world, f);
    expect(f.why!.supply_truck.k).toBe('truckCap');
    applyTogglePause(match, f, { type: 'togglePause', unitId: 'supply_truck' });
    expect(targetArmy(world, f).has('supply_truck')).toBe(false);
  });
  // (was: none beyond its number of a type he or his template has lowered. A mechanized side, whose weights are all lowered, left its barracks idle for the whole war: second review of the wars.)
  it('a lowered type is built beyond its number too, in the proportion he wants; a mortar and a type at weight 0 are not', () => {
    f.weights = { ...f.startWeights! };
    applySetWeight(match, f, { type: 'setWeight', unitId: 'infantry', weight: f.weights.infantry / 3 });
    const army = targetArmy(world, f);
    expect(surplus(world, f, 'infantry', army, army)).toBe(true);
    expect(surplus(world, f, 'infantry', army, new Map(army).set('infantry', army.get('infantry')! + 3))).toBe(false);
    expect(surplus(world, f, 'mortar', army, army)).toBe(false);
    applySetWeight(match, f, { type: 'setWeight', unitId: 'infantry', weight: 0 });
    expect(targetArmy(world, f).has('infantry')).toBe(false);
  });
  it('an order of the automatic he cancels is one unit less of the type; the others share its room, and his settings end it', () => {
    at(100);
    f.p = f.m = 5000;
    f.weights = { ...data.rules.proposed_defaults.production_unit_weights };
    for (let i = 0; i < 60 && !f.orders.some((o) => o.unitId === 'at_gun'); i++) scheduleProduction(world, f);
    const was = targetArmy(world, f);
    const p = f.p;
    applyCancelOrder(match, f, { type: 'cancelOrder', orderId: f.orders.find((o) => o.unitId === 'at_gun')!.id });
    expect(f.p).toBeGreaterThan(p);
    const now = targetArmy(world, f);
    expect(now.get('at_gun')!).toBeCloseTo(was.get('at_gun')! - 1, 6);
    const pop = (a: Map<string, number>): number => [...a].reduce((n, [id, k]) => n + k * data.units.get(id)!.population, 0);
    expect(pop(now)).toBeCloseTo(pop(was), 6);
    for (const [id, n] of now) if (id !== 'at_gun' && id !== 'supply_truck' && id !== 'howitzer') expect(n / was.get(id)!, id).toBeCloseTo(now.get('infantry')! / was.get('infantry')!, 6);
    applySetWeight(match, f, { type: 'setWeight', unitId: 'at_gun', weight: f.weights.at_gun });
    expect(f.declined?.at_gun).toBeUndefined();
    expect(targetArmy(world, f).get('at_gun')!).toBeCloseTo(was.get('at_gun')!, 6);
  });
  it('…and the slot he has freed goes to another type first', () => {
    at(100);
    f.weights = { ...f.startWeights! };
    f.p = f.m = 5000;
    for (let i = 0; i < 60 && !f.orders.some((o) => o.unitId === 'at_gun'); i++) scheduleProduction(world, f);
    for (let i = 0; i < 10; i++) scheduleProduction(world, f);
    const gone = f.orders.find((o) => o.unitId === 'at_gun')!;
    const others = f.orders.filter((o) => o.unitId === 'mortar').length;
    applyCancelOrder(match, f, { type: 'cancelOrder', orderId: gone.id });
    scheduleProduction(world, f);
    expect(f.orders.filter((o) => o.unitId === 'mortar').length).toBe(others + 1);
  });
  it('beyond their numbers the types of an infantry group grow together', () => {
    const army = new Map([['infantry', 90], ['mg', 20], ['at_gun', 20], ['engineer', 10]]);
    f.weights = { ...data.rules.proposed_defaults.production_unit_weights };
    const have = new Map([['infantry', 90], ['mg', 20], ['at_gun', 20], ['engineer', 12]]);
    expect(surplus(world, f, 'engineer', army, have)).toBe(false);
    expect(surplus(world, f, 'infantry', army, have)).toBe(true);
  });
  it('an order given up because its place fell is no wish of his: the type keeps its number', () => {
    at(100);
    for (let i = 0; i < 60 && !f.orders.some((o) => o.unitId === 'at_gun'); i++) scheduleProduction(world, f);
    cancelOrder(world, f, f.orders.find((o) => o.unitId === 'at_gun')!.id);
    expect(f.declined?.at_gun).toBeUndefined();
  });
  it('finished units come out in the order they are needed, his own first', () => {
    at(100);
    f.army = { infantry: 40, at_gun: 10, supply_truck: 4 };
    field('infantry', 30);
    field('at_gun', 5);
    const o = (id: number, unitId: string, manual = false): Faction['orders'][number] => ({ id, unitId, manual, facility: 'barracks', slot: 0, remaining: 0, total: 9, costP: 80, costM: 0, blocked: false, spawn: { x: 0, z: 0 }, placeId: 'x' } as Faction['orders'][number]);
    const line = [o(1, 'infantry'), o(2, 'infantry'), o(3, 'at_gun'), o(4, 'supply_truck'), o(5, 'supply_truck'), o(6, 'supply_truck'), o(7, 'mg', true)];
    expect(byNeed(world, f, line).map((x) => x.id)).toEqual([7, 4, 5, 3, 6, 1, 2]);
  });
  it('the gates that are open follow what is being built, his own orders with everything paused too', () => {
    const o = (total: number): Faction['orders'][number] => ({ total, remaining: total } as Faction['orders'][number]);
    const paused = Object.fromEntries([...data.units.keys()].map((id) => [id, true]));
    expect(gatesAsked({ ...f, paused, orders: Array.from({ length: 40 }, () => o(30)) }, 3)).toBe(6);
    expect(gatesAsked({ ...f, orders: [] }, 3)).toBe(1);
  });
  it('an infantry order beyond the number, cancelled, does not come again either', () => {
    at(100);
    f.weights = { ...data.rules.proposed_defaults.production_unit_weights };
    field('infantry', Math.ceil(targetArmy(world, f).get('infantry')!) + 1);
    f.orders.push({ ...({ id: 9999, unitId: 'infantry', facility: 'barracks', slot: 0, manual: false, remaining: 9, total: 9, costP: 80, costM: 0, blocked: false, spawn: { x: 0, z: 0 }, placeId: 'x' } as Faction['orders'][number]) });
    applyCancelOrder(match, f, { type: 'cancelOrder', orderId: 9999 });
    expect(surplus(world, f, 'infantry', targetArmy(world, f), new Map())).toBe(false);
    scheduleProduction(world, f);
    expect(ordered().infantry ?? 0).toBe(0);
  });
  it('a type that has its number says so and never a lack', () => {
    at(100);
    f.weights = { ...f.startWeights! };
    for (const [id, n] of targetArmy(world, f)) if (id !== 'at_gun') field(id, Math.ceil(n));
    f.p = f.m = 0;
    scheduleProduction(world, f);
    for (const id of ['infantry', 'mg', 'engineer', 'mortar']) expect(f.why![id], id).toEqual({ k: 'enough' });
    expect(['saving', 'noM', 'noP']).toContain(f.why!.at_gun.k);
  });
  it('his change shows in the reasons at once, also in a pause, and buys nothing', () => {
    at(100);
    scheduleProduction(world, f);
    const [p, n] = [f.p, f.orders.length];
    applySetWeight(match, f, { type: 'setWeight', unitId: 'mortar', weight: 0 });
    expect(f.why!.mortar.k).toBe('off');
    applySetCap(match, f, { type: 'setCap', unitId: 'mg', cap: 0 });
    expect(f.why!.mg.k).toBe('cap');
    applyTogglePause(match, f, { type: 'togglePause', unitId: 'at_gun' });
    expect(f.why!.at_gun).toBeUndefined();
    applyTogglePause(match, f, { type: 'togglePause', unitId: 'at_gun' });
    expect(f.why!.at_gun).toBeDefined();
    expect([f.p, f.orders.length]).toEqual([p, n]);
  });
  it('each of his orders that waits is told why: locked, money, behind another, room, slot', () => {
    at(100);
    const why = (unitId: string) => f.manualQueue.find((q) => q.unitId === unitId)?.why;
    const order = (unitId: string) => applyQueueUnit(match, f, { type: 'queueUnit', unitId }, f.id);
    order('heavy_tank');
    expect(why('heavy_tank')).toEqual({ k: 'locked' });
    f.p = 5000; f.m = 0;
    order('mortar');
    expect(why('mortar')).toEqual({ k: 'noM' });
    f.m = data.units.get('mortar')!.costM - 1;
    f.p = data.units.get('mortar')!.costP + 1;
    order('infantry');
    expect(why('infantry')).toEqual({ k: 'savingFor', for: 'mortar' });
    f.p = f.m = 5000;
    field('infantry', Math.ceil(populationCap(world, f) / data.units.get('infantry')!.population));
    scheduleProduction(world, f);
    expect(why('mortar')).toEqual({ k: 'popFull' });
    for (const u of [...world.unitsOf(f.id)]) u.hp = 0;
    for (let i = 0; i < 80; i++) order('mortar');
    scheduleProduction(world, f);
    expect(why('mortar')).toEqual({ k: 'slot' });
  });
  it('in a pause no more of his orders "start next" than there are slots and money for', () => {
    at(100);
    f.p = f.m = 1e5;
    for (let i = 0; i < 60; i++) applyQueueUnit(match, f, { type: 'queueUnit', unitId: 'mg' }, f.id);
    const said = (k: string) => f.manualQueue.filter((q) => q.why?.k === k).length;
    const next = said('start');
    expect(next).toBeGreaterThan(0);
    expect(said('slot')).toBe(60 - next);
    f.p = data.units.get('mg')!.costP * 1.5;
    applyQueueUnit(match, f, { type: 'queueUnit', unitId: 'mg' }, f.id);
    expect([said('start'), said('noP')]).toEqual([1, 60]);
    f.p = 1e5;
    scheduleProduction(world, f);
    expect(f.orders.filter((o) => o.manual).length).toBe(next);
  });
  it('a side with few rifles does not fill its spare room with engineers alone', () => {
    at(100);
    const base = data.rules.proposed_defaults.production_unit_weights;
    f.weights = { ...base, infantry: base.infantry * 0.8, mg: base.mg * 0.9 };
    const army = targetArmy(world, f);
    const have = new Map([...army].map(([id, n]) => [id, Math.ceil(n)] as const));
    have.set('engineer', have.get('engineer')! + 2);
    expect(surplus(world, f, 'engineer', army, have)).toBe(false);
    expect(surplus(world, f, 'infantry', army, have)).toBe(true);
  });
  it('automatic engineering off: engineers are still asked for the lines he has drawn himself, and for nothing else', () => {
    at(100);
    (f as { isPlayer: boolean }).isPlayer = true;
    f.autoEngineering = false;
    planStructures(world, f);
    expect(f.engineersAsked).toBe(0);
    const p = world.places.find((x) => world.objectives[x.objIdx]?.owner === f.id && x.capitalOf < 0)!.pos;
    expect(applyDrawn(match, f, { type: 'drawDefenceLine', points: [{ x: p.x, z: p.z - 100 }, { x: p.x, z: p.z + 100 }], template: 'trench1' })).toEqual({ ok: true });
    planStructures(world, f);
    expect(f.engineersAsked).toBeGreaterThan(0);
  });
  it('the reset goes back to the mix he chose at the start', () => {
    f.startWeights = { ...f.weights, mg: 7 };
    applySetWeight(match, f, { type: 'setWeight', unitId: 'mg', weight: 1e308 });
    expect(f.weights.mg).toBeLessThan(1e5);
    applyResetProduction(match, f, { type: 'resetProduction', unitId: 'mg' });
    expect(f.weights.mg).toBe(7);
  });
  it('the scheduler tells why, one reason for each type that is not paused', () => {
    at(100);
    f.m = 0;
    scheduleProduction(world, f);
    const why = f.why!;
    expect(why.heavy_tank.k).toBe('locked');
    expect(Object.values(why).some((w) => w.k === 'saving')).toBe(true);
    for (const id of data.unitOrder) if (data.units.get(id)!.producible) expect(why[id]).toBeDefined();
  });
  it('a former partner on his way home under safe conduct is no threat to the town', () => {
    at(100);
    const town = world.places.find((p) => p.capitalOf < 0 && world.objectives[p.objIdx].owner === f.id)!;
    const guest = world.spawnUnit(0, 'infantry', { x: town.pos.x + 60, z: town.pos.z });
    world.knows = () => true;
    world.spatial.rebuild(world.aliveUnits);
    expect(isThreat(world, f.id, guest)).toBe(true);
    guest.passOf = f.id;
    expect(isThreat(world, f.id, guest)).toBe(false);
    expect(isArmedThreat(world, f.id, guest)).toBe(false);
  });
  it('builds nothing in a town the enemy stands close to, and all in the capital', () => {
    at(100);
    for (const p of world.places) if (Math.abs(p.pos.x) > 0) world.spawnUnit(0, 'infantry', { x: p.pos.x + 60, z: p.pos.z + 60 });
    world.knows = () => true;
    world.spatial.rebuild(world.aliveUnits);
    scheduleProduction(world, f);
    expect(f.orders.length).toBeGreaterThan(0);
    expect(f.orders.every((o) => o.placeId === `cap:${f.id}`)).toBe(true);
    // (its slots are full: what is left are the slots of the town)
    for (let i = 0; i < 12; i++) scheduleProduction(world, f);
    expect(Object.fromEntries(Object.entries(f.why!).map(([id, x]) => [id, x.k])), `${f.orders.length} ${f.p} ${f.m} ${populationCap(world, f)}`).toMatchObject({ infantry: 'threat' });
  });
  it('four configurations, four armies; each within the bounds that keep a group a group', () => {
    at(700);
    field('medium_tank', 24);
    const seen = [0, 1, 2, 3, 4].map((p) => {
      const rules = data.rules.templates;
      f.weights = templateWeights(world, { ...rules.base, ...rules.sets[p - 1] });
      expect(withinBounds(world, f.weights)).toEqual(f.weights);
      const a = targetArmy(world, f);
      return { p, inf: a.get('infantry')!, mg: a.get('mg')!, tanks: a.get('light_tank')! + a.get('medium_tank')! + a.get('heavy_tank')!, guns: a.get('howitzer')! + a.get('mortar')! };
    });
    const [plain, , armour, foot, fast] = seen;
    expect(armour.tanks).toBeGreaterThan(plain.tanks * 1.15);
    expect(foot.mg).toBeGreaterThan(plain.mg * 1.2);
    expect(foot.tanks).toBeLessThan(plain.tanks * 0.9);
    expect(foot.guns / foot.tanks).toBeGreaterThan((plain.guns / plain.tanks) * 1.1);
    expect(fast.tanks).toBeGreaterThan(plain.tanks * 1.1);
    expect(fast.guns).toBeLessThan(plain.guns);
  });
  it('an HQ that sees many tanks builds more AT guns', () => {
    at(100);
    thinkCity(world, f);
    const before = targetArmy(world, f).get('at_gun')!;
    for (let i = 0; i < 12; i++) world.spawnUnit(0, 'medium_tank', { x: 2050, z: 700 + i * 14 });
    world.knows = () => true;
    lookAround(world, f);
    thinkCity(world, f);
    expect(targetArmy(world, f).get('at_gun')!).toBeGreaterThan(before * 1.2);
  });
  it('the mix answers the enemy\'s: mortars against foot and guns, AT guns in proportion to his armour, within the bounds', () => {
    const plain = data.rules.proposed_defaults.production_unit_weights;
    const of = (armor: number, total: number): Record<string, number> => withinBounds(world, answerMix(plain, { armor, total }));
    const [foot, usual, tanks, all] = [of(10, 200), of(24, 200), of(40, 200), of(160, 200)];
    expect(foot.mortar).toBeGreaterThan(usual.mortar);
    expect(usual.mortar).toBeGreaterThan(tanks.mortar);
    expect(foot.at_gun).toBeLessThan(usual.at_gun);
    expect(usual.at_gun).toBeLessThan(tanks.at_gun);
    expect(all.at_gun).toBe(plain.at_gun * 2);
    expect(of(0, 0)).toEqual(usual); // (nothing known: an ordinary army)
    expect(of(1, 1).at_gun).toBeLessThan(usual.at_gun * 1.4); // (the first tank met turns nothing round)
    expect({ ...foot, mortar: 0, at_gun: 0 }).toEqual({ ...plain, mortar: 0, at_gun: 0 });
  });
});

describe('the gates of a capital on a generated map', () => {
  it('let out what the slots turn out', () => {
    const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 36 });
    const w = m.world;
    const f = w.factions[0];
    let turned = 0;
    let line = 0;
    let out = 0;
    const old = new Set(w.units.keys());
    for (let s = 0; s < 180; s++) {
      w.tick += Math.round(1 / w.dt);
      f.p = f.m = 1e5;
      scheduleProduction(w, f);
      if (s >= 60) { turned += f.orders.reduce((n, o) => n + 1 / o.total, 0); line += f.orders.filter((o) => o.remaining <= 0).length; }
      const was = f.producedUnits;
      advanceProduction(w, f, 1);
      if (s >= 60) out += f.producedUnits - was;
      // (they are gone at once: the room and the gate are free)
      for (const u of w.units.values()) if (u.owner === f.id && !old.has(u.id)) { u.hp = 0; u.pos = { x: 5, z: 5 }; }
      w.spatial.rebuild(w.aliveUnits);
    }
    expect(turned).toBeGreaterThan(60);
    expect(out).toBeGreaterThan(turned * 0.85);
    // Seconds a finished unit waits at the gates, per unit (6.0: was a line of 3 at the 102 units side 0 turned out on this map before the four ring roads, which is
    // 3.5 s each; it holds more workshops now and turns out 145: 2.6 s each before, 2.7 s now).
    expect(line / turned).toBeLessThan(3.5);
  });
});
