import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { raiseWing, planesOf, sendPlane } from '../src/sim/air';
import { strikeTarget } from '../src/sim/airPlan';
import { AIR } from '../src/sim/airTable';
import { CommandBus, type Command, type CommandOutcome } from '../src/sim/commands';
import { launch, placeOf, setTask } from '../src/sim/naval/navalExec';
import { approach, seaLink } from '../src/sim/naval/seaLink';
import { board, byLand, portsOf } from '../src/sim/naval/seaSupply';
import { nearestWater } from '../src/sim/naval/seaNav';
import { blastAtSea, isTorpedo } from '../src/sim/naval/navalFire';
import { equip } from '../src/sim/naval/shipAir';
import { bestStation, landMarks, seaHeld, shelled } from '../src/sim/naval/squads';
import { SHORE, nearHq, shoreMarks } from '../src/sim/naval/shore';
import { SEA_TRADE, cargoWorth, tradeIncome } from '../src/sim/naval/seaTrade';
import { hullGap, BATTERY, dived, gunReach, harbourOf, isMerchant, navyOf, type ShipType } from '../src/sim/naval/ships';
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
const portOf = (m: Match, f: number): string => portsOf(m.world, f)[0].id;
/** Open sea off the port of side 0, `out` metres from its mouth. */
const off = (m: Match, out: number, side = 0): V2 => {
  const h = harbourOf(m.world, portOf(m, 0))!;
  const a = Math.atan2(h.exit.z - h.quay.z, h.exit.x - h.quay.x);
  return nearestWater(m.world, { x: h.exit.x + Math.cos(a) * out - Math.sin(a) * side, z: h.exit.z + Math.sin(a) * out + Math.cos(a) * side }, 500, 24)!;
};
const put = (m: Match, f: number, type: ShipType, at: V2): Unit => {
  const u = launch(m.world, m.world.factions[f], type, portOf(m, f))!;
  u.pos.x = u.prev.x = at.x;
  u.pos.z = u.prev.z = at.z;
  return u;
};
/** Every port has the ordinary battery only, the home ports too. */
const plain = (m: Match): void => { for (const p of m.world.places) if (p.battery) p.battery = { ...p.battery, home: -1 }; };
/** The ships of the sides without the merchant ships, which come by themselves. */
const fleet = (m: Match): Unit[] => m.world.ships.filter((u) => !isMerchant(u));
const alone = (m: Match): void => { for (const f of m.world.factions) navyOf(f).auto = false; };

describe('ships', () => {
  it('stand in their own roster: whoever reads the land does not see them', () => {
    const m = match();
    const u = put(m, 0, 'destroyer', off(m, 100));
    expect(m.world.ships).toContain(u);
    expect(m.world.units.get(u.id)).toBe(u);
    expect(m.world.aliveUnits).not.toContain(u);
    expect(m.world.unitsOf(0)).not.toContain(u);
  });

  it('are built in a port on the player\'s word, sail where he says, and are handed back', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const port = portOf(m, 0);
    expect(order(m, { type: 'buildShip', unitId: 'destroyer', placeId: port })).toEqual({ ok: false, reason: 'LOCKED' });
    w.tick = data.units.get('destroyer')!.unlockSeconds * w.tickHz;
    w.factions[0].p = w.factions[0].m = 5000;
    expect(order(m, { type: 'buildShip', unitId: 'destroyer', placeId: portOf(m, 1) })).toEqual({ ok: false, reason: 'NOT_OWNER' });
    expect(order(m, { type: 'buildShip', unitId: 'destroyer', placeId: port }).ok).toBe(true);
    expect(order(m, { type: 'buildShip', unitId: 'supply_ship', placeId: port })).toEqual({ ok: false, reason: 'BUSY' });
    run(m, data.units.get('destroyer')!.buildSeconds + 3, () => fleet(m).length > 0);
    const u = fleet(m)[0];
    expect(u.def.id).toBe('destroyer');
    const to = off(m, 420, 200);
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: to }).ok).toBe(true);
    expect(u.ship!.player).toBe(true);
    run(m, 90, () => dist(u.pos, to) < 60 && u.ship!.task.kind === 'hold');
    expect(dist(u.pos, to)).toBeLessThan(60);
    expect(u.ship!.player).toBe(true);
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'resume' }).ok).toBe(true);
    expect(u.ship!.player).toBe(false);
  }, 60000);

  it('wait on the slip for their money when the player orders one he cannot pay yet', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const f = w.factions[0];
    const n = navyOf(f);
    w.tick = data.units.get('supply_ship')!.unlockSeconds * w.tickHz;
    run(m, 2);
    f.p = f.m = 50;
    expect(order(m, { type: 'buildShip', unitId: 'supply_ship', placeId: portOf(m, 0) }).ok).toBe(true);
    expect(n.orders[0]).toMatchObject({ paid: false, done: 0 });
    expect(n.fund.p + n.fund.m).toBeGreaterThan(0);
    const kept = n.fund.m;
    run(m, 5);
    expect(n.fund.m).toBeGreaterThan(kept);
    // Called off: what was set aside goes back.
    const spent = f.spentTotalM;
    expect(order(m, { type: 'cancelShip', orderId: n.orders[0].id }).ok).toBe(true);
    expect(f.spentTotalM).toBe(spent);
    run(m, 2);
    expect(n.fund.m).toBe(0);
    expect(order(m, { type: 'buildShip', unitId: 'supply_ship', placeId: portOf(m, 0) }).ok).toBe(true);
    n.fund = { p: 195, m: 310 }; // (what a few minutes bring)
    run(m, 90, () => n.orders[0]?.paid === true);
    expect(n.orders[0].paid).toBe(true);
    run(m, data.units.get('supply_ship')!.buildSeconds + 3, () => fleet(m).length > 0);
    expect(fleet(m).length).toBe(1);
  }, 60000);

  it('sink each other; the trucks aboard go down with a supply ship', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const prey = put(m, 1, 'supply_ship', off(m, 500));
    const truck = w.aliveUnits.find((u) => u.owner === 1 && u.def.id === 'supply_truck') ?? w.spawnUnit(1, 'supply_truck', w.hqPos(1));
    board(w, prey, truck);
    prey.ship!.sp = 9;
    setTask(w, prey, { kind: 'hold' }, true);
    const hunter = put(m, 0, 'destroyer', off(m, 250));
    expect(order(m, { type: 'focus', unitIds: [hunter.id], targetId: prey.id }).ok).toBe(true);
    run(m, 240, () => w.unitAlive(prey.id) === undefined || w.unitAlive(prey.id) === null);
    expect(fleet(m)).toEqual([hunter]);
    expect(w.unitAlive(truck.id)).toBeFalsy();
    expect(navyOf(w.factions[0]).tally.sunk).toBe(1);
    expect(navyOf(w.factions[1]).tally).toMatchObject({ lost: 1 });
    run(m, 2);
    expect(hunter.ship!.player).toBe(false); // (the order is done: the fleet has it back)
  }, 60000);

  it('shell what stands near the shore, and nothing beyond their reach', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const h = harbourOf(w, portOf(m, 0))!;
    const at = w.nav(true, 25).nearestPassable({ x: h.quay.x + 60, z: h.quay.z + 120 }, 200)!;
    const u = put(m, 0, 'battleship', off(m, 200));
    const foe = Array.from({ length: 4 }, (_, k) => w.spawnUnit(1, 'infantry', { x: at.x + 8 * k, z: at.z }));
    for (const e of foe) e.manual = { type: 'hold', pos: { ...e.pos } };
    const hp = foe.reduce((a, e) => a + e.hp, 0);
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'attackMove', pos: at }).ok).toBe(true);
    expect(u.ship!.task.kind).toBe('bombard');
    run(m, 60, () => foe.reduce((a, e) => a + Math.max(0, e.hp), 0) < hp * 0.7);
    expect(foe.reduce((a, e) => a + Math.max(0, e.hp), 0)).toBeLessThan(hp * 0.7);
    expect(u.lastFiredAt).toBeGreaterThan(0);
    const deep = { x: w.terrain.width / 2, z: w.terrain.depth / 2 };
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: deep })).toEqual({ ok: false, reason: 'UNREACHABLE' });
  }, 60000);

  it('take the player\'s orders one after the other when he says so (Shift)', () => {
    const m = match();
    alone(m);
    const u = put(m, 0, 'destroyer', off(m, 200));
    const [a, b] = [off(m, 320), off(m, 420, 120)];
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: a }).ok).toBe(true);
    expect(order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: b, queue: true }).ok).toBe(true);
    expect(u.ship!.task).toMatchObject({ kind: 'move' });
    expect(u.ship!.queue.length).toBe(1);
    run(m, 90, () => u.ship!.queue.length === 0);
    expect(dist(u.pos, a)).toBeLessThan(80);
    run(m, 90, () => u.ship!.task.kind === 'hold');
    expect(dist(u.pos, b)).toBeLessThan(80);
    expect(u.ship!.player).toBe(true);
    // A plain order drops what was still to come.
    order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: a });
    order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: b, queue: true });
    order(m, { type: 'unitOrder', unitIds: [u.id], order: 'move', pos: a });
    expect(u.ship!.queue).toEqual([]);
  }, 60000);

  it('leave off when the enemy is one no more, and when their own men stand where they shell', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const prey = put(m, 1, 'supply_ship', off(m, 500));
    const u = put(m, 0, 'destroyer', off(m, 200));
    setTask(w, u, { kind: 'attack', target: prey.id });
    w.hostile[0][1] = w.hostile[1][0] = false;
    run(m, 2);
    expect(u.ship!.task).not.toMatchObject({ kind: 'attack' });
    w.hostile[0][1] = w.hostile[1][0] = true;
    const h = harbourOf(w, portOf(m, 0))!;
    const at = w.nav(true, 25).nearestPassable({ x: h.quay.x + 60, z: h.quay.z + 60 }, 200)!;
    const own = w.spawnUnit(0, 'infantry', at);
    own.manual = { type: 'hold', pos: { ...own.pos } };
    const foe = w.spawnUnit(1, 'infantry', { x: at.x + 20, z: at.z });
    foe.manual = { type: 'hold', pos: { ...foe.pos } };
    const b = put(m, 0, 'battleship', off(m, 200));
    setTask(w, b, { kind: 'bombard', at: { ...at }, from: { ...b.pos }, shots: 0 }, true);
    run(m, 3);
    // (his order stands, her guns are silent until his troops are clear)
    expect(b.ship!.task).toMatchObject({ kind: 'bombard', at, shots: 0 });
    own.pos = { ...m.world.hqPos(0) };
    run(m, 40);
    expect((b.ship!.task as { shots: number }).shots).toBeGreaterThan(0);
  }, 60000);

  it('do not hold the quay of a port that has nothing to give', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const id = portOf(m, 0);
    placeOf(w, id)!.stock = 0;
    for (const t of w.aliveUnits) if (t.owner === 0 && t.def.id === 'supply_truck') t.hp = 0;
    const s = launch(w, w.factions[0], 'supply_ship', id)!;
    const place = w.map.sea!.harbours.find((q) => q.place !== id && q.place !== portOf(m, 1))!.place;
    w.objectives[placeOf(w, place)!.objIdx].owner = 0;
    setTask(w, s, { kind: 'load', place: id, dest: place });
    run(m, 60, () => s.ship!.task.kind !== 'load');
    expect(s.ship!.task.kind).not.toBe('load');
  }, 60000);

  it('fire at what of the enemy comes in reach on the shore whatever they are doing, and at the battery first', () => {
    const m = match();
    const w = m.world;
    alone(m);
    plain(m);
    const h = harbourOf(w, portOf(m, 0))!;
    const town = placeOf(w, h.place)!;
    const u = put(m, 1, 'battleship', off(m, 250));
    setTask(w, u, { kind: 'hold' }, true);
    const at = w.nav(true, 25).nearestPassable({ x: h.quay.x + 60, z: h.quay.z + 120 }, 200)!;
    const men = Array.from({ length: 6 }, (_, k) => w.spawnUnit(0, 'infantry', { x: at.x + 9 * (k % 3), z: at.z + 9 * Math.floor(k / 3) }));
    for (const e of men) e.manual = { type: 'hold', pos: { ...e.pos } };
    const strength = (): number => men.reduce((a, e) => a + Math.max(0, e.hp), 0);
    const had = strength();
    run(m, 90, () => town.battery!.hp <= 0);
    expect(town.battery!.hp).toBeLessThanOrEqual(0);
    run(m, 90, () => strength() < had * 0.5);
    expect(strength()).toBeLessThan(had * 0.5);
  }, 90000);

  it('of a battleship at troops ashore come slower than at a ship, and a ship that comes up does not wait for them', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const h = harbourOf(w, portOf(m, 0))!;
    const at = w.nav(true, 25).nearestPassable({ x: h.quay.x + 60, z: h.quay.z + 60 }, 200)!;
    const b = put(m, 0, 'battleship', off(m, 200));
    setTask(w, b, { kind: 'bombard', at: { ...at }, from: { ...b.pos }, shots: 0 }, true);
    const shots: number[] = [];
    run(m, 100, () => { if (b.lastFiredAt > (shots[shots.length - 1] ?? 0)) shots.push(b.lastFiredAt); return shots.length === 3; });
    expect(shots[2] - shots[1]).toBeCloseTo(b.primary!.interval * 1.5, 0);
    // (the battery of a port, which the player has named: at the plain interval)
    plain(m);
    w.objectives[placeOf(w, h.place)!.objIdx].owner = 1;
    for (const t of w.aliveUnits) if (dist(t.pos, h.quay) < 200) t.hp = 0;
    b.hp = 1e9;
    setTask(w, b, { kind: 'bombard', at: { ...h.quay }, from: { ...b.pos }, shots: 0 }, true);
    shots.length = 0;
    const from = w.time + 25;
    run(m, 120, () => { placeOf(w, h.place)!.battery!.hp = 1e9; if (b.lastFiredAt > (shots[shots.length - 1] ?? from)) shots.push(b.lastFiredAt); return shots.length === 3; });
    expect(shots[2] - shots[1]).toBeCloseTo(b.primary!.interval, 0);
    const t0 = w.time;
    const foe = put(m, 1, 'battleship', nearestWater(w, b.pos, 700, 24, (q) => dist(q, b.pos) > 300)!);
    setTask(w, foe, { kind: 'hold' }, true);
    foe.ammo = 0;
    setTask(w, b, { kind: 'attack', target: foe.id }, true);
    run(m, 60, () => b.lastFiredAt > t0 && b.targetId === foe.id);
    expect(b.lastFiredAt - t0).toBeLessThan(b.primary!.interval + 8);
  }, 60000);

  it('fire at a missile truck in sight before the battery of the port', () => {
    const m = match();
    const w = m.world;
    alone(m);
    plain(m);
    const h = harbourOf(w, portOf(m, 0))!;
    const u = put(m, 1, 'battleship', off(m, 250));
    setTask(w, u, { kind: 'hold' }, true);
    const at = w.nav(true, 25).nearestPassable({ x: h.quay.x + 60, z: h.quay.z + 120 }, 200)!;
    const truck = w.spawnUnit(0, 'tactical_launcher', at);
    truck.manual = { type: 'hold', pos: { ...at } };
    const laid = (p: { x: number; z: number }): boolean => dist(u.ship!.laid, p) < 5;
    run(m, 30, () => laid(truck.pos) || truck.hp <= 0);
    expect(laid(truck.pos)).toBe(true);
    run(m, 90, () => truck.hp <= 0);
    expect(truck.hp).toBeLessThanOrEqual(0);
    run(m, 20, () => laid(h.quay));
    expect(laid(h.quay)).toBe(true);
  }, 90000);

  it('silence a battery for minutes, not for a moment', () => {
    const m = match();
    const w = m.world;
    alone(m);
    plain(m);
    run(m, 1);
    const p = placeOf(w, portOf(m, 0))!;
    const h = harbourOf(w, p.id)!;
    p.battery!.hp = 10;
    blastAtSea(w, { x: h.quay.x, y: 2, z: h.quay.z }, 20, 260, 90, 1, 'battleship_gun', 'battleship', null);
    expect(p.battery!.hp).toBeLessThan(0);
    run(m, BATTERY.repairAfterS + 30);
    expect(p.battery!.hp).toBeLessThan(0);
    run(m, (BATTERY.hp * BATTERY.backAt) / BATTERY.repairPerS);
    expect(p.battery!.hp).toBeGreaterThanOrEqual(BATTERY.hp * BATTERY.backAt);
  }, 60000);

  // (who gives way and when each looks ahead hangs on the ids: more than one set of them)
  it.each([0, 2, 5])('pass one another without their hulls going through each other, and all arrive (ids from +%i)', (first) => {
    const m = match();
    const w = m.world;
    alone(m);
    for (let k = 0; k < first; k++) w.newId();
    const types = ['battleship', 'destroyer', 'carrier', 'battleship', 'destroyer'] as const;
    const c = nearestWater(w, off(m, 600), 5000, 300)!;
    const at = (x: number, z: number): V2 => ({ x: c.x + x, z: c.z + z });
    // Two lines abreast that change places, and a ship across them all.
    const all = [-1, 1].flatMap((way) => types.map((type, k) => {
      const u = put(m, 0, type, at(-way * 230, (k - 2) * 120));
      return { u, to: at(way * 230, (k - 2) * 120 + 20) };
    }));
    all.push({ u: put(m, 0, 'destroyer', at(0, -290)), to: at(0, 290) });
    for (const { u, to } of all) { u.heading = Math.atan2(to.z - u.pos.z, to.x - u.pos.x); setTask(w, u, { kind: 'move', at: to }, true); }
    let worst = Infinity;
    run(m, 240, () => {
      for (const { u } of all) for (const { u: o } of all) if (o.id > u.id) worst = Math.min(worst, hullGap(u, u.pos, u.heading, o, o.pos, 5)?.m ?? Infinity);
      return all.every(({ u }) => u.ship!.task.kind === 'hold');
    });
    expect(all.filter(({ u }) => u.ship!.task.kind !== 'hold').length).toBe(0);
    expect(worst).toBeGreaterThan(-2);
  }, 60000);

  it('travel in the snapshot with their record', () => {
    const m = match();
    const u = put(m, 0, 'supply_ship', off(m, 100));
    u.ship!.sp = 7;
    const v = match();
    applySnapshot(v, structuredClone(makeSnapshot(m, newCursor(), 0, true)), 0);
    const c = v.world.ships.find((s) => s.id === u.id)!;
    expect(c.ship!.sp).toBe(7);
    expect(c.ship!.task).toEqual(u.ship!.task);
    expect(v.world.aliveUnits.some((s) => s.id === u.id)).toBe(false);
  });
});

describe('the home port', () => {
  it('has heavy guns that beat ships off and cannot be destroyed, for its own side only', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const p = placeOf(w, portOf(m, 0))!;
    const h = harbourOf(w, p.id)!;
    expect(p.battery!.home).toBe(0);
    expect(p.battery!.guns.length).toBeGreaterThanOrEqual(6);
    for (const g of p.battery!.guns) expect(w.terrain.shoreM(g.x, g.z)).toBeGreaterThan(5);
    expect(gunReach(w, p, 0)).toBeGreaterThan(w.data.weapons.get(BATTERY.weapon)!.range);
    const u = put(m, 1, 'destroyer', off(m, 450));
    setTask(w, u, { kind: 'hold' }, true);
    blastAtSea(w, { x: h.quay.x, y: 2, z: h.quay.z }, 40, 9000, 300, 1, 'battleship_gun', 'battleship', null);
    run(m, 90, () => u.hp <= 0);
    expect(u.hp).toBeLessThanOrEqual(0);
    expect(p.battery!.hp).toBe(BATTERY.hp);
    // The town falls: the new owner has the ordinary battery, and nothing more.
    w.objectives[p.objIdx].owner = 1;
    expect(gunReach(w, p, 1)).toBe(w.data.weapons.get(BATTERY.weapon)!.range);
  }, 90000);

  it('has no dead ground: a ship in the very mouth of the port is beaten off too', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const u = put(m, 1, 'destroyer', { ...harbourOf(w, portOf(m, 0))!.exit });
    setTask(w, u, { kind: 'hold' }, true);
    run(m, 60, () => u.hp <= 0);
    expect(u.hp).toBeLessThanOrEqual(0);
  }, 60000);

  it('is not shut by ships that lie under its guns', () => {
    const m = match();
    const w = m.world;
    alone(m);
    for (const k of [-60, 0, 60]) setTask(w, put(m, 1, 'battleship', off(m, 300, k)), { kind: 'hold' }, true);
    run(m, 1);
    expect(approach(w, 0, 0, portOf(m, 0))).toBe(1);
  }, 60000);

  it('hears a submarine in the waters under its guns and sinks her; torpedoes spare a ship that lies in it', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const h = harbourOf(w, portOf(m, 0))!;
    const lies = put(m, 0, 'destroyer', nearestWater(w, h.exit, 300, 24)!);
    setTask(w, lies, { kind: 'hold' }, true);
    lies.ammo = 0;
    lies.ship!.fish = 0;
    const far = nearestWater(w, h.exit, 1500, 24, (q) => dist(q, lies.pos) > 300 && dist(q, lies.pos) < 420)!;
    const s = put(m, 1, 'submarine', far);
    setTask(w, s, { kind: 'hold' });
    const fish = s.ship!.fish;
    run(m, 3);
    expect(dist(s.pos, h.quay)).toBeLessThan(gunReach(w, placeOf(w, h.place)!, 0));
    expect(w.visibleTo[0].has(s.id)).toBe(true);
    run(m, 120, () => s.hp <= 0);
    expect(s.hp).toBeLessThanOrEqual(0);
    expect(s.ship!.fish).toBe(fish);
    expect(lies.hp).toBe(lies.def.maxHp);
  }, 60000);

  it('keeps the fleet of the weaker side, and the stronger one stays out of its guns', () => {
    const m = match();
    const w = m.world;
    const h = harbourOf(w, portOf(m, 0))!;
    const last = put(m, 0, 'destroyer', { ...h.exit });
    const foes = [0, 1, 2, 3].map((k) => put(m, 1, k < 2 ? 'battleship' : 'destroyer', nearestWater(w, { x: h.exit.x, z: h.exit.z }, 1900, 32, (q) => dist(q, h.quay) > 1150 + 60 * k)!));
    let nearest = Infinity;
    run(m, 200, () => { nearest = Math.min(nearest, ...foes.map((u) => dist(u.pos, h.quay))); return false; });
    expect(navyOf(w.factions[0]).shelter).toBe(true);
    expect(last.hp).toBeGreaterThan(0);
    expect(dist(last.pos, h.quay)).toBeLessThan(400);
    // (what is out of sight is not forgotten)
    for (const u of foes) { w.visibleTo[0].delete(u.id); u.pos.x = u.prev.x = 40; u.pos.z = u.prev.z = 40; w.lastSeen[0]?.delete(u.id); }
    expect(nearest).toBeGreaterThan(gunReach(w, placeOf(w, h.place)!, 0));
    navyOf(w.factions[1]).auto = false;
    run(m, 30);
    expect(navyOf(w.factions[0]).shelter).toBe(true);
  }, 120000);
});

describe('squadrons', () => {
  it('sail as one: the battleships in line, destroyers round them; one the player orders about leaves it', () => {
    const m = match();
    const w = m.world;
    navyOf(w.factions[1]).auto = false;
    const all = [...['battleship', 'battleship'] as const, ...Array.from({ length: 6 }, () => 'destroyer' as const)].map((t, k) => put(m, 0, t, off(m, 150 + 90 * (k % 3), 120 * Math.floor(k / 3))));
    run(m, 4);
    const q = navyOf(w.factions[0]).squads;
    expect(q.length).toBe(1);
    expect(q[0].ships.slice(0, 2)).toEqual([all[0].id, all[1].id]);
    expect(q[0].ships.length).toBeGreaterThanOrEqual(5);
    expect(all[1].ship!.task).toMatchObject({ kind: 'form', after: all[0].id, screen: -1 });
    run(m, 180);
    expect(dist(all[1].pos, all[0].pos)).toBeLessThan(520);
    order(m, { type: 'unitOrder', unitIds: [all[1].id], order: 'hold' });
    run(m, 4);
    expect(q.length ? navyOf(w.factions[0]).squads[0].ships : []).not.toContain(all[1].id);
    expect(all[1].ship!.task.kind).toBe('hold');
  }, 60000);

  it('fire at a lone missile truck in sight before a crowd of infantry, and not at one nobody sees', () => {
    const m = match();
    const w = m.world;
    const c = nearestWater(w, off(m, 200), 5000, 60, (q) => dist(q, off(m, 200)) > 900 && [0, 1].every((f) => dist(w.hqPos(f), q) > 1500))!;
    const nav = w.nav(true, 25);
    const side = Math.sign(w.terrain.width / 2 - c.x);
    const at = nav.nearestPassable({ x: c.x + side * 420, z: c.z }, 500)!;
    for (let k = 0; k < 20; k++) w.spawnUnit(1, 'infantry', nav.nearestPassable({ x: at.x + 18 * (k % 5), z: at.z + 18 * Math.floor(k / 5) }, 100)!);
    const truck = w.spawnUnit(1, 'tactical_launcher', nav.nearestPassable({ x: at.x + side * 60, z: at.z + 260 }, 200)!);
    const on = (k: { at: { x: number; z: number } }): boolean => dist(k.at, truck.pos) < 1;
    // (known to be there, but only what is seen is fired at)
    expect(shoreMarks(w, 0).some((k) => on(k) && (k.seen || k.truck))).toBe(false);
    run(m, SHORE.lookS);
    for (const u of w.aliveUnits) if (u.owner === 1) w.visibleTo[0].add(u.id);
    const marks = shoreMarks(w, 0);
    expect(on(marks[0])).toBe(true);
    expect(marks.length).toBeGreaterThan(1);
  });

  it('go where the enemy stands thick by the coast, their spotter over him, and shell him; never a headquarters', () => {
    const m = match();
    const w = m.world;
    const c = nearestWater(w, off(m, 200), 5000, 60, (q) => dist(q, off(m, 200)) > 900 && [0, 1].every((f) => dist(w.hqPos(f), q) > 1500))!;
    const nav = w.nav(true, 25);
    const at = nav.nearestPassable({ x: c.x + Math.sign(w.terrain.width / 2 - c.x) * 420, z: c.z }, 500)!;
    const foe = Array.from({ length: 20 }, (_, k) => w.spawnUnit(1, 'infantry', nav.nearestPassable({ x: at.x + 18 * (k % 5), z: at.z + 18 * Math.floor(k / 5) }, 100)!));
    for (const e of foe) e.manual = { type: 'hold', pos: { ...e.pos } };
    const b = put(m, 0, 'battleship', c);
    for (const f of w.factions) navyOf(f).auto = false;
    const st = bestStation(w, b, landMarks(w, 0, 0), [], { least: 280, beaches: [], frontMul: 1, frontM: 300, far: 4000, barred: () => false, taken: [] })!;
    expect(st).not.toBeNull();
    expect(dist(st.from, st.at)).toBeLessThan(b.primary!.range);
    setTask(w, b, { kind: 'support', at: st.at, from: st.from, shots: 0 });
    let over = false;
    run(m, 150, () => { over ||= w.planes.some((p) => p.ship === b.id && p.state === 'over'); return over && (b.ship!.task as { shots?: number }).shots! > 0; });
    expect(over).toBe(true);
    expect((b.ship!.task as { shots?: number }).shots).toBeGreaterThan(0);
    expect(shelled(w, 0, st.at)).toBe(true);
    expect(nearHq(w, 0, w.hqPos(1))).toBe(true);
    expect(shoreMarks(w, 0).every((k) => dist(k.at, w.hqPos(1)) > 200)).toBe(true);
    // (the aircraft goes down with the ship)
    b.hp = 0;
    run(m, 2);
    expect(w.planes.some((p) => p.ship === b.id)).toBe(false);
  }, 60000);

  it('torpedoes strike hulls, are used up, and are taken on again in port', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const u = put(m, 0, 'destroyer', off(m, 250));
    const e = put(m, 1, 'battleship', off(m, 550));
    setTask(w, e, { kind: 'hold' });
    setTask(w, u, { kind: 'attack', target: e.id });
    let ran = 0;
    run(m, 60, () => { ran += w.projectiles.filter(isTorpedo).length; return u.ship!.fish < 2 && ran > 0 && !w.projectiles.some(isTorpedo); });
    expect(ran).toBeGreaterThan(0);
    expect(u.ship!.fish).toBeLessThan(2);
    expect(e.hp).toBeLessThan(e.def.maxHp * 0.93);
    expect(seaHeld(w, 1, [e.pos])).toBe(true);
    expect(seaHeld(w, 0, [e.pos])).toBe(false);
  }, 60000);

  it('a submarine at sea is not seen from afar nor harmed by shells; a destroyer over her drops depth charges', () => {
    const m = match();
    const w = m.world;
    plain(m);
    alone(m);
    const s = put(m, 1, 'submarine', off(m, 600));
    setTask(w, s, { kind: 'hold' });
    run(m, 12);
    expect(dived(w, s)).toBe(true);
    const d = put(m, 0, 'destroyer', nearestWater(w, s.pos, 3000, 40, (q) => dist(q, s.pos) > 700)!);
    run(m, 2);
    expect(w.visibleTo[0].has(s.id)).toBe(false);
    blastAtSea(w, { x: s.pos.x, y: 0, z: s.pos.z }, 30, 1e5, 300, 0, 'battleship_gun', 'battleship', null);
    expect(s.hp).toBe(s.def.maxHp);
    d.pos.x = d.prev.x = s.pos.x + 60; d.pos.z = d.prev.z = s.pos.z;
    setTask(w, d, { kind: 'attack', target: s.id });
    run(m, 60, () => s.hp < s.def.maxHp * 0.5);
    expect(s.hp).toBeLessThan(s.def.maxHp * 0.5);
  }, 60000);

  it('a carrier sends her aircraft at a ship and takes them back aboard', () => {
    const m = match();
    const w = m.world;
    const c = put(m, 0, 'carrier', off(m, 200));
    const e = put(m, 1, 'battleship', off(m, 900));
    for (const f of w.factions) navyOf(f).auto = false;
    for (const u of [c, e]) setTask(w, u, { kind: 'hold' });
    expect(equip(w, c)).toBe(false); // (she was launched with them)
    const hers = (): typeof w.planes => w.planes.filter((p) => p.ship === c.id);
    expect(hers().length).toBe(5);
    for (const p of hers()) p.left = 1;
    e.hp = e.def.maxHp * 0.6;
    const hp = e.hp;
    run(m, 90, () => e.hp < hp * 0.95);
    expect(e.hp).toBeLessThan(hp * 0.95);
    run(m, 90, () => hers().every((p) => p.state === 'refit' || p.state === 'ready' || p.kind === 'recon'));
    for (const p of hers()) if (p.state === 'refit') expect(dist(p, c.pos)).toBeLessThan(80);
  }, 60000);
});

describe('trade by sea', () => {
  const merchants = (m: Match, f: number): Unit[] => m.world.ships.filter((u) => u.owner === f && isMerchant(u));

  it('brings goods to a port, which are sold as income, and comes again', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const n = navyOf(w.factions[0]);
    run(m, 60, () => merchants(m, 0).length > 0);
    const first = merchants(m, 0)[0];
    const place = (first.ship!.task as { place: string }).place;
    expect(portsOf(w, 0).map((p) => p.id)).toContain(place);
    expect(order(m, { type: 'unitOrder', unitIds: [first.id], order: 'hold' }).ok).toBe(false); // (nobody commands her)
    run(m, 400, () => first.ship!.task.kind === 'leave');
    expect(first.ship!.task.kind).toBe('leave');
    const c = cargoWorth(w);
    expect(n.tally.trade).toBeGreaterThanOrEqual(0.99 * (c.p + c.m));
    expect(tradeIncome(w.factions[0]).m).toBeGreaterThan(0);
    run(m, 200, () => w.unitAlive(first.id) === undefined || w.unitAlive(first.id) === null);
    expect(w.unitAlive(first.id)).toBeFalsy();
    expect(n.tally.tradeLost).toBe(0); // (sailed off, not sunk)
    expect(merchants(m, 0).some((u) => u.ship!.task.kind === 'trade')).toBe(true);
  }, 90000);

  it('stops when the port is shut from the sea, and is the new owner\'s when the town is taken', () => {
    const m = match();
    const w = m.world;
    alone(m);
    plain(m);
    run(m, 60, () => merchants(m, 0).length > 0);
    const place = (merchants(m, 0)[0].ship!.task as { place: string }).place;
    const h = harbourOf(w, place)!;
    for (const k of [-1, 1]) setTask(w, put(m, 1, 'battleship', nearestWater(w, { x: h.exit.x + 60 * k, z: h.exit.z + 60 * k }, 400, 24)!), { kind: 'hold' }, true);
    run(m, 6);
    expect(approach(w, 0, 0, place)).toBe(2);
    expect(merchants(m, 0).some((u) => u.ship!.task.kind === 'trade' && u.ship!.task.place === place)).toBe(false);
    const o = w.objectives[placeOf(w, place)!.objIdx];
    o.owner = 1;
    run(m, SEA_TRADE.lossS + 30, () => merchants(m, 1).some((u) => u.ship!.task.kind === 'trade' && u.ship!.task.place === place));
    expect(merchants(m, 1).some((u) => u.ship!.task.kind === 'trade' && u.ship!.task.place === place)).toBe(true);
  }, 90000);

  it('is a prize for whoever sinks a laden ship', () => {
    const m = match();
    const w = m.world;
    alone(m);
    run(m, 60, () => merchants(m, 0).length > 0);
    const u = merchants(m, 0)[0];
    const had = navyOf(w.factions[1]).goods.p;
    blastAtSea(w, { x: u.pos.x, y: 0, z: u.pos.z }, 10, 1e6, 300, 1, 'destroyer_gun', 'destroyer', null);
    expect(navyOf(w.factions[1]).goods.p - had).toBeCloseTo(cargoWorth(w).p * SEA_TRADE.prize, 3);
    run(m, 1);
    expect(navyOf(w.factions[0]).tally.tradeLost).toBe(1);
    expect(navyOf(w.factions[0]).tally.lost).toBe(0);
  }, 90000);
});

describe('supply by sea', () => {
  /** A port of the enemy's coast in the hands of side 0, with eight tired squads in it: no way there by land. */
  function pocket(m: Match): { place: string; men: Unit[] } {
    const w = m.world;
    run(m, 2);
    const mine = portOf(m, 0);
    const his = portOf(m, 1);
    const hq = w.hqPos(1);
    const h = w.map.sea!.harbours.filter((q) => q.place !== mine && q.place !== his).sort((a, b) => dist(a.quay, hq) - dist(b.quay, hq))[0];
    const p = placeOf(w, h.place)!;
    w.objectives[p.objIdx].owner = 0;
    p.stock = 0;
    const men = Array.from({ length: 8 }, (_, k) => w.spawnUnit(0, 'infantry', { x: p.pos.x + (k % 4) * 12 - 18, z: p.pos.z + Math.floor(k / 4) * 12 }));
    for (const u of men) { u.ammo = 0.3; u.manual = { type: 'hold', pos: { ...u.pos } }; }
    for (let k = 0; k < 30; k++) {
      const e = w.spawnUnit(1, 'infantry', { x: p.pos.x + Math.cos(k / 4.8) * 330, z: p.pos.z + Math.sin(k / 4.8) * 330 });
      e.manual = { type: 'hold', pos: { ...e.pos } };
    }
    run(m, 20, () => !byLand(w, 0, p.pos));
    return { place: h.place, men };
  }

  it('a port cut off by land is fed by a ship; hostile warships before it shut the lane', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const { place, men } = pocket(m);
    const p = placeOf(w, place)!;
    expect(byLand(w, 0, p.pos)).toBe(false);
    const ship = launch(w, w.factions[0], 'supply_ship', portOf(m, 0))!;
    run(m, 3);
    expect(navyOf(w.factions[0]).lanes.map((l) => l.dest)).toContain(place);
    expect(seaLink(w, 0, 0, place)).toBe(0);
    ship.ship!.sp = 12;
    setTask(w, ship, { kind: 'haul', dest: place });
    const exit = harbourOf(w, place)!.exit;
    ship.pos.x = ship.prev.x = exit.x;
    ship.pos.z = ship.prev.z = exit.z;
    run(m, 100, () => navyOf(w.factions[0]).tally.shipped >= 11.9);
    expect(navyOf(w.factions[0]).tally.shipped).toBeGreaterThan(11);
    run(m, 20);
    expect(Math.max(...men.map((u) => u.ammo))).toBeGreaterThan(0.35);
    // The enemy lies off the port in strength: shut, and no lane is open to it.
    for (let k = 0; k < 3; k++) {
      const e = put(m, 1, 'destroyer', nearestWater(w, { x: exit.x + 60 * k, z: exit.z }, 300, 16)!);
      setTask(w, e, { kind: 'hold' }, true);
    }
    run(m, 3);
    expect(approach(w, 0, 0, place)).toBe(2);
    expect(seaLink(w, 0, 0, place)).toBe(2);
  }, 90000);

  it('trucks go aboard at the quay of one port and drive off at the other', () => {
    const m = match();
    const w = m.world;
    alone(m);
    const { place } = pocket(m);
    const ship = launch(w, w.factions[0], 'supply_ship', portOf(m, 0))!;
    const quay = harbourOf(w, portOf(m, 0))!.quay;
    const trucks = [0, 1].map((k) => w.spawnUnit(0, 'supply_truck', w.nav(true, 25).nearestPassable({ x: quay.x + 40 + 12 * k, z: quay.z + 40 }, 150)!));
    run(m, 200, () => ship.ship!.task.kind === 'haul');
    expect(ship.ship!.task.kind).toBe('haul');
    expect(ship.ship!.aboard.length).toBeGreaterThan(0);
    const aboard = [...ship.ship!.aboard];
    expect(trucks.some((t) => aboard.includes(t.id))).toBe(true);
    const exit = harbourOf(w, place)!.exit;
    ship.pos.x = ship.prev.x = exit.x;
    ship.pos.z = ship.prev.z = exit.z;
    run(m, 200, () => ship.ship!.aboard.length === 0);
    for (const id of aboard) expect(dist(w.unitAlive(id)!.pos, harbourOf(w, place)!.quay)).toBeLessThan(250);
    expect(w.unitAlive(aboard[0])!.rail).toBeNull();
  }, 90000);
});

describe('aircraft over the sea', () => {
  it('see, are shot at by, and strike ships', () => {
    const m = match();
    alone(m);
    plain(m);
    const w = m.world;
    for (const f of w.factions) f.air = { auto: false, without: [] };
    w.tick = (AIR.rows.attack.unlockS + 1) * w.tickHz;
    for (const f of w.factions) { f.p = 5000; f.m = 5000; }
    const at = off(m, 700);
    const foe = put(m, 1, 'supply_ship', at);
    setTask(w, foe, { kind: 'hold' }, true);
    expect(raiseWing(w, w.factions[0], 'attack')).toBeNull();
    const p = planesOf(w, 0)[0];
    run(m, AIR.rows.attack.refitS + 3, () => p.state === 'ready');
    w.visibleTo[0].add(foe.id);
    expect(strikeTarget(w, w.factions[0], p)).toBe(foe);
    const hp = foe.hp;
    sendPlane(w, p, foe.pos, foe.id, true);
    run(m, 120, () => foe.hp < hp - 1000);
    expect(foe.hp).toBeLessThan(hp - 1000);
    // a destroyer below shoots the next one down, or turns it into a wreck of itself
    put(m, 1, 'destroyer', { x: at.x + 60, z: at.z });
    const was = p.hp;
    p.x = at.x; p.z = at.z; p.state = 'out'; p.aim = { ...at }; p.left = 100;
    run(m, 3);
    expect(p.hp).toBeLessThan(was - 10);
  }, 120000);
});
