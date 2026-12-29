import { beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { isCommander } from '../src/sim/formulas';
import { accuracyMul, moraleLossMul } from '../src/sim/groups/groupCommanders';
import { setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { type Area } from '../src/sim/groups/contracts';
import { liveAxes } from '../src/sim/groups/groupAxes';
import { COMMANDERS6, ledBy, thinkCommanders } from '../src/sim/groups/groupCommanders';
import { createMatch } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { at, clear, openField, squad, type Field } from './fixtures/firefight';

/** 6.0 command structure: the axes the engineers bridge (groups/groupAxes.ts), and the commanders (groups/groupCommanders.ts). */
const data = loadGameData();
const field: Field = openField(data);
const w = field.world;
const f0 = (): Faction => w.factions[0];
beforeEach(() => { clear(field); f0().groups = undefined; f0().drawn = undefined; f0().p = 1e5; f0().m = 1e5; });

const disc = (p: V2, r: number): Area => ({ a: { ...p }, b: { ...p }, depthM: r });

describe('the axes of the engineers', () => {
  it('the attack axes the engineers bridge are those of the groups\' tasks', () => {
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
