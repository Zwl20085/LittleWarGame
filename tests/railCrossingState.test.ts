import { describe, expect, it } from 'vitest';
import { RailCrossingSync, crossingStateFor, matchCrossings } from '../src/render/water/railCrossingState';

const look = (state: 0 | 1 | 2, repair = 0) => ({ state, light: false, repair, crossable: false });

describe('rail crossing state for railField', () => {
  it('maps a bridge look to the crossing state railField draws', () => {
    expect(crossingStateFor(look(0))).toEqual({ state: 'intact', progress: 0 });
    expect(crossingStateFor(look(1))).toEqual({ state: 'intact', progress: 0 });
    expect(crossingStateFor(look(2))).toEqual({ state: 'broken', progress: 0 });
    expect(crossingStateFor(look(2, 0.5))).toEqual({ state: 'repairing', progress: 0.5 });
  });

  it('matches each railField crossing to the rail plan at its centre (15 m), or none', () => {
    const plans = [{ type: 'arch', x: 0, z: 0 }, { type: 'rail', x: 100, z: 0 }, { type: 'rail', x: 300, z: 40 }] as const;
    const crossings = [{ line: 0, x0: 90, z0: -10, x1: 110, z1: 10, y: 2 }, { line: 1, x0: 500, z0: 0, x1: 520, z1: 0, y: 2 }];
    expect(matchCrossings(crossings, plans)).toEqual([1, -1]);
  });

  it('calls the railField control only for crossings whose state changed', () => {
    const calls: [number, string, number][] = [];
    const sync = new RailCrossingSync((i, s, p) => calls.push([i, s, p]));
    sync.apply([1, -1, 2], [look(0), look(2), look(2, 0.25)]);
    // Crossing 1 has no plan and starts intact: no call.
    expect(calls).toEqual([[0, 'broken', 0], [2, 'repairing', 0.25]]);
    calls.length = 0;
    sync.apply([1, -1, 2], [look(0), look(2), look(2, 0.25)]);
    expect(calls).toEqual([]);
    sync.apply([2, 1, 0], [look(0), look(0), look(2, 0.5)]);
    // Crossing 0 now repairing, crossing 1 still intact (no call), crossing 2 back to intact.
    expect(calls).toEqual([[0, 'repairing', 0.5], [2, 'intact', 0]]);
  });

  it('sends intact to an index railField still holds as broken after its crossing list was rebuilt', () => {
    const calls: [number, string, number][] = [];
    const sync = new RailCrossingSync((i, s, p) => calls.push([i, s, p]));
    sync.apply([0, 1], [look(2, 0.5), look(2)]);
    calls.length = 0;
    // railField rebuilt: index 1 is now a crossing with no fallen bridge.
    sync.reset();
    sync.apply([0, -1], [look(2, 0.5), look(2)]);
    expect(calls).toEqual([[1, 'intact', 0]]);
  });

  it('sends broken with the fallen span range when the plan is known', async () => {
    const { planBridge, railGapRange } = await import('../src/render/water/bridgeLayout');
    const plan = planBridge({ x: 0, z: 0, angle: 0, length: 60, deckY: 3 }, 'rail');
    const calls: unknown[][] = [];
    new RailCrossingSync((...a) => calls.push(a)).apply([0], [look(2)], [plan]);
    expect(calls).toEqual([[0, 'broken', 0, railGapRange(plan)]]);
  });

  it('does nothing without a railField control (the API not there yet)', () => {
    const sync = new RailCrossingSync(null);
    expect(() => sync.apply([0], [look(2)])).not.toThrow();
  });
});

describe('?bridges=repair media override reaching railField', () => {
  it('sends repairing at STUB_REPAIR with the fallen span range for every rail crossing on seed 7, including rail plans added from railField', async () => {
    const { generateMap } = await import('../src/sim/mapgen');
    const { Terrain } = await import('../src/sim/terrain');
    const { planBridges, railPlanUpdates } = await import('../src/render/water/waterArt');
    const { STUB_REPAIR, bridgeStateFromSearch, railGapRange } = await import('../src/render/water/bridgeLayout');
    const { stubLooksFor } = await import('../src/render/water/bridgeStates');
    const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
    const flag = bridgeStateFromSearch('?quick&map=gen&seed=7&spectate&bridges=repair');
    expect(flag).toBe('repair');
    const plans = planBridges(t, t.visualHeights);
    const rail = plans.filter((p) => p.type === 'rail');
    expect(rail.length).toBeGreaterThan(0);
    // railField's crossings: stretches along the line (s0..s1), ends at the plan's span ends, plus
    // one on a line built during the match (no map plan).
    const crossings = rail.map((p, i) => {
      const h = p.length / 2 - 6;
      const c = Math.cos(p.angle), sn = Math.sin(p.angle);
      return { line: i, s0: 100, s1: 100 + 2 * h, y: 2, x0: p.x - c * h, z0: p.z - sn * h, x1: p.x + c * h, z1: p.z + sn * h };
    });
    crossings.push({ line: 9, s0: 0, s1: 30, y: 2, x0: 5, z0: 5, x1: 35, z1: 5 });
    // The pollRail path (railPlanUpdates), with the override's looks for added plans.
    const all = [...plans];
    const looks = stubLooksFor(plans, flag);
    const { replace, add } = railPlanUpdates(crossings, all);
    for (const [k, plan] of replace) all[k] = plan;
    all.push(...add);
    looks.push(...stubLooksFor(add, flag));
    expect(add.length).toBe(1);
    const planOf = matchCrossings(crossings, all);
    expect(planOf.every((k) => k >= 0)).toBe(true);
    const calls: [number, string, number, unknown][] = [];
    new RailCrossingSync((i, s, p, g) => calls.push([i, s, p, g])).apply(planOf, looks, all);
    // Repairing on every crossing at the plain repair value, with the fallen span's range.
    expect(calls).toEqual(planOf.map((k, i) => [i, 'repairing', STUB_REPAIR, railGapRange(all[k])]));
    for (const [, , , g] of calls) {
      const r = g as { from: number; to: number };
      expect(r.from).toBeGreaterThanOrEqual(0);
      expect(r.to).toBeGreaterThan(r.from);
    }
    // A multi-span bridge falls in one span (a proper part of the crossing); a one-span bridge whole.
    expect(calls.some(([, , , g]) => { const r = g as { from: number; to: number }; return r.to - r.from < 1; })).toBe(true);
  }, 60000);
});
