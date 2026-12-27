import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { applyCancelQueued, applyQueueUnit, applySetCap } from '../src/sim/commands/production';
import { thinkInvestment } from '../src/sim/econai';
import { SUPPLY_ECON } from '../src/sim/supplyTable';
import { logisticsDemand } from '../src/sim/settlements';
import { stewardStep } from '../src/sim/economy';
import { planStructures } from '../src/sim/fortplans';
import { targetArmy } from '../src/sim/groups/groupProduction';
import { forecastNeeds, populationCap, populationOf, scheduleProduction, unitCount } from '../src/sim/production';
import { freeM, setAside } from '../src/sim/purse';
import type { Match } from '../src/sim/sim';
import type { Faction } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * 6.0 THE MONEY OF THE PRODUCTION (docs/BALANCE_SPEC.md 2.4): one account for what is furthest below its number, the
 * player's own orders before the automatic, the staff's engineers within it, and a steward that knows what can be built.
 */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 900, z: 800 }, kind: 'city', owner: 0 }, { id: 'east', pos: { x: 2100, z: 800 }, kind: 'city', owner: 1 }];
const map = labMap({ id: 'lab_prodmoney60', width: 3000, depth: 1600, capitals: [{ x: 60, z: 800 }, { x: 2940, z: 800 }], places, roads: [], rivers: [] });
let match: Match;
let w: World;
let f: Faction;
const def = (id: string) => data.units.get(id)!;
const fresh = (scale = 10): void => {
  match = emptyMatch(data, map, places, scale, 300, 1);
  w = match.world;
  w.tick = Math.round(610 * w.tickHz);
  f = w.factions[0];
  (f as { isPlayer: boolean }).isPlayer = true;
  f.autoEngineering = true;
  f.truckNeed = 0;
  f.p = 1000; f.m = 0; f.incomeP = 2100; f.incomeM = 0;
};
beforeEach(() => fresh());
let put = 0;
/** One second: income, the scheduler, the slots. */
const second = (mPerS: number): void => {
  w.tick += w.tickHz;
  f.incomeM = mPerS * 60;
  f.p += f.incomeP / 60;
  f.m += mPerS;
  scheduleProduction(w, f);
  for (const o of [...f.orders]) if (--o.remaining <= 0) { f.orders.splice(f.orders.indexOf(o), 1); w.spawnUnit(0, o.unitId, { x: 300 + (put % 40) * 8, z: 200 + (Math.floor(put++ / 40) % 100) * 8 }); }
};
const fill = (): void => { while (populationOf(w, f).present + 2 <= populationCap(w, f)) w.spawnUnit(0, 'infantry', { x: 400, z: 400 }); };

describe('the purse', () => {
  it('all that is set aside together is less than the income, and the unit goes before research and buildings', () => {
    f.incomeP = f.incomeM = 600;
    f.saving = { p: 0, m: 0, for: 'heavy_tank' };
    f.upgrades.want = 'gun_1';
    const [unit, research, building] = [setAside(w, f, 'unit'), setAside(w, f, 'research'), setAside(w, f, 'building', 0.3)];
    expect(unit.m).toBeCloseTo(10 * data.rules.economy.saving_income_share, 6);
    expect(unit.m).toBeGreaterThan(research.m);
    for (const k of ['p', 'm'] as const) expect(unit[k] + research[k] + building[k]).toBeLessThan(10 * 0.8);
    f.saving.for = null;
    expect(setAside(w, f, 'research').m).toBeGreaterThan(research.m);
  });
  it('buildings are not paid out of what is saved for a unit', () => {
    f.autoInvest = true;
    f.p = 3000; f.m = 360;
    f.saving = { p: 0, m: 350, for: 'heavy_tank' };
    thinkInvestment(w, f);
    expect(f.m).toBe(360);
    f.saving.m = 0; f.m = 3000;
    thinkInvestment(w, f);
    expect(f.m).toBeLessThan(3000);
  });
});

describe('an enemy near the capital', () => {
  it('does not stop its production: a squad in front of the exit is no siege', () => {
    f.m = 500;
    const exit = w.cityOf(0).exit;
    w.spawnUnit(1, 'infantry', { x: exit.x + 200, z: exit.z });
    (w as { knows: unknown }).knows = () => true;
    w.spatial.rebuild(w.aliveUnits);
    scheduleProduction(w, f);
    expect(f.orders.filter((o) => o.placeId === 'cap:0').length).toBeGreaterThan(0);
  });
});

describe('savings', () => {
  it('more munitions never make a smaller army, and the tanks come at every income', () => {
    const pop: number[] = [];
    for (const m of [5, 11, 14, 20]) {
      fresh(36);
      for (let i = 0; i < 400; i++) second(m);
      const p = populationOf(w, f);
      pop.push(p.present + p.reserved);
      expect(unitCount(w, f, 'medium_tank')).toBeGreaterThan(0);
    }
    for (let i = 1; i < pop.length; i++) expect(pop[i]).toBeGreaterThanOrEqual(pop[i - 1]);
  }, 120_000);
  it.each([[10, 5], [10, 8], [36, 5], [36, 8]])('a poor side (scale %i, %i M a second) builds something of every type, AT guns and tanks too', (scale, m) => {
    fresh(scale);
    for (let i = 0; i < 500; i++) second(m);
    const army = targetArmy(w, f);
    const rows = [...army].filter(([, n]) => n >= 1.5).map(([id, n]) => ({ id, n, fill: unitCount(w, f, id) / n }));
    expect(rows.map((r) => r.id)).toEqual(expect.arrayContaining(['infantry', 'at_gun', 'medium_tank', 'heavy_tank']));
    // (the savings bring the dear ones; cheap ones are not held back for them)
    for (const r of rows) expect(r.fill, r.id).toBeGreaterThan(0);
  }, 120_000);
  it('what is saved is a share of the income; the rest is there for supply, repair and works', () => {
    for (const id of ['infantry', 'mg', 'at_gun', 'engineer', 'mortar', 'light_tank', 'howitzer', 'medium_tank']) f.paused = { ...f.paused, [id]: true };
    for (let i = 0; i < 20; i++) second(5);
    expect(f.saving!.for).toBe('heavy_tank');
    expect(f.saving!.m).toBeCloseTo(19 * 5 * data.rules.economy.saving_income_share, 6);
    expect(freeM(f)).toBeCloseTo(100 - f.saving!.m, 6);
  });
  it('is not lost when another type falls behind, nor by waiting', () => {
    for (const id of ['infantry', 'mg', 'at_gun', 'engineer', 'mortar', 'light_tank', 'howitzer', 'medium_tank']) f.paused = { ...f.paused, [id]: true };
    for (let i = 0; i < 40; i++) second(4);
    const saved = f.saving!.m;
    expect(saved).toBeGreaterThan(50);
    f.paused = { ...f.paused, medium_tank: false, heavy_tank: true };
    second(4);
    expect(f.saving!.for).toBe('medium_tank');
    expect(f.saving!.m).toBeGreaterThanOrEqual(saved);
  });
});

describe('the player\'s own orders', () => {
  const ask = (unitId: string): void => { expect(applyQueueUnit(match, f, { type: 'queueUnit', unitId }, 0)).toEqual({ ok: true }); };
  const started = (id: string): boolean => f.orders.some((o) => o.unitId === id && o.manual);
  it('has first claim on the munitions: it starts as soon as the income can pay it', () => {
    ask('heavy_tank');
    const s = Math.ceil(def('heavy_tank').costM / 8);
    for (let i = 0; i <= s && !started('heavy_tank'); i++) second(8);
    expect(started('heavy_tank')).toBe(true);
  });
  it('has first claim on the room at the cap: losses are its, not the automatic\'s', () => {
    fill();
    f.p = f.m = 5000;
    ask('heavy_tank');
    let lost = 0;
    for (let i = 0; i < 20 && !started('heavy_tank'); i++) {
      const u = [...w.unitsOf(0)].find((x) => x.hp > 0 && x.def.id === 'infantry')!;
      u.hp = 0;
      lost += u.def.population;
      second(8);
    }
    expect(started('heavy_tank')).toBe(true);
    expect(lost).toBeLessThanOrEqual(def('heavy_tank').population + 2);
  });
  it('one that is locked claims nothing', () => {
    w.tick = Math.round(100 * w.tickHz);
    f.m = 100;
    ask('heavy_tank');
    second(1);
    expect(f.orders.length).toBeGreaterThan(0);
    expect(f.manualQueue.length).toBe(1);
  });
  it('a waiting one can be taken back, the others stay', () => {
    ask('heavy_tank');
    ask('medium_tank');
    const [a, b] = f.manualQueue;
    expect(applyCancelQueued(f, { type: 'cancelQueued', queueId: a.id })).toEqual({ ok: true });
    expect(f.manualQueue).toEqual([b]);
    expect(applyCancelQueued(f, { type: 'cancelQueued', queueId: a.id }).ok).toBe(false);
  });
});

describe('the staff\'s engineers are part of the automatic', () => {
  const others = (): void => { for (const id of data.unitOrder) if (id !== 'engineer') f.paused = { ...f.paused, [id]: true }; };
  beforeEach(() => { f.p = f.m = 1e5; f.engineersAsked = 12; });
  it('they are built beyond the number of the army', () => {
    expect(targetArmy(w, f).get('engineer')).toBe(12);
    f.engineersAsked = 0;
    expect(targetArmy(w, f).get('engineer')!).toBeLessThan(12);
  });
  it('his cap and his pause hold for them', () => {
    others();
    applySetCap(match, f, { type: 'setCap', unitId: 'engineer', cap: 2 });
    for (let i = 0; i < 90; i++) second(0);
    expect(unitCount(w, f, 'engineer')).toBe(2);
    fresh();
    others();
    f.p = f.m = 1e5; f.engineersAsked = 12;
    f.paused = { ...f.paused, engineer: true };
    for (let i = 0; i < 90; i++) second(0);
    expect(unitCount(w, f, 'engineer')).toBe(0);
  });
  it('none are asked for with automatic engineering off', () => {
    f.zones = [{ id: w.newId(), a: { x: 700, z: 700 }, b: { x: 700, z: 900 }, createdAt: w.time, cancelled: false }];
    planStructures(w, f);
    expect(f.engineersAsked).toBeGreaterThan(0);
    f.autoEngineering = false;
    planStructures(w, f);
    expect(f.engineersAsked).toBe(0);
  });
});

describe('the steward', () => {
  it.each([
    ['4 sides at 5:40', 9431, 1406, 2997, 698],
    ['1v1 at 6:00', 9152, 153, 2997, 698],
  ])('real states, %s: 70/15/15, manpower idle, munitions short, near the cap: it shifts to munitions', (_n, p, m, incP, incM) => {
    fresh(36);
    fill();
    for (const u of [...w.unitsOf(0)].slice(0, 26)) u.hp = 0;
    f.alloc = [0.7, 0.15, 0.15];
    f.p = p; f.m = m;
    f.losses = { pop: 0, seen: 0, perMin: 15 };
    const need = forecastNeeds(w, f, 180);
    for (let k = 0; k < 6; k++) stewardStep(f, { needP: need.p, needM: need.m, incomeP: incP * 3, incomeM: incM * 3, forecastDemand: 40, logistics: 40, now: k * 5 }, w.data.rules);
    expect(f.alloc[1]).toBeGreaterThan(0.35);
    expect(f.alloc[0]).toBeLessThan(0.5);
  });
  it('a type that has its number asks for nothing', () => {
    const need = forecastNeeds(w, f, 60);
    for (const [id, n] of targetArmy(w, f)) for (let i = 0; i < n + 1; i++) w.spawnUnit(0, id, { x: 400, z: 400 });
    const full = forecastNeeds(w, f, 60);
    expect(need.p).toBeGreaterThan(500);
    expect(full.p + full.m).toBeLessThan(need.p * 0.05);
  });
  it('what stands beyond its number asks for no manpower: its losses are covered already', () => {
    fresh(36);
    const n = Math.round(targetArmy(w, f).get('infantry')!);
    const more = (k: number): void => { for (let i = 0; i < k; i++) w.spawnUnit(0, 'infantry', { x: 400, z: 400 }); };
    more(n);
    f.losses = { pop: 0, seen: 0, perMin: 60 };
    const need = forecastNeeds(w, f, 180);
    more(Math.round(n * 0.4));
    const now = forecastNeeds(w, f, 180);
    // (they take room, so less is asked for of everything; but manpower falls far more than the munitions of what is missing)
    expect(now.m).toBeGreaterThan(need.m * 0.8);
    expect(now.p / need.p).toBeLessThan(now.m / need.m - 0.05);
  });
  it('counts his own orders that wait', () => {
    fill();
    const was = forecastNeeds(w, f, 180);
    f.manualQueue.push({ id: 1, unitId: 'heavy_tank' });
    const now = forecastNeeds(w, f, 180);
    expect(now.m - was.m).toBeGreaterThan(def('heavy_tank').costM * 0.9);
  });
  it('looks ahead: what unlocks within its time and what goes into works count, what comes later does not', () => {
    w.tick = 0;
    const heavy = def('heavy_tank').unlockSeconds;
    f.paused = Object.fromEntries([...data.units.keys()].filter((id) => id !== 'heavy_tank').map((id) => [id, true]));
    w.tick = Math.round((heavy - 100) * w.tickHz);
    expect(forecastNeeds(w, f, 60).m).toBe(0);
    expect(forecastNeeds(w, f, 180).m).toBeGreaterThan(def('heavy_tank').costM);
    const was = forecastNeeds(w, f, 180).p;
    scheduleProduction(w, f);
    f.spentTotalP += 300;
    scheduleProduction(w, f);
    expect(forecastNeeds(w, f, 180).p).toBeGreaterThan(was + 300);
  });
  it('asks for no more logistics than its munitions can pay for, whatever the stocks lack', () => {
    for (const p of w.places) p.stock = 0;
    f.incomeM = 100;
    const poor = logisticsDemand(w, f);
    f.incomeM = 600;
    const rich = logisticsDemand(w, f);
    expect(rich).toBeGreaterThan(poor);
    expect(poor).toBeCloseTo(w.data.rules.economy.logistics_base + (SUPPLY_ECON.paidShareOfIncome * 100) / SUPPLY_ECON.mPerSp, 6);
    for (const p of w.places) p.stock = 1e9;
    expect(logisticsDemand(w, f)).toBeLessThanOrEqual(w.data.rules.economy.logistics_base);
  });
  it('takes from the least needed share that has something to give', () => {
    f.alloc = [0.7, 0.15, 0.15];
    f.p = f.m = 0;
    const out = stewardStep(f, { needP: 5000, needM: 9000, incomeP: 3000, incomeM: 700, forecastDemand: 10, logistics: 40, now: 0 }, data.rules);
    expect([out.from, out.to]).toEqual([0, 1]);
  });
  it('asks for no more than the slots can build and the room can take', () => {
    fresh(36);
    const open = forecastNeeds(w, f, 60);
    fill();
    const full = forecastNeeds(w, f, 60);
    expect(full.p).toBeLessThan(open.p * 0.05);
    let most = 0;
    for (const [id] of targetArmy(w, f)) most = Math.max(most, def(id).costP / def(id).population);
    expect(open.p).toBeLessThanOrEqual(populationCap(w, f) * most);
  });
});
