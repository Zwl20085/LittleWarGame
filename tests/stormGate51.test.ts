import { describe, expect, it } from 'vitest';
import { CROSSING_GATE_AB, GATE } from '../src/sim/crossingGate';
import { gateCap, gated, STORM_GATE, STORM_GATE_AB, stormsCapital } from '../src/sim/stormGate';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 5.1 the crossing gate for storms on a capital only (stormGate.ts). */
const fronts = [{ id: 0, targetCity: 2, op: 'siege' }, { id: 1, targetCity: null, op: 'siege' }, { id: 2, targetCity: 2, op: 'frontal' }];
const world = { factions: [{ fronts }] } as unknown as World;
const unit = (frontId: number): Unit => ({ owner: 0, frontId }) as unknown as Unit;

describe('storm gate', () => {
  it('takes only fronts besieging a capital', () => {
    expect(fronts.map((s) => stormsCapital(s as never))).toEqual([true, false, false]);
    expect([0, 1, 2].map((k) => gated(world, unit(k)))).toEqual([true, false, false]);
    expect(stormsCapital(undefined)).toBe(false);
  });

  it('is off with its switch, and the gate of every front keeps its own pipeline', () => {
    const was = { storm: STORM_GATE_AB.on, all: CROSSING_GATE_AB.on };
    try {
      STORM_GATE_AB.on = false;
      expect(gated(world, unit(0))).toBe(false);
      CROSSING_GATE_AB.on = true;
      expect([0, 1, 2].every((k) => gated(world, unit(k)))).toBe(true);
      expect(gateCap()).toBe(GATE.approachCap);
      CROSSING_GATE_AB.on = false;
      expect(gateCap()).toBe(STORM_GATE.approachCap);
    } finally {
      STORM_GATE_AB.on = was.storm;
      CROSSING_GATE_AB.on = was.all;
    }
  });
});
