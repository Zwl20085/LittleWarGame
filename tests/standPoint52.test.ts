import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { thinkUnit } from '../src/sim/behavior';
import { onCrossing } from '../src/sim/column';
import { alongOf, deckPoint, onWay } from '../src/sim/deckGeom';
import { DECK_LANE, deckDest } from '../src/sim/deckLane';
import { chargeOf, prepareDemolition } from '../src/sim/demolition';
import { clearDuty, onErrand } from '../src/sim/engineerDuty';
import { sendEngineers } from '../src/sim/engineerJobs';
import { goalCounters, goalCounterLines } from '../src/sim/goalCounters';
import { GOAL, MOVE_CONTRACT_AB } from '../src/sim/goalTable';
import { moveTo, stop, updateMovement } from '../src/sim/movement';
import { createMatch } from '../src/sim/sim';
import { goalState, standPoint } from '../src/sim/standPoint';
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
  const u = w.spawnUnit(0, kind, { ...at });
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

  it('puts a point over a river on the deck', () => {
    const u = put('infantry');
    const nav = w.navFor(u);
    const b = w.terrain.bridges.find((x) => nav.regionAt(x) === nav.regionFrom(u.pos))!;
    const s = standPoint(w, u, { x: b.x - Math.sin(b.angle) * 7, z: b.z + Math.cos(b.angle) * 7 }, { onDeck: true });
    expect(Math.abs(-(s.point.x - b.x) * Math.sin(b.angle) + (s.point.z - b.z) * Math.cos(b.angle))).toBeLessThanOrEqual(DECK_LANE.footM + 1e-6);
    valid(u, s.point);
  });

  it('keeps a standing place off the deck and out of its mouths', () => {
    const u = put('infantry');
    const nav = w.navFor(u);
    const b = w.terrain.bridges.find((x) => nav.regionAt(x) === nav.regionFrom(u.pos))!;
    const ends = b.length / 2;
    for (const along of [0, ends / 2, -ends / 2, ends, -ends]) {
      const s = standPoint(w, u, deckPoint(b, along, 0));
      expect(s.verdict).toBe('moved');
      expect(onWay(b, s.point.x, s.point.z)).toBe(false);
      expect(s.movedM).toBeLessThan(ends + 30);
      valid(u, s.point);
    }
    // About the middle: the bank the unit is on.
    for (const side of [1, -1]) {
      const near = deckPoint(b, side * (ends + 40), 0);
      if (nav.regionAt(near) !== nav.regionAt(b)) continue;
      u.pos = near;
      for (const along of [0, 3, -3]) expect(alongOf(b, standPoint(w, u, deckPoint(b, along, 0)).point.x, standPoint(w, u, deckPoint(b, along, 0)).point.z) * side).toBeGreaterThan(0);
    }
  });

  /** A bridge with ground of the unit's own 40 m beyond one of its ends, and the unit there. */
  const atBridge = (kind: string): { u: Unit; i: number; side: number } => {
    const u = put(kind);
    const nav = w.navFor(u);
    for (let i = 0; i < w.terrain.bridges.length; i++) for (const side of [1, -1]) {
      const b = w.terrain.bridges[i];
      const p = deckPoint(b, side * (b.length / 2 + 40), 0);
      if (nav.regionAt(p) === 0 || nav.regionAt(p) !== nav.regionAt(b) || w.terrain.buildingH(p.x, p.z) > 0) continue;
      u.pos = p;
      return { u, i, side };
    }
    throw new Error('no bridge');
  };
  const live = (u: Unit, seconds: number, done: () => boolean): void => {
    for (let i = 0; i < seconds * w.tickHz && !done(); i++) {
      w.tick++;
      w.spatial.rebuild(w.aliveUnits);
      if (i % 10 === 0) thinkUnit(w, u);
      updateMovement(w, u);
    }
  };

  it('an engineer sent to a bridge walks to its end and works there', () => {
    const { u, i } = atBridge('engineer');
    w.factions[0].m = 1e6;
    expect(prepareDemolition(w, w.factions[0], i, { manual: true, ownerAt: () => 0, engineers: [u.id] })).toEqual({ ok: true });
    sendEngineers(w);
    expect(onErrand(u)).toBe(true);
    live(u, 120, () => chargeOf(w, i)!.progress > 0);
    expect(chargeOf(w, i)!.progress).toBeGreaterThan(0);
    clearDuty(u);
  });

  it('a squad whose goal lies on a bridge thinks again once it stands beside it', () => {
    const { u, i, side } = atBridge('infantry');
    thinkUnit(w, u);
    const to = deckPoint(w.terrain.bridges[i], side * (w.terrain.bridges[i].length / 2), 0);
    const p = { kind: 'fight' as const, by: 'fight.assault', to, targetId: null, worth: 1, endsOn: ['taskChanged' as const], status: 'status.holding' };
    u.act6!.p = p;
    moveTo(w, u, to);
    run(u, 60);
    expect(onCrossing(w, u)).toBe(true);
    live(u, 120, () => u.act6!.p !== p);
    expect(u.act6!.p).not.toBe(p);
  });

  it('names the best point there is when nothing is near', () => {
    const u = put('infantry');
    const far = { x: -5000, z: u.pos.z };
    const s = standPoint(w, u, far);
    expect(s.verdict).toBe('unreachable');
    valid(u, s.point);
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

  it('counts by what the unit was told to do', () => {
    const u = put('infantry');
    const o = w.objectives[0];
    u.order6 = { groupId: 1, role: 'assault', purpose: 'take', area: { a: { ...o.pos }, b: { ...o.pos }, depthM: 60 }, facing: 0, revision: 1 };
    const before = goalCounters(w).take ?? { issued: 0 };
    moveTo(w, u, o.pos);
    expect(goalCounters(w).take.issued).toBe(before.issued + 1);
    expect(goalCounterLines(w).some((l) => l.startsWith('take'))).toBe(true);
  });

  it('with the switch off nothing is recorded', () => {
    MOVE_CONTRACT_AB.stand = false;
    const u = put('infantry');
    moveTo(w, u, { x: u.pos.x + 40, z: u.pos.z });
    run(u, 1);
    expect(u.goal).toBeUndefined();
  });
});
