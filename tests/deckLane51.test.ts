import { afterEach, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { DECK_LANE, DECK_LANE_AB, deckDest, deckRoute, deckWalk } from '../src/sim/deckLane';
import { crossingOf, type AnyDeck } from '../src/sim/deckGeom';
import { moveTo, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { Ground, type Bridge } from '../src/sim/terrain';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 nobody leaves the deck (deckLane.ts): routes, goals and steps over a river stay on the drawn bridge. */
interface Stage { readonly w: World; readonly b: Bridge; along(p: V2): number; across(p: V2): number; at(along: number, across: number): V2 }

function stage(): Stage {
  const w = createMatch(loadGameData(), { mapId: 'generated', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 36 }).world;
  const b = w.terrain.bridges.reduce((p, q) => (dist(q, { x: 1368, z: 1592 }) < dist(p, { x: 1368, z: 1592 }) ? q : p));
  for (const u of w.aliveUnits) if (dist(u.pos, b) < 500) u.hp = 0;
  w.removeDead();
  const c = Math.cos(b.angle);
  const s = Math.sin(b.angle);
  return {
    w, b,
    along: (p) => (p.x - b.x) * c + (p.z - b.z) * s,
    across: (p) => -(p.x - b.x) * s + (p.z - b.z) * c,
    at: (a, l) => ({ x: b.x + c * a - s * l, z: b.z + s * a + c * l }),
  };
}

/** Half the length over the river. */
const span = (b: Bridge): number => b.length / 2 - DECK_LANE.bankM;

/** Squads and trucks cross at a slant; the farthest any centre was from the axis over the river (m), and how many crossed. */
function cross(st: Stage): { off: number; crossed: number; total: number } {
  const { w, b } = st;
  const units: Unit[] = [];
  for (let i = 0; i < 12; i++) {
    const kind = i % 4 === 3 ? 'supply_truck' : 'infantry';
    const nav = w.nav(kind !== 'infantry', 25);
    const p = nav.nearestPassable(st.at(-90 - 14 * Math.floor(i / 4), (i % 4) * 14 - 21), 40)!;
    const u = w.spawnUnit(0, kind, p);
    units.push(u);
    moveTo(w, u, nav.nearestPassable(st.at(130, (i - 6) * 20), 40)!, true);
  }
  let off = 0;
  for (let i = 0; i < 60 * w.tickHz; i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    for (const u of units) {
      updateMovement(w, u);
      if (Math.abs(st.along(u.pos)) < span(b)) off = Math.max(off, Math.abs(st.across(u.pos)));
    }
  }
  return { off, crossed: units.filter((u) => st.along(u.pos) > span(b)).length, total: units.length };
}

describe('5.1 nobody leaves the deck', () => {
  afterEach(() => { DECK_LANE_AB.on = true; });

  it('a mixed column crosses on the deck (off: beside it), at the shipped movement scale', () => {
    const on = cross(stage());
    DECK_LANE_AB.on = false;
    const off = cross(stage());
    process.stdout.write(`DECK on ${on.off.toFixed(1)} m, ${on.crossed}/${on.total} | off ${off.off.toFixed(1)} m, ${off.crossed}/${off.total}\n`);
    expect(on.crossed).toBe(on.total);
    expect(on.off).toBeLessThanOrEqual(4.6); // the drawn deck's half width
    expect(off.off).toBeGreaterThan(4.6);
  }, 60_000);

  it('lays a crossing on the lane, both ways, and leaves other routes alone', () => {
    const { w, b, at, along, across } = stage();
    for (const dir of [-1, 1]) {
      const from = w.navFor(w.spawnUnit(0, 'infantry', at(-dir * 80, 5))).nearestPassable(at(-dir * 80, 5), 40)!;
      const u = w.spawnUnit(0, 'infantry', from);
      const route = deckRoute(w, u, [at(-dir * 10, -9), at(dir * 8, 10), at(dir * 90, 30)], at(dir * 90, 30));
      const over = route.filter((p) => Math.abs(along(p)) < span(b) + DECK_LANE.mouthM + 0.1);
      expect(over.length).toBe(3); // two on the near bank, one on the far
      for (const p of over) expect(Math.abs(across(p))).toBeLessThanOrEqual(DECK_LANE.footM);
      expect(Math.sign(along(over[0]))).toBe(-dir);
      expect(Math.sign(along(over[2]))).toBe(dir);
      expect(route[route.length - 1]).toEqual(at(dir * 90, 30));
      const bank = [at(-dir * 60, 60), at(-dir * 60, -60)];
      expect(deckRoute(w, u, bank, bank[1])).toBe(bank);
    }
  });

  it('moves a goal over the river onto the deck and keeps one on land', () => {
    const { w, at, across } = stage();
    const u = w.spawnUnit(0, 'infantry', at(-60, 0));
    expect(Math.abs(across(deckDest(w, u, at(0, 7))))).toBeCloseTo(DECK_LANE.footM);
    const land = at(-60, 7);
    expect(w.terrain.groundAt(land.x, land.z)).not.toBe(Ground.Water);
    expect(deckDest(w, u, land)).toBe(land);
  });

  it('lets no detour of a unit on the deck lead off it (6.0: it stood short of such a corner for 20 s, and the traffic behind it)', () => {
    const { w, at } = stage();
    const u = w.spawnUnit(0, 'infantry', at(5, 3));
    const walk = deckWalk(w, u, () => true);
    expect(walk(at(5, 0).x, at(5, 0).z)).toBe(true);
    for (const side of [-1, 1]) expect(walk(at(5, side * (DECK_LANE.footM + 1.5)).x, at(5, side * (DECK_LANE.footM + 1.5)).z)).toBe(false);
    expect(walk(at(-60, 7).x, at(-60, 7).z)).toBe(true); // (the bank)
    const free = (): boolean => true;
    expect(deckWalk(w, w.spawnUnit(0, 'infantry', w.cityOf(0).exit), free)).toBe(free);
  });
});

describe('a route planned anew at the water, and one that only passes by', () => {
  // A deck along x, 60 m over the river, its mouths at 42.
  const b = { x: 0, z: 0, angle: 0, length: 60 + 2 * DECK_LANE.bankM } as AnyDeck;
  const MOUTH = 42;

  it('a unit waiting between the mouth and the water is not sent back to the mouth', () => {
    const { w, b: deck, along, at } = stage();
    const u = w.spawnUnit(0, 'infantry', at(-span(deck) - 5, 0));
    const pts = deckRoute(w, u, [at(span(deck) + 40, 0)], at(span(deck) + 40, 0));
    expect(pts.length).toBeGreaterThan(1); // (laid on the deck)
    let a = along(u.pos);
    for (const p of pts) {
      expect(along(p)).toBeGreaterThan(a - 0.01);
      a = along(p);
    }
    // From farther back it comes in by both points of the bank.
    u.pos = at(-span(deck) - 40, 0);
    expect(deckRoute(w, u, [at(span(deck) + 40, 0)], at(span(deck) + 40, 0)).length).toBeGreaterThan(pts.length);
  });

  it('round a bend of the bank and back is no crossing', () => {
    expect(crossingOf(b, { x: -80, z: 14 }, [{ x: 5, z: 14 }, { x: -20, z: 60 }, { x: -200, z: 90 }], MOUTH)).toBeNull();
  });

  it('a unit on the deck that turns back leaves by the bank it came from', () => {
    expect(crossingOf(b, { x: -10, z: 0 }, [{ x: 5, z: 0 }, { x: -60, z: 0 }], MOUTH)).toEqual({ from: 0, to: 1, dir: -1, enter: false });
  });

  it('a route that turns off between the water and the mouth has crossed, and keeps its way from there', () => {
    expect(crossingOf(b, { x: -80, z: 0 }, [{ x: 20, z: 0 }, { x: 35, z: 10 }, { x: 10, z: 200 }], MOUTH)).toMatchObject({ to: 1, dir: 1, enter: true });
  });

  it('a goal past the middle, aside where the far bank bends in, is over', () => {
    expect(crossingOf(b, { x: -80, z: 0 }, [{ x: 21, z: -7 }, { x: 21, z: -40 }], MOUTH)).toMatchObject({ to: 1, dir: 1, enter: true });
    expect(crossingOf(b, { x: -10, z: 0 }, [{ x: 21, z: -7 }, { x: 21, z: -40 }], MOUTH)).toMatchObject({ to: 1, dir: 1, enter: false });
  });

  it('a unit beside the deck still comes in by both points of the bank', () => {
    const { w, b: deck, along, across, at } = stage();
    const u = w.spawnUnit(0, 'infantry', at(-span(deck) - 3, 17));
    const goal = at(span(deck) + 40, 0);
    const near = deckRoute(w, u, [goal], goal).filter((p) => along(p) < -span(deck) && Math.abs(across(p)) <= DECK_LANE.footM);
    expect(near).toHaveLength(2);
  });

  it('a goal on the deck or at its mouth is still one', () => {
    for (const x of [10, 35]) expect(crossingOf(b, { x: -80, z: 0 }, [{ x, z: 2 }], MOUTH)).toMatchObject({ from: 0, to: 1, dir: 1, enter: true });
  });
});
