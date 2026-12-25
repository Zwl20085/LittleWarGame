import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabMapSpec, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { applyDrawn } from '../src/sim/commands/drawn';
import { groupOf, groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { COMMAND6_AB, type BattleGroup, type GroupTask } from '../src/sim/groups/contracts';
import { step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 WHAT THE OLD STRUCTURE'S TESTS PROTECTED AND THE NEW ONE KEEPS (docs/CUTOVER_6.md 7.2; the numbers are its rows).
 * The switch on, real steps, small level lab maps. The groups have the player's tasks, so no plan moves them.
 * A requirement the new structure does not keep has no test here: it stands in the table with what happens instead.
 */
const data = loadGameData();
const W = 3400;
const D = 1500;
const town = (id: string, x: number, z: number, owner: number): LabPlace => ({ id, pos: { x, z }, kind: 'town', owner });
const TOWNS = [town('w', 900, 750, 0), town('e', 2700, 750, 1)];

function scene(id: string, more: Partial<LabMapSpec> = {}): Match {
  const map = labMap({ id: `lab_kept60_${id}`, width: W, depth: D, capitals: [{ x: 200, z: D / 2 }, { x: W - 200, z: D / 2 }], places: TOWNS, roads: [], rivers: [], ...more });
  const m = emptyMatch(data, map, TOWNS, 1, 600, 1);
  for (const f of m.world.factions) f.autoCommand = false;
  return m;
}
const body = (w: World, owner: number, id: string, c: V2, n: number, per = 5, gap = 16): Unit[] => {
  const us = Array.from({ length: n }, (_, i) => { const u = w.spawnUnit(owner, id, { x: c.x + (i % per) * gap, z: c.z + Math.floor(i / per) * gap }, w.factions[owner].fronts[0].id, {}); u.ammo = 1; return u; });
  w.spatial.rebuild(w.aliveUnits);
  return us;
};
function order(w: World, us: Unit[], task: Pick<GroupTask, 'kind' | 'area'>): BattleGroup {
  thinkGroups(w, w.factions[us[0].owner]);
  const g = groupOf(w, us[0])!;
  setTask(w, g, { facing: 0, level: 2, byPlayer: true, ...task });
  return g;
}
function run(m: Match, s: number, each: () => void = () => undefined): void {
  for (let t = 0; t < s && !m.world.result; t++) { for (let k = 0; k < m.world.tickHz; k++) step(m); each(); }
}

beforeEach(() => { COMMAND6_AB.on = true; });
afterEach(() => { COMMAND6_AB.on = false; });

describe('works that were not begun are paid back (row 10)', () => {
  it('a drawn line called off before a hand was on it: the whole price comes back', () => {
    const m = scene('refund');
    const f = m.world.factions[0];
    f.p = f.m = 1000;
    expect(applyDrawn(m, f, { type: 'drawDefenceLine', points: [{ x: 1100, z: 670 }, { x: 1100, z: 750 }, { x: 1100, z: 830 }], template: 'gunLine' })).toEqual({ ok: true });
    expect(f.m).toBeLessThan(1000);
    expect(applyDrawn(m, f, { type: 'cancelDefenceLine', lineId: f.drawn!.lines[0].id })).toEqual({ ok: true });
    expect(f.p).toBeCloseTo(1000, 6);
    expect(f.m).toBeCloseTo(1000, 6);
  });
});

describe('a place is ground its vehicle can get to (row 12)', () => {
  const river = { points: [{ x: 1600, z: 0 }, { x: 1600, z: D }], width: 60, bridges: [], fords: [] };

  it('an area over both banks of a river without a crossing: the tanks take places on their own bank and stand', () => {
    const m = scene('banks', { rivers: [river] });
    const tanks = body(m.world, 0, 'medium_tank', { x: 1300, z: 740 }, 4);
    const g = order(m.world, tanks, { kind: 'hold', area: { a: { x: 1640, z: 670 }, b: { x: 1640, z: 830 }, depthM: 160 } });
    run(m, 120);
    expect(g.state).toBe('ready');
    for (const u of tanks) { expect(u.pos.x).toBeLessThan(1570); expect(u.moving).toBe(false); expect(u.act6?.settled).toBe(true); }
  }, 120_000);

  it('ground wholly beyond it: they come up to the bank, try a few places and stand, without driving to and fro', () => {
    const m = scene('beyond', { rivers: [river] });
    const tanks = body(m.world, 0, 'medium_tank', { x: 1300, z: 740 }, 4);
    order(m.world, tanks, { kind: 'hold', area: { a: { x: 1900, z: 670 }, b: { x: 1900, z: 830 }, depthM: 80 } });
    run(m, 90);
    const at = tanks.map((u) => ({ ...u.pos }));
    run(m, 60);
    tanks.forEach((u, i) => { expect(u.pos.x).toBeLessThan(1570); expect(u.moving).toBe(false); expect(dist(u.pos, at[i])).toBeLessThan(1); });
  }, 120_000);
});

describe('one intruder does not empty the town (row 13)', () => {
  it('of 36 squads that garrison it only a detachment goes for a squad behind them', () => {
    const m = scene('intruder');
    const w = m.world;
    const us = body(w, 0, 'infantry', { x: 820, z: 650 }, 36, 6, 28);
    thinkGroups(w, w.factions[0]);
    for (const g of groupsOf(w, 0)) if (g.kind === 'infantry') setTask(w, g, { kind: 'garrison', area: { a: { x: 900, z: 750 }, b: { x: 900, z: 750 }, depthM: 260 }, facing: 0, level: 1, byPlayer: true });
    run(m, 90);
    const at = new Map(us.map((u) => [u.id, { ...u.pos }]));
    const e = body(w, 1, 'infantry', { x: 800, z: 940 }, 1)[0];
    (e as { fixed: boolean }).fixed = true; // (it stands there: its own side gives it no way out)
    let most = 0;
    run(m, 90, () => {
      if (e.hp > 0) most = Math.max(most, us.filter((u) => u.hp > 0 && dist(u.pos, at.get(u.id)!) > 40 && dist(u.pos, e.pos) < dist(at.get(u.id)!, e.pos) - 30).length);
    });
    if (process.env.SHOW) console.log('row 13: went for it', most, groupsOf(w, 0).map((g) => `${g.members.length}${g.kind[0]}:${g.exec?.hunt ? 'hunt' : '-'}`).join(' '), 'of', us.length, 'hp left', Math.round(e.hp));
    expect(e.hp).toBeLessThanOrEqual(0);
    expect(most).toBeLessThanOrEqual(us.length / 4);
  }, 120_000);
});
