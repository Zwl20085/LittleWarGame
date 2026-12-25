import { describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, setTask, thinkGroups } from '../src/sim/groups/battleGroups';
import { step } from '../src/sim/sim';
import { thinkCommand6 } from '../src/sim/groups/command6';
import { type BattleGroup } from '../src/sim/groups/contracts';
import { forcePlanOf, thinkForce } from '../src/sim/groups/forcePlanInput';
import { stepGroups } from '../src/sim/groups/groupExec';
import { infiltrationReports, reportInfiltrators } from '../src/sim/infiltration';
import type { Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0 battle groups: what the old structure did at the end of a war, at a capital and against raids (docs/CUTOVER_6.md,
 * section 7), asked of the new one. Hand-made scenes on a level map; the capitals lie at x 200 and x 3200.
 */
const data = loadGameData();
const town = (id: string, x: number, z: number, owner: number): LabPlace => ({ id, pos: { x, z }, kind: 'town', owner });
const match = (places: LabPlace[]): Match => {
  const map = labMap({ id: 'lab_last60', width: 3400, depth: 1500, capitals: [{ x: 200, z: 750 }, { x: 3200, z: 750 }], places, roads: [[{ x: 200, z: 750 }, { x: 3200, z: 750 }]], rivers: [] });
  return emptyMatch(data, map, places, 1, 600, 1);
};
const scene = (places: LabPlace[]): World => match(places).world;
const body = (w: World, owner: number, id: string, c: V2, n: number): Unit[] => {
  const out: Unit[] = [];
  for (let i = 0; i < n; i++) out.push(w.spawnUnit(owner, id, { x: c.x + (i % 5) * 16, z: c.z + Math.floor(i / 5) * 16 }, {}));
  w.spatial.rebuild(w.aliveUnits);
  return out;
};
const kinds = (w: World, o: number): string[] => groupsOf(w, o).map((g) => g.task?.kind ?? '-');
const second = (w: World): void => { w.tick += w.tickHz; };

describe('two sides are left', () => {
  const last = (mine: number): World => {
    const w = scene([town('w', 900, 750, 0), town('m', 1500, 750, 0)]);
    for (let i = 0; i < mine; i++) body(w, 0, 'infantry', { x: 2000, z: 200 + (i * 1100) / mine }, 12);
    body(w, 1, 'infantry', { x: 2900, z: 650 }, 14);
    return w;
  };

  it('the stronger side names the last enemy as its target, lays the siege, and stays with it look after look', () => {
    const w = last(7);
    const f = w.factions[0];
    thinkCommand6(w, f);
    expect(f.command.finishTarget).toBe(1);
    expect(kinds(w, 0)).toContain('attack');
    // (the enemy stands before his capital: no group is laid round it before the first echelon is through him)
    expect(kinds(w, 0)).not.toContain('block');
    const told = (): string => groupsOf(w, 0).map((g) => `${g.id}:${g.task?.id}:${g.task?.revision}`).join(' ');
    const before = told();
    for (let i = 0; i < 5; i++) { second(w); thinkCommand6(w, f); expect(f.command.finishTarget).toBe(1); expect(kinds(w, 0)).not.toContain('block'); }
    expect(told()).toBe(before);
    // (the ring is closed once the first echelon is through the ground before the capital: ARCHITECTURE_6.md 6.10)
    for (const g of groupsOf(w, 0)) if (g.task?.kind === 'attack') g.state = 'done';
    thinkForce(w, f);
    const ring = groupsOf(w, 0).filter((g) => g.task?.kind === 'block');
    expect(ring.length).toBe(2);
    for (const g of ring) expect(dist(g.task!.area.a, w.hqPos(1))).toBeLessThan(600);
  });

  /** Until the war is over or `s` seconds have gone. */
  const war = (m: Match, s: number): void => { const t0 = m.world.time; while (!m.world.result && m.world.time - t0 < s) step(m); };
  const poor = (w: World): void => { w.factions[1].p = 0; w.factions[1].m = 0; };
  const noRing = (w: World): void => { for (const u of w.aliveUnits) if (u.owner === 1 && u.fixed) u.hp = 0; w.removeDead(); w.forts.length = 0; };

  it('an EMPTY capital falls to a group that stands in it: the command post is stood on until it is taken, and the war is over', () => {
    const m = match([town('w', 900, 750, 0)]);
    const w = m.world;
    noRing(w);
    for (const u of body(w, 0, 'infantry', { x: 3000, z: 700 }, 12)) u.ammo = 1;
    poor(w);
    thinkGroups(w, w.factions[0]);
    const g = groupsOf(w, 0)[0];
    setTask(w, g, { kind: 'attack', area: { a: { ...w.hqPos(1) }, b: { ...w.hqPos(1) }, depthM: 250 }, axis: [{ x: 2990, z: 720 }, { ...w.hqPos(1) }], facing: 0, level: 2, byPlayer: true });
    war(m, 240);
    expect(w.result?.winners).toEqual([0]);
    expect(w.factions[1].alive).toBe(false);
  }, 60_000);

  it('a capital with a GARRISON falls after a fight; two sides left lead to an end by the plan alone, in one operation', () => {
    const m = match([town('w', 900, 750, 0), town('m', 1500, 750, 0)]);
    const w = m.world;
    for (const z of [300, 600, 900, 1200]) for (const u of [...body(w, 0, 'infantry', { x: 2500, z }, 14), ...body(w, 0, 'mg', { x: 2480, z: z + 60 }, 2)]) u.ammo = 1;
    for (const u of body(w, 0, 'medium_tank', { x: 2400, z: 700 }, 8)) u.ammo = 1;
    const garrison = body(w, 1, 'infantry', { x: 3150, z: 700 }, 10);
    for (const u of garrison) u.ammo = 1;
    poor(w);
    war(m, 700);
    expect(garrison.filter((u) => u.hp <= 0).length).toBeGreaterThan(0);
    expect(w.result?.winners).toEqual([0]);
    expect((w.factions[0].forcePlan?.ended ?? []).filter((e) => e.age <= 2).length).toBeLessThan(2);
  }, 120_000);

  it('the weaker side does not storm: it holds, its capital among the ground it holds', () => {
    const w = last(7);
    const f = w.factions[1];
    thinkCommand6(w, f);
    expect(kinds(w, 1)).not.toContain('attack');
    expect(forcePlanOf(f)!.tasks.size).toBe(groupsOf(w, 1).length);
  });
});

describe('a raid behind the line', () => {
  const w0 = (): { w: World; raid: Unit[]; line: BattleGroup[]; reserve: BattleGroup; far: BattleGroup } => {
    const w = scene([town('w1', 1200, 750, 0), town('w2', 700, 400, 0), town('e', 2600, 750, 1)]);
    body(w, 0, 'infantry', { x: 1700, z: 350 }, 12);
    body(w, 0, 'infantry', { x: 1700, z: 1100 }, 12);
    body(w, 0, 'infantry', { x: 1000, z: 900 }, 12);
    body(w, 0, 'infantry', { x: 250, z: 300 }, 12);
    const raid = body(w, 1, 'infantry', { x: 700, z: 1250 }, 5);
    for (const f of w.factions) thinkGroups(w, f);
    const near = (p: V2): BattleGroup => [...groupsOf(w, 0)].sort((a, b) => dist(a.centre, p) - dist(b.centre, p))[0];
    const line = [near({ x: 1700, z: 350 }), near({ x: 1700, z: 1100 })];
    const [reserve, far] = [near({ x: 1000, z: 900 }), near({ x: 250, z: 300 })];
    line.forEach((g, i) => setTask(w, g, { kind: 'hold', area: { a: { x: 1750, z: i * 750 + 10 }, b: { x: 1750, z: i * 750 + 740 }, depthM: 250 }, facing: 0, level: 1, byPlayer: false }));
    setTask(w, reserve, { kind: 'reserve', area: { a: { x: 1000, z: 900 }, b: { x: 1000, z: 900 }, depthM: 300 }, facing: 0, level: 0, byPlayer: false });
    setTask(w, far, { kind: 'reserve', area: { a: { x: 250, z: 300 }, b: { x: 250, z: 300 }, depthM: 300 }, facing: 0, level: 0, byPlayer: false });
    return { w, raid, line, reserve, far };
  };
  const look = (w: World): void => { second(w); reportInfiltrators(w); stepGroups(w, groupsOf(w, 0)); };
  /** Units of a group sent to the raid. */
  const sent = (w: World, g: BattleGroup, p: V2): number => g.members.filter((id) => { const o = w.unitAlive(id)?.order6; return o?.purpose === 'take' && dist(o.area.a, p) < 200; }).length;

  it('is reported once it is known behind the line, and ONE group answers: the nearest reserve, with a detachment', () => {
    const { w, raid, line, reserve, far } = w0();
    for (let i = 0; i < 3; i++) look(w);
    const rep = infiltrationReports(w.factions[0]).find((r) => r.noted);
    expect(rep).toBeDefined();
    expect(raid.every((u) => rep!.ids.includes(u.id))).toBe(true);
    expect(sent(w, reserve, raid[0].pos)).toBeGreaterThan(0);
    for (const g of [...line, far]) expect(sent(w, g, raid[0].pos)).toBe(0);
    // it stays the one while its men are out and in contact
    reserve.state = 'engaged';
    for (const id of reserve.members) { const u = w.unitAlive(id)!; if (u.order6?.purpose === 'take') { u.pos.x = 760; u.pos.z = 1150; } }
    w.spatial.rebuild(w.aliveUnits);
    for (let i = 0; i < 3; i++) look(w);
    for (const g of [...line, far]) expect(sent(w, g, raid[0].pos)).toBe(0);
    // the raid gone: the detachment goes back to its group's ground
    for (const u of raid) u.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    look(w);
    expect(sent(w, reserve, { x: 700, z: 1250 })).toBe(0);
  });

  it('an enemy in front of the line, or inside the stretch a group holds, is no raid; without a reserve the nearest group that holds answers', () => {
    const { w, raid, line, reserve, far } = w0();
    for (const x of [2100, 1650]) {
      raid.forEach((u, i) => { u.pos.x = x + i * 10; });
      w.spatial.rebuild(w.aliveUnits);
      look(w);
      expect(infiltrationReports(w.factions[0]).length).toBe(0);
    }
    raid.forEach((u, i) => { u.pos.x = 2400 + i * 10; });
    w.spatial.rebuild(w.aliveUnits);
    look(w); // (the group in whose stretch it stood is done with it)
    raid.forEach((u, i) => { u.pos.x = 1200 + i * 10; u.pos.z = 1300; });
    w.spatial.rebuild(w.aliveUnits);
    for (const g of [reserve, far]) setTask(w, g, { kind: 'take', area: { a: { x: 300, z: 300 }, b: { x: 300, z: 300 }, depthM: 100 }, facing: 0, level: 1, byPlayer: true });
    for (let i = 0; i < 3; i++) look(w);
    expect(sent(w, line[1], raid[0].pos)).toBeGreaterThan(0);
    expect(sent(w, line[0], raid[0].pos)).toBe(0);
  });

  it('near the capital it raises the alert with its bearing, and the capital is held by a group; gone, the alert ends', () => {
    const { w, raid } = w0();
    const f = w.factions[0];
    const ht = f.command.homeThreat;
    // (a capital is threatened by a body that can be there before help, no longer by any within 900 m: it stands 500 m off and goes nowhere)
    raid.forEach((u, i) => { u.pos.x = 200 + i * 10; u.pos.z = 1250; });
    w.spatial.rebuild(w.aliveUnits);
    thinkForce(w, f);
    expect([ht.alert, ht.active]).toEqual([false, false]);
    // (it is at the capital, nearer than any group of ours)
    raid.forEach((u, i) => { u.pos.x = w.hqPos(0).x - 20 + i * 10; u.pos.z = w.hqPos(0).z + 100; });
    w.spatial.rebuild(w.aliveUnits);
    thinkForce(w, f);
    expect([ht.alert, ht.active]).toEqual([true, true]);
    expect(Math.abs(ht.bearing - Math.PI / 2)).toBeLessThan(0.3);
    expect(groupsOf(w, 0).some((g) => (g.task?.kind === 'hold' || g.task?.kind === 'garrison') && dist(g.task.area.a, w.hqPos(0)) < 50)).toBe(true);
    // (a raid of five squads does not strip the line)
    expect(groupsOf(w, 0).filter((g) => g.task?.kind === 'hold' || g.task?.kind === 'screen').length).toBeGreaterThan(1);
    for (const u of raid) u.hp = 0;
    w.removeDead();
    w.spatial.rebuild(w.aliveUnits);
    second(w);
    thinkForce(w, f);
    expect([ht.alert, ht.active]).toEqual([false, false]);
  });
});

describe('the command post', () => {
  it('a group that holds the capital has a squad standing on the post, inside the radius that keeps it from being taken', () => {
    const w = scene([town('w1', 1200, 750, 0)]);
    body(w, 0, 'infantry', { x: 220, z: 740 }, 12);
    thinkGroups(w, w.factions[0]);
    const g = groupsOf(w, 0)[0];
    const c = w.hqPos(0);
    setTask(w, g, { kind: 'hold', area: { a: { ...c }, b: { ...c }, depthM: 300 }, facing: 0, level: 1, byPlayer: false });
    stepGroups(w, groupsOf(w, 0));
    const on = g.members.map((id) => w.unitAlive(id)!.order6!).filter((o) => dist(o.area.a, c) < 1 && o.area.depthM <= data.rules.victory.command_radius_m);
    expect(on.length).toBe(1);
  });
});

describe('transport jobs', () => {
  it('an own economic site no road reaches gets one', () => {
    const w = scene([town('w1', 1200, 750, 0)]);
    const f = w.factions[0];
    body(w, 0, 'engineer', { x: 700, z: 900 }, 2);
    f.m = 1e4;
    f.p = 1e4;
    const at = { x: 700, z: 1050 };
    w.econZones.push({ id: w.newId(), kind: 'ezone1', pos: at, facing: 0, owner: 0, level: 1, target: 1, hp: 1, maxHp: 1, progress: 1, ruined: false, linked: false });
    for (let i = 0; i < 40 && w.transport!.jobs.length === 0; i++) { second(w); thinkCommand6(w, f); }
    const job = w.transport!.jobs.find((j) => j.owner === 0 && j.kind === 'road');
    expect(job).toBeDefined();
    expect(Math.min(dist(job!.a, at), dist(job!.b, at))).toBeLessThan(1);
  });
});
