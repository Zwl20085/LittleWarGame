import { describe, expect, it } from 'vitest';
import { ARBITER } from '../src/sim/crossingArbiter';
import { capitalStormed, gated, STORM_GATE, STORM_GATE_AB, stormsCapital } from '../src/sim/stormGate';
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

  // 6.0 stage E: the gate of every front (CROSSING_GATE_AB, off since 5.1) went with crossingGate.ts; the storm's cap is a row of the one arbiter.
  it('is off with its switch; its cap is the arbiter\'s storm row', () => {
    try {
      STORM_GATE_AB.on = false;
      expect(gated(world, unit(0))).toBe(false);
    } finally {
      STORM_GATE_AB.on = true;
    }
    expect(ARBITER.cap.storm).toBe(STORM_GATE.approachCap);
  });
});

describe('the side under storm', () => {
  const besieger = { id: 1, alive: true, fronts: [{ id: 5, targetCity: 0, op: 'siege' }] };
  const home = { id: 0, alive: true, fronts: [{ id: 0, targetCity: null, op: 'flank' }] };
  const sallyWorld = (tick: number, foe: object): World => ({ tick, factions: [home, foe], hqPos: () => ({ x: 0, z: 0 }) }) as unknown as World;
  const at = (x: number, owner = 0): Unit => ({ owner, frontId: 0, pos: { x, z: 0 } }) as unknown as Unit;

  it('is gated near its capital only, and only while the capital is stormed', () => {
    const w = sallyWorld(1, besieger);
    expect([0, 1].map((f) => capitalStormed(w, f))).toEqual([true, false]);
    expect(gated(w, at(STORM_GATE.sallyM - 1))).toBe(true);
    expect(gated(w, at(STORM_GATE.sallyM + 1))).toBe(false);
    expect(gated(sallyWorld(1, { ...besieger, fronts: [{ id: 5, targetCity: 0, op: 'frontal' }] }), at(0))).toBe(false);
    expect(gated(sallyWorld(1, { ...besieger, alive: false }), at(0))).toBe(false);
  });

  it('is not with its switch off', () => {
    try {
      STORM_GATE_AB.sally = false;
      expect(gated(sallyWorld(1, besieger), at(0))).toBe(false);
    } finally {
      STORM_GATE_AB.sally = true;
    }
  });
});
