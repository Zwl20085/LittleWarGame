import { describe, expect, it } from 'vitest';
import { loadGameData } from '../src/data';
import { hqDuty } from '../src/sim/homeguard';
import { dealErrands, errandOf, HOME_SPREAD, HOME_SPREAD_AB, intruderGroups, postOnWork, reservePlace, reservePlaces, roomOnWork, type Errand } from '../src/sim/homeSpread';
import { createMatch } from '../src/sim/sim';
import type { Fort, Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/** 5.1 the home guards of a capital are shared out over the point, the intruders, the works and reserve places (homeSpread.ts). */
const HQ = { x: 0, z: 0 };
const who = (id: number, x: number, z = 0): { id: number; pos: V2 } => ({ id, pos: { x, z } });
const kinds = (m: ReadonlyMap<number, Errand>, k: Errand['kind']): number[] => [...m].filter(([, e]) => e.kind === k).map(([id]) => id).sort((a, b) => a - b);

describe('errands', () => {
  it('intruders near one another are one group, nearest the HQ first', () => {
    const g = intruderGroups([who(3, 100), who(1, 60), who(2, 60 + HOME_SPREAD.groupM - 1), who(4, -90)], HQ);
    expect(g.map((e) => e.id)).toEqual([1, 4]);
  });

  it('the nearest hold the point, the next nearest to it go for the intruder, the rest stand by', () => {
    const guards = Array.from({ length: 60 }, (_, i) => who(i + 1, -(i + 1) * 5));
    const m = dealErrands(guards, [who(100, 70)], HQ, HOME_SPREAD.onPoint, new Map());
    expect(kinds(m, 'point')).toEqual(guards.slice(0, HOME_SPREAD.onPoint).map((u) => u.id));
    expect(kinds(m, 'foe')).toEqual(guards.slice(HOME_SPREAD.onPoint, HOME_SPREAD.onPoint + HOME_SPREAD.perGroup).map((u) => u.id));
    expect(m.size).toBe(HOME_SPREAD.onPoint + HOME_SPREAD.perGroup);
  });

  it('a guard keeps its errand against one a little nearer, and a fallen one is replaced', () => {
    const was = new Map<number, Errand>([[2, { kind: 'point' }]]);
    expect(kinds(dealErrands([who(1, 20), who(2, 30)], [], HQ, 1, was), 'point')).toEqual([2]);
    expect(kinds(dealErrands([who(1, 20), who(2, 20 + HOME_SPREAD.keepM + 1)], [], HQ, 1, was), 'point')).toEqual([1]);
    expect(kinds(dealErrands([who(1, 20)], [], HQ, 1, was), 'point')).toEqual([1]);
  });
});

it('reserve places keep their distance and are on ground only', () => {
  const ps = reservePlaces(HQ, (p) => (p.x > 0 ? p : null));
  expect(ps.length).toBeGreaterThan(50);
  expect(ps.every((p) => p.x > 0 && dist(p, HQ) >= HOME_SPREAD.r0M - 1)).toBe(true);
  expect(ps.every((p, i) => ps.every((q, k) => k === i || dist(p, q) >= HOME_SPREAD.gapM * 0.75))).toBe(true);
});

const data = loadGameData();
interface Scene { w: World; guards: Unit[]; foe: Unit; hq: V2 }
/** 90 guards round a capital in a breach, one intruder 60 m from the HQ. */
function breach(): Scene {
  const w = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 11, difficulty: 'normal', playerSlot: 0, spectate: true }).world;
  const hq = w.hqPos(0);
  for (const o of w.aliveUnits) if (dist(o.pos, hq) < 700) o.hp = 0;
  w.removeDead();
  const nav = w.nav(false, 35);
  const at = (r: number, a: number): V2 => { const p = { x: hq.x + Math.cos(a) * r, z: hq.z + Math.sin(a) * r }; return nav.nearestPassable(p, 60) ?? p; };
  const guards = Array.from({ length: 90 }, (_, i) => w.spawnUnit(0, 'infantry', at(120 + (i % 9) * 20, i * 0.7), w.factions[0].mainFront));
  for (const u of guards) Object.assign(u, { behavior: 'advance', opRole: 'garrison', opObjective: 'hq:0' });
  const foe = w.spawnUnit(1, 'infantry', at(60, 1), w.factions[1].mainFront);
  w.factions[0].command.homeThreat.breach = true;
  w.spatial.rebuild(w.aliveUnits);
  return { w, guards, foe, hq };
}

const crowd = (ps: readonly V2[]): number => Math.max(...ps.map((p) => ps.filter((q) => dist(p, q) <= 40).length));

describe('a breach with 90 guards', () => {
  it('is met by the point guard and a party for the intruder; the others spread within reach of the HQ', () => {
    const goals = (on: boolean): { ps: V2[]; onPoint: number; onFoe: number; hq: V2 } => {
      HOME_SPREAD_AB.on = on;
      const { w, guards, foe, hq } = breach();
      expect(guards.every((u) => hqDuty(w, u))).toBe(true);
      const ps = guards.map((u) => u.dest ?? u.pos);
      return { ps, hq, onPoint: ps.filter((p) => dist(p, hq) < 34).length, onFoe: ps.filter((p) => dist(p, foe.pos) < 10).length };
    };
    try {
      const off = goals(false);
      const on = goals(true);
      process.stdout.write(`HOME SPREAD 90 guards: destinations within 40 m off ${crowd(off.ps)}, on ${crowd(on.ps)}; on the point ${on.onPoint}, at the intruder ${on.onFoe}\n`);
      expect(crowd(off.ps)).toBeGreaterThan(70);
      expect(crowd(on.ps)).toBeLessThanOrEqual(45);
      expect(on.onPoint).toBeGreaterThanOrEqual(HOME_SPREAD.onPoint);
      expect(on.onFoe).toBeGreaterThanOrEqual(HOME_SPREAD.perGroup);
      expect(on.ps.every((p) => dist(p, on.hq) <= HOME_SPREAD.r1M + 10)).toBe(true);
    } finally {
      HOME_SPREAD_AB.on = true;
    }
  });

  it('fills the place of a fallen point guard at the next deal, and a guard keeps its reserve place', () => {
    const { w, guards } = breach();
    const first = guards.filter((u) => errandOf(w, u, true).kind === 'point');
    expect(first.length).toBe(HOME_SPREAD.onPoint);
    first[0].hp = 0;
    w.tick += Math.ceil(HOME_SPREAD.dealS * w.tickHz) + 1;
    const next = guards.filter((u) => u.hp > 0 && errandOf(w, u, true).kind === 'point');
    expect(next.length).toBe(HOME_SPREAD.onPoint);
    const r = guards.find((u) => errandOf(w, u, true).kind === 'reserve')!;
    const p = reservePlace(w, r, r.pos);
    expect(p).not.toBeNull();
    expect(reservePlace(w, r, w.hqPos(0))).toBe(p);
  });

  it('a work takes one guard per workM of its length', () => {
    const { w, guards } = breach();
    const work = { id: 9001, start: { x: 0, z: 0 }, end: { x: HOME_SPREAD.workM * 3, z: 0 } } as unknown as Fort;
    const posted = guards.filter((u) => { const ok = roomOnWork(w, u, work); if (ok) postOnWork(w, u, work.id); return ok; });
    expect(posted.length).toBe(3);
    expect(roomOnWork(w, posted[0], work)).toBe(true);
    postOnWork(w, posted[0], null);
    expect(roomOnWork(w, guards[50], work)).toBe(true);
  });
});
