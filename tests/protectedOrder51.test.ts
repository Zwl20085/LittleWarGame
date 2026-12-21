import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import type { GameData } from '../src/data/types';
import { scheduleProduction } from '../src/sim/production';
import { createMatch } from '../src/sim/sim';

/**
 * 5.1 protected-order starvation: the reserve kept for an expensive order (howitzer 170 M) blocked the
 * cheaper support weapons behind it (mortar 50 M, AT gun 70 M). While protected, the order saves
 * economy.protected_income_share of the M income; once the protected kind numbers
 * economy.protected_bypass_count_share of its cap, a cheaper support order only has to leave those
 * savings (production.cheapReserve). Below that share the full reserve holds: artillery first.
 */
const data = loadGameData();
const oldRule: GameData = { ...data, rules: { ...data.rules, economy: { ...data.rules.economy, protected_cheap_bypass_facilities: [] } } };

/** Support weapons started in `seconds` at M income `mPerS` (orders take their build time; finished howitzers join the army). */
function support(d: GameData, mPerS: number, seconds: number): { mortars: number; howitzers: number; atGuns: number } {
  const m = createMatch(d, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false });
  const w = m.world;
  const f = w.factions[0];
  f.weights = { howitzer: 6, mortar: 8, at_gun: 10 };
  f.caps = { howitzer: f.caps.howitzer };
  f.paused = {};
  f.p = 1e6;
  f.m = 0;
  w.tick = Math.ceil(600 / w.dt); // past every unlock time
  const n = { mortars: 0, howitzers: 0, atGuns: 0 };
  for (let s = 0; s < seconds; s++) {
    f.m += mPerS;
    f.p = 1e6;
    scheduleProduction(w, f);
    for (const o of f.orders) {
      if (o.remaining !== o.total) continue;
      if (o.unitId === 'mortar') n.mortars++;
      if (o.unitId === 'howitzer') n.howitzers++;
      if (o.unitId === 'at_gun') n.atGuns++;
    }
    for (const o of f.orders) {
      o.remaining -= 1;
      if (o.remaining <= 0 && o.unitId === 'howitzer') w.spawnUnit(0, 'howitzer', w.cityOf(0).exit, f.fronts[0].id);
    }
    f.orders = f.orders.filter((o) => o.remaining > 0);
    w.tick += Math.round(1 / w.dt);
  }
  return n;
}

const guardOn: GameData = { ...data, rules: { ...data.rules, economy: { ...data.rules.economy, protected_cheap_bypass_facilities: ['support'] } } };

describe('5.1 protected order: support weapons without starving the artillery', () => {
  it('default rules keep the 2.4 reserve (the guard is off: it bought AT guns, not mortars, in the lab)', () => {
    expect(data.rules.economy.protected_cheap_bypass_facilities ?? []).toEqual([]);
    expect(support(data, 4, 600)).toEqual(support(oldRule, 4, 600));
  });

  it('guard on: below protected_bypass_count_share of the cap the howitzer comes first (>= 3 of cap 4 at 4 M/s)', () => {
    const on = support(guardOn, 4, 1200);
    expect(on.howitzers).toBeGreaterThanOrEqual(3);
    expect(on.mortars + on.atGuns).toBeGreaterThanOrEqual(support(oldRule, 4, 1200).mortars + support(oldRule, 4, 1200).atGuns);
  });
});
