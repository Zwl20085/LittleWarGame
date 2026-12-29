import { describe, expect, it } from 'vitest';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import type { TransportState } from '../src/sim/transportstate';
import { RailField } from '../src/render/railField';
import { bedHeightAlong, bedTaper, cumulative, lineCrossings, NEAR_M, pointAt, TAPER_M, trackDrawn, type CrossingStatus, type P2 } from '../src/render/trains/crossings';
import { LINE_SHAPE, smoothLine, straightenSpans } from '../src/render/trains/lineShape';
import type { TrackFns } from '../src/render/trains/trackField';
import { addBed, TRACK_SCALE, TrackMesh } from '../src/render/trains/trackGeometry';

/** Largest heading change (degrees) between consecutive segments of a polyline over [s0, s1]. */
function maxTurn(pts: readonly P2[], s0 = -Infinity, s1 = Infinity): number {
  const cum = cumulative(pts);
  let worst = 0;
  for (let k = 1; k < pts.length - 1; k++) {
    if (cum[k] < s0 || cum[k] > s1) continue;
    const a = Math.atan2(pts[k].z - pts[k - 1].z, pts[k].x - pts[k - 1].x);
    const b = Math.atan2(pts[k + 1].z - pts[k].z, pts[k + 1].x - pts[k].x);
    let d = b - a;
    while (d > Math.PI) d -= 2 * Math.PI;
    while (d < -Math.PI) d += 2 * Math.PI;
    worst = Math.max(worst, Math.abs((d * 180) / Math.PI));
  }
  return worst;
}

/** Distance from p to the polyline. */
function distTo(pts: readonly P2[], p: P2): number {
  let best = Infinity;
  for (let k = 1; k < pts.length; k++) {
    const a = pts[k - 1];
    const dx = pts[k].x - a.x;
    const dz = pts[k].z - a.z;
    const L2 = dx * dx + dz * dz;
    const t = L2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / L2)) : 0;
    best = Math.min(best, Math.hypot(a.x + dx * t - p.x, a.z + dz * t - p.z));
  }
  return best;
}

// A sim-like line: arcs meeting at a 30-degree reverse kink (the S-wiggle), then a straight run.
const wiggle: P2[] = [{ x: 0, z: 0 }, { x: 30, z: 0 }, { x: 50, z: 5 }, { x: 70, z: 0 }, { x: 160, z: 0 }];

describe('rail line plan shape', () => {
  it('smooths kinks into gentle bends, ends kept, no point moved more than maxShiftM', () => {
    expect(maxTurn(wiggle)).toBeGreaterThan(25);
    const s = smoothLine(wiggle);
    expect(s[0]).toEqual(wiggle[0]);
    expect(s[s.length - 1]).toEqual(wiggle[wiggle.length - 1]);
    // Tangent-continuous at the sampling scale: no more than 6 degrees per 3 m step.
    expect(maxTurn(s)).toBeLessThan(6);
    for (const p of s) expect(distTo(wiggle, p)).toBeLessThanOrEqual(LINE_SHAPE.maxShiftM + 1e-9);
  });
  it('lays a span straight on its chord and blends back tangentially', () => {
    const s = smoothLine(wiggle);
    const out = straightenSpans(s, [{ s0: 35, s1: 65 }]);
    const cum = cumulative(s);
    const a = pointAt(s, cum, 35);
    const b = pointAt(s, cum, 65);
    const ux = (b.x - a.x) / Math.hypot(b.x - a.x, b.z - a.z);
    const uz = (b.z - a.z) / Math.hypot(b.x - a.x, b.z - a.z);
    for (let k = 0; k < out.length; k++) {
      if (cum[k] < 35 || cum[k] > 65) continue;
      expect(Math.abs((out[k].x - a.x) * -uz + (out[k].z - a.z) * ux)).toBeLessThan(1e-9);
    }
    expect(maxTurn(out)).toBeLessThan(6);
    // Untouched beyond the blend.
    for (let k = 0; k < out.length; k++) if (cum[k] > 65 + LINE_SHAPE.blendM) expect(out[k]).toEqual(s[k]);
  });
  it('leaves a span on a real curve alone', () => {
    const arc: P2[] = [];
    for (let i = 0; i <= 40; i++) arc.push({ x: 80 * Math.sin(i / 40), z: 80 * (1 - Math.cos(i / 40)) });
    expect(straightenSpans(arc, [{ s0: 5, s1: 75 }])).toEqual(arc);
  });
});

describe('rail approach profile', () => {
  const line: P2[] = [{ x: 0, z: 0 }, { x: 200, z: 0 }];
  // Water 100..120 (deck 3), a bank hump 6 m before the near abutment higher than the deck.
  const deck = (x: number): number => (x >= 100 && x <= 120 ? 3 : NaN);
  const ground = (x: number): number => 2 + 2 * Math.exp(-(((x - 89) / 2) ** 2));
  const cs = lineCrossings(0, line, deck, ground);

  it('raises the deck to the highest bank within NEAR_M of the abutments', () => {
    expect(cs).toHaveLength(1);
    expect(cs[0].s0).toBeCloseTo(95, 6);
    expect(cs[0].y).toBeGreaterThan(3.99);
  });
  it('eases down from the deck monotonically, no hump, no step', () => {
    const c = cs[0];
    let last = c.y;
    for (let s = c.s0; s >= c.s0 - NEAR_M - 30; s -= 0.25) {
      const y = bedHeightAlong(cs, 0, s, ground(s));
      expect(y).toBeLessThanOrEqual(last + 1e-9);
      expect(last - y).toBeLessThan(0.06);
      last = y;
    }
  });
  it('thins the ballast to the sleepers foot at the deck over TAPER_M', () => {
    const c = cs[0];
    expect(bedTaper(cs, 0, c.s0)).toBe(0);
    expect(bedTaper(cs, 0, c.s0 - TAPER_M)).toBe(1);
    expect(bedTaper(cs, 0, c.s0 - TAPER_M / 2)).toBeCloseTo(0.5, 6);
    const m = new TrackMesh();
    addBed(m, line, () => 3, false, { span: (s) => s >= c.s0 && s <= c.s1, taper: (s) => bedTaper(cs, 0, s) });
    // The highest bed vertex at the abutment sits at the sleepers' foot (0.21 * scale above the bed height).
    let top = -Infinity;
    for (let i = 0; i < m.pos.length; i += 3) if (Math.abs(m.pos[i] - c.s0) < 0.02) top = Math.max(top, m.pos[i + 1]);
    expect(top).toBeCloseTo(3 + 0.21 * TRACK_SCALE, 2);
  });
});

describe('seed 7: drawn lines smooth in plan, straight over every deck', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
  const lines = (t.def.rails ?? []).map((r, id) => ({ id, a: -1, b: -1, pts: r.pts, cum: [], len: 0, cut: false, owner: -1, heldBy: -1, built: false }));
  const st = { roads: null, stations: [], lines, trains: [], riders: [], jobs: [], builtRoads: [], sidings: [], nextId: 0, version: 1 } as unknown as TransportState;
  const rf = new RailField(t, () => st, () => '#888888', true, true);
  rf.update(0, 0);
  const crossings = rf.railCrossings();
  const drawn = (rf as unknown as { linePts: P2[][] }).linePts;
  const fns = (rf as unknown as { trackFns: TrackFns }).trackFns;

  it('every drawn line stays within maxShiftM + 0.5 of the sim line (the cars snap within 4 m)', () => {
    drawn.forEach((pts, i) => {
      for (const p of pts) expect(distTo(lines[i].pts, p)).toBeLessThan(LINE_SHAPE.maxShiftM + 0.5);
    });
  });
  it('approaches turn less than 6 degrees per step within 60 m of a deck, decks straight', () => {
    expect(crossings.length).toBeGreaterThan(0);
    for (const c of crossings) {
      const pts = drawn[c.line];
      expect(maxTurn(pts, c.s0 - 60, c.s1 + 60)).toBeLessThan(6);
      expect(maxTurn(pts, c.s0 + 0.5, c.s1 - 0.5)).toBeLessThan(0.5);
    }
  });
  it('bed height falls monotonically away from each deck over NEAR_M', () => {
    for (const c of crossings) {
      const pts = drawn[c.line];
      const cum = cumulative(pts);
      for (const dir of [-1, 1]) {
        let last = c.y;
        for (let d = 0; d <= NEAR_M; d += 0.5) {
          const s = dir < 0 ? c.s0 - d : c.s1 + d;
          const p = pointAt(pts, cum, s);
          const y = fns.height(c.line, s, p.x, p.z);
          expect(y).toBeLessThanOrEqual(last + 1e-6);
          last = y;
        }
      }
    }
  });
});

describe('crossing state over a gap range (one fallen span of several)', () => {
  const cs = [{ line: 0, s0: 100, s1: 200, y: 3, x0: 100, z0: 0, x1: 200, z1: 0 }];
  const at = (st: CrossingStatus, f: number): boolean => trackDrawn(cs, [st], 0, 100 + 100 * f);
  it('without a gap: the prefix model as before', () => {
    expect(at({ state: 'broken', progress: 0 }, 0.1)).toBe(false);
    expect(at({ state: 'repairing', progress: 0.5 }, 0.4)).toBe(true);
    expect(at({ state: 'repairing', progress: 0.5 }, 0.6)).toBe(false);
  });
  it('broken: track on the intact spans either side of the gap, none inside it', () => {
    const st: CrossingStatus = { state: 'broken', progress: 0, gap: { from: 0.4, to: 0.7 } };
    expect(at(st, 0.2)).toBe(true);
    expect(at(st, 0.5)).toBe(false);
    expect(at(st, 0.9)).toBe(true);
  });
  it('repairing: the gap fills from its near end by progress, the far span stays drawn', () => {
    const st: CrossingStatus = { state: 'repairing', progress: 0.5, gap: { from: 0.4, to: 0.8 } };
    expect(at(st, 0.1)).toBe(true);
    expect(at(st, 0.55)).toBe(true);
    expect(at(st, 0.65)).toBe(false);
    expect(at(st, 0.95)).toBe(true);
  });
});

describe('embankment under a raised bed', () => {
  it('ballast shoulder, then an earth slope (1 : 1.5) down to the ground, no vertical side', () => {
    const m = new TrackMesh();
    const line: P2[] = [{ x: 0, z: 0 }, { x: 30, z: 0 }];
    // Bed 3 m above flat ground at 0.
    addBed(m, line, () => 3, false, { ground: () => 0 });
    const zs: number[] = [];
    const ys: number[] = [];
    for (let i = 0; i < m.pos.length; i += 3) {
      zs.push(m.pos[i + 2]);
      ys.push(m.pos[i + 1]);
    }
    const reach = Math.max(...zs.map(Math.abs));
    // Toe beyond the foot by about 1.5 x the drop, sunk just under the ground.
    expect(reach).toBeGreaterThan(4.29 + 1.5 * 2.8);
    expect(Math.min(...ys)).toBeLessThan(0);
    expect(Math.min(...ys)).toBeGreaterThan(-0.2);
    // No near-vertical face: along each quad edge across the track, rise over run stays under 1 / 1.4.
    for (let t = 0; t < m.pos.length / 3; t += 3) {
      for (let e = 0; e < 3; e++) {
        const a = (t + e) * 3;
        const b = (t + ((e + 1) % 3)) * 3;
        const run = Math.hypot(m.pos[a] - m.pos[b], m.pos[a + 2] - m.pos[b + 2]);
        const rise = Math.abs(m.pos[a + 1] - m.pos[b + 1]);
        if (run > 0.05 && Math.abs(m.pos[a] - m.pos[b]) < 1e-6) expect(rise / run).toBeLessThan(1 / 1.4);
      }
    }
  });
});
