import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type Area, type BattleGroup, type UnitTask } from '../src/sim/groups/contracts';
import { newPlanMemory } from '../src/sim/groups/forcePlan';
import { GROUP_LIFT_AB, LIFT, liftCapacity, liftSecond, liftTrucksFree, MOVE_LIFT, MOVE_LIFT_AB, offerLift } from '../src/sim/liftRide';
import { step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** Lift trucks under the battle groups (liftRide.ts): the counterpart of liftRide51, whose units are bound for a front. */
const data = loadGameData();
const places: LabPlace[] = [{ id: 'west', pos: { x: 700, z: 1500 }, kind: 'town', owner: 0 }, { id: 'east', pos: { x: 5300, z: 1500 }, kind: 'town', owner: 1 }];
const map = labMap({ id: 'lab_lift60', width: 6000, depth: 3000, capitals: [{ x: 60, z: 1500 }, { x: 5940, z: 1500 }], places, roads: [[{ x: 60, z: 1500 }, { x: 5940, z: 1500 }]], rivers: [] });
/** (Enough for a group: 13 trucks.) */
const SCALE = 10;
let match: Match;
let w: World;
const body = (owner: number, id: string, c: V2, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = w.spawnUnit(owner, id, { x: c.x + (i % 5) * 14, z: c.z + Math.floor(i / 5) * 14 }, w.factions[owner].fronts[0].id, {}); u.ammo = 1; return u; });
const spot = (x: number, z = 1500, r = 100): Area => ({ a: { x, z }, b: { x, z }, depthM: r });
const order = (u: Unit, x: number): void => { u.order6 = { groupId: 9001, role: 'line', purpose: 'hold', area: spot(x), facing: 0, revision: 1 } as UnitTask; };

beforeEach(() => {
  COMMAND6_AB.on = true;
  match = emptyMatch(data, map, places, SCALE, 900, 1);
  w = match.world;
});
afterEach(() => { COMMAND6_AB.on = false; MOVE_LIFT_AB.on = true; GROUP_LIFT_AB.on = false; });

describe('6.0 lift trucks', () => {
  it('a fresh squad rides when the ground its group gives it is far, wherever the middle of the group is; not when it is near', () => {
    const [far, near] = body(0, 'infantry', { x: 900, z: 1500 }, 2);
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, w.factions[0]);
    expect(dist(groupsOf(w, 0)[0].centre, far.pos)).toBeLessThan(100); // (founded where they stand)
    order(far, 900 + LIFT.minTripM + 100);
    order(near, 900 + LIFT.minTripM - 100);
    const free = liftTrucksFree(w, 0);
    expect([offerLift(w, far), offerLift(w, near)]).toEqual([true, false]);
    expect(liftTrucksFree(w, 0)).toBe(free - 1);
  });

  /** A group of `n` squads told to stand `m` metres east. */
  const marching = (n: number, m: number): BattleGroup => {
    body(0, 'infantry', { x: 900, z: 1500 }, n);
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, w.factions[0]);
    const g = groupsOf(w, 0)[0];
    setTask(w, g, { kind: 'hold', area: { a: { x: 900 + m, z: 1400 }, b: { x: 900 + m, z: 1600 }, depthM: 150 }, facing: 0, level: 1, byPlayer: true });
    return g;
  };
  const riders = (g: BattleGroup): number => g.members.filter((id) => w.unitAlive(id)?.liftRide).length;

  it('a group on a long march rides as a body or not at all: not a short one, not near the enemy, not without trucks for it', () => {
    const run = (n: number, m: number, foe = false, byPlayer = true, named = false): number => {
      const g = marching(n, m);
      MOVE_LIFT_AB.on = false;
      for (let k = 0; k < w.tickHz * 3; k++) step(match);
      MOVE_LIFT_AB.on = true;
      expect(g.exec!.phase).toBe('march');
      if (foe) body(1, 'infantry', { x: 1200, z: 1500 }, 1);
      w.spatial.rebuild(w.aliveUnits);
      w.tick = Math.ceil(w.tick / (w.tickHz * MOVE_LIFT.scanS)) * w.tickHz * MOVE_LIFT.scanS;
      if (!byPlayer) g.task!.byPlayer = false;
      if (named) (w.factions[0].forcePlan ??= newPlanMemory()).riders = [g.id];
      liftSecond(w);
      const got = riders(g);

      match = emptyMatch(data, map, places, SCALE, 900, 1);
      w = match.world;
      return got;
    };
    const cap = liftCapacity(w);
    expect(run(8, 2000)).toBe(8);
    expect(run(8, MOVE_LIFT.minTripM - 200)).toBe(0);
    expect(run(8, 2000, true)).toBe(0);
    // (the plan's own marches: on foot until riding pays, GROUP_LIFT_AB)
    expect(run(8, 2000, false, false)).toBe(0);
    expect(run(8, 2000, false, false, true)).toBe(8); // (… but for the groups it names)
    GROUP_LIFT_AB.on = true;
    expect(run(8, 2000, false, false)).toBe(8);
    GROUP_LIFT_AB.on = false;
    expect(cap).toBeGreaterThanOrEqual(8);
  });

  it('in the game: it keeps its trucks from leg to leg, is there in half the time of the march on foot, and gives them back', () => {
    const time = (ride: boolean): number => {
      MOVE_LIFT_AB.on = ride;
      const g = marching(6, 2000);
      const n = liftTrucksFree(w, 0);
      const first = [...g.members]; // (who is made meanwhile and joins it rides or walks for himself)
      const aboard = (): number => first.filter((id) => w.unitAlive(id)?.liftRide).length;
      let most = 0;
      let at = -1;
      for (let s = 0; s < 1500 && at < 0; s++) {
        for (let k = 0; k < w.tickHz; k++) step(match);
        most = Math.max(most, aboard());
        if (g.exec?.phase === 'stand') at = s;
      }
      expect(most).toBe(ride ? 6 : 0);
      expect(at).toBeGreaterThan(0);
      for (let k = 0; k < 90 * w.tickHz; k++) step(match); // (the last of them)
      for (let s = 0; s < 700; s++) { w.tick += w.tickHz; w.spatial.rebuild(w.aliveUnits); liftSecond(w); }
      const others = w.unitsOf(0).filter((u) => u.hp > 0 && u.liftRide).length;
      expect([aboard(), liftTrucksFree(w, 0) + others]).toEqual([0, n]);
      match = emptyMatch(data, map, places, SCALE, 900, 1);
      w = match.world;
      return at;
    };
    const foot = time(false);
    const truck = time(true);
    process.stdout.write(`LIFT60 2 km: on foot ${foot} s, by truck ${truck} s\n`);
    expect(truck).toBeLessThan(foot / 2);
  }, 200_000);
});
