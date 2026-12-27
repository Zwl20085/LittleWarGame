import { describe, expect, it } from 'vitest';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { loadGameData } from '../src/data';
import { capitalTownRadius } from '../src/sim/capitalGates';
import { DISPERSE, formationOf } from '../src/sim/formationTable';
import { dryRound } from '../src/sim/opening';
import { createMatch, step, type Match } from '../src/sim/sim';
import { Ground } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { dist } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 5.1 opening deployment (src/sim/opening.ts). Before: the starting army stood in one block of
 * 18 m-spaced lines at the map's vanguard points beside the capital (several hundred drawn soldiers
 * shoulder to shoulder at army scale 36). Now every starting front stands in formation on its own
 * assembly field outside the town at the class gaps (formationTable.ts), trucks in the capital's
 * truck park, commanders with their fronts.
 */

const data = loadGameData();
/** Densest "40 m disc" (units within 20 m of a unit) allowed outside a town. */
const DISC_R = 20;
const DISC_MAX = 8;

function makeMatch(seed: number, armyScale?: number): Match {
  return createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale });
}

/** Mobile (non-fixed) units of faction f. */
const mobileOf = (w: World, f: number): Unit[] => [...w.units.values()].filter((u) => u.owner === f && !u.fixed && u.hp > 0);

function inTown(w: World, u: Unit): boolean {
  const city = w.cityOf(u.owner);
  return w.terrain.groundAt(u.pos.x, u.pos.z) === Ground.Town || dist(u.pos, city.hq) <= capitalTownRadius(w, city);
}

/** Class gap between two units: the larger minGapM, the town share when either stands in a town. */
function gapOf(w: World, a: Unit, b: Unit): number {
  const g = Math.max(formationOf(a).minGapM, formationOf(b).minGapM);
  return inTown(w, a) || inTown(w, b) ? g * DISPERSE.townGapShare : g;
}

interface Crowd {
  /** Smallest distance / class gap over every pair of a faction's mobile units (>= 1: no pair too close). */
  readonly worstRatio: number;
  readonly worstPair: string;
  /** Most units (any) within DISC_R of a mobile unit standing outside a town. */
  readonly disc: number;
}

function crowd(w: World): Crowd {
  let worstRatio = Infinity;
  let worstPair = '';
  let disc = 0;
  const all = [...w.units.values()].filter((u) => u.hp > 0);
  for (const f of w.factions) {
    const mine = mobileOf(w, f.id);
    for (let i = 0; i < mine.length; i++) {
      const a = mine[i];
      for (let j = i + 1; j < mine.length; j++) {
        const b = mine[j];
        const r = dist(a.pos, b.pos) / gapOf(w, a, b);
        if (r < worstRatio) {
          worstRatio = r;
          worstPair = `${a.def.id}#${a.id}-${b.def.id}#${b.id} ${dist(a.pos, b.pos).toFixed(1)} m`;
        }
      }
      if (!inTown(w, a)) disc = Math.max(disc, all.filter((o) => dist(o.pos, a.pos) <= DISC_R).length);
    }
  }
  return { worstRatio, worstPair, disc };
}

function countsOf(w: World, f: number): Record<string, number> {
  const c: Record<string, number> = {};
  for (const u of w.units.values()) if (u.owner === f) c[u.def.id] = (c[u.def.id] ?? 0) + 1;
  return c;
}

/** Unit counts per type per faction at t = 0 before the change (army scale 10, the test default). */
const COUNTS_10: Record<string, number> = { infantry: 42, supply_truck: 10, engineer: 4, commander: 3 };

describe('5.1 opening deployment', () => {
  for (const seed of [7, 3, 11]) {
    it(`seed ${seed}: deployed force, spaced, on reachable open ground, symmetric`, () => {
      const m = makeMatch(seed);
      const w = m.world;
      const c = crowd(w);
      process.stdout.write(`OPENING seed ${seed} scale 10: worst gap ratio ${c.worstRatio.toFixed(2)} (${c.worstPair}), densest 40 m disc ${c.disc}\n`);
      expect(c.worstRatio).toBeGreaterThanOrEqual(1);
      expect(c.disc).toBeLessThanOrEqual(DISC_MAX);
      for (const f of w.factions) {
        const counts = countsOf(w, f.id);
        for (const [id, n] of Object.entries(COUNTS_10)) expect(counts[id] ?? 0, `${id} f${f.id}`).toBe(n);
        expect(counts).toEqual(countsOf(w, 0));
        const exit = w.cityOf(f.id).exit;
        for (const u of mobileOf(w, f.id)) {
          const nav = w.navFor(u);
          expect(nav.passableXZ(u.pos.x, u.pos.z), `${u.def.id}#${u.id} passable`).toBe(true);
          expect(w.terrain.buildingH(u.pos.x, u.pos.z), `${u.def.id}#${u.id} in a house`).toBe(0);
          expect(nav.connected(u.pos, nav.nearestPassable(exit, 60) ?? exit), `${u.def.id}#${u.id} connected`).toBe(true);
        }
      }
    });
  }

  it('army scale 36 (the shipped default), seed 7: spaced and no crowded disc', () => {
    const w = makeMatch(7, 36).world;
    const c = crowd(w);
    process.stdout.write(`OPENING seed 7 scale 36: worst gap ratio ${c.worstRatio.toFixed(2)} (${c.worstPair}), densest 40 m disc ${c.disc}\n`);
    expect(c.worstRatio).toBeGreaterThanOrEqual(1 - 1e-9);
    expect(c.disc).toBeLessThanOrEqual(DISC_MAX);
  });

  it('each battle group of foot starts on ground of its own: the centres stand apart', () => {
    const w = makeMatch(7).world;
    for (const f of w.factions) {
      thinkGroups(w, f);
      const cents = groupsOf(w, f.id).filter((g) => g.kind === 'infantry').map((g) => g.centre);
      expect(cents.length).toBeGreaterThan(1);
      for (let i = 0; i < cents.length; i++) for (let j = i + 1; j < cents.length; j++) expect(dist(cents[i], cents[j])).toBeGreaterThan(80);
    }
  });

  it('the engineer of a group stands with it, not with its neighbour or at the far side of a town', () => {
    for (const seed of [7, 5, 11]) {
      const w = makeMatch(seed).world;
      for (const f of w.factions) {
        thinkGroups(w, f);
        for (const g of groupsOf(w, f.id).filter((x) => x.kind === 'infantry')) for (const id of g.members) {
          const u = w.unitAlive(id)!;
          if (u.def.id === 'engineer') expect(dist(u.pos, g.centre), `seed ${seed} f${f.id} g${g.id}`).toBeLessThan(90);
        }
      }
    }
  });

  it('first 60 s: the army steps off without one crowded gate', () => {
    const m = makeMatch(7);
    const w = m.world;
    let worstDisc = 0;
    for (let t = 0; t < 60; t++) {
      for (let i = 0; i < w.tickHz; i++) step(m);
      if (t % 10 === 9) worstDisc = Math.max(worstDisc, crowd(w).disc);
    }
    process.stdout.write(`OPENING seed 7 first 60 s: densest 40 m disc outside town ${worstDisc}\n`);
    expect(worstDisc).toBeLessThanOrEqual(DISC_MAX + 2);
  });
});

describe('6.0 the starting army stands on dry ground', () => {
  it('no starting unit has water inside its own footprint (generated maps, several seeds; seed 7 with 2 sides had 9 of 118 at a lake\'s edge)', () => {
    const cases: [number, number][] = [[7, 2], [1, 2], [2, 2], [11, 2], [7, 4]];
    for (const [seed, factions] of cases) {
      const m = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0 });
      const w = m.world;
      const wet = [...w.units.values()].filter((u) => !u.fixed && !dryRound(w, u.pos, formationOf(u).minGapM / 2)).map((u) => `${u.def.id}#${u.id} at ${Math.round(u.pos.x)},${Math.round(u.pos.z)}`);
      expect(wet, `seed ${seed}, ${factions} sides`).toEqual([]);
    }
  });
});

describe('6.0 the starting army stands on its own half', () => {
  // (four ring roads round each capital: standing out from its suburbs, an army stood in those of a capital 950 m away, and every side began besieged)
  for (const [mapId, factions] of [['four_cities', 4], ['greystone_pinecreek', 2]] as const) {
    it(`${mapId}: nearer to its own capital than to any other, spaced, and nobody begins the war besieged`, () => {
      const m = createMatch(data, { mapId, factions, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true });
      const w = m.world;
      const over = [...w.units.values()].filter((u) => !u.fixed && w.factions.some((o) => o.id !== u.owner && dist(u.pos, w.hqPos(o.id)) <= dist(u.pos, w.hqPos(u.owner)))).map((u) => `${u.def.id}#${u.id}`);
      expect(over).toEqual([]);
      expect(crowd(w).worstRatio, crowd(w).worstPair).toBeGreaterThanOrEqual(0.999);
      for (let t = 0; t < 10; t += 1 / w.tickHz) {
        step(m);
        expect(w.factions.filter((f) => f.besieged).map((f) => f.roman)).toEqual([]);
      }
    });
  }
});
