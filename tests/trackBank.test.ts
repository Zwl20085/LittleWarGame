import { describe, expect, it } from 'vitest';
import { addBed, BANK, BED_HALF_FOOT, TRACK_KIND, TrackMesh, type TrackP } from '../src/render/trains/trackGeometry';
import { groundColorPerVertex, snowPerVertex, wetPerVertex } from '../src/render/trains/trackField';

const line: TrackP[] = [{ x: 0, z: 0 }, { x: 60, z: 0 }];

/** Vertices of the bank quads (kind bank): position, normal, lift. */
function bank(m: TrackMesh): { p: number[]; n: number[]; lift: number }[] {
  const out: { p: number[]; n: number[]; lift: number }[] = [];
  for (let v = 0; v < m.kind.length; v++) {
    if (m.kind[v] !== TRACK_KIND.bank) continue;
    out.push({ p: m.pos.slice(v * 3, v * 3 + 3), n: m.nrm.slice(v * 3, v * 3 + 3), lift: m.lift[v] });
  }
  return out;
}

describe('embankment: one smooth grassed bank that meets the ground', () => {
  // Bed 3 m up; the ground rises across the track (z) so the toe must follow it.
  const ground = (_x: number, z: number): number => 0.08 * z;
  const m = new TrackMesh();
  addBed(m, line, () => 3, false, { ground });
  const b = bank(m);

  it('is drawn as its own kind, apart from the ballast', () => {
    expect(b.length).toBeGreaterThan(100);
    expect(m.kind.filter((k) => k === TRACK_KIND.bed).length).toBeGreaterThan(0);
  });
  it('follows the terrain: nothing floats above or sinks deeper than the toe sink below it', () => {
    for (const v of b) {
      const g = ground(v.p[0], v.p[2]);
      expect(v.p[1]).toBeGreaterThanOrEqual(g - BANK.sinkM - 1e-6);
      expect(v.lift).toBeCloseTo(v.p[1] - g, 6);
    }
    // The toe (lowest lift on each row) is just under the ground on both sides.
    const toes = b.filter((v) => v.lift < 0);
    expect(toes.length).toBeGreaterThan(10);
    for (const v of toes) expect(v.lift).toBeGreaterThanOrEqual(-BANK.sinkM - 1e-6);
  });
  it('is smooth-shaded: a vertex shared by neighbouring quads carries one normal', () => {
    const byPos = new Map<string, number[]>();
    let shared = 0;
    for (const v of b) {
      const k = v.p.map((c) => c.toFixed(4)).join(',');
      const prev = byPos.get(k);
      if (!prev) byPos.set(k, v.n);
      else {
        shared++;
        for (let i = 0; i < 3; i++) expect(v.n[i]).toBeCloseTo(prev[i], 6);
      }
    }
    expect(shared).toBeGreaterThan(50);
    for (const v of b) expect(v.n[1]).toBeGreaterThan(0.3);
  });
  it('runs out flat at the toe and is never steeper than BANK.maxSlope', () => {
    for (let t = 0; t < m.pos.length / 3; t += 3) {
      if (m.kind[t] !== TRACK_KIND.bank) continue;
      for (let e = 0; e < 3; e++) {
        const a = (t + e) * 3;
        const c = (t + ((e + 1) % 3)) * 3;
        if (Math.abs(m.pos[a] - m.pos[c]) > 1e-6) continue; // across the track only
        const run = Math.abs(m.pos[a + 2] - m.pos[c + 2]);
        const rise = Math.abs(m.pos[a + 1] - ground(m.pos[a], m.pos[a + 2]) - (m.pos[c + 1] - ground(m.pos[c], m.pos[c + 2])));
        if (run > 0.05) expect(rise / run).toBeLessThan(BANK.maxSlope);
      }
    }
  });
  it('draws in to the ballast foot toward a span end (pull 0)', () => {
    const near = new TrackMesh();
    addBed(near, line, () => 3, false, { ground, pull: (s) => Math.min(1, s / 30) });
    const at = (s: number): number => Math.max(...bank(near).filter((v) => Math.abs(v.p[0] - s) < 1e-6).map((v) => Math.abs(v.p[2]))) - BED_HALF_FOOT;
    expect(at(0)).toBeLessThan(at(42) * 0.35);
  });
});

describe('winter: snow per vertex from the ground accessor', () => {
  it('reads the accessor at each vertex; none without one', () => {
    const m = new TrackMesh();
    addBed(m, line, () => 0.5, false, { ground: () => 0 });
    const s = snowPerVertex(m, (x) => (x < 30 ? 0.2 : 0.9));
    expect(s.length).toBe(m.pos.length / 3);
    for (let v = 0; v < s.length; v++) expect(s[v]).toBeCloseTo(m.pos[v * 3] < 30 ? 0.2 : 0.9, 6);
    expect(snowPerVertex(m, null).every((v) => v === 0)).toBe(true);
  });
});

describe('the bank takes the ground colour at its toe', () => {
  it('per vertex of the bank only (zeros elsewhere and without an accessor); bank t runs 0 at the foot to 1 at the toe', () => {
    const m = new TrackMesh();
    addBed(m, line, () => 3, false, { ground: () => 0 });
    const c = groundColorPerVertex(m, () => [0.3, 0.25, 0.1]);
    expect(c.length).toBe(m.pos.length);
    for (let v = 0; v < m.kind.length; v++) {
      const bankV = m.kind[v] === TRACK_KIND.bank;
      expect(c[v * 3]).toBeCloseTo(bankV ? 0.3 : 0, 6);
      if (bankV) {
        expect(m.bankT[v]).toBeGreaterThanOrEqual(0);
        expect(m.bankT[v]).toBeLessThanOrEqual(1);
        if (m.bankT[v] === 1) expect(m.lift[v]).toBeLessThan(0);
      } else expect(m.bankT[v]).toBe(-1);
    }
    expect(groundColorPerVertex(m, null).every((v) => v === 0)).toBe(true);
  });
});

describe('bank texture runs at the bed texel density, and the toe is defined at a waterline', () => {
  it('across-slope UV advances by the surface distance between columns (no stretched streaks on steep faces)', () => {
    const m = new TrackMesh();
    // Steep: pulled in near s = 0 (narrow, 3 m high).
    addBed(m, line, () => 3, false, { ground: () => 0, pull: (s) => Math.min(1, s / 30) });
    let checked = 0;
    for (let t = 0; t < m.pos.length / 3; t += 3) {
      if (m.kind[t] !== TRACK_KIND.bank) continue;
      for (let e = 0; e < 3; e++) {
        const a = t + e;
        const b = t + ((e + 1) % 3);
        if (Math.abs(m.pos[a * 3] - m.pos[b * 3]) > 1e-6) continue; // across only
        const d = Math.hypot(m.pos[a * 3 + 1] - m.pos[b * 3 + 1], m.pos[a * 3 + 2] - m.pos[b * 3 + 2]);
        const du = Math.abs(m.uv[a * 2] - m.uv[b * 2]);
        if (d > 0.05) {
          expect(du).toBeCloseTo(d, 3);
          checked++;
        }
      }
    }
    expect(checked).toBeGreaterThan(50);
  });
  it('marks bank vertices at or under the water surface as wet, others dry; none without water', () => {
    const m = new TrackMesh();
    addBed(m, line, () => 3, false, { ground: () => -1 });
    const w = wetPerVertex(m, () => 0.2);
    for (let v = 0; v < m.kind.length; v++) {
      const y = m.pos[v * 3 + 1];
      if (m.kind[v] !== TRACK_KIND.bank) expect(w[v]).toBe(0);
      else if (y < 0.2 - 0.2) expect(w[v]).toBe(1);
      else if (y > 0.2 + 0.2) expect(w[v]).toBe(0);
    }
    expect(wetPerVertex(m, () => NaN).every((x) => x === 0)).toBe(true);
    expect(wetPerVertex(m, null).every((x) => x === 0)).toBe(true);
  });
});
