import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { scaleRules } from '../src/sim/scale';
import { createMatch } from '../src/sim/sim';
import { crossings } from '../src/sim/terrainai';

const data = loadGameData();

describe('army scale', () => {
  it('multiplies force-size limits but keeps per-unit balance', () => {
    const r = scaleRules(data.rules, 10);
    expect(r.economy.population_cap).toBe(800);
    expect(r.economy.facilities.barracks).toBe(20);
    expect(r.victory.initial_resolve).toBeCloseTo(900 * 10 * (data.rules.proposed_defaults.army_scale_resolve_factor ?? 1));
    expect(r.economy.cancel_started_refund_ratio).toBe(data.rules.economy.cancel_started_refund_ratio);
  });
});

describe('terrain analysis', () => {
  const m = createMatch(data, { mapId: 'greystone_pinecreek', factions: 2, infoMode: 'open', seed: 3, difficulty: 'normal', playerSlot: 0, armyScale: 1 });
  const w = m.world;
  it('finds bridges and fords on the river map', () => {
    const c = crossings(w);
    expect(c.some((x) => x.kind === 'bridge')).toBe(true);
    expect(c.some((x) => x.kind === 'ford')).toBe(true);
  });
});
