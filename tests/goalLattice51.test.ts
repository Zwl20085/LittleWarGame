import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { bankNode, dryLine, GOAL_BANK_AB, nearestNode } from '../src/sim/goalLattice';
import { cutCrossing } from '../src/sim/bridgeCut';
import { ROUTE_TAIL_AB } from '../src/sim/routeTail';
import { createMatch } from '../src/sim/sim';
import { dist, type V2 } from '../src/sim/vec';

/** 5.1 the shared goal of a long route lies on the goal's own bank (goalLattice.ts). */
const river = (x: number): boolean => x > 100 && x < 120;
const self = (n: V2): V2 => n;

describe('lattice node on the goal\'s bank', () => {
  it('is the nearest node when no water lies between', () => {
    expect(bankNode({ x: 140, z: 10 }, self, river)).toEqual(nearestNode({ x: 140, z: 10 }));
    expect(bankNode({ x: 30, z: 10 }, self, river)).toEqual({ x: 0, z: 0 });
  });

  it('is the next node on the same bank when the nearest one is across the river', () => {
    const wet = (x: number): boolean => x > 130 && x < 145;
    const goal = { x: 150, z: 0 };
    expect(nearestNode(goal)).toEqual({ x: 128, z: 0 });
    expect(bankNode(goal, self, wet)).toEqual({ x: 256, z: 0 });
  });

  it('is none (the goal\'s own cell) when no node near has a dry line or a passable cell', () => {
    const goal = { x: 150, z: 0 };
    expect(bankNode(goal, self, (x) => Math.abs(x - 150) > 5)).toBeNull();
    expect(bankNode(goal, (n) => (n.x === 128 ? n : null), (x) => x > 130 && x < 145)).toBeNull();
  });

  it('keeps the nearest node for a goal in the water, and always with the switch off', () => {
    expect(bankNode({ x: 110, z: 0 }, self, river)).toEqual({ x: 128, z: 0 });
    GOAL_BANK_AB.on = false;
    try {
      expect(bankNode({ x: 150, z: 0 }, self, (x) => x > 130 && x < 145)).toEqual({ x: 128, z: 0 });
    } finally {
      GOAL_BANK_AB.on = true;
    }
  });

  it('samples a line finely enough to see a river', () => {
    expect(dryLine({ x: 0, z: 0 }, { x: 300, z: 0 }, river)).toBe(false);
    expect(dryLine({ x: 130, z: 0 }, { x: 300, z: 0 }, river)).toBe(true);
  });
});

describe('long route to a goal just past a river, the near bridge down (seed 11, west bank -> (2729, 1002))', () => {
  const world = createMatch(loadGameData(), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  cutCrossing(world, world.terrain.bridges.findIndex((b) => Math.hypot(b.x - 2704, b.z - 1246) < 5));
  const nav = world.nav(false, 35);
  const from = { x: 2552, z: 879 };
  const goal = { x: 2729, z: 1002 };
  const end = (): V2 => {
    const r = nav.pathByField(from, goal);
    if (!r.ok) throw new Error(r.reason);
    expect(r.partial).toBe(false);
    return r.points[r.points.length - 1];
  };

  it('ends at the goal, over a crossing', () => {
    expect(dist(end(), goal)).toBeLessThan(10);
  });

  it('ended on the wrong bank, reported complete, before', () => {
    GOAL_BANK_AB.on = false;
    ROUTE_TAIL_AB.on = false; // 5.2 (routeTail.ts) such a route no longer calls itself complete
    try {
      const e = end();
      expect(dist(e, goal)).toBeGreaterThan(30);
      expect(e.x).toBeLessThan(2700);
    } finally {
      GOAL_BANK_AB.on = true;
      ROUTE_TAIL_AB.on = true;
    }
  });
});
