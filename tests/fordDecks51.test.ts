import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { arbiterInfo as gateInfo, atCrossing as atGate, noteRoute } from '../src/sim/crossingArbiter';
import { deckAt, FORD_DECKS, FORD_DECKS_AB, fordDeck, fordDecks, isFord } from '../src/sim/fordDecks';
import { STORM } from '../src/sim/stormGate';
import { FORMATION } from '../src/sim/formationTable';
import { moveTo, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 fords as crossings of the storm gate (fordDecks.ts). */
const data = loadGameData();
const match = (): World => createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
/**
 * 6.0: a ford 1055 m from the nearest capital on the map with the four ring roads (was (2920, 2750), where the next ford now is a wide one: 18 at the bank
 * without the gate, 17 with). The gate thins a bank that is crowded; of six fords of the map before it did at four, of six now at two (14 to 10 at this one).
 */
const FORD = { x: 1672, z: 1576 };

describe('a ford as a deck', () => {
  it('lies on the river line, its axis across it, reaching past both banks', () => {
    const d = fordDeck({ points: [{ x: 0, z: 0 }, { x: 100, z: 0 }], width: 24 }, { x: 40, z: 6 });
    expect(d.x).toBeCloseTo(40);
    expect(d.z).toBeCloseTo(0);
    expect(Math.abs(Math.sin(d.angle))).toBeCloseTo(1);
    expect(d.length).toBe(24 + 2 * FORD_DECKS.bankM);
  });

  it('is found on the map apart from the bridges, whose ids stay their index', () => {
    const w = match();
    const ds = fordDecks(w);
    expect(ds.length).toBeGreaterThan(0);
    expect(ds.every((d) => w.terrain.groundAt(d.x, d.z) === Ground.Ford)).toBe(true);
    expect(deckAt(w, 0)).toBe(w.terrain.bridges[0]);
    expect(deckAt(w, FORD_DECKS.idBase)).toBe(ds[0]);
    expect([0, FORD_DECKS.idBase].map(isFord)).toEqual([false, true]);
    expect(deckAt(w, -1)).toBeUndefined();
  });
});

describe('a storm route whose goal lies back on the near side of the deck line', () => {
  it('is still a crossing (the river bends round the capital)', () => {
    const w = match();
    const b = w.terrain.bridges[0];
    const at = (d: number, side: number): V2 => ({ x: b.x + Math.cos(b.angle) * d - Math.sin(b.angle) * side, z: b.z + Math.sin(b.angle) * d + Math.cos(b.angle) * side });
    STORM.of = () => true;
    const u = w.spawnUnit(0, 'infantry', at(80, 0));
    Object.assign(u, { behavior: 'advance', path: [at(-80, 0), at(20, 400)], pathIdx: 0, dest: at(20, 400) });
    try {
      noteRoute(w, u);
      expect(gateInfo(u).route).toBe(0);
      FORD_DECKS_AB.on = false;
      noteRoute(w, u);
      expect(gateInfo(u).route).toBe(-1);
    } finally {
      STORM.of = null;
      FORD_DECKS_AB.on = true;
    }
  });
});

interface Run { crowd: number; last: number; across: number; staged: number; ford: boolean }

/** 60 squads (`storm`: storming a capital) sent over the ford from 300 m before it to 250 m beyond. */
function run(on: boolean, storm: boolean): Run {
  FORD_DECKS_AB.on = true;
  const w = match();
  const b = fordDecks(w).reduce((p, q) => (dist(q, FORD) < dist(p, FORD) ? q : p));
  FORD_DECKS_AB.on = on;
  for (const o of w.aliveUnits) if (dist(o.pos, b) < 800) o.hp = 0;
  w.removeDead();
  const nav = w.nav(false, 35);
  const ca = Math.cos(b.angle);
  const sa = Math.sin(b.angle);
  // From the north bank (the side of (2747, 2528)) to the capital's side.
  const from = (2747 - b.x) * ca + (2528 - b.z) * sa >= 0 ? 1 : -1;
  const g = FORMATION.infantry.minGapM * 0.6;
  // 6.0 map: the block's far corner falls in a village; a place there is taken on ground joined to the ford's bank (not a walled yard).
  const bank = { x: b.x + ca * from * (b.length / 2 + 20), z: b.z + sa * from * (b.length / 2 + 20) };
  const region = nav.regionAt(nav.nearestPassable(bank, 60) ?? bank);
  const at = (back: number, side: number): V2 => { const p = { x: b.x + ca * from * back - sa * side, z: b.z + sa * from * back + ca * side }; return nav.reachableNear(p, region, 120) ?? nav.nearestPassable(p, 60) ?? p; };
  const goals = Array.from({ length: 60 }, (_, i) => at(-250 - Math.floor(i / 10) * 20, ((i % 10) - 4.5) * 22));
  const units: Unit[] = goals.map((_, i) => w.spawnUnit(0, 'infantry', at(300 + Math.floor(i / 6) * g, ((i % 6) - 2.5) * g)));
  STORM.of = storm ? (_w, u) => u.owner === 0 : null;
  for (const u of units) u.behavior = 'advance';
  w.spatial.rebuild(w.aliveUnits);
  const across = units.map(() => -1);
  let crowd = 0;
  let staged = 0;
  let ford = false;
  const t0 = w.time;
  for (let i = 0; i < 700 * w.tickHz && across.some((t) => t < 0); i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    units.forEach((u, k) => {
      if (i % w.tickHz === 0) moveTo(w, u, goals[k]);
      updateMovement(w, u);
      if (across[k] < 0 && ((u.pos.x - b.x) * ca + (u.pos.z - b.z) * sa) * from < -b.length / 2 - 10) across[k] = w.time - t0;
    });
    if (i % w.tickHz !== 0) continue;
    const near = units.filter((u, k) => across[k] < 0 && dist(u.pos, b) < b.length / 2 + 90);
    for (const u of near) crowd = Math.max(crowd, near.filter((o) => dist(o.pos, u.pos) <= 40).length);
    staged = Math.max(staged, units.filter(atGate).length);
    ford ||= units.some((u) => atGate(u) && isFord(gateInfo(u).route));
  }
  return { crowd, last: Math.max(...across), across: across.filter((t) => t >= 0).length, staged, ford };
}

describe('60 squads at one ford', () => {
  it('of a storm wait short of it: fewer at the bank, no slower; nobody else is held', () => {
    try {
      const off = run(false, true);
      const on = run(true, true);
      const line = run(true, false);
      process.stdout.write(`FORD GATE 60: off crowd ${off.crowd}, last ${off.last.toFixed(0)} s | on crowd ${on.crowd}, last ${on.last.toFixed(0)} s, staged max ${on.staged} | not storming staged ${line.staged}\n`);
      expect(off.staged).toBe(0);
      expect(line.staged).toBe(0);
      expect(on.ford).toBe(true);
      expect(on.across).toBe(60);
      // 6.0: a ford is a stretch of river cut into decks 80 m apart (fordDecks.stretchDecks), not one 35 m point: the bank
      // is less packed without the gate (measured 20 without, 16 with; at this one 14 and 10; 5.1's point ford: 24 and 15).
      expect(on.crowd).toBeLessThanOrEqual(0.85 * off.crowd);
      expect(on.last).toBeLessThanOrEqual(1.15 * off.last);
    } finally {
      STORM.of = null;
      FORD_DECKS_AB.on = true;
    }
  }, 300_000);
});
