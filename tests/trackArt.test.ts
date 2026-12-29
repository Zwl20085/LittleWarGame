import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { generateMap } from '../src/sim/mapgen';
import { Terrain } from '../src/sim/terrain';
import type { TransportState } from '../src/sim/transportstate';
import { RailField, TRACK_SPEC } from '../src/render/railField';
import { bedHeightAlong, crossingAt, cumulative, lineCrossings, pointAt, rampDrop, trackDrawn, type LineCrossing } from '../src/render/trains/crossings';
import { splitByTile, type TrackFns } from '../src/render/trains/trackField';
import { addBed, addRails, addSleepers, RAIL_TOP_M, roundCorners, SLEEPER_PITCH, stations, TrackMesh } from '../src/render/trains/trackGeometry';
import { RAIL_TOP } from '../src/render/trains/trainArt';

const flat = (): number => 10;
void THREE;
const line = [{ x: 0, z: 0 }, { x: 100, z: 0 }];

describe('track geometry', () => {
  it('stations follow the line at most 6 m apart, ending on its last point', () => {
    const st = stations(line);
    expect(st[0].s).toBe(0);
    expect(st.at(-1)!.x).toBe(100);
    for (let i = 1; i < st.length; i++) expect(st[i].s - st[i - 1].s).toBeLessThanOrEqual(6 + 1e-9);
  });
  it('lays sleepers at their pitch, centred on the pitch grid', () => {
    const m = new TrackMesh();
    addSleepers(m, line, flat);
    // Centres at (n + 0.5) * pitch below the line's end.
    expect(m.triangles / 10).toBe(Math.floor(100 / SLEEPER_PITCH - 0.5) + 1);
    // First sleeper's top face centre is half a pitch along.
    const xs = m.pos.filter((_, i) => i % 3 === 0).slice(0, 6);
    expect((Math.min(...xs) + Math.max(...xs)) / 2).toBeCloseTo(SLEEPER_PITCH / 2, 6);
  });
  it('puts the rail top where the trains stand', () => {
    const m = new TrackMesh();
    addRails(m, line, flat);
    const ys = m.pos.filter((_, i) => i % 3 === 1);
    expect(Math.max(...ys)).toBeCloseTo(10 + RAIL_TOP_M, 6);
    expect(RAIL_TOP).toBe(RAIL_TOP_M);
  });
  it('bed top faces up and its v runs along the line in metres', () => {
    const m = new TrackMesh();
    addBed(m, line, flat, false);
    const up = m.nrm.filter((_, i) => i % 3 === 1).some((y) => Math.abs(y) > 0.99);
    expect(up).toBe(true);
    expect(Math.max(...m.uv.filter((_, i) => i % 2 === 1))).toBeCloseTo(100, 6);
    const cut = new TrackMesh();
    addBed(cut, line, flat, true);
    expect(cut.seed.every((s) => s === 1)).toBe(true);
  });
  it('splits a line at tile borders without losing length', () => {
    const pieces = splitByTile([{ x: 10, z: 10 }, { x: 1990, z: 10 }], 800);
    expect(pieces.map((p) => p.key)).toEqual(['0,0', '1,0', '2,0']);
    const total = pieces.reduce((s, p) => s + Math.hypot(p.pts.at(-1)!.x - p.pts[0].x, p.pts.at(-1)!.z - p.pts[0].z), 0);
    expect(total).toBeCloseTo(1980, 6);
    expect(pieces[1].s0).toBeCloseTo(pieces[0].pts.at(-1)!.x - 10, 6);
  });
});

describe('rail crossings for the bridge art', () => {
  // Line 0 along x; a crossing from s 40 to s 70, deck at bed height 5 over ground at 2.
  const span: LineCrossing[] = [{ line: 0, s0: 40, s1: 70, y: 5, x0: 40, z0: 0, x1: 70, z1: 0 }];
  const lineA = [{ x: 0, z: 0 }, { x: 120, z: 0 }];
  const h = (s: number): number => bedHeightAlong(span, 0, s, 2);
  const railXs = (state: 'intact' | 'broken' | 'repairing', progress = 0): number[] => {
    const m = new TrackMesh();
    addRails(m, lineA, (s) => h(s), (s) => trackDrawn(span, [{ state, progress }], 0, s));
    return m.pos.filter((_, i) => i % 3 === 0);
  };
  const onSpan = (xs: number[]): number => xs.filter((x) => x > 40.01 && x < 69.99).length;
  it('finds crossings along a line, joined over short gaps and padded to the abutments', () => {
    const wet = (x: number): number => ((x > 50 && x < 60) || (x > 64 && x < 72) ? 3 : NaN);
    const c = lineCrossings(2, lineA, (x) => wet(x));
    expect(c).toHaveLength(1);
    expect(c[0].line).toBe(2);
    expect(c[0].s0).toBeCloseTo(47, 0);
    expect(c[0].s1).toBeCloseTo(75, 0);
    expect(c[0].y).toBe(3);
  });
  it('intact: rails over the whole span', () => {
    expect(onSpan(railXs('intact'))).toBeGreaterThan(0);
  });
  it('broken: no rail or sleeper over the span, cut cleanly at the abutments', () => {
    const xs = railXs('broken');
    expect(onSpan(xs)).toBe(0);
    expect(xs.filter((x) => x <= 40.01).reduce((a, b) => Math.max(a, b), 0)).toBeCloseTo(40, 2);
    expect(xs.filter((x) => x >= 69.99).reduce((a, b) => Math.min(a, b), 999)).toBeCloseTo(70, 2);
    const m = new TrackMesh();
    addSleepers(m, lineA, (s) => h(s), (s) => trackDrawn(span, [{ state: 'broken', progress: 0 }], 0, s));
    expect(m.pos.filter((_, i) => i % 3 === 0).filter((x) => x > 40.3 && x < 69.7)).toHaveLength(0);
  });
  it('repairing: track back from the first end of the span over the repaired share', () => {
    const mid = railXs('repairing', 0.5).filter((x) => x > 40.01 && x < 69.99);
    expect(mid.length).toBeGreaterThan(0);
    expect(Math.max(...mid)).toBeCloseTo(55, 1);
  });
  it('no ballast on the span, an end face where it stops; the profile eases onto the deck', () => {
    const m = new TrackMesh();
    addBed(m, lineA, (s) => h(s), false, { span: (s) => crossingAt(span, 0, s) >= 0, ground: () => 2 });
    expect(m.pos.filter((_, i) => i % 3 === 0).filter((x) => x > 40.01 && x < 69.99)).toHaveLength(0);
    // End faces: quads lying in the planes x = 40 and x = 70.
    const nx = m.nrm.filter((_, i) => i % 3 === 0);
    expect(nx.filter((v) => Math.abs(Math.abs(v) - 1) < 1e-6).length).toBeGreaterThanOrEqual(12);
    expect(h(55)).toBe(5);
    let last = 5;
    for (let s = 40; s >= 0; s -= 0.5) {
      const y = h(s);
      expect(y).toBeLessThanOrEqual(last + 1e-9);
      expect(last - y).toBeLessThan(0.04);
      last = y;
    }
    expect(rampDrop(0)).toBe(0);
    // Another line through the same place is not lifted.
    expect(bedHeightAlong(span, 1, 55, 2)).toBe(2);
  });
  it('publishes the track cross-section inside the rail deck', () => {
    expect(TRACK_SPEC.bedHalfTop).toBeLessThanOrEqual(3);
    expect(TRACK_SPEC.gauge).toBeCloseTo(1.44 * 1.75, 6);
    expect(TRACK_SPEC.sleeperBottomY).toBeCloseTo(0.3675, 6);
  });
  it('rounds the corners of a line and keeps its ends', () => {
    const r = roundCorners([{ x: 0, z: 0 }, { x: 50, z: 0 }, { x: 50, z: 50 }]);
    expect(r[0]).toEqual({ x: 0, z: 0 });
    expect(r[r.length - 1]).toEqual({ x: 50, z: 50 });
    expect(r.some((p) => p.x === 50 && p.z === 0)).toBe(false);
  });
});

describe('seed 7: track continuous through every rail crossing', () => {
  const t = new Terrain(generateMap({ seed: 7, factions: 4, size: 'medium' }));
  const lines = (t.def.rails ?? []).map((r, id) => {
    const pts = r.pts;
    return { id, a: -1, b: -1, pts, cum: [], len: 0, cut: false, owner: -1, heldBy: -1, built: false };
  });
  const st = { roads: null, stations: [], lines, trains: [], riders: [], jobs: [], builtRoads: [], sidings: [], nextId: 0, version: 1 } as unknown as TransportState;
  const rf = new RailField(t, () => st, () => '#888888', true, true);
  rf.update(0, 0);
  const crossings = rf.railCrossings();
  const fns = (rf as unknown as { trackFns: TrackFns }).trackFns;
  const rounded = (rf as unknown as { linePts: { x: number; z: number }[][] }).linePts;

  it('has rail crossings to test', () => {
    expect(crossings.length).toBeGreaterThan(0);
  });
  it('rails: each stretch starts where the last one ended (x, y, z), through and beyond the span', () => {
    for (const c of crossings) {
      const li = c.line;
      const m = new TrackMesh();
      addRails(m, rounded[li], (s, x, z) => fns.height(li, s, x, z), (s) => fns.keep(li, s));
      // 7 profile quads (42 vertices) per stretch, stretches in order per side.
      const per = 42;
      const n = m.pos.length / 3 / per;
      let joins = 0;
      for (let k = 1; k < n; k++) {
        // End ring of stretch k-1: vertex 2 of each quad; start ring of stretch k: vertex 1.
        const endA = (k - 1) * per * 3 + 2 * 3;
        const startB = k * per * 3 + 1 * 3;
        const d = Math.hypot(m.pos[endA] - m.pos[startB], m.pos[endA + 1] - m.pos[startB + 1], m.pos[endA + 2] - m.pos[startB + 2]);
        if (d > 1) continue; // the other rail, or the jump to the other side's sweep
        expect(d).toBeLessThan(1e-9);
        joins++;
      }
      expect(joins).toBeGreaterThan(10);
    }
  });
  it('bed: heights along the line have no step anywhere near a crossing', () => {
    for (const c of crossings) {
      const li = c.line;
      const pts = rounded[li];
      const cum = cumulative(pts);
      let last = NaN;
      for (let s = Math.max(0, c.s0 - 80); s < c.s1 + 80; s += 0.5) {
        const p = pointAt(pts, cum, s);
        const y = fns.height(li, s, p.x, p.z);
        if (!Number.isNaN(last)) expect(Math.abs(y - last)).toBeLessThan(0.35);
        last = y;
      }
    }
  });
});
