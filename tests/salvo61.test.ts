import { beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { selectTarget, updateWeapons } from '../src/sim/combat';
import { CommandBus } from '../src/sim/commands';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { ARMS, clearFor, dangerM, orderSalvo, salvoAt, salvoForecast, salvosBuilt, salvosOf, seatOf, thinkSalvo } from '../src/sim/groups/salvoPlan';
import { HEAVY, heavyAt, heavySecond, takeHeavy } from '../src/sim/heavyAmmo';
import { isTube, sigmaAt } from '../src/sim/indirectTable';
import { dumpCap } from '../src/sim/convoy';
import { dumpAt, dumpsOf } from '../src/sim/supplyDumps';
import { drawsAmmo, stockSecond } from '../src/sim/settlements';
import { step, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import type { Faction, Place, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.1 rocket artillery (docs/SALVO_DESIGN.md): the rockets (heavyAmmo.ts), the launcher, and the battery's own plan (groups/salvoPlan.ts). */
const data = loadGameData();
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 1500 }, kind: 'city', owner: 0 }, { id: 'nw', pos: { x: 1500, z: 600 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 3600, z: 1500 }, kind: 'city', owner: 1 },
];
const map = labMap({ id: 'lab_salvo61', width: 4500, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 4440, z: 1500 }], places, roads: [[{ x: 60, z: 1500 }, { x: 4440, z: 1500 }]], rivers: [] });
let match: Match;
let world: World;
let me: Faction;
const put = (owner: number, id: string, x: number, z: number): Unit => world.spawnUnit(owner, id, { x, z });
const place = (id: string): Place => world.places.find((p) => p.id === id)!;
const settle = (): void => { world.spatial.rebuild(world.aliveUnits); thinkGroups(world, me); };
/** A battery ready to fire at (x, z), and a crowd `far` m east of it that somebody of ours sees. */
function battery(x = 1500, z = 1500): Unit[] {
  const us = [-30, 0, 30].map((d) => put(0, 'salvo_launcher', x, z + d));
  for (const u of us) { u.ammo = 1; u.setup = 'set'; }
  return us;
}
function crowd(x: number, z: number, n = 12, seen = true): Unit[] {
  return Array.from({ length: n }, (_, i) => { const u = put(1, 'infantry', x + (i % 4) * 12 - 18, z + Math.floor(i / 4) * 12 - 12); if (seen) world.visibleTo[0].add(u.id); return u; });
}
const tickGuns = (s: number): void => { for (let i = 0; i < s * world.tickHz; i++) { world.tick++; for (const u of world.aliveUnits) updateWeapons(world, u); } };
const orders = (us: readonly Unit[]): number => us.filter((u) => u.fireOrder).length;
const outNow = (us: readonly Unit[]): void => { settle(); thinkSalvo(world, me); expect(us.every((u) => u.ammo === 1)).toBe(true); };

beforeEach(() => {
  match = emptyMatch(data, map, places, 1, 900, 1);
  world = match.world;
  me = world.factions[0];
  me.p = me.m = 5000;
});

describe('the rockets', () => {
  const want = (n: number, at: Place | null) => (_w: World, f: Faction) => (at && f.id === 0 ? [{ kind: 'salvo' as const, at, n }] : []);
  it('are made one load at a time out of the stock of the place and the P of the side, up to what is wanted and what it holds', () => {
    const p = place('west');
    p.stock = 100;
    const p0 = me.p;
    heavySecond(world, want(2, p));
    expect([p.stock, p0 - me.p, me.heavyOrders!.length]).toEqual([100 - HEAVY.salvo.sp, 0, 1]);
    for (let s = 0; s < HEAVY.salvo.makeS * 3; s++) heavySecond(world, want(2, p));
    expect(heavyAt(p, 'salvo')).toBe(2);
    expect(p0 - me.p).toBeCloseTo(2 * HEAVY.salvo.p, 5); // (paid for as they are made)
    expect(me.heavyOrders).toEqual([]);
    for (let s = 0; s < HEAVY.salvo.makeS * 20; s++) { p.stock = 100; heavySecond(world, want(99, p)); }
    expect(heavyAt(p, 'salvo')).toBe(HEAVY.salvo.cap.city);
  });
  it('are neither made for nobody nor in a small town, and wait when the money is put aside', () => {
    heavySecond(world, want(0, place('west')));
    heavySecond(world, want(3, place('nw')));
    me.saving = { p: 5000, m: 5000, for: 'medium_tank' };
    place('west').stock = 100;
    heavySecond(world, want(3, place('west')));
    expect(me.heavyOrders ?? []).toEqual([]);
  });
  it('are lost with the city, those being made too', () => {
    const p = place('west');
    p.stock = 100;
    p.heavy = { salvo: 4 };
    stockSecond(world, () => true);
    heavySecond(world, want(9, p));
    expect(me.heavyOrders!.length).toBe(1);
    world.objectives[p.objIdx].owner = 1;
    stockSecond(world, () => true);
    heavySecond(world, want(0, null));
    expect([heavyAt(p, 'salvo'), me.heavyOrders!.length]).toEqual([0, 0]);
  });
  it('load a launcher that halts there, and nothing else fills it', () => {
    const p = place('west');
    p.heavy = { salvo: 1.5 };
    const near = put(0, 'salvo_launcher', p.pos.x + 20, p.pos.z);
    const town = put(0, 'salvo_launcher', 1500, 620);
    near.ammo = town.ammo = 0;
    place('nw').stock = 100;
    settle();
    for (let s = 0; s < 25; s++) heavySecond(world, want(0, null));
    expect(near.ammo).toBe(1);
    expect(heavyAt(p, 'salvo')).toBeCloseTo(0.5, 5);
    expect(town.ammo).toBe(0);
    expect(drawsAmmo(town)).toBe(false);
    expect(takeHeavy(p, 'salvo', 3)).toBeCloseTo(0.5, 5);
  });
  it('are shown to the player: the snapshot carries them', () => {
    place('west').heavy = { salvo: 3 };
    const mirror = emptyMatch(data, map, places, 1, 900, 1);
    applySnapshot(mirror, structuredClone(makeSnapshot(match, newCursor(), 0)), 0);
    expect(heavyAt(mirror.world.places.find((x) => x.id === 'west')!, 'salvo')).toBe(3);
  });
});

describe('the launcher', () => {
  it('fires all it has in one salvo, at its own pace whatever it suffers, and never picks a target', () => {
    const [u] = battery();
    crowd(2200, 1500);
    settle();
    selectTarget(world, u, null);
    expect(u.targetId).toBeNull();
    u.suppression = 90;
    expect(salvoAt(world, u, { x: 2200, z: 1500 })).toBeNull();
    tickGuns(1);
    expect(u.ammo).toBeLessThan(1);
    tickGuns(8);
    expect([u.ammo, u.fireOrder]).toEqual([0, undefined]);
    // (36 aboard; one that would burst on a fold of the ground before it is let go without being counted)
    const n = world.projectiles.filter((p) => p.weapon!.id === 'salvo_rocket').length;
    expect(n).toBeGreaterThan(30);
    expect(n).toBeLessThanOrEqual(36);
  });
  it('stops when it is driven off, and does not go on with it later', () => {
    const [u] = battery();
    settle();
    salvoAt(world, u, { x: 2200, z: 1500 });
    tickGuns(2);
    u.routing = true;
    tickGuns(1);
    u.routing = false;
    const left = u.ammo;
    tickGuns(5);
    expect(u.fireOrder).toBeUndefined();
    expect(u.ammo).toBe(left);
    expect(left).toBeGreaterThan(0);
  });
  it('keeps our own not much farther away at its full range than a squad sees', () => {
    const w = data.weapons.get('salvo_rocket')!;
    expect(dangerM(sigmaAt('salvo_rocket', w.range))).toBeLessThan(data.units.get('infantry')!.vision * 1.6);
    expect(isTube(data.units.get('salvo_launcher')!)).toBe(false);
  });
  it('is not fired where ours are, nor where they will be when the rockets fall', () => {
    const at: V2 = { x: 2200, z: 1500 };
    const a = put(0, 'infantry', 2000, 1500);
    settle();
    expect(clearFor(world, 0, at, 140)).toBe(true);
    a.moving = true; a.speedNow = 5; a.path = [{ x: 2300, z: 1500 }]; a.pathIdx = 0;
    expect(clearFor(world, 0, at, 140)).toBe(false);
    a.path = [{ x: 1500, z: 1500 }];
    expect(clearFor(world, 0, at, 140)).toBe(true);
  });
});

describe('the battery', () => {
  it('is a group of three of its own kind, in none of the counts of the army', () => {
    battery();
    settle();
    expect(groupsOf(world, 0).map((g) => [g.kind, g.members.length])).toEqual([['salvo', 3]]);
  });
  it('fires at a crowd that is seen, once, and goes back to be loaded', () => {
    const us = battery();
    crowd(2200, 1500);
    outNow(us);
    expect(orders(us)).toBe(3);
    expect(me.salvo!.fired.salvo).toBe(1);
    tickGuns(12);
    thinkSalvo(world, me);
    const b = Object.values(me.salvo!.by)[0];
    expect([b.out, b.depot]).toEqual([false, 'west']);
    expect(seatOf(world, us[0])!.x).toBeLessThan(1100);
  });
  it('does not at one nobody sees, at a lone squad, with the artillery not automatic, or at a side it spares', () => {
    const us = battery();
    const foes = crowd(2200, 1500, 12, false);
    outNow(us);
    expect(orders(us)).toBe(0);
    for (const e of foes.slice(1)) e.hp = 0;
    world.visibleTo[0].add(foes[0].id);
    outNow(us);
    expect(orders(us)).toBe(0);
    const more = crowd(2200, 1500);
    me.command.fire!.auto = false;
    outNow(us);
    expect(orders(us)).toBe(0);
    me.command.fire!.auto = true;
    outNow(us);
    expect(orders(us)).toBe(3);
    expect(more.length).toBe(12);
  });
  it('fires at a full forward dump of his that is seen, not at one nobody sees nor at an empty one', () => {
    const us = battery();
    const d = dumpAt(world, 1, 'lab', { x: 2200, z: 1500 }, 1);
    d.stock = dumpCap(world, 1);
    outNow(us);
    expect(orders(us)).toBe(0);
    put(0, 'infantry', 2107, 1500);
    d.stock = 0;
    outNow(us);
    expect(orders(us)).toBe(0);
    d.stock = dumpCap(world, 1);
    outNow(us);
    expect(orders(us)).toBe(3);
    tickGuns(1);
    for (let i = 0; i < 30 * world.tickHz && dumpsOf(world).length > 0; i++) step(match);
    expect(dumpsOf(world).length).toBe(0);
  });
  it('does not where our own stand beside it', () => {
    const us = battery();
    crowd(2200, 1500);
    for (const dz of [-90, 0, 90]) for (const x of [2130, 2260]) put(0, 'infantry', x, 1500 + dz);
    outNow(us);
    expect(orders(us)).toBe(0);
  });
  it('moves the aim away from ours who stand near, as long as it still pays', () => {
    const us = battery();
    crowd(2200, 1500);
    const own = put(0, 'infantry', 2120, 1500);
    outNow(us);
    expect(orders(us)).toBe(3);
    const at = us[0].fireOrder!.at;
    expect(at.x).toBeGreaterThan(2205);
    expect(Math.hypot(at.x - own.pos.x, at.z - own.pos.z)).toBeGreaterThan(dangerM(sigmaAt('salvo_rocket', 700)));
  });
  it('two of them do not fire at the same crowd at once', () => {
    battery(1500, 1400);
    battery(1500, 1600);
    crowd(2200, 1500);
    settle();
    expect(salvosOf(world, 0).length).toBe(2);
    thinkSalvo(world, me);
    expect(me.salvo!.fired.salvo).toBe(1);
  });
  it('goes forward to where a known crowd is in range, on ground of ours', () => {
    const us = battery(300, 1500);
    crowd(2600, 1500);
    outNow(us);
    const b = Object.values(me.salvo!.by)[0];
    expect(b.out).toBe(true);
    const d = Math.hypot(b.spot!.x - 2600, b.spot!.z - 1500);
    expect(d).toBeGreaterThan(350);
    expect(d).toBeLessThan(data.weapons.get('salvo_rocket')!.range);
  });
  it('keeps to the post it is on its way to while the crowd it goes for changes, and thinks again once it stands there ready', () => {
    const us = battery(900);
    const first = crowd(2900, 1500);
    outNow(us);
    const b = me.salvo!.by[salvosOf(world, 0)[0].id];
    const post = { ...b.spot! };
    for (const u of first) world.visibleTo[0].delete(u.id);
    for (const u of crowd(2600, 600)) world.visibleTo[0].add(u.id);
    for (const u of us) { u.pos = { x: 1200, z: u.pos.z }; u.setup = 'packed'; }
    settle();
    thinkSalvo(world, me);
    expect(b.spot).toEqual(post);
    // (there, and it finds nothing in reach)
    for (const [i, u] of us.entries()) { u.pos = { x: post.x, z: post.z + (i - 1) * 30 }; u.setup = 'set'; u.moving = false; }
    for (const u of world.aliveUnits) if (u.owner === 1) u.pos = { x: u.pos.x + 1200, z: u.pos.z };
    settle();
    thinkSalvo(world, me);
    expect(b.spot).not.toEqual(post);
  });
  it('goes back to be loaded when most of its launchers are empty: they came to it at the front', () => {
    const us = battery();
    crowd(2200, 1500);
    outNow(us);
    const b = me.salvo!.by[salvosOf(world, 0)[0].id];
    for (const u of us) u.fireOrder = undefined;
    b.out = true;
    us[1].ammo = us[2].ammo = 0;
    thinkSalvo(world, me);
    expect(b.out).toBe(false);
    expect(b.depot).toBe('west');
  });
  it('is not drawn forward by tanks that are known and out of sight', () => {
    const us = battery(900);
    const far = Array.from({ length: 6 }, (_, i) => put(1, 'heavy_tank', 2900 + i * 10, 1500));
    for (const u of far) world.visibleTo[0].add(u.id);
    settle();
    for (const u of far) world.visibleTo[0].delete(u.id);
    settle();
    thinkSalvo(world, me);
    thinkSalvo(world, me);
    expect(Math.abs((me.salvo!.by[salvosOf(world, 0)[0].id].spot ?? us[0].pos).x - 900)).toBeLessThan(150);
  });
  it('does not spend rockets on tanks alone', () => {
    const us = battery();
    outNow(us);
    for (let i = 0; i < 6; i++) world.visibleTo[0].add(put(1, 'heavy_tank', 2200 + i * 10, 1500).id);
    settle();
    thinkSalvo(world, me);
    expect(orders(us)).toBe(0);
  });
  it('waits in the city while nothing is known', () => {
    const us = battery(300, 1500);
    outNow(us);
    const s = Object.values(me.salvo!.by)[0].spot!;
    expect(Math.min(Math.hypot(s.x - 900, s.z - 1500), Math.hypot(s.x - 60, s.z - 1500))).toBeLessThan(200);
  });
  it('is built for a side that has its first line, one more only when those it has find work; the player sets the number', () => {
    expect(salvosBuilt(world, me)).toBe(0);
    for (let i = 0; i < 12; i++) for (let k = 0; k < 8; k++) put(0, 'infantry', 600 + k * 12, 200 + i * 210);
    settle();
    const row = ARMS.salvo;
    expect(salvosBuilt(world, me)).toBe(row.start);
    for (let i = 0; i < row.start; i++) battery(1500, 900 + i * 600);
    settle();
    expect(salvosOf(world, 0).length).toBe(row.start);
    expect(salvosBuilt(world, me)).toBe(row.start);
    me.salvo = { seq: 1, by: {}, asks: [], shots: [], fired: { salvo: row.moreFrom * row.start, tactical: 0, missile: 0 } };
    expect(salvosBuilt(world, me)).toBe(row.start + 1);
    me.groupsSaid = { salvo: 0 };
    expect(salvosBuilt(world, me)).toBe(0);
  });
});

describe('the player', () => {
  const at = { a: { x: 2200, z: 1500 }, b: { x: 2200, z: 1500 }, halfW: 40 };
  it('may order a salvo at a place nobody sees; it falls wider, and is shown so before', () => {
    const us = battery();
    settle();
    const f = salvoForecast(world, me, at);
    expect([f.refused, f.inRange, f.rounds, f.seen]).toEqual([null, 3, 108, false]);
    expect(f.sigma).toBeGreaterThan(sigmaAt('salvo_rocket', 700) * 2);
    expect(orderSalvo(world, me, at).ok).toBe(true);
    thinkSalvo(world, me);
    expect(orders(us)).toBe(3);
    expect(us[0].fireOrder!.sigma).toBeCloseTo(f.sigma, 0);
    expect(me.salvo!.asks).toEqual([]);
  });
  it('is refused where his own stand, and without launchers', () => {
    expect(orderSalvo(world, me, at)).toEqual({ ok: false, reason: 'NO_GUNS' });
    battery();
    put(0, 'infantry', 2150, 1500);
    settle();
    expect(orderSalvo(world, me, at)).toEqual({ ok: false, reason: 'TOO_CLOSE' });
  });
  it('out of range: a loaded battery goes where it can fire it, and no target of the HQ comes before', () => {
    const us = battery(300, 1500);
    crowd(1000, 1500);
    settle();
    thinkSalvo(world, me);
    for (const u of us) u.fireOrder = undefined;
    const b = Object.values(me.salvo!.by)[0];
    b.out = true;
    expect(orderSalvo(world, me, at).ok).toBe(true);
    thinkSalvo(world, me);
    expect(orders(us)).toBe(0);
    expect(Math.hypot(b.spot!.x - 2200, b.spot!.z - 1500)).toBeLessThan(data.weapons.get('salvo_rocket')!.range);
  });
  it('his commands: the salvo, calling it off, the number of batteries; bad values are refused', () => {
    battery(300, 1500);
    settle();
    const bus = new CommandBus();
    const out: boolean[] = [];
    bus.onResult = (_e, o) => out.push(o.ok);
    bus.issue(match, 0, { type: 'orderBarrage', ...at, arm: 'salvo' });
    bus.flush(match);
    const id = me.salvo!.asks[0].id;
    bus.issue(match, 0, { type: 'cancelBarrage', missionId: id, arm: 'salvo' });
    bus.issue(match, 0, { type: 'setGroupCount', kind: 'salvo', n: 2 });
    bus.issue(match, 0, { type: 'setGroupCount', kind: 'salvo', n: 99 });
    bus.issue(match, 0, { type: 'orderBarrage', a: { x: NaN, z: 0 }, b: at.b, halfW: 40, arm: 'salvo' });
    bus.flush(match);
    expect(out).toEqual([true, true, true, false, false]);
    expect([me.salvo!.asks.length, me.groupsSaid?.salvo]).toEqual([0, 2]);
  });
  it('an attack order to a launcher is one salvo at that place, and then it is free again', () => {
    const [u] = battery();
    const [foe] = crowd(2200, 1500, 4);
    settle();
    u.manual = { type: 'focus', targetId: foe.id, startedAt: world.time };
    for (let i = 0; i < 12 * world.tickHz; i++) step(match);
    expect(u.ammo).toBeLessThan(0.1);
    expect(u.manual).toBeNull();
  });
  it('an attack order at what nobody sees keeps the wider distance the wider scatter needs', () => {
    const [u] = battery();
    put(0, 'infantry', 2200, 1598);
    settle();
    expect(salvoAt(world, u, { x: 2200, z: 1500 })).toBe('TOO_CLOSE');
  });
  it('an attack order that can never be carried out from there is given up, not waited for', () => {
    const [u] = battery();
    const [foe] = crowd(1700, 1500, 1);
    settle();
    u.manual = { type: 'focus', targetId: foe.id, startedAt: world.time };
    for (let i = 0; i < 3 * world.tickHz; i++) step(match);
    expect([u.manual, u.fireOrder]).toEqual([null, undefined]);
  });
  it('launchers told to attack one by one are one salvo in the count that builds the next battery', () => {
    const us = battery();
    settle();
    thinkSalvo(world, me);
    for (const u of us) { expect(salvoAt(world, u, { x: 2200, z: 1500 })).toBeNull(); world.tick += 5; }
    expect(me.salvo!.fired.salvo).toBe(1);
  });
  it('what is left in a battery that is being loaded does not use up his salvo', () => {
    const us = battery();
    for (const u of us) u.ammo = 0.09;
    settle();
    expect(orderSalvo(world, me, at).ok).toBe(true);
    thinkSalvo(world, me);
    expect([orders(us), me.salvo!.asks.length]).toEqual([0, 1]);
  });
  it('a salvo of his that waits holds back only a battery that could fire it', () => {
    const us = battery();
    crowd(2200, 1500);
    settle();
    thinkSalvo(world, me); // (loaded: it goes out)
    for (const u of us) u.fireOrder = undefined;
    const b = Object.values(me.salvo!.by)[0];
    b.out = true;
    me.salvo!.shots = [];
    const ask = (x: number, z: number): void => { me.salvo!.asks = [{ id: 99, arm: 'salvo', at: { x, z }, spread: 40, until: 999, why: 'NO_AMMO' }]; };
    put(0, 'infantry', 2200, 1950);
    settle();
    ask(2200, 1900);
    thinkSalvo(world, me);
    expect(orders(us)).toBe(0); // (it could: it waits until ours are clear)
    expect(me.salvo!.asks[0].why).toBe('TOO_CLOSE');
    b.spot = null;
    ask(4400, 1500); // (out of its range, and it stays in the area he gave it)
    const g = salvosOf(world, 0)[0];
    g.task = { kind: 'reserve', byPlayer: true, area: { a: { x: 1500, z: 1500 }, b: { x: 1500, z: 1500 }, depthM: 60 } } as typeof g.task;
    thinkSalvo(world, me);
    expect(orders(us)).toBe(3);
  });
  it('a launcher he told to hold and to face somewhere fires a salvo to its end', () => {
    const us = battery();
    settle();
    for (const u of us) u.manual = { type: 'hold', pos: { ...u.pos }, facing: Math.PI };
    expect(orderSalvo(world, me, at).ok).toBe(true);
    thinkSalvo(world, me);
    expect(orders(us)).toBe(3);
    for (let i = 0; i < 15 * world.tickHz; i++) step(match);
    expect(Math.max(...us.map((u) => u.ammo))).toBeLessThan(0.1);
  });
  it('a battery he put in reserve goes to be loaded when it is empty, and comes back', () => {
    const us = battery(1500, 1500);
    for (const u of us) u.ammo = 0;
    settle();
    place('west').heavy = { salvo: 6 };
    const bus = new CommandBus();
    bus.issue(match, 0, { type: 'groupTask', groupId: salvosOf(world, 0)[0].id, task: 'reserve', pos: { x: 1500, z: 1500 } });
    bus.flush(match);
    for (let i = 0; i < 1100 * world.tickHz && us.reduce((n, u) => n + u.ammo, 0) < 2; i++) step(match);
    expect(us.reduce((n, u) => n + u.ammo, 0)).toBeGreaterThanOrEqual(2);
    for (let i = 0; i < 400 * world.tickHz && us.some((u) => Math.abs(u.pos.x - 1500) > 80); i++) step(match);
    expect(us.every((u) => Math.abs(u.pos.x - 1500) <= 80)).toBe(true);
  }, 60_000);
  it('the number he sets counts again after he struck launchers off the list', () => {
    me.declined = { salvo_launcher: 3 };
    const bus = new CommandBus();
    bus.issue(match, 0, { type: 'setGroupCount', kind: 'salvo', n: 1 });
    bus.flush(match);
    expect(me.declined?.salvo_launcher).toBeUndefined();
  });
});

describe('loading', () => {
  it('a battery gets its rockets at the city it stands in, though enough of them lie elsewhere', () => {
    const us = battery(900, 1500);
    for (const u of us) u.ammo = 0;
    world.places.find((p) => p.capitalOf === 0)!.heavy = { salvo: 3 };
    place('west').stock = 100;
    settle();
    for (let i = 0; i < 240 * world.tickHz && us.some((u) => u.ammo < 1); i++) { place('west').stock = 100; me.m = 5000; step(match); }
    expect(us.map((u) => u.ammo)).toEqual([1, 1, 1]);
  });
  it('goes where rockets lie when its own city can have none', () => {
    const us = battery(900, 1500);
    for (const u of us) u.ammo = 0;
    const home = world.places.find((p) => p.capitalOf === 0)!;
    home.heavy = { salvo: 3 };
    place('west').stock = 0;
    settle();
    thinkSalvo(world, me);
    expect(Object.values(me.salvo!.by)[0].depot).toBe(home.id);
  });
  it('two of three loaded are enough, and one the player leads is not waited for', () => {
    const us = battery();
    us[2].ammo = 0;
    settle();
    thinkSalvo(world, me);
    expect(Object.values(me.salvo!.by)[0].out).toBe(true);
    us[1].ammo = 0;
    for (const u of us.slice(1)) u.manual = { type: 'hold', pos: { ...u.pos } };
    Object.values(me.salvo!.by)[0].out = false;
    thinkSalvo(world, me);
    expect(Object.values(me.salvo!.by)[0].out).toBe(true);
  });
  it('the rockets of the other side are not told to the player', () => {
    place('east').heavy = { salvo: 4 };
    (world.config as { spectate?: boolean }).spectate = false;
    expect([...makeSnapshot(match, newCursor(), 0).placeHeavy.salvo].every((n) => n === 0)).toBe(true);
  });
});
