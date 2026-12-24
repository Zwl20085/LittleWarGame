import { afterEach, describe, expect, it, vi } from 'vitest';
import { loadGameData } from '../src/data';
import { emptyMatch } from '../scripts/lab/core/arena';
import { inPoly } from '../src/sim/envelop';
import { registerOf, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../src/sim/groups/contracts';
import { POCKET_CLOSED, pocketClosed, pocketWays, ringOfArms, type PocketInput } from '../src/sim/groups/pocketClosed';
import { MAPS } from '../src/sim/maps';
import { unfoldForTest } from './fixtures/openGrid';
import { dist, type V2 } from '../src/sim/vec';

/** 6.0 is the pocket closed (src/sim/groups/pocketClosed.ts): the body, its ways out, who stands on them, the open one. */
const CELL = 32;
/** A plain of 3,200 x 2,560 m; `wall` cells nobody walks. */
const plain = (wall: (x: number, z: number) => boolean = () => false): PocketInput['grid'] => unfoldForTest(100, 80, CELL, wall);
// arms from the west, junction in the east; the enemy's capital far east
const ARMS: PocketInput['arms'] = [[{ x: 800, z: 480 }, { x: 1100, z: 480 }, { x: 2000, z: 1280 }], [{ x: 800, z: 2080 }, { x: 1100, z: 2080 }, { x: 2000, z: 1280 }]];
const CAPITAL = { pos: { x: 3000, z: 1280 }, capital: true };
const BODY = [0, 1, 2].map((i) => ({ id: 10 + i, pos: { x: 1200 + i * 40, z: 1280 }, worth: 50 }));
/** A group in line from a to b, a unit every 100 m. */
const line = (id: number, a: V2, b: V2): PocketInput['ours'][number] => { const n = Math.max(1, Math.ceil(dist(a, b) / 100)); return { id, at: Array.from({ length: n + 1 }, (_, i) => ({ pos: { x: a.x + ((b.x - a.x) * i) / n, z: a.z + ((b.z - a.z) * i) / n }, r: 80 })) }; };
const ask = (o: Partial<PocketInput> = {}): ReturnType<typeof pocketWays> => pocketWays({ grid: plain(), arms: ARMS, enemy: BODY, ours: [], goals: [CAPITAL], ...o });

describe('the ways out of a pocket', () => {
  it('nobody inside: no body, and an empty ring is not a closed pocket', () => {
    const a = ask({ enemy: [{ id: 1, pos: { x: 2600, z: 1280 }, worth: 50 }] });
    expect([a.body.length, a.closed, a.open]).toEqual([0, false, null]);
  });

  it('nobody of ours on the ring: open, the shortest way first, at the junction', () => {
    const a = ask();
    expect(a.body).toEqual([10, 11, 12]);
    expect(a.worth).toBe(150);
    expect(a.closed).toBe(false);
    expect(dist(a.open!.gate, { x: 2000, z: 1280 })).toBeLessThan(100);
    expect(a.ways.length).toBe(POCKET_CLOSED.maxOpen);
    for (let i = 1; i < a.ways.length; i++) { expect(a.ways[i].routeM).toBeGreaterThanOrEqual(a.ways[i - 1].routeM - 1); for (let j = 0; j < i; j++) expect(dist(a.ways[i].gate, a.ways[j].gate)).toBeGreaterThan(POCKET_CLOSED.gateHalfM - CELL); }
  });

  it('a group on the junction alone does not close it: held there, open beside it, with ground to send a group to', () => {
    const a = ask({ ours: [line(7, { x: 1950, z: 1180 }, { x: 1950, z: 1380 })] });
    expect(a.closed).toBe(false);
    expect(a.ways.some((w) => w.heldBy.includes(7))).toBe(true);
    expect(a.open!.heldBy).toEqual([]);
    expect(dist(a.open!.area.a, a.open!.area.b)).toBeCloseTo(2 * POCKET_CLOSED.gateHalfM, 3);
    // (it faces the pocket)
    const p = { x: a.open!.gate.x + Math.cos(a.open!.facing) * 120, z: a.open!.gate.z + Math.sin(a.open!.facing) * 120 };
    expect(inPoly(p, ringOfArms(ARMS))).toBe(true);
  });

  it('both arms in line along their legs: closed; one of them gone: open on its side', () => {
    const north = line(1, ARMS[0][0], ARMS[0][1]);
    const n2 = line(2, ARMS[0][1], ARMS[0][2]);
    const south = line(3, ARMS[1][0], ARMS[1][1]);
    const s2 = line(4, ARMS[1][1], ARMS[1][2]);
    const shut = ask({ ours: [north, n2, south, s2] });
    expect(shut.closed).toBe(true);
    expect(shut.open).toBeNull();
    expect(shut.ways.every((w) => w.heldBy.length > 0)).toBe(true);
    const a = ask({ ours: [north, n2, south] });
    expect(a.closed).toBe(false);
    expect(a.open!.gate.z).toBeGreaterThan(1280);
  });

  it('the ground can close it: a river with one bridge is one way, and one group shuts it', () => {
    const river = plain((x, z) => (x > 1500 && x < 1564 && Math.abs(z - 1280) > 40) || (x > 700 && x < 1564 && (z < 700 || z > 1860)));
    expect(ask({ grid: river }).closed).toBe(false);
    const a = ask({ grid: river, ours: [line(5, { x: 1530, z: 1220 }, { x: 1530, z: 1340 })] });
    expect(a.closed).toBe(true);
    expect(a.ways.length).toBeGreaterThan(0);
    expect(a.ways.every((w) => w.heldBy.includes(5))).toBe(true);
  });

  it('a way the body itself cannot make is no way; a place of its side outside the ring is a goal, one inside is not', () => {
    expect(ask({ march: () => null }).closed).toBe(true);
    expect(ask({ march: () => 200 }).open!.marchS).toBe(200);
    const place = { pos: { x: 1500, z: 300 } };
    expect(ask({ goals: [CAPITAL, place] }).open!.capital).toBe(false);
    expect(ask({ goals: [{ pos: { x: 1500, z: 1280 } }] }).closed).toBe(true);
  });

  it('the same question has the same answer, whatever the order of the lists', () => {
    const ours = [line(1, ARMS[0][1], ARMS[0][2]), line(2, ARMS[1][0], ARMS[1][1])];
    expect(ask({ ours: [...ours].reverse(), enemy: [...BODY].reverse() })).toEqual(ask({ ours }));
  });
});

const shipped = COMMAND6_AB.on;
afterEach(() => { COMMAND6_AB.on = shipped; });

describe('read from the world (Two Wings Plain)', () => {
  it('only what is known counts; units that stand hold a way, units on the march do not; and it is cheap', () => {
    COMMAND6_AB.on = true;
    const def = MAPS.two_wings();
    const m = emptyMatch(loadGameData(), def, def.objectives.map((o) => ({ id: o.id, pos: o.pos, kind: o.kind === 'point' ? 'village' : (o.kind as 'town'), owner: o.id.startsWith('w_') ? 0 : o.id.startsWith('e_') ? 1 : -1 })), 1, 300, 1);
    const w = m.world;
    const f = w.factions[0];
    const arms: PocketInput['arms'] = [[{ x: 2640, z: 1330 }, { x: 2900, z: 1330 }, { x: 3500, z: 1800 }], [{ x: 2640, z: 2270 }, { x: 2900, z: 2270 }, { x: 3500, z: 1800 }]];
    for (let i = 0; i < 6; i++) w.spawnUnit(1, 'infantry', { x: 2980 + (i % 3) * 30, z: 1780 + Math.floor(i / 3) * 30 }, w.factions[1].fronts[0].id);
    w.spatial.rebuild(w.aliveUnits);
    const knows = vi.spyOn(w, 'knows').mockReturnValue(false);
    expect(pocketClosed(w, f, arms, () => 10).body).toEqual([]);
    knows.mockRestore();
    const a = pocketClosed(w, f, arms, () => 10);
    expect(a.body.length).toBe(6);
    expect(a.closed).toBe(false);
    expect(a.open!.marchS).toBeGreaterThan(0);
    // our men right round the ring, a squad every 90 m
    const ring = ringOfArms(arms);
    const us = ring.slice(1).flatMap((b, i) => { const p = ring[i]; const n = Math.ceil(dist(p, b) / 90); return Array.from({ length: n + 1 }, (_, k) => w.spawnUnit(0, 'infantry', { x: p.x + ((b.x - p.x) * k) / n, z: p.z + ((b.z - p.z) * k) / n }, f.fronts[0].id)); });
    w.spatial.rebuild(w.aliveUnits);
    thinkGroups(w, f);
    expect(registerOf(f).list.length).toBeGreaterThan(0);
    expect(pocketClosed(w, f, arms, () => 10).closed).toBe(true);
    for (const u of us) u.order6 = { groupId: 0, role: 'line', purpose: 'move', area: { a: u.pos, b: u.pos, depthM: 0 }, facing: 0, revision: 0 };
    expect(pocketClosed(w, f, arms, () => 10).closed).toBe(false);
    const c0 = process.cpuUsage();
    for (let i = 0; i < 10; i++) pocketClosed(w, f, arms, () => 10);
    const c = process.cpuUsage(c0);
    console.log(`pocketClosed: ${((c.user + c.system) / 10000).toFixed(1)} ms of CPU a look`);
  }, 60000);
});
