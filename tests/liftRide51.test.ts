import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { LIFT, LIFT_AB, MOVE_LIFT, MOVE_LIFT_AB, liftCapacity, liftSecond, liftTrucksFree, offerLift, offerMoveLift } from '../src/sim/liftRide';
import { regroup } from '../src/sim/groups/battleGroups';
import { newPlanMemory, type PlanMemory } from '../src/sim/groups/forcePlan';
import { moveTo, stop } from '../src/sim/movement';
import { musterDuty, registerMuster } from '../src/sim/muster';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { isMotorized } from '../src/sim/upgradestats';
import type { World } from '../src/sim/world';

/** 5.1 reinforcement lift (src/sim/liftRide.ts): fresh foot units ride the capital's trucks to a far front. */

const data = loadGameData();

function makeWorld(): World {
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 23, difficulty: 'normal', playerSlot: 0, spectate: true });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

/** Fresh unit of faction 0 beside its HQ, told to hold ground `frontM` m away. */
function fresh(w: World, unitId: string, frontM: number): Unit {
  const hq = w.hqPos(0);
  const u = w.spawnUnit(0, unitId, w.terrain.freeNear({ x: hq.x + 60, z: hq.z }, 40));
  const p = { x: hq.x + frontM, z: hq.z };
  u.order6 = { groupId: 1, role: 'line', purpose: 'hold', area: { a: p, b: { ...p }, depthM: 40 }, facing: 0, revision: 1 };
  return u;
}

/** Advance the clock by `s` seconds and run the once-per-second lift pass. */
function seconds(w: World, s: number): void {
  for (let i = 0; i < s; i++) {
    w.tick += w.tickHz;
    liftSecond(w);
  }
}

describe('5.1 reinforcement lift: tickets', () => {
  afterEach(() => {
    LIFT_AB.on = true;
  });

  it('a foot unit bound for a front >= minTripM away gets a ride (motorized for the trip) and takes a truck', () => {
    const w = makeWorld();
    const u = fresh(w, 'infantry', LIFT.minTripM + 200);
    const free = liftTrucksFree(w, 0);
    expect(free).toBe(liftCapacity(w));
    expect(isMotorized(u)).toBe(false);
    expect(offerLift(w, u)).toBe(true);
    expect(isMotorized(u)).toBe(true);
    expect(liftTrucksFree(w, 0)).toBe(free - 1);
  });

  it('no ride for a near front, a vehicle, a towed gun, or with the switch off', () => {
    const w = makeWorld();
    expect(offerLift(w, fresh(w, 'infantry', LIFT.minTripM - 150))).toBe(false);
    expect(offerLift(w, fresh(w, 'medium_tank', LIFT.minTripM + 400))).toBe(false);
    expect(offerLift(w, fresh(w, 'at_gun', LIFT.minTripM + 400))).toBe(false);
    LIFT_AB.on = false;
    const u = fresh(w, 'infantry', LIFT.minTripM + 400);
    expect(offerLift(w, u)).toBe(false);
    expect(isMotorized(u)).toBe(false);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w));
  });

  it('trucks are finite: once every truck is out, the next unit walks', () => {
    const w = makeWorld();
    const n = liftCapacity(w);
    expect(n).toBeGreaterThan(0);
    for (let i = 0; i < n; i++) expect(offerLift(w, fresh(w, 'infantry', LIFT.minTripM + 300))).toBe(true);
    expect(liftTrucksFree(w, 0)).toBe(0);
    expect(offerLift(w, fresh(w, 'infantry', LIFT.minTripM + 300))).toBe(false);
    // The other faction's trucks are its own.
    expect(liftTrucksFree(w, 1)).toBe(n);
  });
});

describe('5.1 reinforcement lift: muster hook', () => {
  it('a unit released from its muster field toward a far front leaves with a ride; toward a near one it walks', () => {
    const w = makeWorld();
    const far = fresh(w, 'infantry', LIFT.minTripM + 400);
    registerMuster(w, far, 0);
    expect(musterDuty(w, far, moveTo, stop)).toBe(true);
    expect(isMotorized(far)).toBe(false);
    w.tick += 3600 * w.tickHz; // (its time to muster is up: released)
    expect(musterDuty(w, far, moveTo, stop)).toBe(false);
    expect(isMotorized(far)).toBe(true);
    const near = fresh(w, 'infantry', 200);
    registerMuster(w, near, 0);
    w.tick += 3600 * w.tickHz;
    expect(musterDuty(w, near, moveTo, stop)).toBe(false);
    expect(isMotorized(near)).toBe(false);
  });
});

describe('5.1 reinforcement lift: the trip', () => {
  it('a ticket never used within boardS lapses and its truck is free at once', () => {
    const w = makeWorld();
    const u = fresh(w, 'infantry', LIFT.minTripM + 300);
    offerLift(w, u);
    seconds(w, LIFT.boardS - 1);
    expect(isMotorized(u)).toBe(true);
    seconds(w, 2);
    expect(isMotorized(u)).toBe(false);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w));
  });

  it('kept while riding; after the drop the squad is on foot and the truck drives back (busy for the return trip)', () => {
    const w = makeWorld();
    const u = fresh(w, 'infantry', LIFT.minTripM + 300);
    offerLift(w, u);
    u.mounted = true;
    seconds(w, LIFT.boardS + 30);
    expect(isMotorized(u)).toBe(true);
    // Rode 600 m, then dismounted (movement.handleMount): the ticket ends once the dismount is over.
    u.pos.x += 600;
    u.mounted = false;
    u.mountUntil = w.time + 3;
    seconds(w, 1);
    expect(isMotorized(u)).toBe(true);
    seconds(w, 3);
    expect(isMotorized(u)).toBe(false);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w) - 1);
    seconds(w, Math.ceil(600 / LIFT.returnMps) + 1);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w));
  });

  it('a squad killed on its truck loses the truck for lossReplaceS', () => {
    const w = makeWorld();
    const u = fresh(w, 'infantry', LIFT.minTripM + 300);
    offerLift(w, u);
    u.mounted = true;
    seconds(w, 5);
    u.hp = 0;
    seconds(w, 1);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w) - 1);
    seconds(w, LIFT.lossReplaceS);
    expect(liftTrucksFree(w, 0)).toBe(liftCapacity(w));
  });

  it('deterministic: the same offers give the same trucks free at every second', () => {
    const run = (): number[] => {
      const w = makeWorld();
      const us = Array.from({ length: 6 }, () => fresh(w, 'infantry', LIFT.minTripM + 300));
      us.forEach((u) => offerLift(w, u));
      us[1].mounted = true;
      us[3].mounted = true;
      const out: number[] = [];
      for (let t = 0; t < 80; t++) {
        if (t === 20) { us[1].mounted = false; us[1].pos.x += 400; }
        if (t === 30) us[3].hp = 0;
        seconds(w, 1);
        out.push(liftTrucksFree(w, 0));
      }
      return out;
    };
    expect(run()).toEqual(run());
  });
});

describe('5.1 closing round: lift for a strategic move (liftRide.offerMoveLift)', () => {
  afterEach(() => {
    LIFT_AB.on = true;
    MOVE_LIFT_AB.on = true;
  });

  /** A line squad of faction 0 near its HQ on a route to a goal `tripM` m away. */
  function mover(w: World, tripM: number): Unit {
    const hq = w.hqPos(0);
    const u = w.spawnUnit(0, 'infantry', w.terrain.freeNear({ x: hq.x + 60, z: hq.z }, 40));
    u.behavior = 'advance';
    u.dest = { x: u.pos.x + tripM, z: u.pos.z };
    u.path = [{ ...u.dest }];
    u.pathIdx = 0;
    return u;
  }

  it('a line squad on a move >= MOVE_LIFT.minTripM with no known enemy near rides; a shorter move walks', () => {
    const w = makeWorld();
    const free = liftTrucksFree(w, 0);
    const far = mover(w, MOVE_LIFT.minTripM + 100);
    expect(offerMoveLift(w, far)).toBe(true);
    expect(isMotorized(far)).toBe(true);
    expect(liftTrucksFree(w, 0)).toBe(free - 1);
    expect(offerMoveLift(w, far)).toBe(false); // one ticket per squad
    expect(offerMoveLift(w, mover(w, MOVE_LIFT.minTripM - 200))).toBe(false);
  });

  it('no ride with a known enemy inside the dismount radius, without a route, or with either switch off', () => {
    const w = makeWorld();
    const u = mover(w, MOVE_LIFT.minTripM + 300);
    const foe = w.spawnUnit(1, 'infantry', w.terrain.freeNear({ x: u.pos.x + 200, z: u.pos.z }, 40));
    w.spatial.rebuild(w.aliveUnits);
    expect(w.knows(0, foe)).toBe(true);
    expect(offerMoveLift(w, u)).toBe(false);
    foe.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    const still = mover(w, MOVE_LIFT.minTripM + 300);
    still.path = [];
    expect(offerMoveLift(w, still)).toBe(false);
    MOVE_LIFT_AB.on = false;
    expect(offerMoveLift(w, u)).toBe(false);
    MOVE_LIFT_AB.on = true;
    LIFT_AB.on = false;
    expect(offerMoveLift(w, u)).toBe(false);
    LIFT_AB.on = true;
    expect(offerMoveLift(w, u)).toBe(true);
  });

  it('the once-per-second pass issues move lifts every MOVE_LIFT.scanS from the same truck pool', () => {
    const w = makeWorld();
    const n = liftCapacity(w);
    const us = Array.from({ length: n + 3 }, () => mover(w, MOVE_LIFT.minTripM + 400));
    w.spatial.rebuild(w.aliveUnits);
    seconds(w, MOVE_LIFT.scanS + 1);
    expect(us.filter((u) => isMotorized(u)).length).toBe(n);
    expect(liftTrucksFree(w, 0)).toBe(0);
  });
});

describe('a breach is filled on wheels', () => {
  /** An infantry group of the operation, in its assault, its ground `farM` ahead. */
  const follow = (farM: number, through: boolean, kind: 'exploit' | 'hold' = 'exploit', foeM = 0): Unit[] => {
    const w = makeWorld();
    const f = w.factions[0];
    for (const u of w.aliveUnits) if (u.owner === 1 && !u.fixed) u.hp = 0;
    const us = Array.from({ length: 6 }, () => fresh(w, 'infantry', farM));
    const g = regroup(w, f, us, 'infantry');
    const c = us[0].pos;
    const p = { x: c.x + farM, z: c.z };
    g.centre = { ...c };
    g.task = { id: 5, revision: 0, kind, area: { a: p, b: { ...p }, depthM: 200 }, facing: 0, level: 1, byPlayer: false, opId: 3, echelon: 1, go: true };
    g.exec = { taskId: 5, revision: 0, phase: 'assault', legs: [], leg: 0, with: Object.fromEntries(us.map((u) => [u.id, true])) } as unknown as NonNullable<typeof g.exec>;
    f.forcePlan = { ...newPlanMemory(), op: { option: { id: 3 }, through } as unknown as NonNullable<PlanMemory['op']> };
    for (const u of us) u.order6 = { ...u.order6!, purpose: 'take' };
    if (foeM) { const e = w.spawnUnit(1, 'infantry', { x: c.x + foeM, z: c.z }, {}); w.visibleTo[0].add(e.id); }
    w.spatial.rebuild(w.aliveUnits);
    seconds(w, MOVE_LIFT.scanS);
    return us.filter((u) => u.liftRide);
  };
  it('the infantry that goes on through a taken entry rides together; before it is taken, near its ground, in the line or beside the enemy it walks', () => {
    expect(follow(MOVE_LIFT.breachM + 200, true).length).toBe(6);
    expect(follow(MOVE_LIFT.breachM + 200, false).length).toBe(0);
    expect(follow(MOVE_LIFT.breachM - 100, true).length).toBe(0);
    expect(follow(MOVE_LIFT.breachM + 200, true, 'hold').length).toBe(0);
    expect(follow(MOVE_LIFT.breachM + 200, true, 'exploit', 150).length).toBe(0);
  });
});
