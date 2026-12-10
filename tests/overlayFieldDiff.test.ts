import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { FieldDiff } from '../src/render/overlay/fieldDiff';
import { FrontLines } from '../src/render/frontLines';
import { NEUTRAL, type FrontlineField } from '../src/sim/frontline';

const field = (nx: number, nz: number, fill: (i: number, j: number) => number): FrontlineField => {
  const owner = new Int8Array(nx * nz);
  for (let j = 0; j < nz; j++) for (let i = 0; i < nx; i++) owner[j * nx + i] = fill(i, j);
  return { nx, nz, cell: 10, owner, version: 1 } as unknown as FrontlineField;
};

describe('owner-field diff (dirty rect)', () => {
  it('first look: the whole field; unchanged: null', () => {
    const d = new FieldDiff();
    const o = new Int8Array(12).fill(NEUTRAL);
    expect(d.diff(o, 4, 3)).toEqual({ i0: 0, j0: 0, i1: 3, j1: 2 });
    expect(d.diff(o, 4, 3)).toBeNull();
  });
  it('a change: the bounding rect of the changed cells, then null again', () => {
    const d = new FieldDiff();
    const o = new Int8Array(20).fill(0);
    d.diff(o, 5, 4);
    const o2 = Int8Array.from(o);
    o2[1 * 5 + 1] = 1;
    o2[2 * 5 + 3] = 1;
    expect(d.diff(o2, 5, 4)).toEqual({ i0: 1, j0: 1, i1: 3, j1: 2 });
    expect(d.diff(o2, 5, 4)).toBeNull();
  });
  it('a size change or reset: the whole field again', () => {
    const d = new FieldDiff();
    d.diff(new Int8Array(4), 2, 2);
    expect(d.diff(new Int8Array(6), 3, 2)).toEqual({ i0: 0, j0: 0, i1: 2, j1: 1 });
    d.reset();
    expect(d.diff(new Int8Array(6), 3, 2)).toEqual({ i0: 0, j0: 0, i1: 2, j1: 1 });
  });
});

describe('front lines skip an unchanged field', () => {
  it('rebuilds once for the same owner field, again after a change, with no new arrays', () => {
    const fl = new FrontLines();
    const cols = [new THREE.Color('#3D78A8'), new THREE.Color('#BA7D34')];
    const f = field(40, 40, (i) => (i < 20 ? 0 : 1));
    fl.rebuild(f, cols, () => 0);
    for (let k = 0; k < 10; k++) fl.rebuild(field(40, 40, (i) => (i < 20 ? 0 : 1)), cols, () => 0);
    expect(fl.rebuilds).toBe(1);
    fl.rebuild(field(40, 40, (i, j) => (i < 20 + (j > 30 ? 2 : 0) ? 0 : 1)), cols, () => 0);
    expect(fl.rebuilds).toBe(2);
  });
});

describe('dirty tiles', () => {
  it('two far-apart changes give two tile rects, not one big bounding rect', () => {
    const d = new FieldDiff(4);
    const o = new Int8Array(16 * 16);
    d.diff(o, 16, 16);
    expect(d.dirtyRects()).toEqual([{ i0: 0, j0: 0, i1: 15, j1: 3 }, { i0: 0, j0: 4, i1: 15, j1: 7 }, { i0: 0, j0: 8, i1: 15, j1: 11 }, { i0: 0, j0: 12, i1: 15, j1: 15 }]);
    const o2 = Int8Array.from(o);
    o2[1 * 16 + 1] = 1;
    o2[14 * 16 + 13] = 1;
    expect(d.diff(o2, 16, 16)).toEqual({ i0: 1, j0: 1, i1: 13, j1: 14 });
    expect(d.dirtyRects()).toEqual([{ i0: 0, j0: 0, i1: 3, j1: 3 }, { i0: 12, j0: 12, i1: 15, j1: 15 }]);
    d.diff(o2, 16, 16);
    expect(d.dirtyRects()).toEqual([]);
  });
  it('tiles clip to a field that is not a multiple of the tile', () => {
    const d = new FieldDiff(4);
    d.diff(new Int8Array(6 * 5), 6, 5);
    expect(d.dirtyRects()).toEqual([{ i0: 0, j0: 0, i1: 5, j1: 3 }, { i0: 0, j0: 4, i1: 5, j1: 4 }]);
  });
});
