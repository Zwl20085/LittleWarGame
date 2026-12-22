import { describe, expect, it } from 'vitest';
import { GATE_ROOM, GATE_ROOM_AB, roomPlaces, waitPlace } from '../src/sim/gateRoom';
import { dist, type V2 } from '../src/sim/vec';

/** 5.1 the overflow of a full crossing gate waits on free ground, spread out (gateRoom.ts). */
const STEP = 22;
const deck: V2 = { x: 0, z: 0 };
const at: V2 = { x: 300, z: 0 };
const anywhere = (): boolean => true;

describe('waiting ground of a full crossing gate', () => {
  it('lists the unit\'s own place first, then rings outward to maxM', () => {
    const ps = roomPlaces(at, STEP);
    expect(ps[0]).toEqual(at);
    const ds = ps.map((p) => dist(p, at));
    expect(ds.every((d, k) => k === 0 || d >= ds[k - 1] - 1e-6)).toBe(true);
    expect(ds[ds.length - 1]).toBeLessThanOrEqual(GATE_ROOM.maxM + 1e-6);
  });

  it('spreads sixty units that come up at one spot: a slot spacing apart, none nearer the deck, few in one 40 m disc', () => {
    let taken: V2[] = [];
    for (let k = 0; k < 60; k++) {
      const p = waitPlace(at, deck, taken, STEP, anywhere);
      expect(p).not.toBeNull();
      taken = [...taken, p!];
    }
    expect(taken.every((p) => dist(p, deck) >= 300 - 1e-3)).toBe(true);
    expect(taken.every((p, i) => taken.every((q, j) => i === j || dist(p, q) >= STEP - 1e-6))).toBe(true);
    expect(Math.max(...taken.map((p) => taken.filter((q) => dist(p, q) <= 40).length))).toBeLessThanOrEqual(12);
  });

  it('keeps off closed ground (the road) and gives none where all of it is closed or with the switch off', () => {
    const offRoad = (p: V2): boolean => Math.abs(p.z) > 12;
    expect(Math.abs(waitPlace(at, deck, [], STEP, offRoad)!.z)).toBeGreaterThan(12);
    expect(waitPlace(at, deck, [], STEP, () => false)).toBeNull();
    GATE_ROOM_AB.on = false;
    try {
      expect(waitPlace(at, deck, [], STEP, anywhere)).toBeNull();
    } finally {
      GATE_ROOM_AB.on = true;
    }
  });
});
