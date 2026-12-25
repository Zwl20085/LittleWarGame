import { afterEach, describe, expect, it } from 'vitest';
import { ARBITER } from '../src/sim/crossingArbiter';
import { gated, STORM, STORM_GATE } from '../src/sim/stormGate';
import type { Unit } from '../src/sim/types';
import type { World } from '../src/sim/world';

/** 5.1 the crossing gate for storms on a capital only (stormGate.ts). */
describe('storm gate', () => {
  afterEach(() => { STORM.of = null; });

  it('takes only the units named as storming a capital; its cap is the arbiter\'s storm row', () => {
    const world = {} as World;
    const unit = (id: number): Unit => ({ id }) as unknown as Unit;
    expect(gated(world, unit(1))).toBe(false);
    STORM.of = (_w, u) => u.id === 1;
    expect([1, 2].map((id) => gated(world, unit(id)))).toEqual([true, false]);
    expect(ARBITER.cap.storm).toBe(STORM_GATE.approachCap);
  });
});
