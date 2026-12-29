import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { columnMul } from '../src/sim/column';
import { DECK_LANE, spanOf } from '../src/sim/deckGeom';
import { laneTick } from '../src/sim/deckLane';
import { DECK_TRAFFIC, DECK_TRAFFIC_AB, decksBy, twoWay } from '../src/sim/deckTraffic';
import { fordDecks } from '../src/sim/fordDecks';
import { moveTo } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';
import { straightBridge } from './fixtures/decks';

/** 5.2 traffic both ways over a deck (deckTraffic.ts): own right-hand lane, and waiting for an oncoming unit still in it. */
let w: World;
let b: World['terrain']['bridges'][number];
beforeAll(() => {
  w = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
  b = straightBridge(w, { apartM: 100, capM: 500, standM: 380 });
});
const clear = (): void => {
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
};
beforeEach(() => {
  clear();
  w.tick += Math.ceil((DECK_TRAFFIC.latchS + 1) * w.tickHz); // no two-way state left from the last test
});
afterEach(() => { DECK_TRAFFIC_AB.on = true; });

type D = { x: number; z: number; angle: number };
const at = (d: D, a: number, l: number): V2 => ({ x: d.x + Math.cos(d.angle) * a - Math.sin(d.angle) * l, z: d.z + Math.sin(d.angle) * a + Math.cos(d.angle) * l });
const along = (d: D, p: V2): number => (p.x - d.x) * Math.cos(d.angle) + (p.z - d.z) * Math.sin(d.angle);
const across = (d: D, p: V2): number => -(p.x - d.x) * Math.sin(d.angle) + (p.z - d.z) * Math.cos(d.angle);

/** A unit `a` m along the deck's axis on a straight route to the other bank. */
function goer(kind: string, d: D, a: number, l = 0): Unit {
  const u = w.spawnUnit(0, kind, at(d, a, l));
  u.pos = at(d, a, l);
  const dir = -Math.sign(a) || 1;
  u.heading = d.angle + (dir > 0 ? 0 : Math.PI);
  u.path = [at(d, dir * 60, 0)];
  u.pathIdx = 0;
  u.dest = u.path[0];
  return u;
}
/** Every unit's lane check, whatever its turn (DECK_TRAFFIC.checkTicks). */
const lanes = (...us: Unit[]): void => {
  w.spatial.rebuild(w.aliveUnits);
  for (let i = 0; i < DECK_TRAFFIC.checkTicks; i++) {
    w.tick++;
    for (const u of us) laneTick(w, u);
  }
};
const overWater = (d: D, u: Unit, half: number): V2[] => u.path.filter((p) => Math.abs(along(d, p)) <= half + DECK_LANE.mouthM + 0.1);

describe('5.2 deck traffic', () => {
  for (const [kind, lane] of [['medium_tank', 2], ['infantry', 3]] as const) {
    it(`${kind}: both ways, each direction gets its own right-hand lane`, () => {
      const p = goer(kind, b, -40);
      const q = goer(kind, b, 40);
      lanes(p, q);
      expect(twoWay(w, p, b)).toBe(true);
      const pp = overWater(b, p, spanOf(b));
      const qq = overWater(b, q, spanOf(b));
      expect(pp.length).toBeGreaterThanOrEqual(2);
      expect(qq.length).toBeGreaterThanOrEqual(2);
      for (const x of pp) expect(across(b, x)).toBeCloseTo(lane);
      for (const x of qq) expect(across(b, x)).toBeCloseTo(-lane);
    });
  }

  it('one way only, or with the switch off, routes are left alone; the two-way state lapses', () => {
    const p = goer('infantry', b, -40);
    const p2 = goer('infantry', b, -52);
    const was = p.path;
    lanes(p, p2);
    expect(p.path).toBe(was);
    const q = goer('infantry', b, 40);
    DECK_TRAFFIC_AB.on = false;
    lanes(p, q);
    expect(p.path).toBe(was);
    DECK_TRAFFIC_AB.on = true;
    lanes(p, q);
    expect(twoWay(w, p, b)).toBe(true);
    q.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    w.tick += Math.ceil((DECK_TRAFFIC.latchS + 1) * w.tickHz);
    expect(twoWay(w, p, b)).toBe(false);
  });

  it('a unit already on the deck moves over to its lane; planning a new route takes the lane at once', () => {
    const p = goer('medium_tank', b, -2);
    const q = goer('medium_tank', b, 40);
    lanes(p, q);
    expect(across(b, p.path[0])).toBeCloseTo(2);
    expect(along(b, p.path[0])).toBeCloseTo(-2 + DECK_TRAFFIC.shiftM);
    const nav = w.navFor(q);
    moveTo(w, q, nav.nearestPassable(at(b, -90, 0), 30)!, true);
    const over = overWater(b, q, spanOf(b)).filter((x) => Math.abs(along(b, x)) < spanOf(b) + DECK_LANE.mouthM + 0.1);
    expect(over.length).toBeGreaterThan(0);
    for (const x of over) expect(across(b, x)).toBeCloseTo(-2);
  });

  it('waits at the water for an oncoming unit in its lane, not for one in the other; the one on the deck never waits', () => {
    const p = goer('medium_tank', b, -(spanOf(b) + 8));
    const q = goer('medium_tank', b, 5, 2); // in p's lane
    w.spatial.rebuild(w.aliveUnits);
    const mul = (u: Unit): number => {
      u.columnMul = undefined;
      for (let i = 0; i < DECK_TRAFFIC.checkTicks + 4; i++) {
        w.tick++;
        columnMul(w, u);
      }
      return u.columnMul ?? 1;
    };
    expect(mul(p)).toBe(0);
    expect(mul(q)).toBe(1);
    q.pos = at(b, 5, -2);
    w.spatial.rebuild(w.aliveUnits);
    expect(mul(p)).toBe(1);
  });

  it('a ford has two lanes as well', () => {
    const f = fordDecks(w).find((d) => {
      const nav = w.nav(false, 35);
      return [-1, 1].every((s) => [0, 5, -5].every((l) => [30, 20, 8].every((a) => nav.walkableXZ(at(d, s * a, l).x, at(d, s * a, l).z) && w.terrain.buildingH(at(d, s * a, l).x, at(d, s * a, l).z) === 0)));
    });
    expect(f).toBeDefined();
    const p = goer('infantry', f!, -40);
    const q = goer('infantry', f!, 40);
    lanes(p, q);
    expect(overWater(f!, p, f!.length / 2).some((x) => Math.abs(across(f!, x) - 5) < 1e-6)).toBe(true);
    expect(overWater(f!, q, f!.length / 2).some((x) => Math.abs(across(f!, x) + 5) < 1e-6)).toBe(true);
  });
});

it('the fords near a unit are found by cell as by asking every one, in the same order', () => {
  const u = goer('infantry', b, -30);
  const fords = fordDecks(w);
  expect(fords.length).toBeGreaterThan(1);
  for (const d of fords) {
    const r = d.length / 2 + DECK_TRAFFIC.approachM;
    for (let k = 0; k < 16; k++) for (const m of [0, r - 0.1, r + 0.1]) {
      u.pos = { x: d.x + Math.cos((k * Math.PI) / 8) * m, z: d.z + Math.sin((k * Math.PI) / 8) * m };
      expect(decksBy(w, u, [])).toEqual(fords.filter((q) => dist(u.pos, q) <= q.length / 2 + DECK_TRAFFIC.approachM));
    }
  }
});
