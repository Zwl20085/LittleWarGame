import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { BridgeSite } from '../src/sim/bridgeSites';
import { thinkCity } from '../src/sim/cityai';
import { attackOver } from '../src/sim/demolition';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { newPlanMemory, type OpOption } from '../src/sim/groups/forcePlan';
import { createMatch } from '../src/sim/sim';
import type { Faction } from '../src/sim/types';

/** 6.0: the city planner and the bridge charges without the fronts (cityai.ts, demolition.attackOver). */
const make = () => createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false }).world;
beforeEach(() => { COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; });

describe('the city planner under the force plan', () => {
  it('weighs the production and touches no front, share, main front or label; with the switch off it deals the shares as before', () => {
    const w = make();
    const f = w.factions[1];
    const seen = (): string => JSON.stringify([f.mainFront, f.fronts.map((s) => [s.posture, s.share]), w.unitsOf(f.id).map((u) => u.frontId)]);
    for (const s of f.fronts) s.share = 0.123;
    const before = seen();
    f.weights = {};
    w.tick = 60 * w.tickHz;
    thinkCity(w, f);
    expect(seen()).toBe(before);
    expect(f.weights.infantry).toBeGreaterThan(0);
    COMMAND6_AB.on = false;
    thinkCity(w, f);
    expect(f.fronts.reduce((n, s) => n + s.share, 0)).toBeCloseTo(1);
  });
});

describe('a bridge under the side\'s own attack is not charged', () => {
  const span = { x: 1000, z: 500, length: 60, angle: 0 } as unknown as BridgeSite;
  const over = (axis: { x: number; z: number }[], from = { x: 970, z: 500 }, to = { x: 1030, z: 500 }): boolean => {
    const option = { id: 1, kind: 'single', entry: axis[0], axis, enemy: 1, worth: 1 } as OpOption;
    return attackOver({ forcePlan: { ...newPlanMemory(), op: { option, phase: 'assault', since: 0 } }, command: { tasks: { list: [] } }, fronts: [] } as unknown as Faction, span, from, to);
  };
  it('while the operation\'s axis goes over it; not one that ends on the near bank or runs elsewhere', () => {
    expect(over([{ x: 600, z: 500 }, { x: 1600, z: 520 }])).toBe(true);
    expect(over([{ x: 600, z: 500 }, { x: 960, z: 500 }])).toBe(false);
    expect(over([{ x: 600, z: 2500 }, { x: 1600, z: 2500 }])).toBe(false);
  });
});
