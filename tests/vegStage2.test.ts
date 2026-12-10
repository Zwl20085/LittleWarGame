import { describe, expect, it } from 'vitest';
import { VEG_LOD, fadeAt, levelSpan } from '../src/render/vegetation/lod';
import { SPECIES, floorDebris, forestPlants, speciesFamily, type VegTerrain } from '../src/render/vegetation/placement';
import { vegTier } from '../src/render/vegetation/vegTiers';

const FOREST = 2;
function forest(): VegTerrain {
  const groundAt = (x: number, z: number): number => (x >= 100 && x <= 400 && z >= 100 && z <= 400 ? FOREST : 0);
  return { width: 500, depth: 500, maxHeight: 50, groundAt, heightAt: () => 5, trees: [], towns: [] };
}

describe('level cross-fade (dither band instead of a pop)', () => {
  const [t0, t1] = VEG_LOD.tree;

  it('a cell spans every level any of its plants may show within the fade band', () => {
    expect(levelSpan('tree', t0 * 2, t0 * 1.5)).toEqual([0, 0]);
    expect(levelSpan('tree', t0 * 1.05, t0 * 0.95)).toEqual([0, 1]);
    expect(levelSpan('tree', t1 * 1.02, t1 * 0.5)).toEqual([1, 2]);
    expect(levelSpan('tree', t1 * 0.5, t1 * 0.3)).toEqual([2, 2]);
    // Interior trees switch earlier (scale > 1): the span reaches the coarser level sooner.
    expect(levelSpan('tree', t0 * 1.3, t0 * 1.2, 1.6)[1]).toBe(1);
  });

  it('fades of neighbouring levels sum to 1 at every ppm (no hole, no double)', () => {
    for (let ppm = 0.5; ppm < 20; ppm *= 1.07) {
      const s = fadeAt('tree', 0, ppm) + fadeAt('tree', 1, ppm) + fadeAt('tree', 2, ppm);
      expect(s).toBeCloseTo(1, 6);
      const b = fadeAt('bush', 0, ppm) + fadeAt('bush', 1, ppm);
      expect(b).toBeLessThanOrEqual(1 + 1e-9);
    }
    expect(fadeAt('tree', 0, t0 * 2)).toBe(1);
    expect(fadeAt('tree', 2, t1 / 2)).toBe(1);
    expect(fadeAt('fern', 0, VEG_LOD.fern[0] / 2)).toBe(0);
  });

  it('an interior tree (scale 1.6) is coarser than an edge tree at the same ppm', () => {
    const ppm = t0 * 1.3;
    expect(fadeAt('tree', 0, ppm, 1.6)).toBeLessThan(fadeAt('tree', 0, ppm, 1));
  });
});

describe('interior trees and the forest floor', () => {
  const t = forest();

  it('marks trees deep in a stand as interior, never those near the edge', () => {
    const p = forestPlants(t);
    const inner = p.filter((q) => q.interior);
    expect(inner.length).toBeGreaterThan(p.length * 0.3);
    for (const q of inner) {
      expect(q.x - 100).toBeGreaterThan(15);
      expect(400 - q.x).toBeGreaterThan(15);
      expect(q.z - 100).toBeGreaterThan(15);
      expect(400 - q.z).toBeGreaterThan(15);
    }
  });

  it('scatters fallen logs and stumps inside the woods only', () => {
    const d = floorDebris(t);
    expect(d.length).toBeGreaterThan(40);
    expect(new Set(d.map((q) => q.sp))).toEqual(new Set(['log', 'stump']));
    for (const q of d) {
      expect(t.groundAt(q.x, q.z)).toBe(FOREST);
      expect(speciesFamily(q.sp)).toBe('debris');
    }
    expect(SPECIES).toContain('log');
  });
});

describe('quality tiers', () => {
  it('high keeps everything; medium and low drop floor detail and level 0', () => {
    expect(vegTier(0)).toEqual({ understory: true, ferns: true, edgeShrubs: true, debris: true, level0: true, hedges: true, rocks: true });
    const m = vegTier(1);
    expect(m.understory || m.ferns || m.edgeShrubs || m.debris || m.level0).toBe(false);
    expect(m.hedges).toBe(true);
    expect(vegTier(2).hedges).toBe(false);
    expect(vegTier(9)).toEqual(vegTier(2));
  });
});
