import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { DUEL_STORM, DUEL_WAVE_AB, inStormWave } from '../src/sim/duelStorm';
import { assaultFronts, ENCIRCLE } from '../src/sim/encircle';
import { buyTrucks, LIFT, liftCapacity, liftTrucksFree, offerLift } from '../src/sim/liftRide';
import { BLOCK, BLOCK_AB, blockPosts, blockSlot, crossing, exitBlocker, exitPosts, thinkExitBlock } from '../src/sim/exitBlock';
import { assemblyLiner, assemblyPlan, assemblyView, startWave } from '../src/sim/frontAssembly';
import { frontUnits, newFront } from '../src/sim/fronts';
import { keepsTarget, massesOn, massFormed, PRESS, PRESS_AB, pressTarget, weakNeighbour } from '../src/sim/press';
import { groupUnits, interceptPoint, likelyGoal, roamers, unitValue } from '../src/sim/roam';
import { HUNT, HUNT_AB, roamBodies, roamHunter, roamHuntDuty, thinkRoamHunt } from '../src/sim/roamHunt';
import { createMatch } from '../src/sim/sim';
import { assessFinisher } from '../src/sim/storm';
import type { Faction, Front, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 press (src/sim/press.ts, roam.ts, roamHunt.ts, exitBlock.ts, duelStorm.DUEL_WAVE_AB): hunt, block, storm. */

const data = loadGameData();

function duelWorld(): { w: World; lead: Faction; trail: Faction } {
  const { world: w } = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: true });
  const [lead, trail] = w.factions;
  lead.command.finishTarget = 1;
  trail.command.finishTarget = 0;
  lead.popPresent = 1200;
  trail.popPresent = 1000;
  assessFinisher(w, lead, 1000, new Map([[1, 1000]]));
  assessFinisher(w, trail, 1000, new Map([[0, 1000]]));
  return { w, lead, trail };
}

const place = (w: World, us: readonly Unit[], at: V2, gap = 15): void => {
  us.forEach((u, i) => { u.pos = { x: at.x + (i % 6) * gap, z: at.z + Math.floor(i / 6) * gap }; u.behavior = 'advance'; u.opRole = 'line'; u.lastFiredAt = -100; });
  w.spatial.rebuild(w.aliveUnits);
};
const rifles = (w: World, f: Faction): Unit[] => w.unitsOf(f.id).filter((u) => u.def.id === 'infantry' && !u.fixed);
const sum = (us: readonly Unit[]): number => us.reduce((a, u) => a + unitValue(u), 0);

/** Run `fn` at the faction's next think tick of period `s`. */
function onThink(w: World, f: Faction, s: number, fn: () => void): void {
  do w.tick++; while ((w.tick + f.id * w.tickHz) % (s * w.tickHz) !== 0);
  fn();
}

/** A spot `r` m from the trailer's capital toward the leader's. */
function toward(w: World, r: number): V2 {
  const a = w.hqPos(1);
  const b = w.hqPos(0);
  const k = r / dist(a, b);
  return w.nav(false, 35).nearestPassable({ x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k }, 200)!;
}

afterEach(() => {
  Object.assign(PRESS_AB, { dominant: true, keepTarget: true, mass: true, trucks: true, commit: true });
  Object.assign(HUNT_AB, { on: true, neighbour: true });
  BLOCK_AB.on = true;
  DUEL_WAVE_AB.on = true;
});

describe('5.1 press: who presses whom', () => {
  it('duel: the leader presses the trailer, the trailer nobody', () => {
    const { w, lead, trail } = duelWorld();
    expect(pressTarget(w, lead)).toBe(1);
    expect(pressTarget(w, trail)).toBe(-1);
  });

  it('3+ sides: a finisher at 1.25 x EVERY enemy presses and keeps its finish target; below that, or off, it does not', () => {
    const { world: w } = createMatch(data, { mapId: 'generated', factions: 3, infoMode: 'open', seed: 5, difficulty: 'normal', playerSlot: 0, spectate: true });
    const f = w.factions[0];
    [f.popPresent, w.factions[1].popPresent, w.factions[2].popPresent] = [1600, 800, 1200];
    f.command.finisher = true;
    f.command.finishTarget = 1;
    expect(pressTarget(w, f)).toBe(1);
    expect(keepsTarget(w, f)).toBe(true);
    w.factions[2].popPresent = 1400;
    expect(pressTarget(w, f)).toBe(-1);
    expect(weakNeighbour(w, f)).toBe(1);
    w.factions[2].popPresent = 1200;
    PRESS_AB.dominant = false;
    expect(pressTarget(w, f)).toBe(-1);
    expect(keepsTarget(w, f)).toBe(false);
  });
});

describe('5.1 massed storm', () => {
  it('the pressing side storms with PRESS.assaultFronts fronts, the other side and the switch off with ENCIRCLE.maxAssaultFronts', () => {
    const { w, lead } = duelWorld();
    while (lead.fronts.length < 7) lead.fronts.push(newFront(w, lead, w.objectives[0], 0, 0.2));
    const foot = rifles(w, lead);
    for (let k = foot.length; k < 7 * (ENCIRCLE.spentUnits + 1); k++) foot.push(w.spawnUnit(0, 'infantry', w.cityOf(0).exit, 0));
    foot.forEach((u, i) => { u.frontId = lead.fronts[i % 7].id; });
    w.spatial.rebuild(w.aliveUnits);
    expect(massesOn(w, lead, 1)).toBe(true);
    expect(massesOn(w, w.factions[1], 0)).toBe(false);
    expect(assaultFronts(w, lead, 1).size).toBe(PRESS.assaultFronts);
    PRESS_AB.mass = false;
    expect(massesOn(w, lead, 1)).toBe(false);
    expect(assaultFronts(w, lead, 1).size).toBe(ENCIRCLE.maxAssaultFronts);
  });

  it('release: enough against the defence, or most of a fair body, or half of it after the wait', () => {
    expect(massFormed(40, 100, 40, 0)).toBe(true); // enough, though most are still on the way
    expect(massFormed(40, 100, 50, 0)).toBe(false);
    expect(massFormed(20, 100, 0, 9999)).toBe(false);
    expect(massFormed(70, 100, 120, 0)).toBe(true);
    expect(massFormed(70, 100, 200, 0)).toBe(false);
    expect(massFormed(55, 100, 200, PRESS.maxWaitS)).toBe(true);
    expect(massFormed(45, 100, 200, 9999)).toBe(false);
    expect(massFormed(0, 0, 0, 9999)).toBe(false);
  });
});

describe('5.1 lift trucks of a pressing side', () => {
  it('buys one while every truck is out and the stock is full, at the price of a supply truck; nobody else does', () => {
    const { w, lead } = duelWorld();
    const foe = w.factions[1];
    const def = w.data.units.get('supply_truck')!;
    for (const f of [lead, foe]) { f.p = LIFT.truckStockP + 500; f.m = LIFT.truckStockM + 500; }
    expect(buyTrucks(w, lead)).toBe(false); // trucks free
    const far = { x: w.hqPos(1).x, z: w.hqPos(1).z };
    const us = Array.from({ length: liftCapacity(w) }, () => w.spawnUnit(0, 'infantry', w.cityOf(0).exit, lead.fronts[0].id));
    lead.fronts[0].front = far;
    for (const u of us) expect(offerLift(w, u)).toBe(true);
    expect(liftTrucksFree(w, 0)).toBe(0);
    const p = lead.p;
    expect(buyTrucks(w, lead)).toBe(true);
    expect(lead.p).toBe(p - def.costP);
    expect(liftTrucksFree(w, 0)).toBe(1);
    expect(buyTrucks(w, foe)).toBe(false);
    offerLift(w, w.spawnUnit(0, 'infantry', w.cityOf(0).exit, lead.fronts[0].id));
    lead.p = LIFT.truckStockP - 1;
    expect(buyTrucks(w, lead)).toBe(false);
    lead.p = LIFT.truckStockP;
    PRESS_AB.trucks = false;
    expect(buyTrucks(w, lead)).toBe(false);
  });
});

describe('5.1 roaming bodies', () => {
  it('only units outside the home radius roam; units within linkM form one body', () => {
    const { w, trail } = duelWorld();
    const hq = w.hqPos(1);
    const us = rifles(w, trail).slice(0, 6);
    expect(us.length).toBe(6);
    for (const u of w.unitsOf(1)) if (!u.fixed) u.pos = { ...hq };
    place(w, us.slice(0, 3), toward(w, 1500));
    place(w, us.slice(3), toward(w, 2300));
    const r = roamers(w, 0, 1, 1000);
    expect(new Set(r.map((u) => u.id))).toEqual(new Set(us.map((u) => u.id)));
    expect(groupUnits(r).map((g) => g.length)).toEqual([3, 3]);
  });

  it('a moving body is met ahead on its way, a still one where it stands, one that cannot be caught at its goal', () => {
    const pos = { x: 0, z: 0 };
    const vel = { x: 2, z: 0 };
    const p = interceptPoint({ x: 600, z: 300 }, 5, pos, vel, { x: 1000, z: 0 });
    expect(p.x).toBeGreaterThan(100);
    expect(p.x).toBeLessThan(1000);
    expect(dist({ x: 600, z: 300 }, p) / 5).toBeLessThanOrEqual(p.x / 2);
    expect(interceptPoint({ x: 600, z: 300 }, 5, pos, { x: 0, z: 0 }, null)).toEqual(pos);
    expect(interceptPoint({ x: -3000, z: 0 }, 2, pos, vel, { x: 400, z: 0 })).toEqual({ x: 400, z: 0 });
  });

  it('its probable goal is a place ahead that is not its own', () => {
    const { w } = duelWorld();
    const o = w.objectives.find((x) => x.owner !== 1)!;
    const from = { x: o.pos.x - 200, z: o.pos.z };
    expect(likelyGoal(w, 1, from, { x: 2, z: 0 })).not.toBeNull();
    expect(likelyGoal(w, 1, from, { x: 0, z: 0 })).toBeNull();
  });
});

describe('5.1 hunt', () => {
  function huntWorld(prey: number): { w: World; lead: Faction; target: Unit[]; hunters: Unit[] } {
    const { w, lead, trail } = duelWorld();
    for (const u of w.unitsOf(1)) if (!u.fixed) u.pos = { ...w.hqPos(1) };
    const target = rifles(w, trail).slice(0, prey);
    place(w, target, toward(w, 1700));
    const hunters = rifles(w, lead);
    place(w, hunters, toward(w, 2300));
    return { w, lead, target, hunters };
  }

  it('sends a group worth 1.5 x the body, not more than one unit over', () => {
    const { w, lead, target } = huntWorld(2);
    onThink(w, lead, HUNT.thinkS, () => thinkRoamHunt(w, lead));
    const sent = w.unitsOf(0).filter(roamHunter);
    expect(roamBodies(lead)).toHaveLength(1);
    expect(sum(sent)).toBeGreaterThanOrEqual(HUNT.ratio * sum(target));
    expect(sum(sent) - Math.max(...sent.map(unitValue))).toBeLessThan(HUNT.ratio * sum(target));
    expect(roamHuntDuty(w, sent[0])).toBe(true);
    expect(sent[0].status).toBe('status.hunting');
  });

  it('sends nobody when it cannot send enough, and nobody with the switch off', () => {
    const { w, lead } = huntWorld(2);
    for (const u of w.unitsOf(0)) u.lastFiredAt = w.time; // all in a fight
    onThink(w, lead, HUNT.thinkS, () => thinkRoamHunt(w, lead));
    expect(w.unitsOf(0).filter(roamHunter)).toHaveLength(0);
    for (const u of w.unitsOf(0)) u.lastFiredAt = -100;
    HUNT_AB.on = false;
    onThink(w, lead, HUNT.thinkS, () => thinkRoamHunt(w, lead));
    expect(w.unitsOf(0).filter(roamHunter)).toHaveLength(0);
  });

  it('hunters return to the line when the body is home', () => {
    const { w, lead, target } = huntWorld(2);
    onThink(w, lead, HUNT.thinkS, () => thinkRoamHunt(w, lead));
    const sent = w.unitsOf(0).filter(roamHunter);
    expect(sent.length).toBeGreaterThan(0);
    for (const u of target) u.pos = { ...w.hqPos(1) };
    onThink(w, lead, HUNT.thinkS, () => thinkRoamHunt(w, lead));
    expect(sent.every((u) => u.opRole === 'line' && !roamHunter(u))).toBe(true);
  });
});

describe('5.1 exit blocks', () => {
  it('crossing: where a way into the capital last enters the circle', () => {
    expect(crossing([{ x: 1000, z: 0 }, { x: 0, z: 0 }], { x: 0, z: 0 }, 400)).toEqual({ x: 400, z: 0 });
    expect(crossing([{ x: 300, z: 0 }, { x: 0, z: 0 }], { x: 0, z: 0 }, 400)).toBeNull();
  });

  it('exits lie on the circle, apart from each other, at most maxPosts', () => {
    const { w } = duelWorld();
    const posts = exitPosts(w, 1, 1000);
    expect(posts.length).toBeGreaterThan(0);
    expect(posts.length).toBeLessThanOrEqual(BLOCK.maxPosts);
    for (const p of posts) expect(Math.abs(dist(p.pos, w.hqPos(1)) - 1000)).toBeLessThan(10);
    for (const a of posts) for (const b of posts) if (a !== b) expect(dist(a.pos, b.pos)).toBeGreaterThanOrEqual(BLOCK.mergeM);
  });

  it('the pressing side mans them across the way; the other side and the switch off do not', () => {
    const { w, lead, trail } = duelWorld();
    for (const u of w.unitsOf(1)) if (!u.fixed) u.pos = { ...w.hqPos(1) };
    place(w, rifles(w, lead), toward(w, 2000));
    BLOCK_AB.on = false;
    onThink(w, lead, BLOCK.thinkS, () => thinkExitBlock(w, lead));
    expect(w.unitsOf(0).filter(exitBlocker)).toHaveLength(0);
    BLOCK_AB.on = true;
    onThink(w, trail, BLOCK.thinkS, () => thinkExitBlock(w, trail));
    expect(w.unitsOf(1).filter(exitBlocker)).toHaveLength(0);
    onThink(w, lead, BLOCK.thinkS, () => thinkExitBlock(w, lead));
    const men = w.unitsOf(0).filter(exitBlocker);
    expect(men.length).toBeGreaterThan(0);
    expect(men.every((u) => blockPosts(lead).some((p) => dist(p.pos, u.opTarget!) < 150))).toBe(true);
  });

  it('slots stand abreast, square to the capital', () => {
    const [a, b] = [0, 1].map((i) => blockSlot({ x: 1000, z: 0 }, { x: 0, z: 0 }, i, 2));
    expect(dist(a, b)).toBeCloseTo(BLOCK.gapM, 5);
    expect(a.x).toBeCloseTo(b.x, 5);
  });
});

describe('5.1 storm wave ends on losses', () => {
  function waveWorld(): { w: World; lead: Faction; s: Front; wave: Unit[] } {
    const { w, lead } = duelWorld();
    const s = lead.fronts[0];
    for (const x of lead.fronts) x.targetCity = null;
    Object.assign(s, { targetCity: 1, targetPos: { ...w.hqPos(1) }, targetObjective: null, op: 'siege', opLocked: true, opPhase: 'assault', posture: 'assault' });
    s.order = { ...s.order, kind: 'attack', manual: false };
    const us = frontUnits(w, 0, s.id);
    for (const u of us) { u.behavior = 'advance'; u.opRole = 'line'; }
    const wave = us.filter(assemblyLiner);
    place(w, wave, toward(w, DUEL_STORM.minR), 4);
    assemblyPlan(w, lead, s, wave);
    startWave(w, s, wave);
    return { w, lead, s, wave };
  }

  it('members busy elsewhere for a while stay in the wave; off, the wave is spent', () => {
    for (const on of [true, false]) {
      DUEL_WAVE_AB.on = on;
      const { w, lead, s, wave } = waveWorld();
      const n = assemblyView(s)!.wave;
      expect(n).toBeGreaterThan(3);
      for (const u of wave.slice(1)) u.opRole = 'maneuver';
      // The rest of the front is out of reach, so no new wave forms at once.
      assemblyPlan(w, lead, s, wave.filter(assemblyLiner));
      expect(assemblyView(s)!.wave).toBe(on ? n : 0);
    }
  });

  it('no occupation party is drawn from a released wave', () => {
    const { w, lead, wave } = waveWorld();
    expect(inStormWave(w, lead, wave[0])).toBe(true);
    DUEL_WAVE_AB.on = false;
    expect(inStormWave(w, lead, wave[0])).toBe(false);
  });

  it('dead and retreating members leave it, and a wave below spentShare is over', () => {
    const { w, lead, s, wave } = waveWorld();
    const n = assemblyView(s)!.wave;
    wave[0].behavior = 'retreat';
    assemblyPlan(w, lead, s, wave.filter(assemblyLiner));
    expect(assemblyView(s)!.wave).toBe(n - 1);
    for (const u of wave.slice(1)) u.behavior = 'retreat';
    assemblyPlan(w, lead, s, []);
    expect(assemblyView(s)!.wave).toBe(0);
  });
});
