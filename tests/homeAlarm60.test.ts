import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { thinkForce } from '../src/sim/groups/forcePlanInput';
import { dist, type V2 } from '../src/sim/vec';
import type { MatchConfig, Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/**
 * THE CAPITAL ALARM IN A WHOLE SIDE'S PLAN, on the two real maps (1v1 and four sides): the army is at the front, an enemy force marches on the
 * capital from the side where no stretch is held and can be there before help. It rings, part of the army comes home, the rest stays,
 * and it ends when the danger is gone. The race by itself: forcePlanInput60.test.ts.
 */
const data = loadGameData();

const scene = (mapId: MatchConfig['mapId'], factions: number): { w: World; hq: V2; put: (owner: number, c: V2, n: number) => Unit[]; think: () => void } => {
  const w = createMatch(data, { mapId, factions, infoMode: 'open', seed: 1, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
  w.tick = 300 * w.tickHz;
  const put = (owner: number, c: V2, n: number): Unit[] => {
    const out = Array.from({ length: n }, (_, i) => w.spawnUnit(owner, 'infantry', { x: c.x + (i % 5) * 12, z: c.z + Math.floor(i / 5) * 12 }));
    w.spatial.rebuild(w.aliveUnits);
    return out;
  };
  const think = (): void => { w.tick += w.tickHz; w.spatial.rebuild(w.aliveUnits); thinkGroups(w, w.factions[0]); thinkForce(w, w.factions[0]); };
  return { w, hq: { ...w.hqPos(0) }, put, think };
};

describe('a force that can be at the capital before help', () => {
  for (const [mapId, factions] of [['greystone_pinecreek', 2], ['four_cities', 4]] as const) {
    it(`${factions} sides: it rings, part of the army comes home and the rest stays, and it ends when the danger is gone`, () => {
      const { w, hq, put, think } = scene(mapId, factions);
      const f = w.factions[0];
      const east = hq.x < w.terrain.width / 2 ? 1 : -1;
      // (the army at the front; opposite it the enemy, as strong; a third side, where there is one, in its own base)
      for (const z of [-200, -100, 0, 100, 200]) { put(0, { x: hq.x + east * 420, z: hq.z + z }, 15); put(1, { x: hq.x + east * 720, z: hq.z + z }, 15); }
      if (factions > 2) put(2, w.hqPos(2), 40);
      for (let i = 0; i < 5; i++) think();
      const home = (): number => groupsOf(w, 0).filter((g) => g.task && dist(g.task.area.a, hq) < 50 && g.task.kind !== 'reserve').length;
      expect([f.command.homeThreat.alert, home()]).toEqual([false, 0]); // (his whole army known, a few hundred metres off: no alarm)
      const raid = put(1, { x: hq.x - 20, z: hq.z - 300 }, 20);
      const march = (heading: number): void => { for (const u of raid) { u.moving = true; u.heading = heading; } };
      march(Math.PI / 2);
      think();
      const all = groupsOf(w, 0).length;
      const n = home();
      expect(f.command.homeThreat.alert).toBe(true);
      expect(f.command.homeThreat.bearing).toBeCloseTo(-Math.PI / 2, 0);
      expect(n).toBeGreaterThan(0);
      expect(n).toBeLessThan(all / 2);
      // (enough: what comes home weighs what comes on, to within one squad)
      const homeMen = groupsOf(w, 0).filter((g) => f.forcePlan!.given[g.id] === 'hold:-1').reduce((x, g) => x + g.members.length, 0);
      expect(homeMen).toBeGreaterThanOrEqual(raid.length - 1);
      // turned away: over, and the groups are free again; the same when they are dead
      march(-Math.PI / 2);
      for (const u of raid) u.pos.z = hq.z - 330;
      think();
      expect(f.command.homeThreat.alert).toBe(false);
      march(Math.PI / 2);
      think();
      expect(f.command.homeThreat.alert).toBe(true);
      for (const u of raid) u.hp = 0;
      w.removeDead();
      think();
      expect(f.command.homeThreat.alert).toBe(false);
    });
  }
});
