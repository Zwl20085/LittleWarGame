import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { DECK_LANE, deckDest } from '../src/sim/deckLane';
import { goalCounters, goalCounterLines } from '../src/sim/goalCounters';
import { GOAL, MOVE_CONTRACT_AB, STAND } from '../src/sim/goalTable';
import { moveTo, stop, updateMovement } from '../src/sim/movement';
import { NAV_CELL, navBase } from '../src/sim/navPool';
import { createMatch } from '../src/sim/sim';
import { goalState, standPoint, standSlot } from '../src/sim/standPoint';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.2 the reachability service and the goal contract (standPoint.ts, goalState.ts, moveTo). */
let w: World;
beforeAll(() => {
  w = createMatch(loadGameData(), { mapId: 'generated', factions: 2, infoMode: 'open', seed: 13, difficulty: 'normal', playerSlot: 0, spectate: true, armyScale: 1 }).world;
});
afterEach(() => {
  MOVE_CONTRACT_AB.stand = true;
  MOVE_CONTRACT_AB.goal = true;
  for (const u of w.units.values()) u.hp = 0;
  w.removeDead();
});

/** A unit on the main ground of its class near `at`. */
function put(kind: string, at: V2 = w.hqPos(0)): Unit {
  const u = w.spawnUnit(0, kind, { ...at }, w.factions[0].fronts[0].id);
  const nav = w.navFor(u);
  for (let r = 0; r < 600; r += 8) for (let a = 0; a < 6.28; a += 0.4) {
    const p = { x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r };
    const reg = nav.regionAt(p);
    if (reg === 0 || nav.regionCells(reg) < 4000 || w.terrain.buildingH(p.x, p.z) > 0) continue;
    u.pos = p;
    return u;
  }
  throw new Error('no ground');
}

function scan(ok: (p: V2) => boolean): V2 {
  for (let x = 160; x < w.terrain.width - 160; x += 8) for (let z = 160; z < w.terrain.depth - 160; z += 8) if (ok({ x, z })) return { x, z };
  throw new Error('nothing like that on this map');
}

const run = (u: Unit, seconds: number, each?: () => void): void => {
  for (let i = 0; i < seconds * w.tickHz; i++) {
    w.tick++;
    w.spatial.rebuild(w.aliveUnits);
    each?.();
    updateMovement(w, u);
  }
};

/** A point off `u`'s ground, its nearest own ground between lo and hi m away. */
function offGround(u: Unit, lo: number, hi: number): V2 {
  const nav = w.navFor(u);
  const r = nav.regionFrom(u.pos);
  return scan((p) => nav.regionAt(p) !== r && !nav.reachableNear(p, r, lo) && !!nav.reachableNear(p, r, hi));
}

/** Every rule at once: what each answer must satisfy. */
function valid(u: Unit, p: V2): void {
  const nav = w.navFor(u);
  expect(nav.regionAt(p)).toBe(nav.regionFrom(u.pos));
  expect(w.terrain.buildingH(p.x, p.z)).toBe(0);
  expect(deckDest(w, u, p)).toBe(p);
}

describe('standPoint', () => {
  it('leaves a good point alone', () => {
    const u = put('infantry');
    expect(standPoint(w, u, u.pos)).toEqual({ point: u.pos, verdict: 'ok', movedM: 0 });
  });

  it('moves a point off the unit\'s own ground to it, within the tolerance asked for or not', () => {
    const u = put('medium_tank');
    const p = offGround(u, 24, 80);
    const wide = standPoint(w, u, p, { withinM: 120 });
    expect(wide.verdict).toBe('moved');
    expect(wide.movedM).toBeCloseTo(dist(wide.point, p));
    valid(u, wide.point);
    const tight = standPoint(w, u, p, { withinM: 20 });
    expect(tight.verdict).toBe('unreachable');
    expect(tight.point).toEqual(wide.point);
  });

  it('comes out of a house', () => {
    const u = put('infantry');
    const nav = w.navFor(u);
    const r = nav.regionFrom(u.pos);
    const h = scan((p) => w.terrain.buildingH(p.x, p.z) > 0 && !!nav.reachableNear(p, r, 24));
    const s = standPoint(w, u, h);
    expect(s.verdict).toBe('moved');
    valid(u, s.point);
  });

  it('keeps a vehicle, not a squad, off a trench band', () => {
    const tank = put('medium_tank');
    const squad = put('infantry', tank.pos);
    const base = navBase(w.terrain);
    const k = Math.round(tank.pos.z / NAV_CELL) * base.nx + Math.round(tank.pos.x / NAV_CELL);
    base.trench[k] = 1;
    try {
      const s = standPoint(w, tank, tank.pos);
      expect(s.verdict).toBe('moved');
      expect(s.movedM).toBeLessThan(24);
      valid(tank, s.point);
      expect(standPoint(w, squad, tank.pos).verdict).toBe('ok');
    } finally {
      base.trench[k] = 0;
    }
  });

  it('puts a point over a river on the deck', () => {
    const u = put('infantry');
    const nav = w.navFor(u);
    const b = w.terrain.bridges.find((x) => nav.regionAt(x) === nav.regionFrom(u.pos))!;
    const s = standPoint(w, u, { x: b.x - Math.sin(b.angle) * 7, z: b.z + Math.cos(b.angle) * 7 });
    expect(Math.abs(-(s.point.x - b.x) * Math.sin(b.angle) + (s.point.z - b.z) * Math.cos(b.angle))).toBeLessThanOrEqual(DECK_LANE.footM + 1e-6);
    valid(u, s.point);
  });

  it('names the best point there is when nothing is near', () => {
    const u = put('infantry');
    const far = { x: -5000, z: u.pos.z };
    const s = standPoint(w, u, far);
    expect(s.verdict).toBe('unreachable');
    valid(u, s.point);
  });
});

describe('foot slots on cut-off ground (standSlot)', () => {
  it('moves a squad\'s and a gun\'s slot to its own ground; a manning post with a way in stays', () => {
    for (const kind of ['infantry', 'at_gun']) {
      const u = put(kind);
      const nav = w.navFor(u);
      const p = offGround(u, 24, 120);
      expect(nav.regionAt(standSlot(w, u, p, () => false))).toBe(nav.regionFrom(u.pos));
      expect(standSlot(w, u, p, () => true)).not.toBe(p);
      const edge = offGround(u, 1, STAND.postReachM);
      expect(standSlot(w, u, edge, () => true)).toBe(edge);
    }
  });
});

describe('goalState', () => {
  it('none, moving, arrived; stopped on the way; the same order resumes', () => {
    const u = put('infantry');
    expect(goalState(u)).toMatchObject({ state: 'arrived', reason: 'none' });
    const nav = w.navFor(u);
    const goal = scan((p) => nav.regionAt(p) === nav.regionFrom(u.pos) && dist(p, u.pos) > 60 && dist(p, u.pos) < 90 && standPoint(w, u, p).verdict === 'ok');
    moveTo(w, u, goal);
    expect(goalState(u)).toMatchObject({ state: 'moving', wanted: goal, movedM: 0 });
    const t0 = goalState(u).sinceS;
    run(u, 2);
    stop(u);
    expect(goalState(u).reason).toBe('stopped');
    run(u, 1);
    moveTo(w, u, goal);
    expect(goalState(u)).toMatchObject({ state: 'moving', sinceS: t0 });
    run(u, 60);
    expect(goalState(u).state).toBe('arrived');
    expect(dist(u.pos, goal)).toBeLessThan(GOAL.arriveM);
  });

  it('a goal out of tolerance is unreachable from the start, whatever the status text says; the unit walks to the best point', () => {
    const u = put('medium_tank');
    const nav = w.navFor(u);
    const home = nav.regionFrom(u.pos);
    // A goal off the tank's ground with a start 40-80 m from its best point in plain view of it (6.0: with the tank's
    // 31 degree limit and the wide rivers the first such goal of the map has no such start: the goal is found with its start).
    let best: V2 = u.pos;
    let start: V2 | null = null;
    const p = scan((c) => {
      if (nav.regionAt(c) === home || nav.reachableNear(c, home, 24) || !nav.reachableNear(c, home, 80)) return false;
      best = standPoint(w, u, c, { withinM: 20 }).point;
      start = null;
      for (let r = 44; r <= 76 && !start; r += 8) for (let a = 0; a < 6.28 && !start; a += 0.4) {
        const q = { x: best.x + Math.cos(a) * r, z: best.z + Math.sin(a) * r };
        if (w.terrain.inBounds(q.x, q.z) && nav.regionAt(q) === home && w.terrain.wallFree(q, best, nav.walkFn)) start = q;
      }
      return start !== null;
    });
    u.pos = start!;
    moveTo(w, u, p, false, { withinM: 20 });
    u.status = 'status.occupy';
    expect(goalState(u)).toMatchObject({ state: 'unreachable', reason: 'out of tolerance' });
    run(u, 60, () => moveTo(w, u, p, false, { withinM: 20 }));
    expect(goalState(u).state).toBe('unreachable');
    expect(dist(u.pos, best)).toBeLessThan(GOAL.arriveM + 1);
    expect(u.pathFailed).toBe(true);
    expect(u.dest).toEqual(p);
  });

  it('a wait without headway is named, then blocked after its table time, and over when the unit gets on', () => {
    const u = put('infantry');
    const nav = w.navFor(u);
    const goal = scan((p) => nav.regionAt(p) === nav.regionFrom(u.pos) && dist(p, u.pos) > 60 && dist(p, u.pos) < 90 && standPoint(w, u, p).verdict === 'ok');
    moveTo(w, u, goal);
    u.fireHalt = true;
    run(u, GOAL.waitS.halt - 5);
    expect(goalState(u)).toMatchObject({ state: 'moving', reason: 'halt' });
    run(u, 10);
    expect(goalState(u)).toMatchObject({ state: 'blocked', reason: 'halt' });
    u.fireHalt = false;
    run(u, 8);
    expect(goalState(u).state).not.toBe('blocked');
  });

  it('counts by role, and an occupy errand by its capture circle', () => {
    const u = put('infantry');
    const o = w.objectives[0];
    u.opRole = 'occupy';
    u.opObjective = o.id;
    const before = goalCounters(w).occupy ?? { issued: 0, captureInside: 0, captureShort: 0 };
    moveTo(w, u, o.pos);
    expect(goalCounters(w).occupy.issued).toBe(before.issued + 1);
    u.pos = { ...o.pos };
    expect(goalCounters(w).occupy.captureInside).toBe(before.captureInside + 1);
    expect(goalCounterLines(w).some((l) => l.startsWith('occupy'))).toBe(true);
  });

  it('with the switch off nothing is recorded', () => {
    MOVE_CONTRACT_AB.stand = false;
    const u = put('infantry');
    moveTo(w, u, { x: u.pos.x + 40, z: u.pos.z });
    run(u, 1);
    expect(u.goal).toBeUndefined();
  });
});
