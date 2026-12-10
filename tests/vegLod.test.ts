import { describe, expect, it } from 'vitest';
import { newLodView, setLodView } from '../src/render/units/lod';
import { CellGrid, VEG_LOD, cellLevel, cellPpm, groupOf } from '../src/render/vegetation/lod';
import { BLOWN, BURNT, treeHit } from '../src/render/vegetation/damage';

describe('vegetation cells and levels', () => {
  it('splits the map into square cells and finds a point', () => {
    const g = new CellGrid(1000, 600, 50);
    expect(g.nx).toBe(20);
    expect(g.nz).toBe(12);
    expect(g.cellOf(0, 0)).toBe(0);
    expect(g.cellOf(999, 599)).toBe(20 * 12 - 1);
    expect(g.cellOf(-5, 2000)).toBe(11 * 20);
    expect(g.box(21)).toEqual({ x0: 50, z0: 50, x1: 100, z1: 100 });
  });

  it('cell ppm is taken at the nearest point of the cell (the finest level any tree in it needs)', () => {
    const v = setLodView(newLodView(), 0, 100, 0, 5, 100, true);
    const inside = cellPpm(v, -25, -25, 25, 25, 0);
    expect(inside).toBeCloseTo(5, 5);
    const away = cellPpm(v, 200, 0, 250, 50, 0);
    expect(away).toBeCloseTo(500 / Math.hypot(200, 100), 5);
    const ortho = setLodView(newLodView(), 0, 100, 0, 3, 100, false);
    expect(cellPpm(ortho, 900, 900, 950, 950, 0)).toBe(3);
  });

  it('trees: mesh, low mesh, then impostor; bushes and ferns are hidden far out', () => {
    const [t0, t1] = VEG_LOD.tree;
    expect(cellLevel('tree', t0 * 2, -1)).toBe(0);
    expect(cellLevel('tree', (t0 + t1) / 2, -1)).toBe(1);
    expect(cellLevel('tree', t1 / 2, -1)).toBe(2);
    expect(cellLevel('bush', VEG_LOD.bush[1] / 2, -1)).toBe(2);
    expect(cellLevel('fern', VEG_LOD.fern[0] * 2, -1)).toBe(0);
    expect(cellLevel('fern', VEG_LOD.fern[0] / 2, -1)).toBe(1);
  });

  it('holds a level near its boundary (hysteresis)', () => {
    const [t0] = VEG_LOD.tree;
    expect(cellLevel('tree', t0 * 0.97, 0)).toBe(0);
    expect(cellLevel('tree', t0 * 0.7, 0)).toBe(1);
    expect(cellLevel('tree', t0 * 1.03, 1)).toBe(1);
    expect(cellLevel('tree', t0 * 1.3, 1)).toBe(0);
  });

  it('every family has a level group', () => {
    expect(groupOf('broadleaf')).toBe('tree');
    expect(groupOf('conifer')).toBe('tree');
    expect(groupOf('fruit')).toBe('tree');
    expect(groupOf('bush')).toBe('bush');
    expect(groupOf('fern')).toBe('fern');
  });
});

describe('shell damage to plants', () => {
  it('a close hit blows a tree to a stump, a near one burns it, far ones leave it', () => {
    expect(treeHit(1, 8, 0.5, 0)).toBe(BLOWN);
    expect(treeHit(6, 8, 0.2, 0)).toBe(BURNT);
    expect(treeHit(30, 8, 0.0, 0)).toBe(0);
  });

  it('never heals, and small arms do nothing', () => {
    expect(treeHit(30, 8, 0.0, BURNT)).toBe(BURNT);
    expect(treeHit(6, 8, 0.2, BLOWN)).toBe(BLOWN);
    expect(treeHit(0.2, 1.5, 0.0, 0)).toBe(0);
  });

  it('the share of trees hit falls off with distance', () => {
    const share = (d: number): number => {
      let n = 0;
      for (let k = 0; k < 200; k++) if (treeHit(d, 8, k / 200, 0) > 0) n++;
      return n / 200;
    };
    expect(share(2)).toBeGreaterThan(share(7));
    expect(share(7)).toBeGreaterThan(share(11));
  });
});
