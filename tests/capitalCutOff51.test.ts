import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { ENCIRCLE } from '../src/sim/commandTable';
import { createMatch } from '../src/sim/sim';
import { capitalOutput, capitalRefill, capitalSecond } from '../src/sim/capitalState';
import { capitalCutOff, cutOffRules, ringExits, waysOut } from '../src/sim/capitalCutOff';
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
  const connected = (f: number, p: { x: number; z: number }): boolean => f !== 0 || dist(p, hq) < 1;
  capitalSecond(w, connected);
  stockSecond(w, connected);
  return cap.stock;
}

describe('5.1 capital cut off', () => {
  it('the shipped table has the rule on at a 0.4 share', () => {
    const w = worldWith(true);
    expect(cutOffRules(w)).toMatchObject({ on: true, share: 0.4, income_share: 0.65 });
  });

  it('a capital has road exits on its ring; cut off when none is on its ground, not when one is', () => {
    const w = worldWith(true);
    const hq = w.hqPos(0);
    // (6.0: the ring moves out with the capital's suburbs, so the ways are asked of the rule itself)
    const exits = waysOut(w, 0);
    expect(exits.length).toBeGreaterThan(0);
    const R = dist(exits[0], hq);
    expect(R).toBeGreaterThan(w.cityOf(0).ring!.outerM);
    expect(exits).toEqual(ringExits(w, hq, Math.round(R)));
    for (const p of exits) expect(Math.abs(dist(p, hq) - R)).toBeLessThan(1);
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
    // One cause, one set of consequences: its own output is down too, at any time of the match.
    expect(capitalOutput(on, on.factions[0])).toBe(cutOffRules(on).income_share);
    expect(capitalOutput(off, off.factions[0])).toBe(1);
    // Reconnected: full refill again and a note.
    const cap = on.places.find((p) => p.capitalOf === 0)!;
    cap.stock = 0;
    // (6.0: somebody of the side has to stand on the opened way)
    const way = waysOut(on, 0)[0];
    on.spawnUnit(0, 'infantry', { ...way });
    on.spatial.rebuild(on.aliveUnits);
    capitalSecond(on, yes);
    stockSecond(on, yes);
    expect(keys(on)).toContain('log.capitalReconnected');
    expect(capitalOutput(on, on.factions[0])).toBe(1);
  });
});

describe('6.0 what is an encirclement (capitalCutOff.ts)', () => {
  it('the ring stays on this side of the front: at most a third of the way to the nearest hostile capital', () => {
    const m = createMatch(loadGameData(), { mapId: 'greystone_pinecreek', factions: 2, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: false });
    const w = m.world;
    const third = dist(w.hqPos(0), w.hqPos(1)) / 3;
    expect(third).toBeLessThan(cutOffRules(w).radius_m);
    const out = waysOut(w, 0);
    expect(out.length).toBeGreaterThan(0);
    for (const p of out) expect(Math.abs(dist(p, w.hqPos(0)) - third)).toBeLessThan(2);
  });

  it('it begins when the last way out is denied and ends when somebody of the side stands on an open one, not when the measure flickers', () => {
    const w = worldWith(true);
    for (const u of w.aliveUnits) u.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    const one = waysOut(w, 0)[0];
    const open = (_f: number, p: { x: number; z: number }): boolean => dist(p, one) < 1;
    const share = cutOffRules(w).share;
    const refill = (connected: typeof open): number => { capitalSecond(w, connected); return capitalRefill(w, w.factions[0]); };
    const notes = (): number => w.log.filter((l) => l.faction === 0 && l.key.startsWith('log.capital')).length;
    expect(refill(no)).toBe(share);
    const n = notes();
    for (let i = 0; i < 6; i++) { w.tick += 6 * w.tickHz; expect(refill(i % 2 ? no : open)).toBe(share); }
    expect(notes()).toBe(n);
    w.spawnUnit(0, 'infantry', { x: one.x + 10, z: one.z });
    w.spatial.rebuild(w.aliveUnits);
    expect(refill(no)).toBe(share); // (he stands there, and the enemy still commands the road behind him)
    expect(refill(open)).toBe(1);
    expect(notes()).toBe(n + 1);
  });
});
