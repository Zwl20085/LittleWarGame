import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch, step } from '../src/sim/sim';
import { thinkHighCommand } from '../src/sim/command';
import { HOME } from '../src/sim/homeguard';
import { HOME_RECALL, HOME_RECALL_AB, threatBy } from '../src/sim/homeForecast';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';
import { dist, headingTo } from '../src/sim/vec';

/** 5.1 timely recall (homeForecast.ts): fronts are recalled only for a threat that arrives before they could come back. */
function setup(): ReturnType<typeof createMatch> {
  const match = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true });
  for (let i = 0; i < 60 * match.world.tickHz; i++) {
    step(match);
    match.world.fx.length = 0;
  }
  return match;
}

/** An army of faction 1 worth >= `value` (3:1 infantry : medium tanks, or foot only), aimed at faction 0's capital, around `at`. */
function army(world: World, at: { x: number; z: number }, value: number, footOnly = false): Unit[] {
  const cost = (id: string): number => world.data.units.get(id)!.costP + world.data.units.get(id)!.costM;
  const n = 4 * Math.ceil(value / (3 * cost('infantry') + cost(footOnly ? 'infantry' : 'medium_tank')));
  return Array.from({ length: n }, (_, i) => {
    const p = world.terrain.freeNear({ x: at.x + (i % 8) * 7, z: at.z + Math.floor(i / 8) * 7 }, 40);
    const u = world.spawnUnit(1, i % 4 < 3 || footOnly ? 'infantry' : 'medium_tank', p, 0);
    u.spearhead = 'hq:0';
    return u;
  });
}

/** HQ thinks every 5 s without running the sim; the army closes in by `stepM` per think (toward the HQ). */
function thinks(world: World, units: Unit[], k: number, stepM: number): void {
  const f = world.factions[0];
  const hq = world.hqPos(0);
  for (let i = 0; i < k; i++) {
    for (const u of units) {
      const a = headingTo(u.pos, hq);
      u.pos = { x: u.pos.x + Math.cos(a) * stepM, z: u.pos.z + Math.sin(a) * stepM };
    }
    f.command.nextAt = 0;
    world.tick += Math.round((HOME.calmS / 6) * world.tickHz);
    thinkHighCommand(world, f);
  }
}

/** Point `d` m from faction 0's HQ toward its exit. */
function out(world: World, d: number): { x: number; z: number } {
  const hq = world.hqPos(0);
  const a = headingTo(hq, world.cityOf(0).exit);
  return world.terrain.freeNear({ x: hq.x + Math.cos(a) * d, z: hq.z + Math.sin(a) * d }, 80);
}

describe('timely home-defence recall (homeForecast.ts)', () => {
  afterEach(() => { HOME_RECALL_AB.on = true; });

  it('a strong army aimed at the capital ~15 min out raises the alarm but recalls no front (the pre-fix rule did)', () => {
    const run = (on: boolean): { active: boolean; recall: number; eta: number; far: number; scale: number } => {
      HOME_RECALL_AB.on = on;
      const { world } = setup();
      const f = world.factions[0];
      // Faction 1's field army is only this column (an overwhelming attacker would make the defence hopeless: no recall at all).
      for (const u of world.unitsOf(1)) if (!u.fixed) u.hp = 0;
      // The seed-3 case: a foot army ~1.5 km out walking in (ETA ~ 1000 s), forecast several times the garrison.
      const units = army(world, out(world, 1500), 6000, true);
      thinks(world, units, 6, 7);
      const ht = f.command.homeThreat;
      return { active: ht.active, recall: ht.recall.length, eta: ht.eta, far: threatBy(f, 300 / (world.data.moveScale ?? 1)), scale: world.data.moveScale ?? 1 };
    };
    const on = run(true);
    expect(on.active).toBe(true);
    expect(on.eta).toBeGreaterThan(600 / on.scale); // a walk: shorter by the movement scale
    expect(on.far).toBe(0);
    expect(on.recall).toBe(0);
    const off = run(false);
    expect(off.active).toBe(true);
    expect(off.recall).toBeGreaterThan(0);
  });

  it('a real raid 300 m out still recalls a front', () => {
    const { world } = setup();
    const f = world.factions[0];
    const units = army(world, out(world, 300), 3000);
    thinks(world, units, 3, 0);
    const ht = f.command.homeThreat;
    expect(ht.active).toBe(true);
    expect(ht.eta).toBeLessThan(HOME_RECALL.returnMarginS + 60);
    expect(ht.recall.length).toBeGreaterThan(0);
    // The threat ends: every recalled front is released at once (no calm period needed for the recall itself).
    for (const u of units) u.hp = 0;
    thinks(world, [], 1, 0);
    expect(ht.recall.length).toBe(0);
    expect(dist(world.hqPos(0), out(world, 300))).toBeGreaterThan(200);
  });
});
