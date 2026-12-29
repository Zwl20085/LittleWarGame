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
    const p = planForce({ owner: 0, now: 0, groups: [grp(1, x - 50, 1000)], stretches: [at(x, 800, 2)], options: [], worth: () => W, home, roomM: (p, ux, uz) => Math.max(0, Math.min(...[[p.x, ux], [p.z, uz]].map(([q, u]) => (Math.abs(u) > 1e-9 ? ((u > 0 ? 2000 : 0) - q) / u : Infinity)))) }, newPlanMemory());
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
  it('a smaller blow: beyond the reserve\'s share the free groups are its second echelon, and are fed in when the first is stopped', () => {
    const groups = army(24);
    const m = newPlanMemory();
    const w = handWorld();
    let now = 0;
    // (a body before our line: it ends with the ground it goes for, and asks for no second echelon)
    const row0 = (r: string): number => groups.filter((g) => (m.given[g.id] ?? '').startsWith(r)).length;
    const look = () => { now += 1; return planAndTell(w, input(groups, 300, { now, options: [{ ...option(300), forward: true }], opAxis: { id: 1, enemy: 300 } }), m); };
    const p = look();
    look();
    expect(row0('shoulder:')).toBe(0);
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

describe('the ground is taken when nobody is left on it', () => {
  it('one of the effort on its ground and nothing worth a group known there: taken, though the others still fire; with a body there, not', () => {
    for (const [known, ends] of [[20, true], [300, false]] as const) {
      const groups = army(24);
      const m = newPlanMemory();
      const w = handWorld();
      let now = 0;
      const look = (enemy: number) => { now += 1; return planAndTell(w, input(groups, 300, { now, options: [{ ...option(300), forward: true }], opAxis: { id: 1, enemy } }), m); };
      const first = look(300).main!.first[0];
      look(300);
      look(300);
      for (const id of first) groups.find((g) => g.id === id)!.state = 'engaged';
      look(known);
      expect(m.op).not.toBeNull(); // (nobody is there yet)
      const g = groups.find((x) => x.id === first[0])!;
      g.centre = { x: 300, z: (g.task!.area.a.z + g.task!.area.b.z) / 2 };
      look(known);
      expect(m.ended?.[0]?.reason).toBe(ends ? 'taken' : undefined);
    }
  });
});

describe('an army attacks its equal, and the free force stands where he is', () => {
  it('superiority is asked over who stands on the way, parity with all who can come: an equal who stands thinly there is attacked, in mass there not', () => {
    // (twenty against twenty: ten of his can be there before we are through)
    const run = (stands: number) => planForce(input(army(20), 1000, { options: [{ ...option(1000), axisEnemy: stands }] }), newPlanMemory());
    const p = run(500);
    expect(p.main).not.toBeNull();
    expect(p.main!.first[0].length * W).toBeGreaterThanOrEqual(1000 * FORCE.loseRatio - W / 2);
    // (… no fewer when nobody stands there at all: his late comers are met)
    expect(run(0).main!.first[0].length * W).toBeGreaterThanOrEqual(1000 * FORCE.loseRatio - W / 2);
    // (and twice what we could bring is no attack)
    expect(planForce(input(army(20), 1000, { options: [{ ...option(2500), axisEnemy: 2500 }] }), newPlanMemory()).main).toBeNull();
  });
  it('those who were coming have come: the effort is measured against them, with what of ours has come', () => {
    const groups = army(24);
    const m = newPlanMemory();
    const w = handWorld();
    const look = (now: number, known: number) => planAndTell(w, input(groups, 1000, { now, options: [{ ...option(1000), axisEnemy: 500 }], opAxis: { id: 1, enemy: known } }), m);
    look(1, 500);
    look(2, 1000);
    expect(m.op).not.toBeNull(); // (as many as the price said: it goes on)
    look(3, 5000);
    expect(m.ended?.[0]?.reason).toBe('outweighed');
  });
  it('beyond its share nobody is a reserve: with no effort the others stand on the line, most where most of him is, and stay until the balance has changed', () => {
    const groups = army(20);
    const m = newPlanMemory();
    const w = handWorld();
    const his = [100, 100, 1500, 100, 100];
    let now = 0;
    const look = (e: number[]) => { now += 1; const p = planAndTell(w, input(groups, 0, { now, frontage: () => 40, options: [], stretches: [0, 1, 2, 3, 4].map((i) => ({ ...stretch(i), enemy: e[i] })) }), m); for (const g of groups) if (g.task) { g.centre = { x: (g.task.area.a.x + g.task.area.b.x) / 2, z: (g.task.area.a.z + g.task.area.b.z) / 2 }; g.state = 'ready'; } return p; };
    const p = look(his);
    expect(p.reserve.length * W).toBeLessThanOrEqual(20 * W * FORCE.reserveShare + W);
    // (ten of them fill a stretch of 400 m at the width they fight at; the rest stands beside)
    const on = (s: number): number => Object.values(m.given).filter((k) => k === `hold:${s}`).length;
    expect(on(2)).toBeGreaterThan(Math.max(on(0), on(1), on(3), on(4)));
    for (let k = 0; k < 10; k++) look(his);
    const settled = JSON.stringify(m.given);
    // (a small difference, to and fro: nobody moves)
    for (let k = 0; k < 10; k++) look(his.map((x, i) => (i === 1 || i === 3 ? x + (((k + i) >> 1) % 2 ? 30 : -30) : x)));
    expect(JSON.stringify(m.given)).toBe(settled);
    // (his mass has gone to the next stretch: ours goes after it, one group a look)
    const had = on(3);
    look([100, 100, 100, 1500, 100]);
    expect(on(3) - had).toBeLessThanOrEqual(1);
    for (let k = 0; k < 15; k++) look([100, 100, 100, 1500, 100]);
    expect(on(3)).toBeGreaterThan(had + 2);
    expect(on(3)).toBeGreaterThan(on(2));
  });
});

describe('the go', () => {
  it('who has reported ready has reported: a group that is gathering again at its start line does not put the go off', () => {
    const groups = army(24);
    const m = newPlanMemory();
    const w = handWorld();
    let now = 0;
    // (as many are known there as the whole first echelon only just carries: it waits for everybody)
    const look = (enemy = 500) => { now += 1; return planAndTell(w, input(groups, 500, { now, opAxis: { id: 1, enemy } }), m); };
    const first = look().main!.first[0];
    const on = (id: number): BattleGroup => groups.find((g) => g.id === id)!;
    for (const id of first) on(id).state = 'moving';
    const much = first.length * W * 0.9;
    look(much);
    // one after the other stands ready and is gathering again at the next look: at no look do all stand ready at once
    for (const id of first) { on(id).state = 'ready'; look(much); on(id).state = 'gathering'; if (id !== first[first.length - 1]) expect(on(first[0]).task!.go).toBe(false); }
    look(much);
    expect(on(first[0]).task!.go).toBe(true);
  });
});

describe('an attack that is only tried', () => {
  it('leaves no trace: whoever holds at its entry stays counted there when its first echelon cannot be found', () => {
    let tried = 0;
    for (let s = 0; s < 5; s++) {
      const groups = army(4); // (three on the line of five stretches: a sector lies over two of them)
      const m = newPlanMemory();
      const w = handWorld();
      let now = 0;
      const look = (options: OpOption[]) => {
        now += 1;
        const p = planAndTell(w, input(groups, 0, { now, options }), m);
        for (const g of groups) if (g.task) { g.centre = { x: (g.task.area.a.x + g.task.area.b.x) / 2, z: (g.task.area.a.z + g.task.area.b.z) / 2 }; g.state = 'ready'; }
        return p;
      };
      for (let k = 0; k < 6; k++) look([]);
      const was = { ...m.given };
      // (it can be paid in sum; but against known armour no group of foot without anti-tank guns goes first, so nobody is found)
      const z = s * 400 + 200;
      const p = look([{ ...option(20), entry: { x: 0, z }, axis: [{ x: -100, z }, { x: 900, z }], ground: { x: 300, z }, armour: true }]);
      expect(p.main).toBeNull();
      if (p.refused.join().includes('its first echelon cannot be found')) tried++;
      expect(m.given).toEqual(was);
    }
    expect(tried).toBeGreaterThan(0);
  });
});
