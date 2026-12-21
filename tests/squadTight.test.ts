import { describe, expect, it } from 'vitest';
import { FORMATION, type FormationKind } from '../src/sim/formationTable';
import { TIGHT, tightLimit, tightSlots, tightStateOf, tightWeight, type TightState } from '../src/render/units/squadTight';
import { MID_ZOOM, SOLDIER_BOOST } from '../src/render/units/lodTable';

const STATES: readonly TightState[] = ['rest', 'march', 'line', 'prone'];
const SEEDS = [1, 7, 42, 977, 123456];

function spans(s: TightState, n: number, seed: number, kind: FormationKind = 'infantry'): { along: number; across: number; out: Float64Array } {
  const out = new Float64Array(n * 2);
  tightSlots(s, n, seed, out, FORMATION[kind]);
  let a0 = Infinity, a1 = -Infinity, c0 = Infinity, c1 = -Infinity;
  for (let k = 0; k < n; k++) {
    a0 = Math.min(a0, out[k * 2]); a1 = Math.max(a1, out[k * 2]);
    c0 = Math.min(c0, out[k * 2 + 1]); c1 = Math.max(c1, out[k * 2 + 1]);
  }
  return { along: a1 - a0, across: c1 - c0, out };
}

describe('tight squad footprint (5.1 squad clusters)', () => {
  it('never spans more than the share of the sim gap for its state, any squad size and kind', () => {
    for (const kind of Object.keys(FORMATION) as FormationKind[]) {
      for (const s of STATES) {
        const lim = tightLimit(s, FORMATION[kind]);
        for (let n = 1; n <= 12; n++) {
          for (const seed of SEEDS) {
            const sp = spans(s, n, seed, kind);
            expect(sp.along).toBeLessThanOrEqual(lim.alongM + 1e-9);
            expect(sp.across).toBeLessThanOrEqual(lim.acrossM + 1e-9);
          }
        }
      }
    }
  });
  it('limits come from formationTable (55 % of the gap) and meet the design caps for a rifle squad', () => {
    expect(tightLimit('rest').alongM).toBeCloseTo(FORMATION.infantry.minGapM * 0.55, 9);
    expect(tightLimit('march').alongM).toBeCloseTo(FORMATION.infantry.columnGapM * 0.55, 9);
    for (const seed of SEEDS) {
      // A loose section: about 7 x 11 m for 8 men, never a shoulder-to-shoulder block.
      const rest = spans('rest', 8, seed);
      expect(rest.across).toBeGreaterThan(9);
      expect(rest.across).toBeLessThanOrEqual(12.1 + 1e-9);
      expect(rest.along).toBeGreaterThan(5);
      expect(rest.along).toBeLessThanOrEqual(8.5);
      // A double file about 11 x 3 m.
      const march = spans('march', 8, seed);
      expect(march.across).toBeGreaterThan(2);
      expect(march.across).toBeLessThanOrEqual(3.6);
      expect(march.along).toBeGreaterThan(9);
      expect(march.along).toBeLessThanOrEqual(12.1 + 1e-9);
      // A shallow line about 11-12 m wide.
      const line = spans('line', 8, seed);
      expect(line.across).toBeGreaterThan(9.5);
      expect(line.across).toBeLessThanOrEqual(12.1 + 1e-9);
      expect(line.across).toBeGreaterThan(line.along * 2);
    }
  });
  it('keeps every man: one slot per member, no two at the same offset (squads up to 8, units.csv)', () => {
    for (const s of STATES) {
      for (let n = 1; n <= 8; n++) {
        for (const seed of SEEDS) {
          const { out } = spans(s, n, seed);
          expect(out.length).toBe(n * 2);
          for (let i = 0; i < n * 2; i++) expect(Number.isFinite(out[i])).toBe(true);
          for (let a = 0; a < n; a++) {
            for (let b = a + 1; b < n; b++) {
              const d = Math.hypot(out[a * 2] - out[b * 2], out[a * 2 + 1] - out[b * 2 + 1]);
              expect(d).toBeGreaterThan(1.5);
            }
          }
        }
      }
    }
  });
  it('puts the leader ahead of everyone else', () => {
    for (const s of STATES) {
      for (const seed of SEEDS) {
        const { out } = spans(s, 8, seed);
        for (let k = 1; k < 8; k++) expect(out[0]).toBeGreaterThan(out[k * 2]);
      }
    }
  });
  it('maps situations to states', () => {
    expect(tightStateOf('road')).toBe('march');
    expect(tightStateOf('moving')).toBe('march');
    expect(tightStateOf('idle')).toBe('rest');
    expect(tightStateOf('engaged')).toBe('line');
    expect(tightStateOf('pinned')).toBe('prone');
    expect(TIGHT.prone.rankStepM).toBeGreaterThan(TIGHT.line.rankStepM);
  });
});

describe('tight weight blend', () => {
  it('is full through the mid zoom, zero close in, and monotonic between', () => {
    expect(tightWeight(MID_ZOOM.ppmLo)).toBe(1);
    expect(tightWeight(MID_ZOOM.ppm)).toBe(1);
    expect(tightWeight(MID_ZOOM.ppmHi)).toBe(1);
    expect(tightWeight(SOLDIER_BOOST.noneAbovePpm)).toBeCloseTo(0, 12);
    expect(tightWeight(30)).toBe(0);
    let prev = 1;
    for (let p = SOLDIER_BOOST.fullBelowPpm; p <= SOLDIER_BOOST.noneAbovePpm + 0.5; p += 0.05) {
      const w = tightWeight(p);
      expect(w).toBeLessThanOrEqual(prev + 1e-12);
      expect(w).toBeGreaterThanOrEqual(0);
      prev = w;
    }
    // Smooth: no step larger than a few per cent per 0.05 px/m.
    for (let p = 4.5; p < 9; p += 0.05) expect(Math.abs(tightWeight(p + 0.05) - tightWeight(p))).toBeLessThan(0.03);
  });
});
