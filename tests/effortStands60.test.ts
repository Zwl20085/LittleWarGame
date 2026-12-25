import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupKind, GroupState } from '../src/sim/groups/contracts';
import { corridorOf, FORCE, newPlanMemory, planForce, type OpOption, type PlanInput, type PlanMemory, type Stretch } from '../src/sim/groups/forcePlan';
import { handWorld, planAndTell } from './helpers/command6';

/**
 * 6.0 an effort goes in where it was priced, and ends when nobody carries it any more (docs/ARCHITECTURE_6.md 3.2).
 * Hand-made groups, no World: the line runs north - south at x = 0, he is in the east.
 */
const W = 100;
const grp = (id: number, x: number, z: number): BattleGroup => ({ id, owner: 0, kind: 'infantry' as GroupKind, name: `g${id}`, members: [id], task: null, state: 'ready' as GroupState, reason: '', stateAt: 0, centre: { x, z }, strength: 1, have: {}, refill: 1, merged: [] });
const stretch = (id: number): Stretch => ({ id, area: { a: { x: 0, z: id * 400 }, b: { x: 0, z: id * 400 + 400 }, depthM: 200 }, facing: 0, floor: 30, hold: W, enemy: W, threat: 0 });
const option = (enemy: number): OpOption => ({ id: 1, kind: 'single', entry: { x: 0, z: 1000 }, axis: [{ x: -100, z: 1000 }, { x: 900, z: 1000 }], ground: { x: 300, z: 1000 }, enemy, worth: 1 });
const army = (n: number): BattleGroup[] => Array.from({ length: n }, (_, i) => grp(i + 1, -60, 200 + (i * 1700) / n));
const input = (groups: BattleGroup[], enemy: number, o: Partial<PlanInput> = {}): PlanInput => ({ owner: 0, now: 0, groups, stretches: [0, 1, 2, 3, 4].map(stretch), options: [option(enemy)], worth: () => W, frontage: () => 200, ...o });

describe('an effort stands or falls as one', () => {
  it('its ground is never wider than the corridor it was priced for: more groups than fit side by side go in deep, each at its own width', () => {
    const groups = army(24);
    const p = planForce(input(groups, 500), newPlanMemory());
    const areas = p.main!.first[0].map((id) => p.tasks.get(id)!.area);
    const wide = corridorOf({ x: -100, z: 1000 }, { x: 300, z: 1000 }) + 100; // (the outermost middle on its edge)
    expect(areas.length * 200).toBeGreaterThan(2 * wide); // (side by side they would not fit)
    for (const a of areas) for (const q of [a.a, a.b]) expect(Math.abs(q.z - 1000)).toBeLessThanOrEqual(wide + 1e-6);
    for (const a of areas) expect(Math.abs(a.b.z - a.a.z)).toBeCloseTo(200, 6);
    // (the whole corridor is gone for, and in the order in which they stand)
    expect(Math.min(...areas.flatMap((a) => [a.a.z, a.b.z]))).toBeCloseTo(1000 - wide, 6);
    expect(Math.max(...areas.flatMap((a) => [a.a.z, a.b.z]))).toBeCloseTo(1000 + wide, 6);
  });
  it('a few groups go side by side as before, no part over another', () => {
    const p = planForce(input(army(12), 100), newPlanMemory());
    const z = p.main!.first[0].map((id) => p.tasks.get(id)!.area).map((a) => [Math.min(a.a.z, a.b.z), Math.max(a.a.z, a.b.z)]).sort((a, b) => a[0] - b[0]);
    expect(z.length).toBeGreaterThan(1);
    for (let i = 1; i < z.length; i++) expect(z[i][0]).toBeCloseTo(z[i - 1][1], 6);
  });

  /** Ten groups' worth of effort against five known; `n` of its groups report themselves stopped, the others fight on. */
  const run = (left: number) => {
    const groups = army(24);
    const m: PlanMemory = newPlanMemory();
    const w = handWorld();
    let now = 0;
    const look = () => { now += 1; return planAndTell(w, input(groups, 500, { now, opAxis: { id: 1, enemy: 500 } }), m); };
    const first = look().main!.first[0];
    look();
    const stop = (): void => { const on = groups.filter((g) => /^(attack|feed):/.test(m.given[g.id] ?? '')).sort((p, q) => first.indexOf(q.id) - first.indexOf(p.id)); on.forEach((g, i) => { g.state = i < left ? 'engaged' : 'blocked'; g.reason = i < left ? '' : 'reason.group.outmatched'; g.stateAt = now + 0.5; }); };
    return { m, look, stop, first, rest: () => { now += 1; } };
  };
  it('one group still fighting does not keep it alive: those not stopped no longer outweigh him, once more together, then it ends', () => {
    const { m, look, stop, first } = run(1);
    expect(first.length).toBeGreaterThanOrEqual(8);
    for (let k = 0; k < 6 && m.op; k++) { stop(); look(); look(); }
    expect(m.ended?.[0]).toMatchObject({ id: 1, reason: 'stopped' });
  });
  it('those that still go outweigh him: the stopped ones bind, the effort goes on', () => {
    const { m, look, stop, first } = run(Math.ceil((500 * FORCE.loseRatio) / W) + 1);
    expect(first.length).toBeGreaterThan(6);
    for (let k = 0; k < 6; k++) { stop(); look(); look(); }
    expect(m.op?.option.id).toBe(1);
    expect(m.op?.again ?? 0).toBe(0);
  });
});

describe('the second line lies on ground there is', () => {
  // (the line at x = 1000 and the capital's: his side east, ours west; the map begins at 0)
  const at = (x: number, z: number, id: number): Stretch => ({ ...stretch(id), area: { a: { x, z }, b: { x, z: z + 400 }, depthM: 200 } });
  const second = (x: number, home: { x: number; z: number }) => {
    const p = planForce({ owner: 0, now: 0, groups: [grp(1, x - 50, 1000)], stretches: [at(x, 800, 2)], options: [], worth: () => W, home, size: { x: 2000, z: 2000 } }, newPlanMemory());
    return p.tasks.get(1)!;
  };
  it('400 m behind the line; before the capital no farther back than the capital; never outside the map', () => {
    expect(second(1000, { x: 200, z: 1000 }).fallback!.a.x).toBeCloseTo(600, 6);
    expect(second(1000, { x: 700, z: 1000 }).fallback!.a.x).toBeCloseTo(700, 6);
    expect(second(300, { x: 200, z: 1900 }).fallback!.a.x).toBeCloseTo(0, 6);
  });
  it('with the capital or the edge of the map at its back a line has none: it holds where it stands', () => {
    expect(second(200, { x: 130, z: 1000 }).fallback).toBeUndefined();
    expect(second(150, { x: 200, z: 1900 }).fallback).toBeUndefined();
  });
});

describe('who is free stands behind the effort, not at the capital', () => {
  it('a limited attack: beyond the reserve\'s share the free groups are its second echelon, and are fed in when the first is stopped', () => {
    const groups = army(24);
    const m = newPlanMemory();
    const w = handWorld();
    let now = 0;
    // (a body before our line: always a limited attack)
    const look = () => { now += 1; return planAndTell(w, input(groups, 300, { now, options: [{ ...option(300), forward: true }], opAxis: { id: 1, enemy: 300 } }), m); };
    const p = look();
    look();
    expect(m.op!.limited).toBe(true);
    const row = (r: string): BattleGroup[] => groups.filter((g) => (m.given[g.id] ?? '').startsWith(r));
    expect(row('exploit:').length).toBeGreaterThan(5);
    expect(row('reserve').length).toBeLessThanOrEqual(Math.ceil(24 * FORCE.reserveShare));
    // (all of the first stopped: the second goes in, and the effort lives)
    for (const id of p.main!.first[0]) { const g = groups.find((x) => x.id === id)!; g.state = 'blocked'; g.reason = 'reason.group.outmatched'; g.stateAt = now + 0.5; }
    look();
    look();
    expect(m.op?.option.id).toBe(1);
    expect(row('feed:').length).toBeGreaterThan(0);
  });
});

describe('a start line, not a start point', () => {
  it('every group of the effort sets out opposite its own part of the ground', () => {
    const p = planForce(input(army(24), 500), newPlanMemory());
    const t = p.main!.first[0].map((id) => p.tasks.get(id)!);
    for (const x of t) {
      const z = (x.area.a.z + x.area.b.z) / 2;
      expect(x.axis![0].x).toBe(-100);
      expect(x.axis![0].z).toBeCloseTo(z, 6);
      expect(x.axis![1].z).toBeCloseTo(z, 6);
    }
    expect(new Set(t.map((x) => Math.round(x.axis![0].z))).size).toBe(t.length);
  });
});
