import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { bankNode, dryLine, GOAL_BANK_AB, nearestNode } from '../src/sim/goalLattice';
import { cutCrossing, restoreCrossing } from '../src/sim/bridgeCut';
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

describe('long route to a goal just past a river, the near bridge down (seed 12)', () => {
  const world = createMatch(loadGameData(), { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 12, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  /**
   * 6.0: the scene is found, not written down (the wider rivers moved 5.1's points into the water, and fords are
   * stretches of river now): a bridge is cut; from 150 m before its near end to dry ground just past the far bank,
   * some way along the river, for a truck (foot troops wade the next fordable stretch: no long way round). The scene is
   * the first one where the route without the 5.1 fixes ends short of the goal and calls itself complete, and the last stretch from the
   * own bank's node is open. Where it is not (a bank too steep for a truck: 2 of 3 such places on the map before the four ring roads, 1 of 2
   * now) the route says that it is partial and the mover asks for the rest (routeTail.ts): never complete and short.
   */
  interface Scene { from: V2; goal: V2 }
  const route = (nav: ReturnType<typeof world.nav>, from: V2, goal: V2): V2 | null => {
    const r = nav.pathByField(from, goal);
    return r.ok && !r.partial ? r.points[r.points.length - 1] : null;
  };
  const find = (): Scene => {
    for (let bi = 0; bi < world.terrain.bridges.length; bi++) {
      const b = world.terrain.bridges[bi];
      const ca = Math.cos(b.angle);
      const sa = Math.sin(b.angle);
      const at = (a: number, l: number): V2 => ({ x: b.x + ca * a - sa * l, z: b.z + sa * a + ca * l });
      cutCrossing(world, bi);
      const nav = world.nav(true, 22);
      for (const side of [1, -1]) for (const lat of [120, -120, 220, -220]) {
        const from = nav.nearestPassable(at(-side * (b.length / 2 + 150), 0), 40);
        if (!from) continue;
        for (let a = b.length / 2 + 40; a < b.length / 2 + 100; a += 8) {
          const goal = at(side * a, lat);
          if (!nav.passable(goal) || nav.regionAt(goal) !== nav.regionAt(from)) continue;
          GOAL_BANK_AB.on = false;
          ROUTE_TAIL_AB.on = false;
          const before = route(nav, from, goal);
          GOAL_BANK_AB.on = true;
          ROUTE_TAIL_AB.on = true;
          if (before && dist(before, goal) > 30) {
            const now = nav.pathByField(from, goal);
            if (now.ok && !now.partial) {
              return { from, goal };
            }
          }
          break;
        }
      }
      restoreCrossing(world, bi);
    }
    throw new Error('no such scene on this map');
  };
  const scene = find();
  const nav = world.nav(true, 22);
  const { from, goal } = scene;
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
    } finally {
      GOAL_BANK_AB.on = true;
      ROUTE_TAIL_AB.on = true;
    }
  });
});
