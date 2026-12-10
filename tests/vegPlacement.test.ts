import { describe, expect, it } from 'vitest';
import {
  SPECIES, edgeShrubs, floorFerns, forestPlants, understory, hedgePlants, orchardPlants, speciesFamily, treeSpecies, type Plant, type VegTerrain,
} from '../src/render/vegetation/placement';

const OPEN = 0, ROAD = 1, FOREST = 2, TOWN = 3, WATER = 5;

/** 600 m square: forest block 100-300 (hilly east half), a road across it, a town in the north-west, a pond. */
function fakeTerrain(): VegTerrain {
  const groundAt = (x: number, z: number): number => {
    if (Math.hypot(x - 80, z - 480) < 30) return TOWN;
    if (Math.hypot(x - 480, z - 480) < 25) return WATER;
    if (z > 196 && z < 204) return ROAD;
    if (x >= 100 && x <= 300 && z >= 100 && z <= 300) return FOREST;
    return OPEN;
  };
  const trees: { x: number; z: number; s: number }[] = [];
  for (let k = 0; k < 120; k++) trees.push({ x: 110 + (k * 37) % 180, z: 110 + (k * 53) % 180, s: 1 });
  return {
    width: 600, depth: 600, maxHeight: 60,
    groundAt,
    heightAt: (x) => (x > 200 ? 55 : 5),
    trees: trees.filter((t) => groundAt(t.x, t.z) === FOREST),
    towns: [{ x: 80, z: 480, r: 30 }],
  };
}

const fam = (p: Plant): string => speciesFamily(p.sp);

describe('vegetation placement', () => {
  const t = fakeTerrain();
  const forest = forestPlants(t);

  it('is deterministic', () => {
    expect(forestPlants(t)).toEqual(forest);
    expect(orchardPlants(t)).toEqual(orchardPlants(t));
  });

  it('keeps every sim tree and fills the woods, only on forest ground', () => {
    expect(forest.length).toBeGreaterThan(t.trees.length + 300);
    for (const tr of t.trees) expect(forest.some((p) => p.x === tr.x && p.z === tr.z)).toBe(true);
    for (const p of forest) expect(t.groundAt(p.x, p.z)).toBe(FOREST);
  });

  it('chooses only tree species for forests, with valid scales and tints', () => {
    for (const p of forest) {
      expect(['broadleaf', 'conifer']).toContain(fam(p));
      expect(p.scale).toBeGreaterThan(0.5);
      expect(p.scale).toBeLessThan(1.8);
      expect(p.tint).toBeGreaterThanOrEqual(-1);
      expect(p.tint).toBeLessThanOrEqual(1);
    }
  });

  it('puts more conifers on high ground and uses at least 3 variants per family', () => {
    const share = (list: Plant[]): number => list.filter((p) => fam(p) === 'conifer').length / Math.max(1, list.length);
    const low = forest.filter((p) => p.x < 200);
    const high = forest.filter((p) => p.x > 200);
    expect(share(high)).toBeGreaterThan(share(low) + 0.15);
    const used = new Set(forest.map((p) => p.sp));
    expect(SPECIES.filter((s) => used.has(s) && speciesFamily(s) === 'broadleaf').length).toBeGreaterThanOrEqual(3);
    expect(SPECIES.filter((s) => used.has(s) && speciesFamily(s) === 'conifer').length).toBeGreaterThanOrEqual(3);
  });

  it('grows species in stands: neighbours share a family more often than chance', () => {
    let same = 0, pairs = 0;
    const p = forest.slice().sort((a, b) => a.x - b.x || a.z - b.z);
    for (let i = 0; i < p.length; i++) {
      for (let j = i + 1; j < p.length && p[j].x - p[i].x < 12; j++) {
        if (Math.abs(p[j].z - p[i].z) > 12) continue;
        pairs++;
        if (fam(p[i]) === fam(p[j])) same++;
      }
    }
    const c = forest.filter((q) => fam(q) === 'conifer').length / forest.length;
    const chance = c * c + (1 - c) * (1 - c);
    expect(same / pairs).toBeGreaterThan(chance + 0.05);
  });

  it('treeSpecies picks birch more at the edge and is stable for a point', () => {
    let edgeBirch = 0, innerBirch = 0;
    for (let k = 0; k < 400; k++) {
      const x = 113 + k * 0.37, z = 150 + (k % 7);
      if (treeSpecies(x, z, 0.1, 1, k * 0.618) === 'birch') edgeBirch++;
      if (treeSpecies(x, z, 0.1, 0, k * 0.618) === 'birch') innerBirch++;
    }
    expect(edgeBirch).toBeGreaterThan(innerBirch);
    expect(treeSpecies(150, 150, 0.2, 0, 0.3)).toBe(treeSpecies(150, 150, 0.2, 0, 0.3));
  });

  it('edge shrubs sit on the forest fringe only; ferns inside the woods only', () => {
    const shrubs = edgeShrubs(t);
    expect(shrubs.length).toBeGreaterThan(50);
    for (const s of shrubs) {
      expect(fam(s)).toBe('bush');
      const g = t.groundAt(s.x, s.z);
      expect([OPEN, FOREST]).toContain(g);
      let nearOther = false, nearForest = false;
      for (const [dx, dz] of [[9, 0], [-9, 0], [0, 9], [0, -9], [0, 0]]) {
        const h = t.groundAt(s.x + dx, s.z + dz);
        if (h === FOREST) nearForest = true; else nearOther = true;
      }
      expect(nearForest && nearOther).toBe(true);
    }
    const ferns = floorFerns(t);
    expect(ferns.length).toBeGreaterThan(100);
    for (const f of ferns) {
      expect(f.sp).toBe('fern');
      expect(t.groundAt(f.x, f.z)).toBe(FOREST);
    }
  });

  it('understory: a few bushes inside the woods, none on roads or outside', () => {
    const u = understory(t);
    expect(u.length).toBeGreaterThan(30);
    for (const p of u) {
      expect(fam(p)).toBe('bush');
      expect(t.groundAt(p.x, p.z)).toBe(FOREST);
    }
    // Sparser than the ferns.
    expect(u.length).toBeLessThan(floorFerns(t).length);
  });

  it('orchards are fruit trees in rows on open ground beside a town', () => {
    const o = orchardPlants(t);
    expect(o.length).toBeGreaterThan(10);
    for (const p of o) {
      expect(p.sp).toBe('fruit');
      expect(t.groundAt(p.x, p.z)).toBe(OPEN);
      expect(Math.hypot(p.x - 80, p.z - 480)).toBeLessThan(30 + 110);
    }
    // Rows: many pairs exactly one spacing apart.
    const d = o.slice(1).map((p, k) => Math.hypot(p.x - o[k].x, p.z - o[k].z));
    expect(d.filter((x) => x > 4 && x < 9).length).toBeGreaterThan(o.length / 2);
  });

  it('maps hedge points: kind 3 is a hedgerow tree, others hedge bushes; keeps position and scale', () => {
    const pts = [
      { x: 1, z: 2, scale: 1.1, rot: 0.5, v: 0.2, kind: 0 },
      { x: 3, z: 4, scale: 0.9, rot: 1.5, v: 0.7, kind: 2 },
      { x: 5, z: 6, scale: 1.0, rot: 2.5, v: 0.4, kind: 3 },
    ];
    const h = hedgePlants(pts);
    expect(h.map((p) => fam(p))).toEqual(['bush', 'bush', 'broadleaf']);
    expect(h[0]).toMatchObject({ x: 1, z: 2, rot: 0.5 });
    expect(h[0].scale).toBeCloseTo(1.1);
    expect(h[2].scale).toBeLessThan(1.2);
  });

  it('stage 6: some hedgerow trees are poplars (a column among the domes)', () => {
    const rows = Array.from({ length: 100 }, (_, i) => ({ x: i, z: 0, scale: 1, rot: 0, v: i / 100, kind: 3 }));
    const sp = hedgePlants(rows).map((p) => p.sp);
    const poplars = sp.filter((s) => s === 'poplar').length;
    expect(poplars).toBeGreaterThan(10);
    expect(poplars).toBeLessThan(30);
    expect(fam(hedgePlants(rows)[99])).toBe('broadleaf');
  });
});
