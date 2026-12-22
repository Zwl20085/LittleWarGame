import { describe, expect, it } from 'vitest';
import { chargesFoe, CROWD_LIMITS, CROWD_LIMITS_AB, laneAcrossRiver, laneEndM } from '../src/sim/crowdLimits';
import { CORRIDOR } from '../src/sim/corridor';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

const squad = (id: number, x: number, over: Partial<Unit> = {}): Unit =>
  ({ id, hp: 100, pos: { x, z: 0 }, opRole: 'garrison', opObjective: 'obj_1', ...over }) as unknown as Unit;

describe('garrison charge cap', () => {
  const foe = { x: 0, z: 0 };
  const garrison = Array.from({ length: 38 }, (_, i) => squad(i + 1, 5 + i));

  it('sends only the nearest squads of a large garrison onto one intruder', () => {
    const going = garrison.filter((u) => chargesFoe(u, garrison, foe));
    expect(going.map((u) => u.id)).toEqual(garrison.slice(0, CROWD_LIMITS.chargeN).map((u) => u.id));
  });

  it('sends a small garrison whole', () => {
    const few = garrison.slice(0, 4);
    expect(few.every((u) => chargesFoe(u, few, foe))).toBe(true);
  });

  it('breaks ties by id and counts only living squads of the same garrison', () => {
    const same = [squad(1, 10), squad(2, 10), squad(3, 10)];
    expect(same.filter((u) => chargesFoe(u, same, foe, 2)).map((u) => u.id)).toEqual([1, 2]);
    const others = [squad(1, 1, { hp: 0 }), squad(2, 1, { opObjective: 'obj_2' }), squad(3, 1, { opRole: 'line' }), squad(4, 20)];
    expect(chargesFoe(others[3], others, foe, 1)).toBe(true);
  });
});

describe('storm lanes', () => {
  it('reach in closer on a capital under storm than on any other shared target', () => {
    expect(laneEndM({ targetCity: 2, op: 'siege' })).toBe(CROWD_LIMITS.stormLaneM);
    expect(laneEndM({ targetCity: 2, op: 'frontal' })).toBe(CORRIDOR.minRouteM);
    expect(laneEndM({ targetCity: null, op: 'siege' })).toBe(CORRIDOR.minRouteM);
  });

  it('end where they did with the switch off', () => {
    CROWD_LIMITS_AB.stormLane = false;
    try {
      expect(laneEndM({ targetCity: 2, op: 'siege' })).toBe(CORRIDOR.minRouteM);
    } finally {
      CROWD_LIMITS_AB.stormLane = true;
    }
  });

  it('are of no use with a river between the squad and its goal', () => {
    const world = { terrain: { groundAt: (x: number) => (x > 100 && x < 120 ? Ground.Water : Ground.Open) } } as unknown as World;
    expect(laneAcrossRiver(world, { x: 0, z: 0 }, { x: 300, z: 0 })).toBe(true);
    expect(laneAcrossRiver(world, { x: 0, z: 0 }, { x: 90, z: 0 })).toBe(false);
    CROWD_LIMITS_AB.dryLane = false;
    try {
      expect(laneAcrossRiver(world, { x: 0, z: 0 }, { x: 300, z: 0 })).toBe(false);
    } finally {
      CROWD_LIMITS_AB.dryLane = true;
    }
  });
});
