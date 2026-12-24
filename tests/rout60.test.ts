import { afterEach, describe, expect, it } from 'vitest';
import { makeArena } from '../scripts/lab/command/arena';
import { parseScenario } from '../scripts/lab/command/scenario';
import { loadGameData } from '../src/data';
import { crewStand, CREW_HOLD, CREW_HOLD_AB, mayWait, staysAtFront, takeStand } from '../src/sim/crewHold';
import { brokenPenalty, letsRun, restS, ROUT, ROUT_AB, runAway, scatterMul } from '../src/sim/routTactics';
import { caughtBroken } from '../src/sim/squadMorale';
import { noteBurst } from '../src/sim/tacticsFire';
import { routPoint } from '../src/sim/tacticsFallback';
import type { Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 6.0: how a broken squad gets away (routTactics.ts), and one owner of where a crew stands (crewHold.crewStand). */
const data = loadGameData();
function scene(d = 90): { w: World; u: Unit; foe: Unit; hq: { x: number; z: number } } {
  const army = (side: number) => ({ side, units: { infantry: 1 }, shape: 'line', at: { x: 0, z: 0 } });
  const w = makeArena(data, parseScenario({ id: 'rout', armies: [army(0), army(1)], armyScale: 6 }, data, 'test'), 1).world;
  const u = w.spawnUnit(0, 'infantry', { x: 1400, z: 700 }, w.factions[0].mainFront);
  const foe = w.spawnUnit(1, 'infantry', { x: 1400 + d, z: 700 }, w.factions[1].mainFront);
  for (const x of [u, foe]) x.y = w.terrain.heightAt(x.pos.x, x.pos.z);
  w.spatial.rebuild(w.aliveUnits);
  u.routing = true;
  u.hp = u.def.maxHp * 0.4;
  u.lastDamagedAt = w.time;
  u.suppression = 25;
  return { w, u, foe, hq: w.hqPos(0) };
}
const block = (w: World, sees: (bx: number, bz: number) => boolean): void => { w.terrain.los = (_ax, _ay, _az, bx, _by, bz) => sees(bx, bz); };
const saved = { ...ROUT_AB };
const crews = { ...CREW_HOLD_AB };
afterEach(() => { Object.assign(ROUT_AB, saved); Object.assign(CREW_HOLD_AB, crews); });

describe('a broken squad gets away (routTactics.ts)', () => {
  it('where nobody sees it, it lies down, and gets up when the fire has not lifted after lieS', () => {
    const { w, u, hq } = scene();
    block(w, () => false);
    runAway(w, u, hq);
    expect(u.moving).toBe(false);
    expect(u.groundUntil ?? 0).toBeGreaterThan(w.time);
    for (let i = 0; i <= ROUT.lieS + 1; i++) {
      w.tick += w.tickHz;
      u.lastDamagedAt = w.time;
      runAway(w, u, hq);
    }
    expect(u.dest).not.toBeNull();
  });

  it('in the open it runs for the near place that hides it, not nearer to the enemy', () => {
    const { w, u, foe, hq } = scene();
    block(w, (x, z) => !(x < 1385 && Math.abs(z - 700) < 40));
    runAway(w, u, hq);
    expect(u.dest).not.toBeNull();
    expect(u.dest!.x).toBeLessThan(1387);
    expect(dist(u.dest!, u.pos)).toBeLessThanOrEqual(ROUT.reachM + 5);
    expect(dist(u.dest!, foe.pos)).toBeGreaterThan(dist(u.pos, foe.pos));
  });

  it('it does not lie down under shells, nor with enemy foot close by', () => {
    const a = scene();
    block(a.w, () => false);
    noteBurst(a.w, { x: 1410, z: 700 });
    runAway(a.w, a.u, a.hq);
    expect(a.u.dest).not.toBeNull();
    const b = scene(ROUT.closeM - 5);
    block(b.w, () => false);
    runAway(b.w, b.u, b.hq);
    expect(b.u.dest).not.toBeNull();
  });

  it('switched off it goes straight to its rally point', () => {
    const { w, u, hq } = scene();
    block(w, () => false);
    ROUT_AB.on = false;
    runAway(w, u, hq);
    expect(u.dest).not.toBeNull();
    expect(dist(u.dest!, routPoint(w, u, hq))).toBeLessThan(45);
    expect([brokenPenalty(u), scatterMul(u), restS(u), letsRun(u)]).toEqual([0, 1, 0, false]);
  });

  it('it draws less fire and takes the share of a hit its strength leaves; a steady squad neither', () => {
    const { u, foe } = scene();
    expect(brokenPenalty(u)).toBe(ROUT.brokenPenalty);
    expect(scatterMul(u)).toBeCloseTo(0.4);
    u.hp = 1;
    expect(scatterMul(u)).toBe(ROUT.scatterMin);
    expect([brokenPenalty(foe), scatterMul(foe), letsRun(foe)]).toEqual([0, 1, false]);
  });

  it('steady enemy foot that gets to it still destroys it, at full harm', () => {
    const { w, u, foe } = scene(6);
    const hp = u.hp;
    foe.moraleState = 'normal';
    caughtBroken(w, u);
    expect(hp - u.hp).toBeGreaterThan(u.def.maxHp * 0.3);
  });
});

describe('one owner of where a crew stands (crewHold.crewStand)', () => {
  const gun = (): { w: World; g: Unit; foe: Unit } => {
    const { w, foe } = scene(200);
    const g = w.spawnUnit(0, 'at_gun', { x: 1400, z: 760 }, w.factions[0].mainFront);
    g.intent = { owner: 'sector', missionId: 1, goal: { x: 1400, z: 760 }, successM: 20, stance: 'hold', mayHalt: 'free', holdUntil: 0 } as Unit['intent'];
    w.spatial.rebuild(w.aliveUnits);
    return { w, g, foe };
  };
  it('the place it took for a sight line is kept while the mission keeps its post, and given up when the post moves', () => {
    const { g } = gun();
    expect(crewStand(g)).toEqual({ x: 1400, z: 760 });
    takeStand(g, { x: 1440, z: 760 });
    expect(crewStand(g)).toEqual({ x: 1440, z: 760 });
    g.intent!.goal = { x: 1400, z: 775 };
    expect(crewStand(g)).toEqual({ x: 1440, z: 760 });
    g.intent!.goal = { x: 1400, z: 900 };
    expect(crewStand(g)).toEqual({ x: 1400, z: 900 });
  });
  it('the fight near its post draws it, one far off does not; without a mission the front places it', () => {
    const { g } = gun();
    const near = { x: 1400 + CREW_HOLD.hotReachM - 10, z: 760 };
    expect(crewStand(g, near)).toEqual(near);
    expect(crewStand(g, { x: 1400 + CREW_HOLD.hotReachM + 10, z: 760 })).toEqual({ x: 1400, z: 760 });
    g.intent = undefined;
    expect(crewStand(g, near)).toBeNull();
  });
  it('a gun in contact is not sent home, and waits for a flank only hidden and not shot at', () => {
    const { w, g, foe } = gun();
    expect(staysAtFront(w, g)).toBe(true);
    foe.pos.x += 400;
    w.spatial.rebuild(w.aliveUnits);
    expect(staysAtFront(w, g)).toBe(false);
    expect([mayWait(true, false), mayWait(true, true), mayWait(false, false)]).toEqual([true, false, false]);
    CREW_HOLD_AB.open = false;
    expect(mayWait(false, true)).toBe(true);
  });
});
