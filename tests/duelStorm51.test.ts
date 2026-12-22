import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { closesIn, gatherStalled, regather, DUEL_STORM, DUEL_STORM_AB, duelAssemblyRadius, duelStormFront, grandFormed, grandReady, perimeterOf, everybodyIn, overruns, stormBound } from '../src/sim/duelStorm';
import { ASSEMBLY, assemblyLiner, assemblyPlan, assemblyRadius } from '../src/sim/frontAssembly';
import { moveScale } from '../src/sim/moveScale';
import { PRESS, PRESS_AB } from '../src/sim/press';
import { runOperation } from '../src/sim/doctrine';
import { frontUnits } from '../src/sim/fronts';
import { createMatch } from '../src/sim/sim';
import { assessFinisher, stormRing } from '../src/sim/storm';
import type { Faction, Front, Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 duel storm (src/sim/duelStorm.ts): the duel leader gathers outside the trailer's perimeter and storms on all fronts at once. */

const data = loadGameData();

function stormWorld(): { w: World; lead: Faction; trail: Faction; fronts: Front[] } {
  const { world: w } = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: true });
  const [lead, trail] = w.factions;
  lead.command.finishTarget = 1;
  trail.command.finishTarget = 0;
  lead.popPresent = 1200;
  trail.popPresent = 1000;
  assessFinisher(w, lead, 1000, new Map([[1, 1000]]));
  assessFinisher(w, trail, 1000, new Map([[0, 1000]]));
  const fronts = lead.fronts.slice(0, 2);
  for (const s of fronts) {
    s.targetCity = 1;
    s.targetPos = { ...w.hqPos(1) };
    s.targetObjective = null;
    s.op = 'siege';
    s.opLocked = true;
    s.opPhase = 'assault';
    s.posture = 'assault';
    s.order = { ...s.order, kind: 'attack', manual: false };
  }
  for (const s of lead.fronts.slice(2)) s.targetCity = null;
  return { w, lead, trail, fronts };
}

/** Put the units on a circle of radius r round the trailer's capital, on a narrow arc. */
function ringAt(w: World, us: readonly Unit[], r: number): void {
  const hq = w.hqPos(1);
  us.forEach((u, i) => { u.pos = { x: hq.x + Math.cos(i * 0.01) * r, z: hq.z + Math.sin(i * 0.01) * r }; u.behavior = 'advance'; });
  w.spatial.rebuild(w.aliveUnits);
}

afterEach(() => {
  DUEL_STORM_AB.on = true;
  PRESS_AB.mass = true;
  PRESS_AB.commit = true;
  PRESS_AB.close = true;
  PRESS_AB.stalled = true;
});

describe('5.1 duel storm', () => {
  it("only the duel leader's fronts on the trailer's capital, with the switch on", () => {
    const { w, lead, trail, fronts } = stormWorld();
    expect(duelStormFront(w, lead, fronts[0])).toBe(true);
    trail.fronts[0].targetCity = 0;
    expect(duelStormFront(w, trail, trail.fronts[0])).toBe(false);
    fronts[0].targetCity = null;
    expect(duelStormFront(w, lead, fronts[0])).toBe(false);
    fronts[0].targetCity = 1;
    DUEL_STORM_AB.on = false;
    expect(duelStormFront(w, lead, fronts[0])).toBe(false);
  });

  it('the assembly line lies standoffM outside the perimeter; off, at ASSEMBLY.capitalM', () => {
    const { w, lead, trail, fronts } = stormWorld();
    ringAt(w, w.unitsOf(trail.id).filter((u) => !u.fixed), 600);
    const p = perimeterOf(w, lead, 1);
    expect(p.value).toBeGreaterThan(0);
    expect(p.r).toBeCloseTo(600, 0);
    expect(duelAssemblyRadius(w, lead, 1)).toBeCloseTo(600 + DUEL_STORM.standoffM, 0);
    expect(assemblyRadius(w, lead, fronts[0])).toBeCloseTo(600 + DUEL_STORM.standoffM, 0);
    DUEL_STORM_AB.on = false;
    expect(assemblyRadius(w, lead, fronts[0])).toBe(ASSEMBLY.capitalM);
  });

  it('release rule: half the body present, at 0.8 x the defence or after maxWaitS', () => {
    expect(grandFormed(49, 100, 10, 9999)).toBe(false);
    expect(grandFormed(60, 100, 70, 0)).toBe(true);
    expect(grandFormed(60, 100, 90, 0)).toBe(false);
    expect(grandFormed(60, 100, 90, DUEL_STORM.maxWaitS)).toBe(true);
  });

  it('one front there alone does not go; with both there, both go in the same think', () => {
    PRESS_AB.mass = false; // DUEL_STORM's own release rule (the massed one: press51.test.ts)
    const { w, lead, trail, fronts } = stormWorld();
    for (const u of w.unitsOf(trail.id)) if (!u.fixed) u.hp = 0; // no field defence: only the body counts
    w.spatial.rebuild(w.aliveUnits);
    const liners = fronts.map((s) => frontUnits(w, lead.id, s.id));
    for (const us of liners) for (const u of us) { u.behavior = 'advance'; u.opRole = 'line'; }
    const [a, b] = liners.map((us) => us.filter(assemblyLiner));
    const [small, big, sa, sb] = a.length <= b.length ? [a, b, fronts[0], fronts[1]] : [b, a, fronts[1], fronts[0]];
    const valueOf = (us: readonly Unit[]): number => us.reduce((n, u) => n + u.def.costP + u.def.costM, 0);
    ringAt(w, small.slice(0, Math.max(4, Math.floor(small.length / 2))), DUEL_STORM.minR);
    expect(valueOf(small)).toBeLessThanOrEqual(valueOf(big) * 1.5);
    expect(assemblyPlan(w, lead, sa, small)!.gathering).toBe(true);
    expect(grandReady(w, lead, 1, assemblyLiner)).toBe(false);
    ringAt(w, [...small, ...big], DUEL_STORM.minR);
    expect(assemblyPlan(w, lead, sa, small)!.gathering).toBe(false);
    expect(assemblyPlan(w, lead, sb, big)!.gathering).toBe(false);
  });

  it('all-in: at a local superiority everybody at the line goes and the wave is not spent, until the edge is gone', () => {
    const { w, lead, trail, fronts } = stormWorld();
    const s = fronts[0];
    const us = frontUnits(w, lead.id, s.id);
    for (const u of us) { u.behavior = 'advance'; u.opRole = 'line'; }
    const foes = w.unitsOf(trail.id).filter((u) => !u.fixed && u.primary !== null && u.def.id !== 'supply_truck');
    const mine = us.filter(assemblyLiner);
    ringAt(w, mine, DUEL_STORM.minR);
    for (const u of foes) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(overruns(w, lead, trail.id)).toBe(true);
    expect(everybodyIn(w, lead, trail.id)).toBe(true);
    const plan = assemblyPlan(w, lead, s, mine)!;
    expect(plan.wave.size).toBe(mine.length);
    expect(plan.waiting.size).toBe(0);
    expect(stormBound(w, mine[0])).toBe(true);
    for (const u of mine.slice(1)) u.hp = 1; // far below spentShare
    expect(assemblyPlan(w, lead, s, mine)!.gathering).toBe(false);
    PRESS_AB.commit = false;
    expect(overruns(w, lead, trail.id)).toBe(false);
    expect(stormBound(w, mine[0])).toBe(false);
    expect(assemblyPlan(w, lead, s, mine.slice(0, 1))!.wave.size).toBe(0);
  });

  it('with everybody in, the storm closes on the capital all round it instead of stacking outward', () => {
    const { w, lead, trail, fronts } = stormWorld();
    const s = fronts[0];
    ringAt(w, w.unitsOf(lead.id).filter((u) => !u.fixed), 700);
    for (const u of w.unitsOf(trail.id)) if (!u.fixed) u.hp = 0;
    w.spatial.rebuild(w.aliveUnits);
    expect(everybodyIn(w, lead, trail.id)).toBe(true);
    const far = (): number => Math.max(...stormRing(w, lead.id, s, 48).map((p) => dist(p, s.targetPos)));
    const bearings = (): number => new Set(stormRing(w, lead.id, s, 48).slice(0, 4).map((p) => Math.sign(p.x - s.targetPos.x))).size;
    const closed = far();
    expect(closesIn(w, lead, s)).toBe(true);
    expect(bearings()).toBe(2);
    PRESS_AB.close = false;
    expect(closesIn(w, lead, s)).toBe(false);
    expect(far()).toBeGreaterThan(closed);
    // The capture zone is manned either way.
    expect(stormRing(w, lead.id, s, 48).some((p) => dist(p, s.targetPos) < w.data.rules.victory.command_radius_m)).toBe(true);
  });

  it('a gathering that stalls while we far outnumber them calls the encircling fronts, and keeps them', () => {
    const { w, lead, trail } = stormWorld();
    ringAt(w, w.unitsOf(trail.id).filter((u) => !u.fixed), 600);
    lead.popPresent = PRESS.stalledRatio * trail.popPresent;
    expect(gatherStalled(w, lead, trail.id)).toBe(false);
    w.tick += Math.ceil((PRESS.stalledS / moveScale(w) + 1) * 20);
    expect(gatherStalled(w, lead, trail.id)).toBe(true);
    regather(w, lead, trail.id);
    expect(gatherStalled(w, lead, trail.id)).toBe(true);
    PRESS_AB.stalled = false;
    expect(gatherStalled(w, lead, trail.id)).toBe(false);
    PRESS_AB.stalled = true;
    lead.popPresent = PRESS.stalledKeep * trail.popPresent - 1;
    expect(gatherStalled(w, lead, trail.id)).toBe(false);
  });

  it('no all-in against an equal or stronger garrison', () => {
    const { w, lead, trail } = stormWorld();
    ringAt(w, w.unitsOf(trail.id).filter((u) => !u.fixed), 600);
    expect(overruns(w, lead, trail.id)).toBe(false);
    expect(everybodyIn(w, lead, trail.id)).toBe(false);
  });

  it('the forced siege goes straight to its assault phase without a wave (gathering at the line)', () => {
    const { w, lead, fronts } = stormWorld();
    const s = fronts[0];
    s.opPhase = '';
    const us = frontUnits(w, lead.id, s.id);
    runOperation(w, lead, s, us);
    runOperation(w, lead, s, us);
    expect(s.opPhase).toBe('assault');
    expect(assemblyPlan(w, lead, s, us.filter(assemblyLiner))?.gathering ?? true).toBe(true);
    expect(dist(us[0].pos, w.hqPos(1))).toBeGreaterThan(DUEL_STORM.maxR);
  });
});
