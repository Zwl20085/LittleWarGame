import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { createMatch } from '../src/sim/sim';
import { capitalCutOff, cutOffRules, ringExits } from '../src/sim/capitalCutOff';
import { ENCIRCLE } from '../src/sim/encircle';
import { stockSecond } from '../src/sim/settlements';
import type { GameData } from '../src/data/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 tempo (item 5b): an encircled capital refills at a share (rules.json logistics.capital_cut_off). */
function worldWith(on: boolean): World {
  const base = loadGameData();
  const data: GameData = { ...base, rules: { ...base.rules, logistics: { ...base.rules.logistics!, capital_cut_off: { ...base.rules.logistics!.capital_cut_off, on } } } };
  const m = createMatch(data, { mapId: 'generated', factions: 2, infoMode: 'open', seed: 21, difficulty: 'normal', playerSlot: 0, spectate: false });
  m.world.spatial.rebuild(m.world.aliveUnits);
  return m.world;
}

const yes = (): boolean => true;
const no = (): boolean => false;

/** Capital stock gained in one stockSecond from empty, with only the capital connected. */
function capitalGain(w: World): number {
  const cap = w.places.find((p) => p.capitalOf === 0)!;
  cap.stock = 0;
  w.factions[0].logistics = 120;
  const hq = w.hqPos(0);
  // Only the capital's own spot is "our ground": every exit ring point and every other place is cut.
  stockSecond(w, (f, p) => f !== 0 || dist(p, hq) < 1);
  return cap.stock;
}

describe('5.1 capital cut off', () => {
  it('the shipped table has the rule on at a 0.4 share', () => {
    const w = worldWith(true);
    expect(cutOffRules(w)).toMatchObject({ on: true, share: 0.4 });
  });

  it('a capital has road exits on its ring; cut off when none is on its ground, not when one is', () => {
    const w = worldWith(true);
    const hq = w.hqPos(0);
    const exits = ringExits(w, hq, cutOffRules(w).radius_m);
    expect(exits.length).toBeGreaterThan(0);
    for (const p of exits) expect(Math.abs(dist(p, hq) - cutOffRules(w).radius_m)).toBeLessThan(1);
    expect(capitalCutOff(w, 0, yes)).toBe(false);
    expect(capitalCutOff(w, 0, no)).toBe(true);
    const one = exits[0];
    expect(capitalCutOff(w, 0, (_f, p) => dist(p, one) < 1)).toBe(false);
  });

  it('cut off when every settlement of the encirclement band is hostile-held, even with open roads', () => {
    const w = worldWith(true);
    const hq = w.hqPos(0);
    const band = w.objectives.filter((o) => o.kind && o.kind !== 'point' && dist(o.pos, hq) >= ENCIRCLE.minFromCapitalM && dist(o.pos, hq) <= ENCIRCLE.reachM);
    expect(band.length).toBeGreaterThan(0);
    for (const o of band) o.owner = 1;
    expect(capitalCutOff(w, 0, yes)).toBe(true);
    band[0].owner = 0;
    expect(capitalCutOff(w, 0, yes)).toBe(false);
  });

  it('on: the cut-off capital refills at the share and its owner is told; off: in full, no note', () => {
    const on = worldWith(true);
    const off = worldWith(false);
    const gOn = capitalGain(on);
    const gOff = capitalGain(off);
    expect(gOff).toBeGreaterThan(0);
    expect(gOn / gOff).toBeCloseTo(cutOffRules(on).share, 6);
    const keys = (w: World): string[] => w.log.filter((e) => e.faction === 0).map((e) => e.key);
    expect(keys(on)).toContain('log.capitalCutOff');
    expect(keys(off)).not.toContain('log.capitalCutOff');
    // Reconnected: full refill again and a note.
    const cap = on.places.find((p) => p.capitalOf === 0)!;
    cap.stock = 0;
    stockSecond(on, yes);
    expect(keys(on)).toContain('log.capitalReconnected');
  });
});
