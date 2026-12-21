import { describe, expect, it } from 'vitest';
import { TRENCH_POSE } from '../src/render/trenchPose';
import { bayCurrent, bayFacing, bayManX, bayManZ, cachedBay, newBayCache, TRENCH_DRAW, trenchSink } from '../src/render/units/trenchView';

/** 5.1 squads drawn in a trench bay: the per-view layout cache and the drawn sink (units/trenchView.ts). */
describe('bay cache', () => {
  it('lays the bay out once while the place, head count and trench token hold, again when any changes', () => {
    const c = newBayCache();
    let calls = 0;
    const lay = (x: number, _z: number, n: number, out: Float64Array, o: number): number => {
      calls++;
      for (let k = 0; k < n; k++) { out[o + k * 2] = x + k; out[o + k * 2 + 1] = -k; }
      return x > 0 ? 1.2 : NaN;
    };
    expect(cachedBay(c, 5, 5, 7, 4, lay)).toBe(true);
    expect(bayFacing(c)).toBe(1.2);
    expect(bayManX(c, 3)).toBe(8);
    expect(bayManZ(c, 3)).toBe(-3);
    for (let i = 0; i < 5; i++) cachedBay(c, 5, 5, 7, 4, lay);
    expect(calls).toBe(1);
    expect(bayCurrent(c, 5, 5, 7, 4)).toBe(true);
    // A new token (a bay finished under the squad, a neighbour arrived), a casualty, a move.
    expect(bayCurrent(c, 5, 5, 8, 4)).toBe(false);
    cachedBay(c, 5, 5, 8, 4, lay);
    cachedBay(c, 5, 5, 8, 3, lay);
    expect(calls).toBe(3);
    expect(cachedBay(c, -5, 5, 8, 3, lay)).toBe(false);
    expect(calls).toBe(4);
  });

  it('holds TRENCH_POSE.maxMen men; any more stand where the last one does', () => {
    const c = newBayCache();
    const n = TRENCH_POSE.maxMen + 3;
    let laid = 0;
    cachedBay(c, 1, 1, 1, n, (_x, _z, m, out, o) => { laid = m; for (let k = 0; k < m; k++) out[o + k * 2] = k; return 0; });
    expect(laid).toBe(TRENCH_POSE.maxMen);
    expect(bayManX(c, n - 1)).toBe(TRENCH_POSE.maxMen - 1);
  });
});

describe('drawn sink', () => {
  it('lowers a man by sinkM but never past maxSinkShare of his height', () => {
    expect(trenchSink()).toBeCloseTo(Math.min(TRENCH_DRAW.sinkM, TRENCH_DRAW.maxSinkShare * TRENCH_DRAW.figureM), 12);
    expect(trenchSink({ ...TRENCH_DRAW, sinkM: 10 })).toBeCloseTo(TRENCH_DRAW.maxSinkShare * TRENCH_DRAW.figureM, 12);
    expect(trenchSink()).toBeGreaterThan(0);
  });
});
