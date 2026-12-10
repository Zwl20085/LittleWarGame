import { describe, expect, it } from 'vitest';
import { MODULE_LEN, ROAD_CLASS, bridgeType, fit, pierSpots, planBridge, railCrossings, roadLengthAt } from '../src/render/water/bridgeLayout';

const crossing = (length: number) => ({ x: 100, z: 50, angle: Math.PI / 2, length, deckY: 3 });

/** Parts cover the bridge end to end without gaps or overlaps (piers sit on joints). */
function coverage(plan: ReturnType<typeof planBridge>, lens: Record<string, number>): void {
  const spans = plan.parts.filter((p) => p.module in lens).map((p) => [p.x - (lens[p.module] * p.sx) / 2, p.x + (lens[p.module] * p.sx) / 2]).sort((a, b) => a[0] - b[0]);
  expect(spans[0][0]).toBeCloseTo(-plan.length / 2, 6);
  expect(spans[spans.length - 1][1]).toBeCloseTo(plan.length / 2, 6);
  for (let k = 1; k < spans.length; k++) expect(spans[k][0]).toBeCloseTo(spans[k - 1][1], 6);
}

describe('bridge type', () => {
  it('chooses timber for short local roads, trusses for through roads and long spans, else stone', () => {
    expect(bridgeType(36, ROAD_CLASS.localMax - 1)).toBe('timber');
    expect(bridgeType(36, 300)).toBe('arch');
    expect(bridgeType(36, ROAD_CLASS.trunkMin)).toBe('truss');
    expect(bridgeType(60, 100)).toBe('truss');
    expect(bridgeType(44, 200)).toBe('arch');
  });

  it('finds the length of the road a bridge sits on', () => {
    const roads = [[{ x: 0, z: 0 }, { x: 300, z: 0 }], [{ x: 0, z: 100 }, { x: 0, z: 150 }, { x: 80, z: 150 }]];
    expect(roadLengthAt(roads, 120, 3)).toBeCloseTo(300, 6);
    expect(roadLengthAt(roads, 40, 148)).toBeCloseTo(130, 6);
  });
});

describe('bridge layout', () => {
  it('fits whole modules with a modest stretch', () => {
    expect(fit(36, 12)).toEqual({ n: 3, sx: 1 });
    const f = fit(28, 12);
    expect(f.n).toBe(2);
    expect(f.sx).toBeCloseTo(28 / 24, 9);
  });

  it('strings stone arches between two abutments with a pier on every joint', () => {
    const p = planBridge(crossing(36), 'arch');
    const M = MODULE_LEN.arch;
    coverage(p, { 'arch.bay': M.bay, 'arch.end': M.end });
    const bays = p.parts.filter((q) => q.module === 'arch.bay');
    expect(bays.length).toBe(2);
    expect(p.piers.length).toBe(1);
    expect(p.parts.filter((q) => q.module === 'arch.end').map((q) => q.flip)).toEqual([false, true]);
  });

  it('builds a truss from portals and panels whose diagonals mirror at mid-span', () => {
    const p = planBridge(crossing(37), 'truss');
    const M = MODULE_LEN.truss;
    coverage(p, { 'truss.panel': M.panel, 'truss.portal': M.panel, 'truss.end': M.end });
    const run = p.parts.filter((q) => q.module === 'truss.panel' || q.module === 'truss.portal');
    expect(run[0].module).toBe('truss.portal');
    expect(run[run.length - 1].module).toBe('truss.portal');
    expect(run[0].flip).toBe(false);
    expect(run[run.length - 1].flip).toBe(true);
    // A 31 m truss needs no river pier; a 70 m one gets one on a panel joint.
    expect(p.piers.length).toBe(0);
    const long = planBridge(crossing(76), 'truss');
    expect(long.piers.length).toBe(1);
    const panel = (76 - 2 * M.end) / fit(76 - 2 * M.end, M.panel, 4).n;
    expect(((long.piers[0] + (76 - 2 * M.end) / 2) / panel) % 1).toBeCloseTo(0, 6);
  });

  it('places timber bents and rail piers on joints and reports them in world space', () => {
    const t = planBridge(crossing(34), 'timber');
    coverage(t, { 'timber.bay': MODULE_LEN.timber.bay, 'timber.end': MODULE_LEN.timber.end });
    expect(t.piers.length).toBe(t.parts.filter((q) => q.module === 'timber.bay').length - 1);
    const r = planBridge(crossing(40), 'rail');
    coverage(r, { 'rail.span': MODULE_LEN.rail.span, 'rail.end': MODULE_LEN.rail.end });
    const w = pierSpots(r);
    expect(w.length).toBe(r.piers.length);
    // angle pi/2: local x runs along world +z.
    for (let k = 0; k < w.length; k++) {
      expect(w[k].x).toBeCloseTo(100, 6);
      expect(w[k].z).toBeCloseTo(50 + r.piers[k], 6);
    }
  });
});

describe('rail crossings', () => {
  // A river band 100 <= z <= 130 (2 m deep), surface at 4.
  const probe = { depthAt: (_x: number, z: number) => (z >= 100 && z <= 130 ? 2 : -1), surfaceAt: () => 4 };

  it('finds one bridge per crossing, padded onto the banks, even across a polyline vertex', () => {
    const line = [{ x: 0, z: 0 }, { x: 0, z: 115 }, { x: 0, z: 300 }];
    const c = railCrossings(line, probe);
    expect(c.length).toBe(1);
    expect(c[0].length).toBeGreaterThan(30);
    expect(c[0].length).toBeLessThan(46);
    expect(c[0].z).toBeCloseTo(116, 0);
    expect(c[0].deckY).toBeCloseTo(5.2, 6);
    expect(c[0].angle).toBeCloseTo(Math.PI / 2, 6);
  });

  it('ignores lines that stay dry', () => {
    expect(railCrossings([{ x: 0, z: 0 }, { x: 0, z: 90 }], probe)).toEqual([]);
  });
});
