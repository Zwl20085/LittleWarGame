import { describe, expect, it } from 'vitest';
import { emptyMatch, labMap, type LabPlace } from '../scripts/lab/core/arena';
import { loadGameData } from '../src/data';
import { groupsOf, thinkGroups } from '../src/sim/groups/battleGroups';
import type { BattleGroup } from '../src/sim/groups/contracts';
import { forceInput } from '../src/sim/groups/forcePlanInput';
import { thinkForce } from './helpers/command';
import { stormsCapital } from '../src/sim/groups/storms';
import { wayTo } from '../src/sim/groups/wayTo';
import { step, type Match } from '../src/sim/sim';
import type { Unit } from '../src/sim/types';
import { dist, type V2 } from '../src/sim/vec';
import type { World } from '../src/sim/world';

/**
 * 6.0: what the old command structure did behind the line and the battle groups took over last (docs/CUTOVER_6.md 7.2):
 * the command post is manned in peace (item 8), and a place without a way to it rests until there is one (items 3 and 9).
 */
const data = loadGameData();
const P = (id: string, x: number, z: number, owner: number): LabPlace => ({ id, pos: { x, z }, kind: 'town', owner });
const body = (w: World, o: number, id: string, x: number, z: number, n: number): Unit[] => Array.from({ length: n }, (_, i) => { const u = w.spawnUnit(o, id, { x: x + (i % 5) * 16, z: z + Math.floor(i / 5) * 16 }, {}); u.ammo = 1; return u; });
const post = (w: World): V2 => w.hqPos(0);

/** Capitals 5.6 km apart, side 0's army on its line 1.7 km from its own, side 1 opposite. */
function front(): Match {
  const places = [P('west', 1500, 1000, 0), P('east', 4300, 1000, 1)];
  const m = emptyMatch(data, labMap({ id: 'lab_homepost60', width: 6000, depth: 2000, capitals: [{ x: 200, z: 1000 }, { x: 5800, z: 1000 }], places, roads: [[{ x: 200, z: 1000 }, { x: 5800, z: 1000 }]], rivers: [] }), places, 1, 600, 1);
  for (const z of [300, 700, 1100, 1500]) body(m.world, 0, 'infantry', 1900, z, 12);
  for (const z of [400, 1000, 1500]) body(m.world, 1, 'infantry', 3900, z, 12);
  for (const f of m.world.factions) f.autoCommand = true;
  return m;
}

describe('the command post is manned in peace', () => {
  it('one group has it as its task, the smallest force that does, and stays; somebody stands in the circle; three squads walking in do not win', () => {
    const m = front();
    const w = m.world;
    const r = w.data.rules.victory.command_radius_m;
    const home = (): BattleGroup[] => groupsOf(w, 0).filter((g) => w.factions[0].forcePlan?.given[g.id] === 'hold:-1');
    const t0 = w.time;
    const who = new Set<number>();
    // (the army is 1.7 km away: it needs the time to walk back)
    while (w.time - t0 < 420 && !(w.unitsOf(0).some((u) => u.primary !== null && dist(u.pos, post(w)) <= r))) { step(m); w.fx.length = 0; for (const g of home()) who.add(g.id); }
    expect(home().length).toBe(1);
    expect(who.size).toBe(1);
    expect(w.unitsOf(0).some((u) => u.primary !== null && dist(u.pos, post(w)) <= r)).toBe(true);
    // three squads out of nowhere, 400 m behind the post
    const raid = body(w, 1, 'infantry', post(w).x, post(w).z + 400, 3);
    for (const u of raid) u.manual = { type: 'attackMove', dest: { ...post(w) } } as Unit['manual'];
    let worst = 0;
    const t1 = w.time;
    while (w.time - t1 < 180 && w.factions[0].alive) { step(m); w.fx.length = 0; worst = Math.max(worst, ...Object.values(w.factions[0].hqProgress)); }
    expect(w.factions[0].alive).toBe(true);
    expect(worst).toBeLessThan(w.data.rules.victory.command_capture_seconds / 2);
    expect(raid.filter((u) => u.hp > 0 && !u.routing && dist(u.pos, post(w)) <= r).length).toBe(0);
  }, 300_000);

  it('a group that refits mans it, and no group fit to fight is asked for it', () => {
    const m = front();
    const w = m.world;
    const f = w.factions[0];
    const run = (s: number): void => { const t = w.time; while (w.time - t < s) { step(m); w.fx.length = 0; } };
    run(10);
    const worn = groupsOf(w, 0).find((g) => g.kind === 'infantry' && g.members.length >= 8 && f.forcePlan!.given[g.id] !== 'hold:-1')!;
    f.m = 0;
    for (const id of worn.members.slice(4)) w.units.get(id)!.hp = 0;
    // (it walks 1.7 km)
    run(420);
    const inCircle = (g: BattleGroup): boolean => g.members.some((id) => { const u = w.units.get(id); return !!u && u.hp > 0 && dist(u.pos, post(w)) <= w.data.rules.victory.command_radius_m; });
    const floor = (): number => forceInput(w, f).stretches.find((x) => x.id === -1)?.floor ?? 0;
    const least = w.data.rules.infiltration.report_min_value;
    expect(worn.state).toBe('spent');
    expect(f.forcePlan!.refitAt?.[worn.id]).toEqual(post(w));
    expect(inCircle(worn)).toBe(true);
    expect(floor()).toBe(0);
    // on its way there it does not man it yet
    const at = { ...worn.centre };
    worn.centre = { x: post(w).x + 400, z: post(w).z };
    expect(floor()).toBe(least);
    worn.centre = at;
    // fit again: at that very look the post asks for a group, though the mark of the refit stands until the plan is made
    worn.state = 'ready';
    worn.strength = 0.8;
    expect(f.forcePlan!.refit?.[worn.id]).toBe(true);
    expect(floor()).toBe(least);
  }, 300_000);

  it('in peace its floor is the least body that comes unreported; a known body at the capital raises what is held there, not the floor; nothing is asked when a line runs through it', () => {
    const w = front().world;
    const f = w.factions[0];
    thinkGroups(w, f);
    const home = () => forceInput(w, f).stretches.find((s) => s.id === -1);
    const floor = (): number | undefined => home()?.floor;
    thinkForce(w, f);
    expect(floor()).toBe(w.data.rules.infiltration.report_min_value);
    const raid = body(w, 1, 'infantry', post(w).x + 120, post(w).z + 200, 6);
    w.spatial.rebuild(w.aliveUnits);
    const threatened = home()!;
    expect(threatened.hold).toBeGreaterThan(w.data.rules.infiltration.report_min_value * 2);
    expect(threatened.floor).toBe(w.data.rules.infiltration.report_min_value);
    for (const u of raid) u.hp = 0;
    // a group that holds ground with the post in it mans it
    const g = groupsOf(w, 0)[0];
    for (const id of g.members) { const u = w.units.get(id)!; u.pos.x = post(w).x + 60; u.pos.z = post(w).z; }
    thinkGroups(w, f);
    g.task = { ...g.task!, kind: 'hold', area: { a: { x: post(w).x + 20, z: 700 }, b: { x: post(w).x + 20, z: 1300 }, depthM: 200 } };
    f.forcePlan!.given[g.id] = 'hold:1';
    expect(floor() ?? 0).toBe(0);
  });
});

describe('a place without a way rests', () => {
  /** A river without a bridge through the whole map at x 1500; one free town on each bank. */
  const river = (roads: V2[][]): World => {
    const places = [P('own', 700, 750, 0), P('near', 1100, 400, -1), P('far', 2000, 400, -1), P('foe', 2700, 750, 1)];
    const m = emptyMatch(data, labMap({ id: `lab_noway60_${roads.length}`, width: 3400, depth: 1500, capitals: [{ x: 200, z: 750 }, { x: 3200, z: 750 }], places, roads, rivers: [{ points: [{ x: 1500, z: -100 }, { x: 1500, z: 1600 }], width: 60, fords: [] }] }), places, 1, 300, 1);
    for (const z of [400, 800, 1100]) body(m.world, 0, 'infantry', 800, z, 9);
    return m.world;
  };
  const at = (x: number, z: number): { a: V2; b: V2; depthM: number } => ({ a: { x, z }, b: { x, z }, depthM: 0 });

  it('no bridge: nobody is sent across, and the plan says why; the place on our bank is taken', () => {
    const w = river([]);
    const f = w.factions[0];
    thinkGroups(w, f);
    const g = groupsOf(w, 0)[0];
    expect(wayTo(w, g, at(1100, 400))).toBe(true);
    expect(wayTo(w, g, at(2000, 400))).toBe(false);
    const plan = thinkForce(w, f)!;
    const goal = [...plan.tasks.values()].filter((t) => t.kind === 'take').map((t) => t.area.a.x);
    expect(goal.some((x) => x < 1500)).toBe(true);
    expect(goal.some((x) => x > 1500)).toBe(false);
    expect(plan.refused.some((r) => r.includes('no way'))).toBe(true);
  });

  it('with a bridge the same place is one like others', () => {
    const w = river([[{ x: 200, z: 750 }, { x: 3200, z: 750 }]]);
    thinkGroups(w, w.factions[0]);
    expect(wayTo(w, groupsOf(w, 0)[0], at(2000, 400))).toBe(true);
    expect(forceInput(w, w.factions[0]).noWay).toEqual([]);
  });
});

describe('who storms a capital', () => {
  it('the units of a group whose attack goes for the enemy capital, and nobody else', () => {
    const w = front().world;
    const f = w.factions[0];
    thinkGroups(w, f);
    const [a, b] = groupsOf(w, 0);
    const hq = w.hqPos(1);
    const task = (kind: 'attack' | 'hold', p: V2): never => ({ id: 1, revision: 1, kind, area: { a: p, b: p, depthM: 200 }, facing: 0, level: 2, byPlayer: false }) as never;
    a.task = task('attack', hq);
    b.task = task('attack', { x: 4300, z: 1000 });
    expect(stormsCapital(w, w.units.get(a.members[0])!)).toBe(true);
    expect(stormsCapital(w, w.units.get(b.members[0])!)).toBe(false);
    a.task = task('hold', hq);
    expect(stormsCapital(w, w.units.get(a.members[0])!)).toBe(false);
  });
});
