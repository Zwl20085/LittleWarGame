import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { makeArena } from '../scripts/lab/movement/arena';
import { parseScenario } from '../scripts/lab/movement/scenario';
import { CommandBus } from '../src/sim/commands';
import { ARBITER_AB, atCrossing, atDoor, doorVehicle } from '../src/sim/crossingArbiter';
import { moveTo, speedOf, updateMovement } from '../src/sim/movement';
import { missionsDirty } from '../src/sim/supplyMission';
import { SUPPLY_STATE, supplyLevel, supplyMoveMul, supplyMoveMulAs, supplyStateSecond } from '../src/sim/supplyState';
import { limbered, TOW, TOW_AB, towStep } from '../src/sim/tow';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { squad } from './fixtures/firefight';

/**
 * 6.0 stage E, the compatibility review of the towed guns (tow.ts): at a crossing's door, slowed like everybody else,
 * taken prisoner behind the truck, what counts as an enemy near, and the player's choice.
 */
const data = loadGameData();

describe('towed guns at a crossing', () => {
  afterEach(() => { ARBITER_AB.farBlock = false; TOW_AB.door = true; });

  /** Three guns come up the road under tow; six squads stand in the far mouth for 60 s (the far-mouth rule on), so the guns are held. */
  function scene(): { changes: number; heldLimbered: number; heldS: number; over: number[]; arrived: boolean; queuedAs: boolean[]; released: { veh: boolean; mounted: boolean }[] } {
    const sc = parseScenario({ id: 't', map: 'bridge', riverM: 60, groups: [{ units: { infantry: 1 }, from: { x: -100, z: 0 }, to: { x: 100, z: 0 } }] }, data);
    const f = makeArena(data, sc, 1);
    const w = f.world;
    const at = (x: number, z = 0): V2 => ({ x: f.c.x + x, z: f.c.z + z });
    for (const u of w.aliveUnits) u.hp = 0;
    w.removeDead();
    const blockers = Array.from({ length: 6 }, (_, i) => squad(f, 0, 'infantry', at(42 + Math.floor(i / 2) * 10, (i % 2) * 5 - 2.5)));
    const guns = Array.from({ length: 3 }, (_, i) => ({ u: squad(f, 0, i === 2 ? 'howitzer' : 'at_gun', at(-420 - i * 25)), goal: at(330 - i * 20, 0), was: false, met: false, over: -1, changes: 0 }));
    let heldLimbered = 0;
    let heldS = 0;
    const queuedAs: boolean[] = [];
    const released: { veh: boolean; mounted: boolean }[] = [];
    const had = new Set<number>();
    for (let i = 0; i < 400 * w.tickHz; i++) {
      w.tick++;
      w.spatial.rebuild(w.aliveUnits);
      const t = i / w.tickHz;
      for (const u of w.aliveUnits) updateMovement(w, u);
      if (i === 60 * w.tickHz) blockers.forEach((b, k) => moveTo(w, b, at(60 + k * 12, 260)));
      if (i > 60 * w.tickHz && i % 10 === 0) blockers.forEach((b, k) => { if (dist(b.pos, at(60 + k * 12, 260)) > 8) moveTo(w, b, at(60 + k * 12, 260)); });
      for (const g of guns) {
        if (i % 10 === 0 && dist(g.u.pos, g.goal) > 6) moveTo(w, g.u, g.goal);
        if (atDoor(w, g.u)) g.met = true;
        const dv = doorVehicle(w, g.u);
        if (dv.queued !== null && queuedAs.length < 3 && !had.has(-g.u.id)) { had.add(-g.u.id); queuedAs.push(dv.queued); }
        // The tick it is released: what the pass says it is, and what it is.
        if (dv.pass !== null && g.met && !had.has(g.u.id)) { had.add(g.u.id); released.push({ veh: dv.pass, mounted: g.u.mounted }); }
        if (g.over < 0 && g.u.pos.x - f.c.x > 45) g.over = t;
        // From its first moment at the door until it is over the deck: every change of the hitch.
        if (g.met && g.over < 0 && g.u.mounted !== g.was) g.changes++;
        g.was = g.u.mounted;
        if (i % w.tickHz === 0 && atCrossing(g.u)) { heldS++; if (limbered(g.u)) heldLimbered++; }
      }
    }
    return { changes: guns.reduce((n, g) => n + g.changes, 0), heldLimbered, heldS, over: guns.map((g) => g.over), arrived: guns.every((g) => dist(g.u.pos, g.goal) < 30 && !g.u.mounted), queuedAs, released };
  }

  it('held in the queue and let through, a gun stays behind its truck: no hitching at the door', () => {
    ARBITER_AB.farBlock = true;
    const s = scene();
    process.stdout.write(`TOW at the door: held ${s.heldS} gun-seconds (${s.heldLimbered} limbered), hitch changes at the door ${s.changes}, over at ${s.over.map((x) => x.toFixed(0)).join(' ')}\n`);
    expect(s.heldS).toBeGreaterThan(20);
    expect(s.heldLimbered).toBe(s.heldS);
    expect(s.changes).toBe(0);
    expect(s.over.every((x) => x > 60)).toBe(true);
    expect(s.arrived).toBe(true);
  }, 240_000);

  it('before the review (TOW_AB.door off) the held guns unhitched at their slots and hitched again when released', () => {
    ARBITER_AB.farBlock = true;
    TOW_AB.door = false;
    const s = scene();
    process.stdout.write(`TOW at the door, rule off: held ${s.heldS} gun-seconds (${s.heldLimbered} limbered), hitch changes ${s.changes}, over at ${s.over.map((x) => x.toFixed(0)).join(' ')}\n`);
    expect(s.changes).toBeGreaterThan(0);
    // The door reads what a unit is when it releases it: staged behind their trucks (vehicles), released by hand (not vehicles).
    process.stdout.write(`TOW at the door, rule off: queued as vehicle ${s.queuedAs.join(' ')}, released ${s.released.map((r) => `${r.veh}/${r.mounted}`).join(' ')}\n`);
    expect(s.queuedAs).toEqual([true, true, true]);
    expect(s.released).toHaveLength(3);
    expect(s.released.every((r) => r.veh === r.mounted)).toBe(true);
    expect(s.released.some((r) => !r.veh)).toBe(true);
  }, 240_000);
});

const W = 3200;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 2600, z: 800 }, kind: 'town', owner: 1 },
];
const open = labMap({ id: 'lab_towreview60', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: W - 40, z: 800 }]], rivers: [] });

function put(world: World, owner: number, id: string, p: V2): Unit {
  const u = world.spawnUnit(owner, id, p, world.factions[owner].fronts[0].id);
  u.behavior = 'advance';
  return u;
}
const pass = (world: World, n: number): void => {
  for (let i = 0; i < n; i++) { world.tick += world.tickHz; world.spatial.rebuild(world.aliveUnits); missionsDirty(world); supplyStateSecond(world); world.removeDead(); }
};

describe('towed guns: slowed, taken, threatened, forbidden', () => {
  it('a mounted unit is slowed when pinned, suppressed or cut off, as one on foot is', () => {
    const match = emptyMatch(data, open, places, 1, 300, 1);
    const world = match.world;
    const c = { x: 1900, z: 500 };
    const gun = put(world, 0, 'at_gun', c);
    const men = put(world, 0, 'infantry', { x: c.x + 20, z: c.z });
    for (const u of [gun, men]) { u.mounted = true; u.setup = 'packed'; }
    const free = speedOf(world, gun, 0);
    expect(free).toBeGreaterThan(0);
    expect(free / speedOf(world, men, 0)).toBeCloseTo(TOW.rows.at_gun.speedShare, 5);
    gun.moraleState = 'suppressed';
    expect(speedOf(world, gun, 0) / free).toBeCloseTo(0.7, 5);
    gun.moraleState = 'pinned';
    expect(speedOf(world, gun, 0) / free).toBeCloseTo(0.25, 5);
    gun.routing = true; // a rout is not held back
    expect(speedOf(world, gun, 0) / free).toBeCloseTo(1, 5);
    gun.routing = false;
    gun.moraleState = 'normal';
    // cut off: a ring of enemy squads round them
    for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; put(world, 1, 'infantry', { x: c.x + Math.cos(a) * 150, z: c.z + Math.sin(a) * 150 }); }
    pass(world, 13 + SUPPLY_STATE.graceS + 1);
    expect(supplyLevel(gun)).toBe(2);
    const cut = supplyMoveMul(world, gun);
    expect(cut).toBeLessThan(1);
    // behind its truck the gun is a vehicle (0.7), the squad in its trucks keeps the foot factor
    expect(cut).toBe(SUPPLY_STATE.cutMoveFoot);
    expect(speedOf(world, gun, 0) / free).toBeCloseTo(SUPPLY_STATE.cutMoveVehicle, 5);
    expect(speedOf(world, men, 0) / (free / TOW.rows.at_gun.speedShare)).toBeCloseTo(supplyMoveMul(world, men), 5);
    // the fuel gone: the truck may not move, the gun unhitches and goes by hand, and does not hitch again
    pass(world, SUPPLY_STATE.vehicleFuelS);
    expect(supplyMoveMulAs(world, gun, true)).toBe(0);
    gun.dest = { x: c.x - 600, z: c.z };
    const look = (): boolean => { world.tick += TOW.lookTicks - ((world.tick + gun.id) % TOW.lookTicks); world.spatial.rebuild(world.aliveUnits); return towStep(world, gun, true); };
    gun.behavior = 'retreat'; // (the ring is near: falling back it would otherwise stay limbered)
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(false);
    world.tick += Math.ceil((TOW.rows.at_gun.hitchS + 1) * world.tickHz);
    expect(look()).toBe(false);
    expect(gun.mounted).toBe(false);
    expect(speedOf(world, gun, 0)).toBeGreaterThan(0);
  });

  it('a limbered gun that breaks in a sealed pocket is taken prisoner with its truck, and nothing of it is left', () => {
    const match = emptyMatch(data, open, places, 1, 300, 1);
    const world = match.world;
    const c = { x: 1900, z: 500 };
    const gun = put(world, 0, 'howitzer', c);
    const other = put(world, 0, 'at_gun', { x: c.x + 25, z: c.z });
    for (const u of [gun, other]) { u.mounted = true; u.setup = 'packed'; }
    for (let i = 0; i < 40; i++) { const a = (i / 40) * Math.PI * 2; put(world, 1, 'infantry', { x: c.x + Math.cos(a) * 150, z: c.z + Math.sin(a) * 150 }); }
    pass(world, 13 + SUPPLY_STATE.graceS + 1);
    gun.routing = true;
    gun.morale = 20;
    pass(world, SUPPLY_STATE.surrenderAfterS + 2);
    expect(gun.hp).toBe(0);
    expect(world.units.has(gun.id)).toBe(false);
    expect(other.hp).toBeGreaterThan(0);
    expect(limbered(other)).toBe(true);
    const rep = world.stats.report;
    expect(rep.f[0].prisonersLost).toBe(1);
    expect(rep.f[1].prisonersTaken).toBe(1);
    expect(rep.f[0].lostByCause.surrendered).toBe(1);
    // one unit lost, not a gun and a truck
    expect(world.factions[0].lostUnits).toBe(1);
  });

  /** A gun under tow on the open map, its look due this tick. */
  function towed(): { world: World; gun: Unit; look: (wantsMove?: boolean) => boolean } {
    const match = emptyMatch(data, open, places, 1, 300, 1);
    const world = match.world;
    const gun = put(world, 0, 'at_gun', { x: 1500, z: 800 });
    gun.mounted = true;
    gun.setup = 'packed';
    gun.dest = { x: 2300, z: 800 };
    const look = (wantsMove = true): boolean => {
      world.tick += TOW.lookTicks - ((world.tick + gun.id) % TOW.lookTicks);
      world.spatial.rebuild(world.aliveUnits);
      return towStep(world, gun, wantsMove);
    };
    return { world, gun, look };
  }

  it('a lone enemy truck near does not unhitch it; an armed squad does', () => {
    const { world, gun, look } = towed();
    put(world, 1, 'supply_truck', { x: 1600, z: 800 });
    expect(look()).toBe(false);
    expect(gun.mounted).toBe(true);
    put(world, 1, 'infantry', { x: 1650, z: 800 });
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(false);
  });

  it('falling back it stays behind its truck with the enemy near, and limbers to get away', () => {
    const { world, gun, look } = towed();
    put(world, 1, 'infantry', { x: 1650, z: 800 });
    gun.behavior = 'retreat';
    gun.dest = { x: 700, z: 800 };
    expect(look()).toBe(false);
    expect(gun.mounted).toBe(true);
    // by hand, packed, hit a moment ago: it still hitches to get away
    gun.mounted = false;
    gun.lastDamagedAt = world.time - 1;
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(true);
    // not falling back: the same gun stays by hand
    world.tick += Math.ceil((TOW.rows.at_gun.hitchS + 1) * world.tickHz);
    gun.behavior = 'advance';
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(false);
  });

  it('the player forbids the tow (command holdTow): the gun unhitches and goes by hand until it is allowed again', () => {
    const { world, gun, look } = towed();
    const m = emptyMatch(data, open, places, 1, 300, 1);
    const g = put(m.world, 0, 'at_gun', { x: 1500, z: 800 });
    const men = put(m.world, 0, 'infantry', { x: 1520, z: 800 });
    const his = put(m.world, 1, 'at_gun', { x: 2500, z: 800 });
    const got: boolean[] = [];
    const bus = new CommandBus();
    bus.onResult = (_, out) => { got.push(out.ok); };
    bus.issue(m, 0, { type: 'holdTow', unitIds: [g.id, men.id, his.id], on: true });
    bus.issue(m, 0, { type: 'holdTow', unitIds: [his.id], on: true });
    bus.flush(m);
    expect(got).toEqual([true, false]);
    expect([g.noTow, men.noTow, his.noTow, g.manual]).toEqual([true, undefined, undefined, null]);
    gun.noTow = true;
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(false);
    world.tick += Math.ceil((TOW.rows.at_gun.hitchS + 1) * world.tickHz);
    expect(look()).toBe(false);
    expect(gun.mounted).toBe(false);
    gun.noTow = false;
    expect(look()).toBe(true);
    expect(gun.mounted).toBe(true);
  });
});
