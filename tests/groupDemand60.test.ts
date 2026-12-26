import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { openDefenceLine } from '../src/sim/drawnLines';
import { DRAWN } from '../src/sim/drawnOrders';
import { isCommander } from '../src/sim/formulas';
import { accuracyMul, moraleLossMul } from '../src/sim/groups/groupCommanders';
import { setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { type Area, type UnitPurpose } from '../src/sim/groups/contracts';
import { liveAxes } from '../src/sim/groups/groupAxes';
import { COMMANDERS6, ledBy, thinkCommanders } from '../src/sim/groups/groupCommanders';
import { inArea } from '../src/sim/groups/groupExec';
import { dealEngineers, oursFor, mayBuildAt, spareFor, thinkGroupWorks, wanted } from '../src/sim/groups/groupWorks';
import { createMatch } from '../src/sim/sim';
import { assignJob, jobOf } from '../src/sim/structures';
import type { Faction, Fort, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { at, clear, openField, squad, type Field } from './fixtures/firefight';

/** 6.0 command structure: what is built and by whom (groups/groupWorks.ts), and the commanders (groups/groupCommanders.ts). */
const data = loadGameData();
const field: Field = openField(data);
const w = field.world;
const f0 = (): Faction => w.factions[0];
beforeEach(() => { clear(field); f0().groups = undefined; f0().drawn = undefined; f0().p = 1e5; f0().m = 1e5; });

let rev = 1;
const disc = (p: V2, r: number): Area => ({ a: { ...p }, b: { ...p }, depthM: r });
const give = (u: Unit, purpose: UnitPurpose, area: Area): void => { u.order6 = { groupId: 1, role: 'work', purpose, area, facing: 0, revision: rev++ }; };
const site = (kind: 'pillbox' | 'bunker', p: V2, progress = 0): Fort => {
  const d = data.rules.construction.defensive.structures.find((s) => s.id === kind)!;
  const fort = { id: w.newId(), owner: 0, kind, pos: { ...p }, facing: 0, hp: d.max_hp, maxHp: d.max_hp, progress, occupant: null, occupants: [], capacity: d.capacity } as Fort;
  w.forts.push(fort);
  return fort;
};
const buildings = (): Fort[] => w.forts.filter((x) => x.owner === 0 && (x.kind === 'pillbox' || x.kind === 'bunker'));

describe('what is built follows from the task and what stands opposite', () => {
  it('nothing without a known enemy or for a group that does not hold; more under threat; a gun position against armour', () => {
    const inf = { any: true, armour: false };
    expect(wanted({ kind: 'hold', level: 2 }, { any: false, armour: false })).toEqual({ pillbox: 0, bunker: 0, mines: false, atGun: false });
    for (const kind of ['attack', 'reserve', 'raid'] as const) expect(wanted({ kind, level: 2 }, inf).pillbox).toBe(0);
    const calm = wanted({ kind: 'hold', level: 1 }, inf);
    const hot = wanted({ kind: 'hold', level: 2 }, { any: true, armour: true });
    expect(calm).toEqual({ pillbox: 1, bunker: 0, mines: false, atGun: false });
    expect(hot.pillbox).toBeGreaterThan(calm.pillbox);
    expect([hot.bunker, hot.mines, hot.atGun]).toEqual([1, true, true]);
  });

  it('a pillbox is begun in the area of the group that holds, once; a lost one is wanted again', () => {
    for (let i = 0; i < 4; i++) squad(field, 0, 'infantry', at(field, -40, i * 15 - 20));
    const foe = squad(field, 1, 'infantry', at(field, 400));
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, f0());
    const g = f0().groups!.list.find((x) => x.kind === 'infantry')!;
    const area: Area = { a: at(field, -30, -50), b: at(field, -30, 50), depthM: 60 };
    setTask(w, g, { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    expect(w.knows(0, foe)).toBe(true);
    const look = (): void => { w.tick = (Math.floor(w.time / 10) + 1) * 10 * w.tickHz; thinkGroupWorks(w, f0()); };
    const mine = (): Fort[] => buildings().filter((x) => inArea(x.pos, area));
    for (let i = 0; i < 4; i++) look();
    expect(mine().length).toBe(1);
    mine()[0].progress = 1;
    for (let i = 0; i < 4; i++) look();
    expect(mine().length).toBe(1);
    w.forts.splice(w.forts.indexOf(mine()[0]), 1);
    for (let i = 0; i < 4; i++) look();
    expect(mine().length).toBe(1);
  });
});

describe('what a work may cost', () => {
  it('an attacked stretch starts a pillbox as soon as its own price is there; a quiet one waits for a full stock', () => {
    for (let i = 0; i < 4; i++) squad(field, 0, 'infantry', at(field, -40, i * 15 - 20));
    squad(field, 1, 'infantry', at(field, 400));
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, f0());
    const g = f0().groups!.list.find((x) => x.kind === 'infantry')!;
    const area: Area = { a: at(field, -30, -50), b: at(field, -30, 50), depthM: 60 };
    const d = data.rules.construction.defensive.structures.find((x) => x.id === 'pillbox')!;
    const look = (level: 1 | 2): number => {
      w.forts.length = 0;
      // (6.0: 1.7 prices, was 1.5: in the same look the capital's line opens a bay, and with 1.5 a bay 20 % longer left 5.9 P for a pillbox of 6)
      f0().p = d.cost_p * 1.7;
      f0().m = d.cost_m * 1.7;
      setTask(w, g, { kind: 'hold', area, facing: 0, level, byPlayer: false });
      for (let i = 0; i < 2; i++) { w.tick = (Math.floor(w.time / 10) + 1) * 10 * w.tickHz; thinkGroupWorks(w, f0()); }
      return buildings().filter((x) => inArea(x.pos, area)).length;
    };
    expect(look(1)).toBe(0);
    expect(look(2)).toBe(1);
  });

  it('a body on its way to a quiet stretch (a confirmed threat) lifts the reserve there and nowhere else', () => {
    const threats: { sectors: number[]; level: number }[] = [];
    const [s, other] = [{ id: 1, standMid: { x: 100, z: 100 } }, { id: 2, standMid: { x: 100, z: 900 } }];
    const f = { command: { defence: { threats }, sectors: { list: [s, other] } } } as unknown as Faction;
    const task = (p: V2) => ({ level: 1 as const, area: disc(p, 60) });
    expect([spareFor(f, task(s.standMid)), spareFor(f, task(other.standMid))]).toEqual([2, 2]);
    threats.push({ sectors: [s.id], level: 1 });
    expect([spareFor(f, task(s.standMid)), spareFor(f, task(other.standMid))]).toEqual([0, 2]);
  });
});

describe('one deal for all engineers', () => {
  it('two hands a site, those with the shortest way, also one whose own area has no work; an engineer keeps its site', () => {
    const near = squad(field, 0, 'engineer', at(field, -20));
    const far = squad(field, 0, 'engineer', at(field, -80));
    const third = squad(field, 0, 'engineer', at(field, -100));
    const bound = squad(field, 0, 'engineer', at(field, 2));
    for (const u of [near, far, third]) give(u, 'standBy', disc(u.pos, 40));
    give(bound, 'build', disc(at(field, 0, 50), 20));
    w.spatial.rebuild(w.aliveUnits);
    const s = site('pillbox', at(field, 0));
    expect(dealEngineers(w, f0())).toBe(2);
    expect([near, far, third, bound].map((u) => jobOf(u))).toEqual([s.id, null, null, s.id]);
    expect(dealEngineers(w, f0())).toBe(0);
  });

  it('each engineer goes to the site nearest to it, not to the oldest first', () => {
    const left = squad(field, 0, 'engineer', at(field, -60, -100));
    const right = squad(field, 0, 'engineer', at(field, -60, 100));
    for (const u of [left, right]) give(u, 'standBy', disc(u.pos, 40));
    w.spatial.rebuild(w.aliveUnits);
    const first = site('pillbox', at(field, -40, 100));
    const second = site('pillbox', at(field, -40, -100));
    dealEngineers(w, f0());
    expect([left, right].map((u) => jobOf(u))).toEqual([second.id, first.id]);
  });

  it('no work on ground the plan has given up (nobody holds it, the line lies behind it): none is given, a job there ends', () => {
    const u = squad(field, 0, 'engineer', at(field, -20));
    give(u, 'standBy', disc(u.pos, 40));
    w.spatial.rebuild(w.aliveUnits);
    const s = site('pillbox', at(field, 0));
    const c = f0().command as unknown as { sectors?: unknown };
    const was = c.sectors;
    try {
      c.sectors = { list: [{ id: 1, standMid: at(field, 0), facing: 0 }] };
      expect(oursFor(w, f0(), s.pos)).toBe(Infinity);
      dealEngineers(w, f0());
      expect(jobOf(u)).toBe(s.id);
      c.sectors = { list: [{ id: 1, standMid: at(field, -300), facing: 0 }] };
      expect(oursFor(w, f0(), s.pos)).toBe(0);
      dealEngineers(w, f0());
      expect(jobOf(u)).toBeNull();
    } finally { c.sectors = was; }
  });

  it('a site in nobody\'s area gets the engineers of quiet groups, not of one under threat', () => {
    for (let i = 0; i < 4; i++) squad(field, 0, 'infantry', at(field, -60, i * 15 - 20));
    const u = squad(field, 0, 'engineer', at(field, -60));
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, f0());
    const g = f0().groups!.list.find((x) => x.members.includes(u.id))!;
    const area = disc(at(field, -60), 40);
    give(u, 'build', area);
    const s = site('pillbox', at(field, 60));
    setTask(w, g, { kind: 'hold', area, facing: 0, level: 2, byPlayer: false });
    expect(dealEngineers(w, f0())).toBe(0);
    setTask(w, g, { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    expect(dealEngineers(w, f0())).toBe(1);
    expect(jobOf(u)).toBe(s.id);
  });

  it('the player\'s work goes first: it takes an engineer off the HQ\'s site, also one bound to an area; at level low it does not', () => {
    const u = squad(field, 0, 'engineer', at(field, -20));
    give(u, 'build', disc(at(field, -20), 30));
    w.spatial.rebuild(w.aliveUnits);
    const own = site('pillbox', at(field, -10));
    const asked = site('bunker', at(field, 60));
    const levels = (f0().command.levels ??= {}) as Record<string, 'low' | 'normal' | 'high'>;
    levels[`job:front:${asked.id}`] = 'low';
    dealEngineers(w, f0());
    expect(jobOf(u)).toBe(own.id);
    levels[`job:front:${asked.id}`] = 'normal';
    dealEngineers(w, f0());
    expect(jobOf(u)).toBe(asked.id);
    delete levels[`job:front:${asked.id}`];
  });

  it.each(['pin', 'take'] as const)('the engineers of a %s build where the group stands, never on the ground it goes for (a take: until the place is ours)', (kind) => {
    for (let i = 0; i < 4; i++) squad(field, 0, 'infantry', at(field, -40, i * 15 - 20));
    const e = squad(field, 0, 'engineer', at(field, -60));
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, f0());
    const g = f0().groups!.list.find((x) => x.members.includes(e.id))!;
    const enemys = disc(at(field, 40), 60);
    const behind = disc(at(field, -90), 60);
    setTask(w, g, { kind, area: enemys, facing: 0, level: 1, byPlayer: false });
    g.state = 'moving';
    const there = site('pillbox', at(field, 30));
    give(e, 'build', enemys);
    dealEngineers(w, f0());
    expect(jobOf(e)).not.toBe(there.id);
    const here = site('pillbox', at(field, -90));
    give(e, 'build', behind);
    dealEngineers(w, f0());
    expect(jobOf(e)).toBe(here.id);
    // (the place taken is the group's own ground; what a pin fires on never is)
    g.state = 'done';
    expect(mayBuildAt(g, there.pos)).toBe(kind === 'take');
  });

  it('an engineer in an assault gets no site', () => {
    const u = squad(field, 0, 'engineer', at(field, -20));
    give(u, 'take', disc(at(field, 0), 60));
    site('pillbox', at(field, 0));
    w.spatial.rebuild(w.aliveUnits);
    expect(dealEngineers(w, f0())).toBe(0);
    expect(jobOf(u)).toBeNull();
  });

  it('a drawn defence line is begun and gets the engineers before the HQ\'s site', () => {
    const u = squad(field, 0, 'engineer', at(field, -20));
    give(u, 'build', disc(at(field, -20), 30));
    w.spatial.rebuild(w.aliveUnits);
    const own = site('pillbox', at(field, -25));
    assignJob(u, own);
    const r = openDefenceLine(w, f0(), { points: [at(field, 40, -DRAWN.minLineM / 2 - 5), at(field, 40, DRAWN.minLineM / 2 + 5)], template: 'trench1', manual: true });
    expect(r.ok).toBe(true);
    for (let i = 0; i < 3; i++) { w.tick = (Math.floor(w.time / 10) + 1) * 10 * w.tickHz; thinkGroupWorks(w, f0()); }
    const job = jobOf(u);
    expect(job).not.toBeNull();
    expect(job).not.toBe(own.id);
    expect(w.fortById(job!)!.kind).toBe('trench');
  });

  it('the attack axes the engineers clear and bridge are those of the groups\' tasks', () => {
    for (let i = 0; i < 4; i++) squad(field, 0, 'infantry', at(field, -40, i * 15 - 20));
    thinkGroups(w, f0());
    const g = f0().groups!.list.find((x) => x.kind === 'infantry')!;
    const axis = [at(field, -40), at(field, 80)];
    setTask(w, g, { kind: 'attack', area: disc(at(field, 80), 60), axis, facing: 0, level: 2, byPlayer: false });
    expect(liveAxes(f0())).toEqual([{ id: g.task!.id, points: axis, force: g.members }]);
    setTask(w, g, { kind: 'hold', area: disc(at(field, 0), 60), facing: 0, level: 1, byPlayer: false });
    expect(liveAxes(f0())).toEqual([]);
  });
});

describe('commanders', () => {
  const make = (): World => {
    const x = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
    x.spatial.rebuild(x.aliveUnits);
    return x;
  };
  it('each leads one group, stands behind it and keeps his place; the fallen one is replaced after the time and for the price of the rules', () => {
    const x = make();
    const f = x.factions[0];
    const rules = data.rules.command;
    const men = (): Unit[] => [...x.unitsOf(0)].filter((u) => u.hp > 0 && isCommander(u.def));
    thinkGroups(x, f);
    thinkCommanders(x, f);
    expect(men().length).toBe(rules.fronts_initial);
    expect(new Set(men().map((u) => ledBy(x, u)?.id)).size).toBe(men().length);
    for (const u of men()) expect(dist(u.order6!.area.a, ledBy(x, u)!.centre)).toBeLessThan(700);
    const before = JSON.stringify(men().map((u) => u.order6));
    x.tick += x.tickHz;
    thinkCommanders(x, f);
    expect(JSON.stringify(men().map((u) => u.order6))).toBe(before);
    const dead = men()[0];
    const led = ledBy(x, dead)!;
    dead.hp = 0;
    x.removeDead();
    thinkGroups(x, f);
    f.p = 1e4;
    thinkCommanders(x, f);
    expect(led.commanderId).not.toBe(dead.id);
    expect(f.p).toBe(1e4);
    x.tick += Math.round((rules.commander_respawn_seconds - 2) * x.tickHz);
    thinkCommanders(x, f);
    expect(men().length).toBe(rules.fronts_initial - 1);
    x.tick += 3 * x.tickHz;
    thinkCommanders(x, f);
    expect(men().length).toBe(rules.fronts_initial);
    expect(1e4 - f.p).toBe(data.units.get(rules.commander_unit)!.costP);
    expect(structuredClone(f.groups)).toEqual(f.groups);
  });

  it('they go where it counts: the first echelon, then the stretch under attack; nobody leaves a group that counts, nobody moves for one that does not', () => {
    const x = make();
    const f = x.factions[0];
    for (let i = 0; i < 90; i++) x.spawnUnit(0, 'infantry', { ...x.hqPos(0) });
    x.spatial.rebuild(x.aliveUnits);
    thinkGroups(x, f);
    thinkCommanders(x, f);
    const foot = f.groups!.list.filter((g) => g.kind === 'infantry');
    const free = foot.filter((g) => g.commanderId === undefined);
    const n = data.rules.command.fronts_initial;
    expect(free.length).toBeGreaterThan(n);
    const area = disc(x.hqPos(0), 200);
    const led = (): number[] => f.groups!.list.filter((g) => g.commanderId !== undefined).map((g) => g.id).sort((a, b) => a - b);
    const quiet = led();
    for (const g of free) setTask(x, g, { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    thinkCommanders(x, f);
    expect(led()).toEqual(quiet);
    setTask(x, free[0], { kind: 'hold', area, facing: 0, level: 2, byPlayer: false });
    setTask(x, free[1], { kind: 'attack', area, axis: [x.hqPos(0), x.hqPos(1)], facing: 0, level: 2, echelon: 0, byPlayer: false });
    setTask(x, free[2], { kind: 'attack', area, axis: [x.hqPos(0), x.hqPos(1)], facing: 0, level: 1, echelon: 1, byPlayer: false });
    thinkCommanders(x, f);
    expect([free[0].commanderId, free[1].commanderId].every((c) => c !== undefined)).toBe(true);
    expect(free[2].commanderId).toBeUndefined();
    expect(led().length).toBe(n);
    for (const g of [free[0], free[1]]) expect(x.unitAlive(g.commanderId!)!.order6!.groupId).toBe(g.id);
    const now = led();
    setTask(x, free[0], { kind: 'hold', area, facing: 0, level: 1, byPlayer: false });
    thinkCommanders(x, f);
    expect(led()).toEqual(now);
  });

  /** The commanders stand at their places. */
  const settle = (x: World): void => { for (const u of x.unitsOf(0)) if (isCommander(u.def) && u.order6) { u.pos.x = u.order6.area.a.x; u.pos.z = u.order6.area.a.z; } };

  it('his men near him shoot straighter and lose less morale; he falls: it is gone; his successor there: it is back', () => {
    const x = make();
    const f = x.factions[0];
    thinkGroups(x, f);
    thinkCommanders(x, f);
    settle(x);
    const led = f.groups!.list.find((g) => g.commanderId !== undefined && g.kind === 'infantry')!;
    const chief = x.unitAlive(led.commanderId!)!;
    const u = x.unitAlive(led.members[0])!;
    u.order6 = { groupId: led.id, role: 'line', purpose: 'hold', area: { a: { ...u.pos }, b: { ...u.pos }, depthM: 50 }, facing: 0, revision: 1 };
    u.pos.x = chief.pos.x + COMMANDERS6.nearM - 1;
    u.pos.z = chief.pos.z;
    expect(accuracyMul(x, u)).toBeCloseTo(1 + COMMANDERS6.bonus);
    expect(moraleLossMul(x, u)).toBeCloseTo(1 - COMMANDERS6.bonus);
    u.pos.x += 2;
    expect(accuracyMul(x, u)).toBe(1);
    u.pos.x -= 2;
    chief.hp = 0;
    x.removeDead();
    thinkGroups(x, f);
    expect([accuracyMul(x, u), moraleLossMul(x, u)]).toEqual([1, 1]);
    f.p = 1e4;
    for (const g of f.groups!.list) if (g !== led && g.commanderId === undefined) g.task = null;
    thinkCommanders(x, f);
    x.tick += (data.rules.command.commander_respawn_seconds + 1) * x.tickHz;
    led.commanderId = undefined;
    led.strength = 1e9;
    thinkCommanders(x, f);
    settle(x);
    const next = x.unitAlive(led.commanderId!)!;
    expect(next.id).not.toBe(chief.id);
    u.pos.x = next.pos.x;
    u.pos.z = next.pos.z;
    expect(accuracyMul(x, u)).toBeCloseTo(1 + COMMANDERS6.bonus);
  });

});
