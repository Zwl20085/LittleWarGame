import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { groupById, groupOf } from '../src/sim/groups/battleGroups';
import type { BattleGroup } from '../src/sim/groups/contracts';
import { beachesOf, hasTroops, landingsOf } from '../src/sim/groups/landing';
import { launch, setTask } from '../src/sim/naval/navalExec';
import { SEA_LIFT } from '../src/sim/naval/seaLift';
import { seaWay } from '../src/sim/naval/seaNav';
import { portsOf } from '../src/sim/naval/seaSupply';
import { forbidden, harbourOf, navyOf } from '../src/sim/naval/ships';
import { placeOwner } from '../src/sim/settlements';
import { createMatch, step, type Match } from '../src/sim/sim';
import { applySnapshot, makeSnapshot, newCursor } from '../src/sim/snapshot';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

const data = loadGameData();
const match = (): Match => createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: false, armyScale: 1 } as Parameters<typeof createMatch>[1]);
const run = (m: Match, s: number, until?: () => boolean): void => {
  for (let i = 0; i < s * m.world.tickHz; i++) {
    step(m);
    m.world.fx.length = 0;
    if (until?.()) return;
  }
};
const order = (m: Match, cmd: Command): CommandOutcome => {
  let out: CommandOutcome = { ok: false, reason: 'BAD_VALUE' };
  const bus = new CommandBus();
  bus.onResult = (_e, o) => { out = o; };
  bus.issue(m, 0, cmd);
  bus.flush(m);
  step(m);
  return out;
};

/** A side with a troop ship, eight squads of one group on the quay, and the nearest beach by a town nobody holds. */
function scene(): { m: Match; ship: Unit; men: Unit[]; g: () => BattleGroup; beach: V2; off: V2 } {
  const m = match();
  const w = m.world;
  for (const f of w.factions) navyOf(f).auto = false;
  const port = portsOf(w, 0)[0];
  const h = harbourOf(w, port.id)!;
  const at = w.nav(true, 25).nearestPassable({ x: h.quay.x, z: h.quay.z }, 200)!;
  const men = Array.from({ length: 8 }, (_, k) => w.spawnUnit(0, 'infantry', { x: at.x + 7 * (k % 4), z: at.z + 7 * Math.floor(k / 4) }));
  const ship = launch(w, w.factions[0], 'troop_ship', port.id)!;
  run(m, 6, () => men.every((u) => groupOf(w, u) !== undefined));
  const never = forbidden(w, 0);
  const free = w.places.filter((p) => p.objIdx >= 0 && placeOwner(w, p) !== 0);
  const to = beachesOf(w)
    .filter((b) => dist(b.at, h.quay) > 500 && !never.some((q) => dist(q.pos, b.off) < q.r) && seaWay(w, h.berth, b.off, never))
    .map((b) => ({ b, d: dist(b.at, h.quay) + Math.min(...free.map((p) => dist(p.pos, b.at))) }))
    .sort((a, b) => a.d - b.d)[0].b;
  const id = groupOf(w, men[0])!.id;
  return { m, ship, men, g: () => groupById(w, id)!, beach: to.at, off: to.off };
}

describe('who waits at the quay', () => {
  it('waits while there is a landing it can win, and goes back to the army when there is none', () => {
    const { m, g } = scene();
    const w = m.world;
    const f = w.factions[0];
    navyOf(f).auto = true;
    f.autoCommand = true;
    const port = portsOf(w, 0)[0];
    const quay = { ...harbourOf(w, port.id)!.quay };
    const wait = (): void => { g().sea = { stage: 'port', since: w.time, ship: -1, from: port.id, quay, beach: quay, off: quay, port: false, goal: '', to: quay, held: false, byPlayer: false }; };
    wait();
    run(m, 6);
    expect(g().sea).toBeDefined();
    // (what stood at each place when a landing there failed: too much for them everywhere)
    for (const p of w.places) navyOf(f).missed[p.id] = 1e6;
    wait();
    run(m, 6);
    expect(g().sea).toBeUndefined();
  }, 60_000);
  it('a group is called to the ship of an army that can spare it only while there is something to land for', () => {
    const { m } = scene();
    const w = m.world;
    const f = w.factions[0];
    const hq = w.hqPos(0);
    for (let k = 0; k < 96; k++) w.spawnUnit(0, 'infantry', w.nav(true, 25).nearestPassable({ x: hq.x + 12 * (k % 12) - 60, z: hq.z + 12 * Math.floor(k / 12) - 48 }, 200)!);
    for (const p of w.places) navyOf(f).missed[p.id] = 1e6;
    navyOf(f).auto = true;
    f.autoCommand = true;
    run(m, 12);
    expect(hasTroops(w, 0)).toBe(true);
    expect(landingsOf(w, 0).length).toBe(0);
    navyOf(f).missed = {};
    run(m, 12, () => landingsOf(w, 0).length > 0);
    expect(landingsOf(w, 0).length).toBeGreaterThan(0);
  }, 60_000);
});

describe('a landing', () => {
  it('takes a group over the sea on the player\'s word: aboard, in landing craft, ashore, against the nearest place', () => {
    const { m, ship, men, g, beach } = scene();
    const w = m.world;
    expect(order(m, { type: 'landing', pos: beach, unitIds: [men[0].id] })).toEqual({ ok: true });
    expect(g().sea).toMatchObject({ stage: 'gather', ship: ship.id, byPlayer: true });
    run(m, 200, () => g().sea?.stage === 'sail');
    expect(g().sea!.stage).toBe('sail');
    const aboard = men.filter((u) => u.rail?.stage === 'aboard');
    expect(aboard.length).toBeGreaterThanOrEqual(5);
    expect(ship.ship!.aboard).toEqual(expect.arrayContaining(aboard.map((u) => u.id)));

    run(m, 400, () => men.some((u) => u.rail?.stage === 'craft'));
    expect(g().sea!.stage).toBe('assault');
    // The picture knows who sits in a craft; who does cannot be spared a hit.
    const there = match();
    applySnapshot(there, structuredClone(makeSnapshot(m, newCursor(), 0, true)), 0);
    const boat = men.find((u) => u.rail?.stage === 'craft')!;
    expect(there.world.units.get(boat.id)?.rail?.stage).toBe('craft');

    run(m, 60, () => g().sea?.stage !== 'assault');
    expect(g().sea!.stage).toBe('ashore');
    for (const u of aboard) {
      expect(u.rail).toBeNull();
      expect(w.terrain.isSea(u.pos.x, u.pos.z)).toBe(false);
      expect(dist(u.pos, beach)).toBeLessThan(220);
    }
    // They go for the place, nobody else is counted on for it, and they have stores of their own.
    run(m, 5);
    expect(g().task?.kind).toBe('attack');
    expect(ship.ship!.sp).toBe(0);
    run(m, 400, () => g().sea?.held !== false);
    expect(g().sea?.held ?? true).toBe(true);
  }, 120000);

  it('is the newest order of who was told to hold, and leaves behind who does not come', () => {
    const { m, men, g, beach } = scene();
    const w = m.world;
    for (const u of men) u.manual = { type: 'hold', pos: { ...u.pos } };
    expect(order(m, { type: 'landing', pos: beach, unitIds: [men[0].id] }).ok).toBe(true);
    expect(men.every((u) => u.manual === null)).toBe(true);
    men[7].manual = { type: 'hold', pos: { ...men[7].pos } };
    run(m, 250, () => g().sea?.stage === 'sail');
    expect(g().sea?.stage).toBe('sail');
    expect(g().members).not.toContain(men[7].id);
    expect(g().members.every((id) => w.unitAlive(id)?.rail?.stage === 'aboard')).toBe(true);
    run(m, 2);
    expect(groupOf(w, men[7])).toBeDefined();
  }, 90000);

  it('is over when a pact is made with whoever holds the place', () => {
    const { m, g, beach } = scene();
    const w = m.world;
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    const goal = w.places.find((p) => p.id === g().sea!.goal)!;
    w.objectives[goal.objIdx].owner = 1;
    w.isHostile = () => false;
    run(m, 2);
    expect(g().sea).toBeUndefined();
  }, 60000);

  it('takes them aboard also when the ship has to come in from the roads', () => {
    const { m, g, beach } = scene();
    run(m, 60);
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    run(m, 240, () => g().sea?.stage === 'sail');
    expect(g().sea?.stage).toBe('sail');
  }, 90000);

  it('lies off the beach until the fleet has opened fire on who stands there', () => {
    const { m, ship, g, beach, off } = scene();
    const w = m.world;
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    run(m, 250, () => g().sea?.stage === 'sail');
    const a = Math.atan2(beach.z - off.z, beach.x - off.x);
    for (let k = 0; k < 10; k++) { const e = w.spawnUnit(1, 'infantry', { x: beach.x + Math.cos(a) * 70 + 8 * (k % 5), z: beach.z + Math.sin(a) * 70 + 8 * Math.floor(k / 5) }); e.manual = { type: 'hold', pos: { ...e.pos } }; }
    const big = launch(w, w.factions[0], 'battleship', portsOf(w, 0)[0].id)!;
    Object.assign(big.pos, { x: off.x - Math.cos(a) * 60, z: off.z - Math.sin(a) * 60 });
    setTask(w, big, { kind: 'hold' }, true);
    // (her guns are not laid yet: the troop ship waits for them, for a while)
    big.cooldown1 = 1e6;
    run(m, 200, () => dist(ship.pos, g().sea!.off) < SEA_LIFT.lieM && ship.speedNow < 0.1);
    expect(g().sea?.stage).toBe('sail');
    run(m, 15);
    expect(ship.speedNow).toBeLessThan(0.1);
    big.cooldown1 = 0;
    const t0 = w.time;
    run(m, 12, () => ship.speedNow > 0.5);
    expect(big.lastFiredAt).toBeGreaterThanOrEqual(t0);
    expect(ship.speedNow).toBeGreaterThan(0.5);
    run(m, 120, () => g().sea?.stage === 'assault');
    expect(g().sea?.stage).toBe('assault');
  }, 90000);
  it('sails with destroyers while the battleships are left to their own work', () => {
    const { m, ship, g, beach } = scene();
    const w = m.world;
    const port = portsOf(w, 0)[0].id;
    const big = launch(w, w.factions[0], 'battleship', port)!;
    const small = Array.from({ length: 5 }, () => launch(w, w.factions[0], 'destroyer', port)!);
    navyOf(w.factions[0]).auto = true;
    run(m, 4);
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    run(m, 200, () => g().sea?.stage === 'sail');
    expect(g().sea?.stage).toBe('sail');
    const going = small.filter((u) => u.ship!.task.kind === 'escort' && u.ship!.task.ship === ship.id);
    expect(going).toHaveLength(3);
    expect(big.ship!.task.kind).not.toBe('escort');
    // (she turns out of the port, and they after her)
    run(m, 100);
    expect(Math.min(...going.map((u) => dist(u.pos, ship.pos)))).toBeLessThan(300);
    // (one that turns on an enemy is still hers)
    going[0].ship!.task = { kind: 'hold' };
    run(m, 3);
    expect(going.map((u) => u.ship!.ward)).toEqual([ship.id, ship.id, ship.id]);
    expect(going[0].ship!.task).toEqual({ kind: 'escort', ship: ship.id });
  }, 120000);

  it('goes down with its ship', () => {
    const { m, ship, men, g, beach } = scene();
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    run(m, 200, () => g().sea?.stage === 'sail');
    const aboard = men.filter((u) => u.rail?.stage === 'aboard');
    expect(aboard.length).toBeGreaterThan(0);
    ship.hp = 0;
    run(m, 3);
    expect(aboard.every((u) => u.hp <= 0)).toBe(true);
    expect(g()?.sea).toBeUndefined();
  }, 90000);

  it('called off at sea brings them back to port', () => {
    const { m, ship, men, g, beach } = scene();
    expect(order(m, { type: 'landing', pos: beach }).ok).toBe(true);
    run(m, 200, () => g().sea?.stage === 'sail');
    run(m, 20);
    const aboard = men.filter((u) => u.rail?.stage === 'aboard');
    expect(order(m, { type: 'callOffLanding', groupId: g().id }).ok).toBe(true);
    expect(g().sea).toBeUndefined();
    navyOf(m.world.factions[0]).auto = true;
    run(m, 200, () => ship.ship!.aboard.length === 0);
    expect(aboard.every((u) => u.rail === null && u.hp > 0 && !m.world.terrain.isSea(u.pos.x, u.pos.z))).toBe(true);
  }, 90000);
});
