import { describe, expect, it } from 'vitest';
import { dealSectors, LANE_M, newOwnMemory, type Holder, type LinePiece } from '../src/sim/groups/ownSectors';

/** 6.0 every group on the line owns its sector (docs/ARCHITECTURE_6.md 3.2). Pure: a line north - south at x = 0, pieces of 400 m. */
const piece = (i: number, load = 30, o: Partial<LinePiece> = {}): LinePiece => ({ id: i, a: { x: 0, z: i * 400 }, b: { x: 0, z: i * 400 + 400 }, depthM: 200, facing: 0, load, ...o });
const h = (id: number, z: number, o: Partial<Holder> = {}): Holder => ({ id, weight: 100, at: { x: 0, z }, ...o });
const spans = (s: { fromM: number; toM: number }[]): string => s.map((x) => `${x.fromM}-${x.toM}`).join(' ');

describe('own sectors', () => {
  it('the whole line is somebody\'s, side by side, in the order in which they stand; the boundaries lie at the equal load, on lanes', () => {
    const m = newOwnMemory();
    const s = dealSectors([0, 1, 2, 3, 4, 5].map((i) => piece(i)), [h(7, 2000), h(3, 300), h(5, 1100)], m, new Set());
    expect(s.map((x) => x.group)).toEqual([3, 5, 7]);
    expect(spans(s)).toBe('0-810 810-1590 1590-2400');
    for (const x of s.slice(1)) expect(x.fromM % LANE_M).toBe(0);
    // (a stronger group has more of it; a piece that asks for more is shared out narrower)
    const t = dealSectors([0, 1, 2, 3].map((i) => piece(i, i === 3 ? 90 : 30)), [h(1, 100, { weight: 200 }), h(2, 1500)], newOwnMemory(), new Set());
    expect(spans(t)).toBe('0-1320 1320-1600');
  });
  it('the cut of the line trembles, a load changes by little or by much: no boundary moves (an uneven load is answered by a fresh group)', () => {
    const m = newOwnMemory();
    const hs = [h(1, 300), h(2, 1100), h(3, 2000)];
    const kept = new Set([1, 2, 3]);
    const first = spans(dealSectors([0, 1, 2, 3, 4, 5].map((i) => piece(i)), hs, m, new Set()));
    expect(spans(dealSectors([0, 1, 2, 3, 4, 5].map((i) => piece(i, i === 5 ? 31 : 30)), hs, m, kept))).toBe(first);
    // (before, the boundaries went toward the equal load of the whole line, and everybody shifted for one weak place)
    const heavy = [0, 1, 2, 3, 4, 5].map((i) => piece(i, i === 5 ? 120 : 30));
    expect(spans(dealSectors(heavy, hs, m, kept))).toBe(first);
    // (the fresh group goes to the weak place, wherever on the line it comes from: only that sector is parted)
    const s = dealSectors(heavy, [...hs, h(4, 100)], m, kept);
    expect(s.map((x) => x.group)).toEqual([1, 2, 4, 3]);
    expect(spans(s).startsWith('0-810 810-1590 1590-')).toBe(true);
    // (the line itself moves: the ground goes with it, and nobody changes his)
    const moved = heavy.map((p) => ({ ...p, a: { x: 500, z: p.a.z }, b: { x: 500, z: p.b.z } }));
    expect(spans(dealSectors(moved, [...hs, h(4, 100)], m, new Set([1, 2, 3, 4])))).toBe(spans(s));
  });
  it('beside a group in contact no boundary moves; a group that comes to the line beside it takes over an end of its sector, to its middle at most', () => {
    const m = newOwnMemory();
    const line = (hot: number): LinePiece[] => [0, 1, 2, 3, 4, 5].map((i) => piece(i, i === hot ? 300 : 30, { attacked: i === hot }));
    const kept = new Set([1, 2, 3]);
    const first = spans(dealSectors(line(-1), [h(1, 300), h(2, 1100), h(3, 2000)], m, new Set()));
    // (the load goes up at the far end: nobody shifts)
    expect(spans(dealSectors(line(5), [h(1, 300), h(2, 1100), h(3, 2000, { contact: true })], m, kept))).toBe(first);
    // (the one between goes: 3, in contact, takes nothing of his ground; 1 closes the gap)
    const m1 = newOwnMemory();
    dealSectors(line(-1), [h(1, 300), h(2, 1100), h(3, 2000)], m1, new Set());
    expect(spans(dealSectors(line(5), [h(1, 300), h(3, 2000, { contact: true })], m1, kept))).toBe('0-1590 1590-2400');
    // (2 in contact: neither of its boundaries moves)
    const m2 = newOwnMemory();
    dealSectors(line(-1), [h(1, 300), h(2, 1100), h(3, 2000)], m2, new Set());
    expect(spans(dealSectors(line(5), [h(1, 300), h(2, 1100, { contact: true }), h(3, 2000)], m2, kept))).toBe(first);
    // (the reserve comes to the attacked end: 3, in contact, keeps the half it stands on)
    const t = dealSectors(line(5), [h(1, 300), h(2, 1100), h(3, 2000, { contact: true }), h(8, 2300)], m, kept);
    expect(t.map((x) => x.group)).toEqual([1, 2, 3, 8]);
    expect(t[2].fromM).toBe(1590);
    expect(t[3].fromM).toBeGreaterThanOrEqual(1980);
    expect(t[3].toM).toBe(2400);
  });
  it('a sector appears when a group comes to the line and goes when it leaves; the others keep their order and their far boundaries', () => {
    const m = newOwnMemory();
    const line = [0, 1, 2, 3, 4, 5].map((i) => piece(i));
    dealSectors(line, [h(1, 300), h(2, 2000)], m, new Set());
    const s = dealSectors(line, [h(1, 300), h(2, 2000), h(9, 1250)], m, new Set([1, 2]));
    expect(s.map((x) => x.group)).toEqual([1, 9, 2]);
    expect(spans(s)).toBe('0-1200 1200-1800 1800-2400'); // (one sector is parted, the other stays as it was)
    const t = dealSectors(line, [h(1, 300), h(2, 2000)], m, new Set([1, 2]));
    expect(spans(t)).toBe('0-1200 1200-2400');
    // (an attacked piece is a mark on the sectors it lies in)
    const u = dealSectors(line.map((p) => (p.id === 2 ? { ...p, attacked: true } : p)), [h(1, 300), h(2, 2000)], m, new Set([1, 2]));
    expect(u.map((x) => x.attacked)).toEqual([true, false]);
  });
  it('a bent line: the sector is the chord, as deep as the bend lies off it', () => {
    const bent: LinePiece[] = [{ id: 0, a: { x: 0, z: 0 }, b: { x: 0, z: 400 }, depthM: 200, facing: 0, load: 30 }, { id: 1, a: { x: 0, z: 400 }, b: { x: 400, z: 400 }, depthM: 200, facing: Math.PI / 2, load: 30 }];
    const [s] = dealSectors(bent, [h(1, 200)], newOwnMemory(), new Set());
    expect(s.area.a).toEqual({ x: 0, z: 0 });
    expect(s.area.b).toEqual({ x: 400, z: 400 });
    expect(s.area.depthM).toBeGreaterThan(200 + 280);
  });
});
