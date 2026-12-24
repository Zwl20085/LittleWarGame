import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { thinkConvoyTruck } from '../src/sim/convoy';
import { CROSSING } from '../src/sim/crossingTable';
import { crossingQueues, dispatchCap, mayDispatch, TRAFFIC, TRAFFIC_AB, trafficHeld, truckWait } from '../src/sim/crossingTraffic';
import { ARBITER, capacityOf } from '../src/sim/crossingArbiter';
import { BRIDGE_CHOICE } from '../src/sim/corridor';
import { frontById } from '../src/sim/frontref';
import { moveTo, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { STORM_GATE } from '../src/sim/stormGate';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0 supply traffic at crossings (crossingTraffic.ts): passes, a holding area back from the deck, combat first, dispatch cap. */
let w: World;
let b: World['terrain']['bridges'][number];
let deck: number;
beforeAll(() => {
  w = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
  // 6.0 map (wider rivers moved the roads' crossings): the bridge with a clear road approach on its negative bank and room beyond for 60 trucks (measured: all across in 251 s; 5.1 map 255 s).
  const at = { x: 1297, z: 1174 };
  b = w.terrain.bridges.reduce((p, q) => (dist(q, at) < dist(p, at) ? q : p));
  deck = w.terrain.bridges.indexOf(b);
});
beforeEach(() => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.tick += Math.ceil((TRAFFIC.contestedLatchS + TRAFFIC.passS + 2) * w.tickHz); // no latch or release clock left from the last test
});
afterEach(() => Object.assign(TRAFFIC_AB, { on: true, dispatch: true, combatFirst: true, contested: true }));

/** The deck's axis: trucks reach this bridge by road from its negative bank (the test's "near" bank). */
const ang = (): number => b.angle;
const ax = (a: number, l = 0): V2 => ({ x: b.x + Math.cos(ang()) * a - Math.sin(ang()) * l, z: b.z + Math.sin(ang()) * a + Math.cos(ang()) * l });
const along = (p: V2): number => (p.x - b.x) * Math.cos(ang()) + (p.z - b.z) * Math.sin(ang());
/** Way to the deck's near end for a unit on the near (negative) bank; < 0 = past it. */
const short = (u: Unit): number => -along(u.pos) - b.length / 2;
const over = (u: Unit): boolean => along(u.pos) > b.length / 2 + 5;

function truck(backM: number, lat = 0): Unit {
  const nav = w.nav(true, 22);
  const p = nav.nearestPassable(ax(-b.length / 2 - backM, lat), 40) ?? ax(-b.length / 2 - backM, lat);
  const u = w.spawnUnit(0, 'supply_truck', p, w.factions[0].mainFront);
  u.truckState = 'out';
  u.cargo = 20;
  return u;
}
const goal = (): V2 => w.nav(true, 22).nearestPassable(ax(b.length / 2 + 300), 40) ?? ax(b.length / 2 + 300);

/** One tick of every unit: trucks ask the traffic control at their think (staggered, twice a second), the rest walk to `dest`. */
function step(us: readonly Unit[], dest: V2, i: number): void {
  w.tick++;
  w.spatial.rebuild(w.aliveUnits);
  for (const u of us) {
    if (u.hp <= 0) continue;
    if ((i + u.id) % 10 === 0) {
      const wait = u.def.id === 'supply_truck' && u.truckState === 'out' ? truckWait(w, u) : null;
      moveTo(w, u, wait ? wait.at : dest);
    }
    updateMovement(w, u);
  }
}

describe('6.0 crossing traffic', () => {
  it('the crossing numbers live in one table', () => {
    // 6.0 stage E: the squad gate is the one arbiter's storm row (the gate of every front and its cap of 9 are gone).
    expect(ARBITER.cap.stormReleaseS).toBe(CROSSING.squad.releaseS);
    expect(ARBITER.cap.storm).toBe(CROSSING.squad.stormApproachCap);
    expect(capacityOf('bridge').trucksPerMin).toBe(60 / CROSSING.truck.passS);
    expect(capacityOf('pontoon').trucksPerMin).toBe((60 / CROSSING.truck.passS) * CROSSING.pontoon.flowShare);
    expect(capacityOf('ford').trucksPerMin).toBe(0);
    expect(STORM_GATE.approachCap).toBe(CROSSING.squad.stormApproachCap);
    expect(BRIDGE_CHOICE.deckFlowS).toBe(CROSSING.squad.flowS);
    expect(TRAFFIC.passCap).toBe(CROSSING.truck.passCap);
    expect(dispatchCap()).toBe(CROSSING.truck.passCap + Math.floor(CROSSING.truck.dispatchWindowS / CROSSING.truck.passS));
  });

  it('60 trucks routed over one bridge: at most passCap near the deck, the rest held back in file, all across in the end', () => {
    const dest = goal();
    const us = Array.from({ length: 60 }, (_, k) => truck(320 + Math.floor(k / 4) * 16, ((k % 4) - 1.5) * 12));
    let nearMax = 0;
    let heldMax = 0;
    let minHeldShort = Infinity;
    let minGap = Infinity;
    let done = -1;
    const t0 = w.time;
    for (let i = 0; i < 900 * w.tickHz && done < 0; i++) {
      step(us, dest, i);
      if (i % w.tickHz !== 0) continue;
      const near = us.filter((u) => !over(u) && short(u) < TRAFFIC.holdBackM - 60);
      nearMax = Math.max(nearMax, near.length);
      const held = us.filter((u) => trafficHeld(u));
      heldMax = Math.max(heldMax, held.length);
      const parked = held.filter((u) => u.path.length === 0);
      for (const u of parked) minHeldShort = Math.min(minHeldShort, short(u));
      for (let p = 0; p < parked.length; p++) for (let q = p + 1; q < parked.length; q++) minGap = Math.min(minGap, dist(parked[p].pos, parked[q].pos));
      const q = crossingQueues(w, 0).find((r) => r.deck === deck);
      if (q) {
        expect(q.passing).toBeLessThanOrEqual(TRAFFIC.passCap);
        expect(q.waiting).toBe(held.length);
      }
      if (us.every(over)) done = w.time - t0;
    }
    process.stdout.write(`TRAFFIC 60 trucks: near the deck max ${nearMax}, held max ${heldMax}, nearest parked ${minHeldShort.toFixed(0)} m before the deck, closest parked pair ${minGap.toFixed(1)} m, all across ${done.toFixed(0)} s\n`);
    expect(nearMax).toBeLessThanOrEqual(TRAFFIC.passCap);
    expect(heldMax).toBeGreaterThan(TRAFFIC.passCap);
    expect(minHeldShort).toBeGreaterThanOrEqual(TRAFFIC.holdBackM - 60);
    // Places are roadsideM apart at least; a truck stops within its 2.5 m arrival radius of its place.
    expect(minGap).toBeGreaterThanOrEqual(TRAFFIC.roadsideM - 5);
    expect(done).toBeGreaterThan(0);
  }, 120_000);

  it('a tank arriving after the trucks queued goes over before the waiting trucks', () => {
    const dest = goal();
    const us: Unit[] = Array.from({ length: 30 }, (_, k) => truck(320 + Math.floor(k / 4) * 16, ((k % 4) - 1.5) * 12));
    for (let i = 0; i < 300 * w.tickHz && us.filter((u) => trafficHeld(u) && u.path.length === 0).length < 5; i++) step(us, dest, i);
    expect(us.filter((u) => trafficHeld(u)).length).toBeGreaterThanOrEqual(5);
    const tank = w.spawnUnit(0, 'medium_tank', ax(-b.length / 2 - 140), w.factions[0].mainFront);
    us.push(tank);
    // Let the gate see it (TRAFFIC.lookTicks), then: no truck leaves the holding area until the tank is over.
    for (let i = 0; i < 2 * TRAFFIC.lookTicks; i++) step(us, dest, i);
    const waiting = us.filter((u) => trafficHeld(u));
    let released = 0;
    let i = 0;
    const tankOver = (): boolean => along(tank.pos) > b.length / 2; // past the deck's far end: the gate stops counting it there
    for (; i < 200 * w.tickHz && !tankOver(); i++) {
      step(us, dest, i);
      released = Math.max(released, waiting.filter((u) => !trafficHeld(u)).length);
    }
    expect(tankOver()).toBe(true);
    expect(released).toBe(0);
    expect(waiting.length).toBeGreaterThanOrEqual(3);
    expect(waiting.every((u) => !over(u))).toBe(true);
    // And they go once it is over.
    for (let k = 0; k < 30 * w.tickHz; k++) step(us, dest, i + k);
    expect(waiting.some((u) => !trafficHeld(u))).toBe(true);
  }, 60_000);

  it('dispatch: no more than dispatchCap trucks are sent toward one crossing, none while it is contested', () => {
    const dest = goal();
    const us = Array.from({ length: 40 }, (_, k) => truck(420 + Math.floor(k / 4) * 16, ((k % 4) - 1.5) * 12));
    for (const u of us) u.truckState = 'load';
    w.spatial.rebuild(w.aliveUnits);
    let sent = 0;
    for (const u of us) {
      if (!mayDispatch(w, u, dest)) continue;
      u.truckState = 'out';
      sent++;
    }
    expect(sent).toBe(dispatchCap());
    expect(crossingQueues(w, 0).find((r) => r.deck === deck)?.bound).toBe(dispatchCap());
    TRAFFIC_AB.dispatch = false;
    expect(mayDispatch(w, us[39], dest)).toBe(true);
    TRAFFIC_AB.dispatch = true;

    // Contested: an armed enemy at the far end.
    for (const u of us) u.hp = 0;
    w.removeDead();
    w.tick += Math.ceil((TRAFFIC.dispatchRetryS + 1) * w.tickHz);
    const t = truck(420);
    t.truckState = 'load';
    const foe = w.spawnUnit(1, 'infantry', ax(b.length / 2 + 80), w.factions[1].mainFront);
    w.spatial.rebuild(w.aliveUnits);
    expect(w.knows(0, foe)).toBe(true);
    expect(mayDispatch(w, t, dest)).toBe(false);
    expect(crossingQueues(w, 0).find((r) => r.deck === deck)?.contested).toBe(true);
    // The enemy gone and the latch run out: sent again.
    foe.hp = 0;
    w.removeDead();
    w.tick += Math.ceil((TRAFFIC.contestedLatchS + TRAFFIC.dispatchRetryS + 1) * w.tickHz);
    w.spatial.rebuild(w.aliveUnits);
    expect(mayDispatch(w, t, dest)).toBe(true);
  });

  it('a truck on its way to a contested crossing parks in the holding area and hands over there (convoy.ts)', () => {
    const dest = goal();
    const front = frontById(w.factions[0], w.factions[0].mainFront)!;
    front.front = { ...dest };
    const t = truck(TRAFFIC.holdBackM + 15);
    t.truckDest = { ...dest };
    w.spawnUnit(1, 'infantry', ax(b.length / 2 + 80), w.factions[1].mainFront);
    w.spatial.rebuild(w.aliveUnits);
    moveTo(w, t, dest, true);
    for (let i = 0; i < 40 * w.tickHz && t.truckState === 'out'; i++) {
      w.tick++;
      w.spatial.rebuild(w.aliveUnits);
      if (i % 10 === 0) thinkConvoyTruck(w, t);
      updateMovement(w, t);
    }
    expect(t.truckState).toBe('unload');
    expect(trafficHeld(t)).toBe(true);
    expect(short(t)).toBeGreaterThanOrEqual(TRAFFIC.holdBackM - 60);
    // Switch off: it drives on.
    TRAFFIC_AB.on = false;
    expect(truckWait(w, t)).toBeNull();
  });
});
