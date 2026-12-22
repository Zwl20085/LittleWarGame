import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ALERT_SPREAD, ALERT_SPREAD_AB, alertPlaces, alertPost, stays } from '../src/sim/alertSpread';
import { updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { sense } from '../src/sim/tacticsSense';
import { avoidTank } from '../src/sim/tacticsThreat';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';

/** 5.1 squads halted by an enemy tank spread out (alertSpread.ts). */
describe('who stays, where the others go', () => {
  it('the lowest ids stay, whoever asks', () => {
    const ids = [9, 3, 7, 1, 5];
    expect(ids.filter((id) => stays(id, ids, 2)).sort()).toEqual([1, 3]);
    expect(ids.every((id) => stays(id, ids, 5))).toBe(true);
  });

  it('no place is nearer the tank, and the first ones lie away from it on the nearest ring', () => {
    const from = { x: 200, z: 0 };
    const tank = { x: 0, z: 0 };
    const ps = alertPlaces(from, tank);
    expect(ps.length).toBeGreaterThan(20);
    expect(ps.every((p) => dist(p, tank) >= 200)).toBe(true);
    expect(ps[0].x).toBeCloseTo(200 + ALERT_SPREAD.radiiM[0]);
    expect(ps[0].z).toBeCloseTo(0);
  });
});

/** `n` squads halted by a tank in the village by the seed 11 home exit; the densest 40 m disc after 60 s. */
function halted(n: number, on: boolean): { disc: number; before: number; nearer: number } {
  ALERT_SPREAD_AB.on = on;
  const world = createMatch(loadGameData(), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  const c: V2 = { x: 2870, z: 1207 };
  for (const o of world.aliveUnits) if (dist(o.pos, c) < 900) o.hp = 0;
  world.removeDead();
  const nav = world.nav(false, 35);
  const us: Unit[] = [];
  for (let k = 0; k < n; k++) {
    const p = nav.nearestPassable({ x: c.x + ((k % 6) - 2.5) * 9, z: c.z + (Math.floor(k / 6) - 2.5) * 9 }, 30)!;
    const u = world.spawnUnit(0, 'infantry', p, world.factions[0].mainFront);
    u.cover = 2;
    us.push(u);
  }
  const tank = world.spawnUnit(1, 'medium_tank', nav.nearestPassable({ x: c.x - 180, z: c.z }, 40)!, world.factions[1].mainFront);
  world.spatial.rebuild(world.aliveUnits);
  const disc = (): number => Math.max(...us.map((a) => us.filter((b) => dist(a.pos, b.pos) <= 40).length));
  const before = disc();
  const d0 = us.map((u) => dist(u.pos, tank.pos));
  for (let i = 0; i < 60 * world.tickHz; i++) {
    world.tick++;
    world.spatial.rebuild(world.aliveUnits);
    for (const u of us) {
      if ((world.tick + u.id) % world.tickHz === 0) {
        u.cover = 2;
        avoidTank(world, u, { ...sense(world, u), tank, tankD: dist(u.pos, tank.pos) }, false);
      }
      updateMovement(world, u);
    }
  }
  return { disc: disc(), before, nearer: us.filter((u, k) => dist(u.pos, tank.pos) < d0[k] - 15).length };
}

describe('36 squads halted by a tank in one street', () => {
  it('spread to about keepN per 40 m disc, none toward the tank; as before with the switch off', () => {
    try {
      const off = halted(36, false);
      const on = halted(36, true);
      process.stdout.write(`ALERT SPREAD 36 squads: disc ${on.before} -> off ${off.disc}, on ${on.disc}\n`);
      expect(off.disc).toBeGreaterThan(28);
      expect(on.disc).toBeLessThanOrEqual(ALERT_SPREAD.keepN * 1.5);
      expect(on.nearer).toBe(0);
    } finally {
      ALERT_SPREAD_AB.on = true;
    }
  }, 120_000);

  it('a squad on its line slot, or in a small group, halts where it is', () => {
    const world = createMatch(loadGameData(), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
    const u = world.spawnUnit(0, 'infantry', { x: 2870, z: 1207 }, world.factions[0].mainFront);
    u.cover = 2;
    world.spatial.rebuild(world.aliveUnits);
    expect(alertPost(world, u, { x: 2700, z: 1207 }, { ...u.pos })).toBeNull();
  });
});
