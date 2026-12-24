import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { marching } from '../src/sim/bypassTable';
import { extendAxis, openAxisTask, rerouteAxis, stepAxisTasks } from '../src/sim/drawnAxis';
import { HQ_OPS } from '../src/sim/hqOps';
import { frontMayAttack, routeContract, thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT } from '../src/sim/sectorTable';
import { thinkSectors } from '../src/sim/sectors';
import { taskOver } from '../src/sim/tasks';
import { TOW_AB } from '../src/sim/tow';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import type { V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: the defects the compatibility review of 49bad4a found in the operations layer. The contract prices each class
 * on its own grid and speed; a probe or a holding attack is not "done" on arrival and is never exploited; a party
 * does not stay `marching` past its waypoint; only main efforts make the fronts wait; standing parties end with
 * their arm whatever is switched on.
 */
const data = loadGameData();
const W = 3600;
const D = 1600;
const places: LabPlace[] = [
  { id: 'west', pos: { x: 900, z: 800 }, kind: 'town', owner: 0 },
  { id: 'mid', pos: { x: 1600, z: 800 }, kind: 'town', owner: 0 },
  { id: 'east', pos: { x: 3000, z: 800 }, kind: 'town', owner: 1 },
];
const flat = labMap({ id: 'lab_review', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: 1700, z: 800 }]], rivers: [] });
// A river down x = 2000 with one ford at z = 500 and no bridge (the road ends short of it).
const river = labMap({ id: 'lab_review_ford', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [[{ x: 40, z: 800 }, { x: 1700, z: 800 }]],
  rivers: [{ points: [{ x: 2000, z: -50 }, { x: 2000, z: D + 50 }], width: 40, fords: [{ x: 2000, z: 500 }] }] });

function field(def = flat): { match: Match; world: World; f: Faction } {
  const match = emptyMatch(data, def, places, 1, 300, 1);
  return { match, world: match.world, f: match.world.factions[0] };
}
function blob(world: World, owner: number, c: V2, n: number, id = 'infantry'): Unit[] {
  const front = world.factions[owner].fronts[0].id;
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) {
    const u = world.spawnUnit(owner, id, { x: c.x + ((i % 5) - 2) * 14, z: c.z + (Math.floor(i / 5) - 2) * 14 }, front);
    u.behavior = 'advance';
    out.push(u);
  }
  world.spatial.rebuild(world.aliveUnits);
  return out;
}
const count = (k: string): number => SECTOR_COUNT[k] ?? 0;

afterEach(() => {
  TOW_AB.on = true; SECTOR_AB.shoulders = true; SECTOR_AB.exploit = true; HQ_OPS.frontsWaitForMains = true;
  for (const k of Object.keys(SECTOR_COUNT)) delete SECTOR_COUNT[k];
});

describe('the plan-time contract prices each class by its own grid and speed (sectorAxis.routeContract)', () => {
  it('a gun towed is in time where a gun by hand is not; the slow class is left out, the plan stands', () => {
    const { world } = field();
    const inf = blob(world, 0, { x: 700, z: 800 }, 6);
    const gun = blob(world, 0, { x: 700, z: 860 }, 1, 'at_gun')[0];
    const tail = { x: 700, z: 800 };
    const head = { x: 1650, z: 800 };
    // towed: everybody, whichever unit is first in the list
    for (const force of [[gun, ...inf], [...inf, gun]]) {
      const con = routeContract(world, tail, head, force);
      expect(con.ok).toBe(true);
      expect(con.units.length).toBe(7);
    }
    // by hand the gun is too slow for 950 m: it is left out, the six squads go (before: the whole plan was `tooFar`)
    TOW_AB.on = false;
    const hand = 950 / Math.max(0.3, gun.def.speed);
    for (const force of [[gun, ...inf], [...inf, gun]]) {
      const con = routeContract(world, tail, head, force);
      expect(con.ok).toBe(true);
      expect(con.units.includes(gun)).toBe(hand <= 480);
      expect(con.units.length).toBe(hand <= 480 ? 7 : 6);
      expect(con.marchS).toBeLessThanOrEqual(480);
    }
    if (hand > 480) expect(count('contract:slowLeftOut')).toBe(2);
  });

  it('over a ford: the squads that wade go, the gun that cannot is left out, whichever is first in the list', () => {
    const { world } = field(river);
    const inf = blob(world, 0, { x: 1800, z: 500 }, 6);
    const gun = blob(world, 0, { x: 1800, z: 560 }, 1, 'at_gun')[0];
    const tail = { x: 1800, z: 500 };
    const head = { x: 2250, z: 500 };
    const a = routeContract(world, tail, head, [gun, ...inf]);
    const b = routeContract(world, tail, head, [...inf, gun]);
    for (const con of [a, b]) {
      expect(con.ok).toBe(true);
      expect(con.units.includes(gun)).toBe(false);
      expect(con.units.filter((u) => u.def.id === 'infantry').length).toBeGreaterThan(0);
    }
    expect(a.units.map((u) => u.id).sort()).toEqual(b.units.map((u) => u.id).sort());
  });
});

describe('a probe or a holding attack stands until its time is up (drawnAxis.stepTask, sectorAxis.exploit)', () => {
  it('it is not done on arrival, and a finished one is never followed by an exploitation', () => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1500, z: 800 }, 4);
    const tanks = blob(world, 0, { x: 1450, z: 700 }, 6, 'medium_tank');
    thinkSectors(world, f);
    const r = openAxisTask(world, f, { points: [{ x: 1500, z: 800 }, { x: 1750, z: 800 }], unitIds: us.map((u) => u.id), manual: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.task;
    t.holding = 'probe';
    t.holdUntil = world.time + 600;
    // the whole party stands on its point with no enemy near: an ordinary arm would be done
    for (let i = 0; i < 40; i++) {
      for (const u of us) { u.pos.x = 1750 + (u.id % 3) * 6; u.pos.z = 800 + (u.id % 2) * 6; }
      world.spatial.rebuild(world.aliveUnits);
      world.tick += world.tickHz * 2;
      stepAxisTasks(world, f);
    }
    expect(t.state).not.toBe('done');
    expect(taskOver(t)).toBe(false);
    // ended as done all the same (by hand): mobile troops stand near, an enemy place lies beyond: no exploitation
    t.state = 'done';
    f.directive = { ...f.directive, kind: 'offensive' };
    thinkAxes(world, f);
    expect(f.command.tasks.list.some((x) => x.exploit)).toBe(false);
    expect(count('exploitOpened')).toBe(0);
    // (it was not even considered: no refusal either; an ordinary arm that is done is)
    expect(Object.keys(SECTOR_COUNT).filter((k) => k.startsWith('exploit')).length).toBe(0);
    t.holding = undefined;
    t.exploited = false;
    thinkAxes(world, f);
    expect(Object.keys(SECTOR_COUNT).filter((k) => k.startsWith('exploit')).length).toBeGreaterThan(0);
    expect(tanks.every((u) => u.intent?.owner !== 'axis' || f.command.tasks.list.find((x) => x.id === u.intent!.missionId)?.exploit !== true)).toBe(true);
  });
});

describe('a party marches without a contact line only to its waypoint (drawnAxis)', () => {
  it('a new objective, or the last leg, ends the march', () => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1500, z: 800 }, 8);
    const r = openAxisTask(world, f, { points: [{ x: 1500, z: 800 }, { x: 2200, z: 800 }], unitIds: us.map((u) => u.id), manual: false });
    expect(r.ok).toBe(true);
    if (!r.ok) return;
    const t = r.task;
    t.state = 'active';
    expect(rerouteAxis(world, f, t.id, { x: 1800, z: 1000 })).toBe(true);
    expect(marching.has(t.party!)).toBe(true);
    // sent on to a new objective while it marches to the waypoint: it takes up the contact on its way again
    extendAxis(world, f, t.id, { x: 2500, z: 800 });
    expect(marching.has(t.party!)).toBe(false);
    // and a party found marching on its last leg is put right at its next step
    marching.add(t.party!);
    t.leg = t.axis!.length - 1;
    stepAxisTasks(world, f);
    expect(marching.has(t.party!)).toBe(false);
  });
});

describe('who makes the fronts wait, and who ends with its arm (sectorAxis)', () => {
  it('a probe does not stop the ordinary fronts; a main effort does; a shoulder ends with its arm with the shoulders switched off', () => {
    const { world, f } = field();
    const us = blob(world, 0, { x: 1500, z: 800 }, 12);
    thinkSectors(world, f);
    f.autoCommand = true;
    const s = f.fronts[0];
    const probe = openAxisTask(world, f, { points: [{ x: 1500, z: 800 }, { x: 1750, z: 800 }], unitIds: us.slice(0, 3).map((u) => u.id), manual: false });
    expect(probe.ok).toBe(true);
    if (!probe.ok) return;
    probe.task.holding = 'probe';
    f.command.sectors!.opsUntil = 0;
    expect(frontMayAttack(world, f, s)).toBe(true);
    HQ_OPS.frontsWaitForMains = false;
    expect(frontMayAttack(world, f, s)).toBe(false);
    HQ_OPS.frontsWaitForMains = true;
    f.command.sectors!.opsUntil = 0;
    const main = openAxisTask(world, f, { points: [{ x: 1500, z: 700 }, { x: 2200, z: 700 }], unitIds: us.slice(3, 9).map((u) => u.id), manual: false });
    expect(main.ok).toBe(true);
    if (!main.ok) return;
    expect(frontMayAttack(world, f, s)).toBe(false);
    // a shoulder of the main effort; the arm ends; with the shoulders switched off the post is still stood down
    const sh = openAxisTask(world, f, { points: [{ x: 1500, z: 600 }, { x: 1700, z: 560 }], unitIds: us.slice(9).map((u) => u.id), manual: false, shoulderOf: main.task.id });
    expect(sh.ok).toBe(true);
    if (!sh.ok) return;
    main.task.state = 'failed';
    SECTOR_AB.shoulders = false;
    thinkAxes(world, f);
    expect(taskOver(sh.task)).toBe(true);
    expect(count('shoulderEnded')).toBe(1);
  });
});
