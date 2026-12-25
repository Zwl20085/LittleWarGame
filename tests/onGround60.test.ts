import { describe, expect, it } from 'vitest';
import type { BattleGroup, GroupTask } from '../src/sim/groups/contracts';
import { newPlanMemory } from '../src/sim/groups/forcePlan';
import type { V2 } from '../src/sim/vec';
import { handWorld, tell } from './helpers/command6';

/** 6.0 leaving ground (handOver.ts): only who STANDS on ground covers it or waits for relief. The enemy is in the east. */
const grp = (id: number, centre: V2): BattleGroup => ({ id, owner: 0, kind: 'infantry', name: `g${id}`, members: [id], task: null, state: 'ready', reason: '', stateAt: 0, exec: null, have: {}, strength: 1, centre, refill: 1, merged: [] }) as unknown as BattleGroup;
const hold = (id: number, x: number, z: number, revision = 1): GroupTask => ({ id, revision, kind: 'hold', area: { a: { x, z }, b: { x, z: z + 400 }, depthM: 200 }, facing: 0, level: 1, byPlayer: false });
const back = (second: V2): number[] => {
  const groups = [grp(1, { x: 0, z: 200 }), grp(2, second)];
  const [w, m] = [handWorld(), newPlanMemory()];
  tell(w, groups, new Map([[1, hold(1, 0, 0)], [2, hold(2, 0, 400)]]), m);
  tell(w, groups, new Map([[1, hold(1, -1000, 0, 2)], [2, hold(2, -1000, 400, 2)]]), m);
  return groups.map((g) => g.task!.area.a.x);
};

describe('who leaves ground', () => {
  it('two that stand on theirs go back by turns; one that never got there does not first walk up to cover: both go at once', () => {
    expect(back({ x: 0, z: 600 }).filter((x) => x === 0)).toHaveLength(1);
    expect(back({ x: -1400, z: 600 })).toEqual([-1000, -1000]);
  });
  it('who is not on his stretch waits for no relief there', () => {
    for (const [x, kind] of [[0, 'hold'], [-1400, 'reserve']] as const) {
      const [a, b] = [grp(1, { x, z: 200 }), grp(2, { x: -900, z: 200 })];
      const rear = (id: number): GroupTask => ({ ...hold(id, -900, 0), kind: 'reserve' });
      const [w, m] = [handWorld(), newPlanMemory()];
      tell(w, [a, b], new Map([[1, hold(1, 0, 0)], [2, rear(50)]]), m);
      tell(w, [a, b], new Map([[1, rear(51)], [2, hold(2, 0, 0)]]), m);
      expect(a.task!.kind).toBe(kind);
    }
  });
});
