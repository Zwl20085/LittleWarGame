import { thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { convoySecond, missionTruckLimit, SUPPLY_PLAN, SUPPLY_PLAN_AB, supplyMoved, thinkConvoyTruck } from '../src/sim/convoy';
import { consumptionAhead, missionOf, missionsOf } from '../src/sim/supplyMission';
import { crossingQueues, mouthNear, TRAFFIC } from '../src/sim/crossingTraffic';
import { frontById } from '../src/sim/frontref';
import { updateMovement } from '../src/sim/movement';
import { roadFile } from '../src/sim/roadFile';
import { logisticsRules, placeById } from '../src/sim/settlements';
import { createMatch } from '../src/sim/sim';
import type { Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 convoy planner by real need (convoy.ts SUPPLY_PLAN): a front of 300 squads over one bridge, 53 loaded trucks at
 * the capital. Faction 2 (capital west of bridge 5, the front on its east bank).
 */
const F = 2;
let w: World;
let b: World['terrain']['bridges'][number];
let front: Front;
beforeAll(() => {
  w = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
  const at = { x: 752, z: 2056 };
  b = w.terrain.bridges.reduce((p, q) => (dist(q, at) < dist(p, at) ? q : p));
  front = frontById(w.factions[F], w.factions[F].mainFront)!;
});
beforeEach(() => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.tick += Math.ceil((TRAFFIC.contestedLatchS + 30) * w.tickHz);
});
afterEach(() => { COMMAND6_AB.on = false; w.factions[F].groups = undefined; });
afterEach(() => Object.assign(SUPPLY_PLAN_AB, { needCap: true, clearCrossing: true, rearPark: true, roadFile: true }));

/** Along the deck's axis toward the east bank (the front's), from the deck's middle. */
const east = (a: number, l = 0): V2 => ({ x: b.x - Math.cos(b.angle) * a + Math.sin(b.angle) * l, z: b.z - Math.sin(b.angle) * a - Math.cos(b.angle) * l });
const cap = (): number => logisticsRules(w).truck_capacity ?? 40;

/** 300 squads round a point 150 m past the bridge's east end at `ammo`, the front's line there; `n` loaded trucks at the capital. */
function setUp(ammo: number, n: number): Unit[] {
  front.front = east(b.length / 2 + 150);
  for (let i = 0; i < 300; i++) {
    const u = w.spawnUnit(F, 'infantry', east(b.length / 2 + 100 + Math.floor(i / 20) * 10, ((i % 20) - 9.5) * 10), front.id);
    u.ammo = ammo;
  }
  const depot = placeById(w, `cap:${F}`)!;
  depot.stock = 1e6;
  const nav = w.nav(true, 22);
  return Array.from({ length: n }, (_, k) => {
    const a = (k / n) * Math.PI * 2;
    const p = { x: depot.pos.x + Math.cos(a) * 215, z: depot.pos.z + Math.sin(a) * 215 };
    const t = w.spawnUnit(F, 'supply_truck', nav.nearestPassable(p, 60) ?? p, front.id);
    t.truckState = 'load';
    t.cargo = cap();
    return t;
  });
}

const outFor = (ts: readonly Unit[]): Unit[] => ts.filter((t) => t.hp > 0 && t.frontId === front.id && (t.truckState === 'out' || (t.truckState === 'unload' && t.cargo > 2)));
/** Stopped (not between two stretches of a long route). */
const standing = (t: Unit): boolean => t.path.length === 0 && !t.pathPartial && (t.truckState === 'out' || t.truckState === 'unload');

/** `seconds` of the trucks' own logic (think twice a second, loading and hand-over once a second); `each` once a second. */
function run(ts: readonly Unit[], seconds: number, each: () => void): void {
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    for (const t of ts) {
      if ((i + t.id) % 10 === 0) thinkConvoyTruck(w, t);
      updateMovement(w, t);
    }
    if (i % w.tickHz !== 0) continue;
    thinkGroups(w, w.factions[F]); // (nothing while COMMAND6_AB is off)
    convoySecond(w, w.factions[F]);
    each();
  }
}

describe('6.0 convoy planner by need', () => {
  it('roadFile: places in single file back along the road, beside it', () => {
    const road = [{ x: 0, z: 0 }, { x: 100, z: 0 }, { x: 100, z: 100 }];
    const ps = roadFile([road], { x: 100, z: 60 }, { x: 0, z: 0 }, 20, 9, 6, 40);
    expect(ps).toHaveLength(6);
    // Back toward (0, 0): down the second leg, then along the first; 20 m apart along the road, 9 m off it.
    expect(ps[0].z).toBeCloseTo(60);
    expect(Math.abs(ps[0].x - 100)).toBeCloseTo(9);
    expect(ps[2].z).toBeCloseTo(20);
    expect(ps[5].x).toBeCloseTo(60);
    expect(Math.abs(ps[5].z)).toBeCloseTo(9);
    expect(roadFile([road], { x: 300, z: 300 }, { x: 0, z: 0 }, 20, 9, 6, 40)).toHaveLength(0);
  });

  // (the same scene under both command structures: with the 6.0 battle groups the register is kept as the sim keeps it)
  it.each([[false, 'the old fronts'], [true, 'battle groups']])('300 squads short of ammunition over one bridge, 53 trucks: sent by need, nobody parked at the crossing (%s: %s)', (six) => {
    COMMAND6_AB.on = six;
    const ts = setUp(0.6, 53);
    let maxOut = 0;
    let maxOver = -Infinity;
    let nearMouth = 0;
    let maxWaiting = 0;
    let lastLimit = 0;
    let missions = 0;
    run(ts, 420, () => {
      const out = outFor(ts);
      maxOut = Math.max(maxOut, out.length);
      // (6.0 stage D: the body fed is the front's MISSION; what may be out for it is its need, the reserve and what it will use while the trucks drive)
      // (6.0 battle groups: the same body is several missions, each with its own reserve)
      const ms = six ? [...missionsOf(w, F).values()] : [missionOf(w, F, `${front.id}`)].filter((m) => !!m);
      const need = ms.reduce((a, m) => a + m!.need + consumptionAhead(w, m!), 0);
      const limit = ms.length ? ms.reduce((a, m) => a + missionTruckLimit(w, w.factions[F], m!), 0) : SUPPLY_PLAN.minTrucks;
      missions = ms.length;
      lastLimit = limit;
      // Cargo out for the front never exceeds its need by more than the reserve and the one load that filled it.
      maxOver = Math.max(maxOver, out.reduce((a, t) => a + t.cargo, 0) - need - (SUPPLY_PLAN.reserveLoads + 1) * cap() * Math.max(1, ms.length));
      expect(out.length).toBeLessThanOrEqual(limit);
      // (a truck that waits for its pass in the crossing's holding area is not parked: the arbiter put it there)
      nearMouth = Math.max(nearMouth, ts.filter((t) => standing(t) && t.status !== 'status.convoyWait' && mouthNear(w, t.pos, SUPPLY_PLAN.parkClearM - 5)).length);
      maxWaiting = Math.max(maxWaiting, ...crossingQueues(w, F).map((q) => q.waiting), 0);
    });
    const moved = six ? null : supplyMoved(w, F, front.id); // (the move of a FRONT's point off a crossing; a mission of groups is cleared by the same code under its own key)
    const fed = w.unitsOf(F).filter((u) => u.def.id === 'infantry' && u.ammo > 0.61).length;
    process.stdout.write(`SUPPLY PLAN${six ? ' (battle groups, ' + missions + ' missions)' : ''} 300 squads / 53 trucks: out for the front max ${maxOut} (limit ${lastLimit}), cargo over need max ${maxOver.toFixed(0)}, standing within ${SUPPLY_PLAN.parkClearM - 5} m of a mouth max ${nearMouth}, waiting at a crossing max ${maxWaiting}, supply point moved ${moved ? `to the ${moved.bank} bank of deck ${moved.deck} (${dist(moved.from, moved.to).toFixed(0)} m)` : 'no'}, squads resupplied ${fed}\n`);
    expect(maxOut).toBeGreaterThan(2);
    expect(maxOut).toBeLessThan(53);
    expect(maxOver).toBeLessThanOrEqual(0);
    expect(nearMouth).toBe(0);
    // (trucks waiting for their pass are not counted as parked above; they are bounded here: seen 0 with the fronts, 1 with the groups)
    expect(maxWaiting).toBeLessThanOrEqual(3);
    if (!six) expect(moved).not.toBeNull();
    expect(fed).toBeGreaterThan(0);
    COMMAND6_AB.on = false;
  }, 120_000);

  it('a full front: two loads are out for it, the other loaded trucks standing there drive back to the stock', () => {
    const ts = setUp(1, 20);
    // Eight of them stand loaded at the front already (5.2: they held their place there for good).
    const nav = w.nav(true, 22);
    const parked = ts.slice(0, 8);
    parked.forEach((t, k) => {
      const p = east(b.length / 2 + 230 + k * 12, 30);
      t.pos = { ...(nav.nearestPassable(p, 40) ?? p) };
      t.truckState = 'unload';
      t.truckIdleSince = w.time;
    });
    let maxOut = 0;
    run(ts, 150, () => { maxOut = Math.max(maxOut, outFor(ts.slice(8)).length); });
    const atFront = ts.filter((t) => t.cargo > 2 && dist(t.pos, front.front) < 400 && standing(t));
    process.stdout.write(`SUPPLY PLAN full front: loaded trucks standing at the front after 150 s ${atFront.length} of 8, sent from the stock meanwhile max ${maxOut}, states ${parked.map((t) => t.truckState).join(' ')}\n`);
    expect(atFront.length).toBeLessThanOrEqual(SUPPLY_PLAN.reserveLoads + 1);
    expect(maxOut).toBeLessThanOrEqual(SUPPLY_PLAN.reserveLoads + 1);
    // 5.2 behaviour behind the switch: they all stay.
    SUPPLY_PLAN_AB.needCap = false;
  }, 60_000);
});
