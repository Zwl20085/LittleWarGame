import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { DEFENCE, DEFENCE_AB, pressLevel, threatAsksDemolition, threatLevel, threatsOf } from '../src/sim/defenceTable';
import { converging } from '../src/sim/defence';
import { extendAxis, openAxisTask, planParties, standRing, stepAxisTasks } from '../src/sim/drawnAxis';
import { planParty } from '../src/sim/fronts';
import { POCKET_CMD, breakoutDue, reliefComing, ringR, thinkPockets } from '../src/sim/pocketCommand';
import { AXES, PINCER, frontMayAttack, openPincer, openSingle, splitArms, thinkAxes } from '../src/sim/sectorAxis';
import { SECTOR_AB, SECTOR_COUNT, SECTORS } from '../src/sim/sectorTable';
import { attackForce, sectorsOf, thinkSectors, type Sector } from '../src/sim/sectors';
import type { Pocket } from '../src/sim/supplyField';
import type { Match } from '../src/sim/sim';
import type { Faction, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 P1, second file (docs/AI_DESIGN.md section 7): the rungs of the defender's ladder that had no test (the
 * counter-stroke, the trade of space, the refused flank, the pincer seen and the salient taken out, the demolition
 * hook), the pincer's states and its abort, and operations group 3 (pinning attack, rings, exploitation, pincer by
 * converging direction, the pocket's all-round defence and break-out). The map of ops60.test.ts.
 */
const data = loadGameData();
/** (the table is read-only to the compiler; the lab's --set writes it the same way) */
const TUNE = DEFENCE as { frontsHoldByPress: boolean; pressPocketMaxShare: number; pressInShare: number; pressArmyShare: number };
const W = 4000;
const D = 1600;
const ZS = [200, 600, 1000, 1400];
const places: LabPlace[] = [
  ...ZS.map((z, i): LabPlace => ({ id: `w${i}`, pos: { x: 1700, z }, kind: 'town', owner: 0 })),
  ...ZS.map((z, i): LabPlace => ({ id: `e${i}`, pos: { x: 2300, z }, kind: 'town', owner: 1 })),
];
const def = labMap({ id: 'lab_ops_b', width: W, depth: D, capitals: [{ x: 60, z: D / 2 }, { x: W - 60, z: D / 2 }], places, roads: [], rivers: [] });

function field(): { match: Match; world: World; f: Faction } {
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
const look = (world: World, f: Faction): readonly Sector[] => {
  if (f.command.sectors) f.command.sectors.cutAt = 0;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const again = (world: World, f: Faction, s: number = SECTORS.contactEveryS + 1): readonly Sector[] => {
  world.tick += s * world.tickHz;
  thinkSectors(world, f);
  return sectorsOf(f);
};
const nearest = (list: readonly Sector[], z: number): Sector => list.reduce((best, x) => (Math.abs(x.mid.z - z) < Math.abs(best.mid.z - z) ? x : best));
const taskOf = (f: Faction, id: number) => f.command.tasks.list.find((t) => t.id === id)!;
const put = (world: World, us: readonly Unit[], p: V2): void => { us.forEach((u, i) => { u.pos.x = p.x + ((i % 5) - 2) * 10; u.pos.z = p.z + (Math.floor(i / 5) - 1) * 10; }); world.spatial.rebuild(world.aliveUnits); };
const axisStep = (world: World, f: Faction, s = 2): void => { world.tick += s * world.tickHz; stepAxisTasks(world, f); };

afterEach(() => {
  Object.assign(SECTOR_AB, { on: true, axes: true, pincer: true, oneChooser: true, shoulders: true, pin: true, rings: true, exploit: true, pockets: true });
  DEFENCE_AB.on = true;
  TUNE.frontsHoldByPress = true;
});

/** A confirmed threat opposite the sector at `z`, then a penetration: the sector has given way `back` m and the mass stands inside our line. */
function penetrate(world: World, f: Faction, zs: readonly number[], n: number, back = 225): { secs: Sector[]; foes: Unit[][] } {
  const list = look(world, f);
  const secs = zs.map((z) => nearest(list, z));
  const foes = secs.map((s) => blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, n));
  again(world, f);
  again(world, f, DEFENCE.sustainS + 2);
  secs.forEach((s, k) => { put(world, foes[k], { x: s.mid.x - 60, z: s.mid.z }); s.shiftM = -back; s.fellAt = world.time; s.holdUntil = world.time + 300; });
  again(world, f);
  return { secs, foes };
}

describe("the defender's ladder: the rungs that had no test", () => {
  it('refused flank: the neighbours of a sector that gave way become its shoulders and bend their inner ends back', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const { secs: [s] } = penetrate(world, f, [800], 12);
    const list = sectorsOf(f);
    const i = list.indexOf(s);
    const th = threatsOf(f)[0];
    expect(th.pocket).toEqual([s.id]);
    expect(th.shoulders).toEqual([list[i - 1].id, list[i + 1].id]);
    expect(th.depthM).toBeGreaterThan(100);
    expect(th.inPocket).toBeGreaterThan(0);
    // Each shoulder is marked with the threat and refuses its flank toward the pocket: opposite signs, at most refuseM.
    expect([list[i - 1].shoulder, list[i + 1].shoulder]).toEqual([th.id, th.id]);
    expect(list[i - 1].refuse).toBeGreaterThan(0);
    expect(list[i + 1].refuse).toBeLessThan(0);
    expect(Math.abs(list[i - 1].refuse)).toBeLessThanOrEqual(DEFENCE.refuseM);
    // A shoulder does not follow the centre back by more than its floor.
    expect(list[i - 1].shoulderFloor).toBeLessThan(list[i - 1].shiftM + 1);
    expect(list[i - 2].refuse).toBe(0);
  });

  it('counter-attack: the committed reserve strikes across the base of the pocket, from both shoulders when it has the units, under the plan-time contract', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    blob(world, 0, { x: 1450, z: 800 }, 6, 'medium_tank');
    const { secs: [s] } = penetrate(world, f, [800], 12);
    const d = f.command.defence!;
    const r = d.reserves.find((x) => x.units.length > 0)!;
    expect(r.state).toBe('counter');
    const strokes = [r.counterTask, r.counterTask2].filter((id) => id > 0).map((id) => taskOf(f, id));
    expect(strokes.length).toBe(2);
    expect(SECTOR_COUNT.counterPincerOpened).toBeGreaterThanOrEqual(1);
    for (const t of strokes) {
      expect(t).toMatchObject({ kind: 'axis', manual: false, mission: 'counter' });
      // (the contracted route is kept on the task: demolition and the supply rules read it)
      expect(t.route!.length).toBeGreaterThanOrEqual(2);
      // It ends on the base of the pocket, not beyond our old line.
      expect(Math.abs(t.pos!.z - s.mid.z)).toBeLessThan(s.lengthM);
      expect(t.pos!.x).toBeLessThan(s.mid.x + 60);
      const us = t.force!.map((id) => world.units.get(id)!);
      expect(us.length).toBeGreaterThanOrEqual(DEFENCE.counterSideMinUnits);
      expect(us.every((u) => u.intent?.owner === 'counter' && u.intent.missionId === t.id)).toBe(true);
    }
    // The two come from the two sides.
    expect(Math.sign(strokes[0].axis![0].z - s.mid.z)).not.toBe(Math.sign(strokes[1].axis![0].z - s.mid.z));
    // It is not the HQ's own axis: thinkAxes does not recall it for the threat.
    thinkAxes(world, f);
    expect(strokes.every((t) => t.state !== 'failed')).toBe(true);
    // The pocket is gone (the mass is destroyed): the strokes are recalled, the reserve is the reserve again.
    for (const u of world.unitsOf(1)) u.hp = 0;
    world.removeDead?.();
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    again(world, f, DEFENCE.clearS + DEFENCE.counterMinS + 2);
    again(world, f);
    expect(r.state).not.toBe('counter');
  });

  it('trade of space: a threat beyond holding (level 3) that has stood tradeS takes its front back one line, once per tradeEveryS', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const { secs: [s] } = penetrate(world, f, [800], 30);
    const d = f.command.defence!;
    again(world, f);
    const th = threatsOf(f)[0];
    expect(th.level).toBe(3);
    expect(d.trades).toBe(0);
    const before = s.shiftM;
    again(world, f, DEFENCE.tradeS + 2);
    expect(d.trades).toBe(1);
    expect(SECTOR_COUNT.tradeSpace).toBeGreaterThanOrEqual(1);
    expect(DEFENCE.tradeStepsM).toContain(before - s.shiftM);
    expect(s.fellAt).toBe(world.time);
    expect(s.refuse).toBe(0);
    // Its squads go back with a withdraw intent (they do not stop to fight on the way).
    const mine = world.unitsOf(0).filter((u) => u.taskId === s.taskId && u.intent?.owner === 'sector');
    expect(mine.length).toBeGreaterThan(0);
    expect(mine.every((u) => u.intent!.stance === 'withdraw' || dist(u.pos, u.intent!.goal) <= SECTORS.standM * 2)).toBe(true);
    // Not again at once.
    again(world, f, DEFENCE.tradeS + 2);
    expect(d.trades).toBe(1);
  });

  it('a pincer is seen (two penetrations on one line) and the salient between them is taken out before the neck closes; its way out is not blown meanwhile', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 40);
    const { secs, foes } = penetrate(world, f, [359, 1241], 10);
    const d = f.command.defence!;
    const list = sectorsOf(f);
    expect(threatsOf(f).length).toBe(2);
    expect(d.pincer).not.toBeNull();
    expect(d.pincersSeen).toBe(1);
    const between = list.slice(list.indexOf(secs[0]) + 1, list.indexOf(secs[1])).map((x) => x.id);
    expect(between.length).toBeGreaterThan(0);
    expect(d.pincer!.salient).toEqual(between);
    expect(d.pincer!.withdrawn).toBe(false);
    expect(d.noBlow).toEqual([]); // (no crossing on the salient's feed route on this map; with one, it is listed: defence.pincer)
    // The arms turn inward (each still in its own lanes): at the rate their heads close, the neck shuts before the
    // salient can walk out: out it goes now.
    put(world, foes[0], { x: secs[0].mid.x - 60, z: secs[0].mid.z + 80 });
    put(world, foes[1], { x: secs[1].mid.x - 60, z: secs[1].mid.z - 80 });
    again(world, f);
    expect(d.pincer!.closing).toBeGreaterThan(1);
    expect(d.pincer?.withdrawn ?? d.withdrawals > 0).toBe(true);
    expect(d.withdrawals).toBe(1);
    // (a sector an arm has turned into since the pincer was seen is still the salient's: it goes back with the rest)
    const out = d.pincer!.salient;
    expect(out).toEqual(between);
    const sal = sectorsOf(f).filter((x) => out.includes(x.id));
    expect(sal.every((x) => x.shiftM <= -SECTORS.shiftStepM && x.fellAt === world.time && x.refuse === 0)).toBe(true);
    expect(SECTOR_COUNT['salientWithdrawn:time']).toBeGreaterThanOrEqual(1);
    // Once: it does not go back again for the same pincer.
    again(world, f);
    expect(d.withdrawals).toBe(1);
    expect(d.noBlow).toEqual([]);
  });

  it('a sector that slid back without a fall-back of its own, with the enemy in the ground it left, is a pocket too (and gets its counter-stroke)', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    blob(world, 0, { x: 1450, z: 800 }, 6, 'medium_tank');
    const list = look(world, f);
    const s = nearest(list, 800);
    const foe = blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, 12);
    again(world, f);
    again(world, f, DEFENCE.sustainS + 2);
    // The mass walks in behind the line; nobody of ours is left on it: the sector slides back (no fellAt of its own).
    put(world, foe, { x: s.mid.x - 160, z: s.mid.z });
    for (const u of world.unitsOf(0)) if (Math.abs(u.pos.z - s.mid.z) < 120 && u.pos.x > s.mid.x - 320) { u.pos.x = s.mid.x - 420; }
    world.spatial.rebuild(world.aliveUnits);
    again(world, f);
    again(world, f);
    expect(s.shiftM).toBeLessThanOrEqual(-SECTORS.shiftStepM);
    expect(s.fellAt).toBeLessThan(0);
    const th = threatsOf(f).find((t) => t.sectors.includes(s.id))!;
    expect(th.pocket).toContain(s.id);
    expect(th.depthM).toBeGreaterThan(0);
  });

  it('pincer by converging direction: two heads that go toward each other; not two that go straight on or apart', () => {
    const a = { leadPos: { x: 1800, z: 400 }, headDir: Math.PI / 2 * 0.8 };
    const c = { leadPos: { x: 1800, z: 1200 }, headDir: -Math.PI / 2 * 0.8 };
    expect(converging(a, c)).toBe(true);
    // Straight on (both west): no. Apart: no. One only: no. No heading yet: no.
    expect(converging({ ...a, headDir: Math.PI }, { ...c, headDir: Math.PI })).toBe(false);
    expect(converging({ ...a, headDir: -Math.PI / 2 }, { ...c, headDir: Math.PI / 2 })).toBe(false);
    expect(converging(a, { ...c, headDir: Math.PI })).toBe(false);
    expect(converging(a, { leadPos: c.leadPos, headDir: undefined })).toBe(false);
    expect(DEFENCE.convergeDepthShare).toBeLessThan(1);
  });

  it('the demolition hook: a serious threat in a bridge\'s lane asks for it; never for the way out of a salient (noBlow)', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 30);
    const { secs: [s] } = penetrate(world, f, [800], 12);
    expect(threatsOf(f)[0].level).toBeGreaterThanOrEqual(DEFENCE.demolitionLevel);
    const at = { x: s.standMid.x + 40, z: s.standMid.z };
    expect(threatAsksDemolition(f, at)).toBe(true);
    expect(threatAsksDemolition(f, { x: at.x, z: at.z + DEFENCE.demolitionM + 400 })).toBe(false);
    f.command.defence!.noBlow = [{ x: at.x + 30, z: at.z }];
    expect(threatAsksDemolition(f, at)).toBe(false);
    f.command.defence!.noBlow = [];
    DEFENCE_AB.on = false;
    expect(threatAsksDemolition(f, at)).toBe(false);
  });
});

/** An ordered pincer on the open map: 12 a side from tails north and south of the middle, junction behind the enemy's middle towns. */
function pincer(world: World, f: Faction) {
  DEFENCE_AB.on = false;
  blob(world, 0, { x: 1550, z: 800 }, 40);
  look(world, f);
  const tails: [V2, V2] = [{ x: 1800, z: 300 }, { x: 1800, z: 1300 }];
  const arms = splitArms(attackForce(world, f), tails, 12);
  const op = openPincer(world, f, { junction: { x: 2300, z: 800 }, tails, arms }, true)!;
  const tasks = op.arms.map((id) => taskOf(f, id));
  return { op, arms, tasks, tails };
}
const ops = (world: World, f: Faction, s = 2): void => { axisStep(world, f, s); thinkAxes(world, f); };

describe('the pincer: states, abort, and what goes with it (operations group 3)', () => {
  it('forming -> breaking -> closing -> closed -> reducing; a pinning party on the face; on closure an inner and an outer ring; the rings stand down', () => {
    const { world, f } = field();
    const { op, arms, tasks, tails } = pincer(world, f);
    // THE PINNING ATTACK: a small standing party of foot, not of the arms, in front of the face between the tails.
    const pin = f.command.tasks.list.find((t) => t.pin)!;
    expect(pin).toMatchObject({ kind: 'axis', manual: false, shoulderOf: tasks[0].id, defensive: true });
    expect(pin.force!.length).toBeGreaterThanOrEqual(PINCER.pinMinUnits);
    expect(pin.force!.length).toBeLessThanOrEqual(PINCER.pinUnits);
    const armIds = new Set([...arms[0], ...arms[1]].map((u) => u.id));
    expect(pin.force!.some((id) => armIds.has(id))).toBe(false);
    expect(dist(pin.pos!, { x: 1800 + PINCER.pinFwdM, z: 800 })).toBeLessThan(30);
    expect(pin.route!.length).toBeGreaterThanOrEqual(2);
    // Forming: the arms wait for each other.
    put(world, arms[0], tails[0]);
    ops(world, f);
    expect(op.state).toBe('forming');
    expect(tasks[0].ready).toBe(true);
    expect(tasks[0].state).toBe('forming');
    put(world, arms[1], tails[1]);
    ops(world, f);
    ops(world, f);
    expect(tasks.every((t) => t.state === 'active')).toBe(true);
    expect(op.state).toBe('breaking');
    // Closing: both within closingM of the junction.
    put(world, arms[0], { x: 2300, z: 800 - PINCER.closingM + 60 });
    put(world, arms[1], { x: 2300, z: 800 + PINCER.closingM - 60 });
    ops(world, f);
    expect(op.state).toBe('closing');
    // Closed: the arms within linkM of each other.
    put(world, arms[0], { x: 2300, z: 800 - PINCER.linkM / 2 + 30 });
    put(world, arms[1], { x: 2300, z: 800 + PINCER.linkM / 2 - 30 });
    ops(world, f);
    expect(op.state).toBe('reducing');
    expect(op.closedAt).toBe(world.time);
    // THE RINGS: the first arm turns inward on the pocket as an assault; the second stands at the junction, a standing party of the first.
    const [inner, outer] = tasks;
    expect(inner.axis!.length).toBe(3);
    expect(inner.press).toBe(true);
    expect(inner.pos!.x).toBeLessThan(2300);
    expect(dist(inner.pos!, { x: (1800 + 1800 + 2300) / 3, z: 800 })).toBeLessThan(40);
    expect(inner.party!.posture).toBe('assault');
    expect(outer).toMatchObject({ shoulderOf: inner.id, defensive: true });
    expect([SECTOR_COUNT.ringInner, SECTOR_COUNT.ringOuter].every((n) => n >= 1)).toBe(true);
    planParties(world, f, planParty);
    expect(outer.party!.posture).toBe('hold');
    // The outer ring is never "done" while the inner one lives; the pinning party still stands.
    ops(world, f);
    expect([outer.state, pin.state].every((x) => x === 'active' || x === 'forming')).toBe(true);
    // Not reduced in reduceMaxS: the rings stand down, the operation is over, everybody is released.
    world.tick += PINCER.reduceMaxS * world.tickHz;
    f.command.sectors!.axisNextAt = world.time + 1e6; // (no new operation in this test)
    thinkAxes(world, f);
    expect(op.state).toBe('done');
    expect(SECTOR_COUNT.ringsStoodDown).toBeGreaterThanOrEqual(1);
    thinkAxes(world, f);
    expect([...arms[0], ...arms[1]].every((u) => !(u.intent?.owner === 'axis' && op.arms.includes(u.intent.missionId)))).toBe(true);
    expect(pin.state).toBe('failed'); // (ended with its arm)
    expect(world.unitsOf(0).some((u) => u.intent?.missionId === pin.id && u.intent.owner === 'axis')).toBe(false);
  });

  it('abort: one arm spent, the other goes on as a single axis; both spent, the operation fails and nothing new is planned for restS', () => {
    const { world, f } = field();
    const { op, arms, tasks, tails } = pincer(world, f);
    put(world, arms[0], tails[0]);
    put(world, arms[1], tails[1]);
    ops(world, f);
    ops(world, f);
    expect(op.state).toBe('breaking');
    for (const u of arms[1]) u.hp = 0;
    world.removeDead?.();
    ops(world, f);
    expect(tasks[1]).toMatchObject({ state: 'failed', reason: 'lost' });
    expect(op.kind).toBe('single');
    expect(SECTOR_COUNT.pincerToSingle).toBeGreaterThanOrEqual(1);
    expect(tasks[0].state).toBe('active');
    expect(arms[0].every((u) => u.intent?.owner === 'axis')).toBe(true);
    for (const u of arms[0]) u.hp = 0;
    world.removeDead?.();
    ops(world, f);
    expect(tasks[0].state).toBe('failed');
    expect(op.state).toBe('failed');
  });

  it('with the switches off: no pinning party, no rings', () => {
    const { world, f } = field();
    SECTOR_AB.pin = false;
    SECTOR_AB.rings = false;
    const { op, arms, tasks, tails } = pincer(world, f);
    expect(f.command.tasks.list.some((t) => t.pin)).toBe(false);
    put(world, arms[0], tails[0]);
    put(world, arms[1], tails[1]);
    ops(world, f);
    ops(world, f);
    put(world, arms[0], { x: 2300, z: 720 });
    put(world, arms[1], { x: 2300, z: 880 });
    ops(world, f);
    // (as before the rings: arms that reach a clear junction are done, and the operation with them)
    expect(['reducing', 'done']).toContain(op.state);
    expect(tasks[0].axis!.length).toBe(2);
    expect(tasks[1].shoulderOf).toBeUndefined();
  });
});

describe('breakthrough and exploitation (sectorAxis.exploit)', () => {
  it('an objective taken with mobile troops at hand: they go on, fast, to the next enemy place beyond; without them, or with the switch off, nothing', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    SECTOR_AB.pincer = false;
    const foot = blob(world, 0, { x: 1750, z: 600 }, 8);
    look(world, f);
    // An enemy town beyond the objective.
    const next = world.objectives.find((o) => o.owner === 1 && Math.abs(o.pos.z - 1000) < 1)!;
    const was = { ...next.pos };
    (next.pos as V2).x = 2800; (next.pos as V2).z = 650;
    const run1 = (withTanks: boolean, on: boolean): { done: boolean; ex: ReturnType<typeof taskOf> | undefined } => {
      SECTOR_AB.exploit = on;
      const op = openSingle(world, f, { x: 1800, z: 600 }, { x: 2300, z: 600 }, foot)!;
      const t = taskOf(f, op.arms[0]);
      const tanks = withTanks ? blob(world, 0, { x: 2240, z: 560 }, 4, 'medium_tank') : [];
      put(world, foot, { x: 1800, z: 600 });
      axisStep(world, f);
      put(world, foot, { x: 2300, z: 600 });
      axisStep(world, f);
      f.command.sectors!.axisNextAt = world.time + 1e6; // (no new operation of the HQ's own in this test)
      thinkAxes(world, f);
      const ex = f.command.tasks.list.find((x) => x.exploit && x.state !== 'failed' && x.state !== 'done');
      void tanks;
      return { done: t.state === 'done', ex };
    };
    const a = run1(false, true);
    expect(a.done).toBe(true);
    expect(a.ex).toBeUndefined();
    expect(SECTOR_COUNT['exploitRefused:noMobile']).toBeGreaterThanOrEqual(1);
    axisStep(world, f, 40);
    const b = run1(true, false);
    expect(b.ex).toBeUndefined();
    axisStep(world, f, 40);
    const c = run1(false, true); // (the tanks of the run before are still there)
    expect(c.done).toBe(true);
    expect(c.ex).toBeDefined();
    expect(c.ex).toMatchObject({ kind: 'axis', manual: false, press: true, tempo: 'fast' });
    expect(dist(c.ex!.pos!, { x: 2800, z: 650 })).toBeLessThan(60);
    const us = c.ex!.force!.map((id) => world.units.get(id)!);
    expect(us.length).toBeGreaterThanOrEqual(AXES.exploitMin);
    expect(us.every((u) => u.def.kind === 'vehicle' && u.intent?.owner === 'axis')).toBe(true);
    // Once per arm.
    const n = f.command.tasks.list.filter((x) => x.exploit).length;
    thinkAxes(world, f);
    expect(f.command.tasks.list.filter((x) => x.exploit).length).toBe(n);
    (next.pos as V2).x = was.x; (next.pos as V2).z = was.z;
  });
});

describe('a cut-off body acts as one (pocketCommand.ts)', () => {
  const pocket = (over: Partial<Pocket> & Pick<Pocket, 'units' | 'centre'>): Pocket => ({
    id: 7, subject: 0, since: 0, sealed: true, sealQuality: 1, cells: new Int32Array(0), edges: new Float32Array(0), armed: over.units.length, stockSp: 0,
    gapAt: null, reliefFrom: null, ...over,
  } as Pocket);

  it('the rule of the break-out: not without a way home; after waitS when nobody comes; while relief is coming only after waitMaxS', () => {
    const t = { ringSince: 100 };
    const home = { reliefFrom: { x: 1, z: 1 }, stockSp: 50 };
    expect(breakoutDue(100 + POCKET_CMD.waitMaxS + 1, t, { reliefFrom: null, stockSp: 0 }, false)).toBe(false);
    expect(breakoutDue(100 + POCKET_CMD.waitS - 1, t, home, false)).toBe(false);
    expect(breakoutDue(100 + POCKET_CMD.waitS, t, home, false)).toBe(true);
    expect(breakoutDue(100 + POCKET_CMD.waitS, t, home, true)).toBe(false);
    expect(breakoutDue(100 + POCKET_CMD.waitMaxS, t, home, true)).toBe(true);
    // Nothing to eat inside: sooner.
    expect(breakoutDue(100 + POCKET_CMD.starveS, t, { ...home, stockSp: 0 }, false)).toBe(true);
    expect(ringR(3)).toBe(POCKET_CMD.minR);
    expect(ringR(1000)).toBe(POCKET_CMD.maxR);
  });

  it('all-round defence, then the break-out through the gap toward the linked ground; relieved: the party ends', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    const us = blob(world, 0, { x: 2600, z: 800 }, 10);
    look(world, f);
    const centre = { x: 2600, z: 800 };
    const p = pocket({ units: us.map((u) => u.id), centre, gapAt: { x: 2350, z: 800 }, reliefFrom: { x: 2100, z: 800 }, stockSp: 50 });
    thinkPockets(world, f, [p]);
    const t = f.command.tasks.list.find((x) => x.pocketId === 7)!;
    expect(t).toMatchObject({ kind: 'axis', manual: false, mission: 'counter', state: 'active', defensive: true });
    expect(t.ring).toEqual({ centre, r: ringR(10) });
    expect(SECTOR_COUNT.pocketRing).toBeGreaterThanOrEqual(1);
    // ALL ROUND: every unit a place on the ring, facing outward, in every quarter; they are the pocket's (nobody else's).
    planParties(world, f, planParty);
    const quarters = new Set<number>();
    for (const u of us) {
      const it = u.intent!;
      expect(it).toMatchObject({ owner: 'counter', missionId: t.id, stance: 'hold' });
      expect(Math.abs(dist(it.goal, centre) - ringR(10))).toBeLessThan(25);
      const out = Math.atan2(it.goal.z - centre.z, it.goal.x - centre.x);
      expect(Math.cos(out - it.facing!)).toBeGreaterThan(0.9);
      quarters.add(Math.floor(((out + Math.PI * 2) % (Math.PI * 2)) / (Math.PI / 2)));
    }
    expect(quarters.size).toBe(4);
    expect(attackForce(world, f).some((u) => us.includes(u))).toBe(false);
    // It is a standing party: not done, not stalled.
    // (thinkAxes is not called here: it reads the real supply field, which knows no pocket on this map and would relieve the ring)
    axisStep(world, f, 30);
    expect(t.state).toBe('active');
    // A unit that comes into the pocket joins.
    const [late] = blob(world, 0, { x: 2620, z: 830 }, 1);
    world.tick += (POCKET_CMD.everyS + 1) * world.tickHz;
    thinkPockets(world, f, [{ ...p, units: [...p.units, late.id] }]);
    expect(t.force).toContain(late.id);
    expect(late.intent?.owner).toBe('counter');
    // Relief on its way (an own axis aimed at the gap): it waits.
    const helpers = blob(world, 0, { x: 1900, z: 800 }, 4);
    const help = openAxisTask(world, f, { points: [{ x: 1900, z: 800 }, { x: 2300, z: 800 }], unitIds: helpers.map((u) => u.id), manual: false });
    if (!help.ok) throw new Error(help.reason);
    expect(reliefComing(f, p, t.id)).toBe(true);
    world.tick += (POCKET_CMD.waitS + 5) * world.tickHz;
    thinkPockets(world, f, [p]);
    expect(t.ring).toBeDefined();
    // Nobody comes any more: it breaks out, as one assault at speed, through the gap to the linked ground.
    for (const u of helpers) u.hp = 0;
    world.removeDead?.();
    axisStep(world, f);
    expect(reliefComing(f, p, t.id)).toBe(false);
    world.tick += (POCKET_CMD.everyS + 1) * world.tickHz;
    thinkPockets(world, f, [p]);
    expect(t.ring).toBeUndefined();
    expect(t).toMatchObject({ breakout: true, press: true, tempo: 'fast', defensive: false, state: 'active' });
    expect(t.axis!.slice(-2).map((q) => [Math.round(q.x / 10) * 10, Math.round(q.z / 10) * 10])).toEqual([[2350, 800], [2100, 800]]);
    expect(dist(t.party!.targetPos, { x: 2350, z: 800 })).toBeLessThan(15);
    expect(t.party!.posture).toBe('assault');
    planParties(world, f, planParty);
    // (no enemy is known on this map: the planner puts the party's line on the point at once; with one it goes by pushes)
    expect(us.every((u) => u.intent?.owner === 'counter' && u.intent.tempo === 'fast' && dist(u.intent.goal, { x: 2350, z: 800 }) < 160)).toBe(true);
    // Through the gap: on to the linked ground; there it is done and the units are their fronts' again.
    put(world, [...us, late], { x: 2350, z: 800 });
    axisStep(world, f);
    expect(dist(t.party!.targetPos, { x: 2100, z: 800 })).toBeLessThan(15);
    put(world, [...us, late], { x: 2100, z: 800 });
    axisStep(world, f);
    expect(t.state).toBe('done');
    expect(us.every((u) => !u.intent)).toBe(true);
  });

  it('a ring whose pocket is gone is relieved; a pocket too small, not sealed, or with the switch off, gets no party; the player\'s own units are left alone', () => {
    const { world, f } = field();
    DEFENCE_AB.on = false;
    const us = blob(world, 0, { x: 2600, z: 800 }, 6);
    look(world, f);
    const p = pocket({ units: us.map((u) => u.id), centre: { x: 2600, z: 800 } });
    thinkPockets(world, f, [{ ...p, sealed: false, since: world.time - POCKET_CMD.leakyAfterS + 5 }]); // (leaky, and only just: not yet)
    thinkPockets(world, f, [{ ...p, units: p.units.slice(0, 2) }]);
    expect(f.command.tasks.list.some((x) => x.pocketId !== undefined)).toBe(false);
    us[0].manual = { type: 'hold', pos: { ...us[0].pos } };
    world.tick += (POCKET_CMD.everyS + 1) * world.tickHz;
    thinkPockets(world, f, [p]);
    const t = f.command.tasks.list.find((x) => x.pocketId === 7)!;
    expect(t.force!.length).toBe(5);
    expect(us[0].intent?.owner).not.toBe('counter');
    // No way home known: it stands, however long.
    world.tick += (POCKET_CMD.waitMaxS + 10) * world.tickHz;
    thinkPockets(world, f, [p]);
    expect(t.ring).toBeDefined();
    // The pocket is gone: relieved.
    world.tick += (POCKET_CMD.everyS + 1) * world.tickHz;
    thinkPockets(world, f, []);
    expect(t.state).toBe('failed');
    expect(SECTOR_COUNT.pocketRelieved).toBeGreaterThanOrEqual(1);
    expect(us.slice(1).every((u) => !u.intent)).toBe(true);
    void standRing; void extendAxis;
  });
});

describe('who may attack while a threat stands (group 2 tuning)', () => {
  it('an enemy mass in contact that neither outweighs us nor has broken in stops the fronts\' own planner, not the HQ\'s operations; a penetration stops both', () => {
    const { world, f } = field();
    blob(world, 0, { x: 1550, z: 800 }, 40);
    const list = look(world, f);
    const s = nearest(list, 800);
    const foe = blob(world, 1, { x: s.mid.x + 500, z: s.mid.z }, 8);
    again(world, f);
    again(world, f, DEFENCE.sustainS + 2);
    // It comes up to our line (in contact) without breaking in.
    put(world, foe, { x: s.mid.x + s.shiftM + DEFENCE.contactM - 30, z: s.mid.z });
    again(world, f);
    again(world, f);
    const th = threatsOf(f)[0];
    expect(th.contact).toBe(true);
    expect(th.pocket.length).toBe(0);
    expect(th.strength).toBeLessThan(th.ownAll * DEFENCE.outweighRatio);
    expect(threatLevel(f)).toBe(2);
    expect(pressLevel(f)).toBe(0);
    // The fronts do not attack on their own (level frontsHoldLevel), finish offensive included unless the side dwarfs its target.
    const front = f.fronts[0];
    // (DEFENCE.frontsHoldByPress, the whole-war round: the fronts read the same level as the HQ's operations, so a
    // line that merely stands opposite holds neither; the rule of group 2 is the switch off)
    expect(frontMayAttack(world, f, front)).toBe(true);
    TUNE.frontsHoldByPress = false;
    expect(frontMayAttack(world, f, front)).toBe(false);
    f.command.finishTarget = 1;
    f.command.finisher = true;
    f.command.finishArmyRatio = 1.0;
    expect(frontMayAttack(world, f, front)).toBe(false);
    f.command.finishArmyRatio = DEFENCE.finishHoldRatio + 0.1;
    expect(frontMayAttack(world, f, front)).toBe(true);
    f.command.finisher = false;
    f.command.finishTarget = -1;
    TUNE.frontsHoldByPress = true;
    // The HQ may still open an operation of its own.
    f.command.sectors!.axisNextAt = 0;
    thinkAxes(world, f);
    expect(f.command.tasks.list.some((t) => t.kind === 'axis' && t.manual === false && t.mission !== 'counter')).toBe(true);
    // The mass breaks in: now the HQ's own axes are held / recalled too.
    put(world, foe, { x: s.mid.x - 420, z: s.mid.z });
    s.shiftM = -300; s.fellAt = world.time; s.holdUntil = world.time + 300;
    again(world, f);
    expect(threatsOf(f)[0].pocket.length).toBeGreaterThan(0);
    expect(pressLevel(f)).toBeGreaterThanOrEqual(2);
    // Without the ladder only the one-chooser rule holds the fronts (the HQ's operation is alive); without that, nothing.
    DEFENCE_AB.on = false;
    expect(frontMayAttack(world, f, front)).toBe(false);
    SECTOR_AB.oneChooser = false;
    expect(frontMayAttack(world, f, front)).toBe(true);
  });
});
