import { describe, expect, it } from 'vitest';
import { INTERIOR_SCALE, ROCK_CAST_MIN, VEG_LOD, castLevels, fadeAt, levelSpan } from '../src/render/vegetation/lod';
import { REVEAL, RevealMap } from '../src/render/vegetation/reveal';

describe('stage 3: interior trees and the canopy reveal', () => {
  it('an interior tree is an impostor across the whole close band (ppm up to ~8)', () => {
    for (const ppm of [3, 5, 7.9]) expect(fadeAt('tree', 2, ppm, INTERIOR_SCALE)).toBe(1);
    // An edge tree at the close band is still a mesh.
    expect(fadeAt('tree', 2, 7.9, 1)).toBe(0);
    expect(levelSpan('tree', 7.9, 6, INTERIOR_SCALE)[1]).toBe(2);
    expect(VEG_LOD.tree[1] * INTERIOR_SCALE * 0.88).toBeGreaterThan(8);
  });

  it('marks the soldier and the ground just toward the camera (where the occluding crowns stand)', () => {
    const r = new RevealMap(64, 2);
    // Camera looks along +z: crowns hiding a soldier at (100, 100) stand at smaller z.
    r.update(100, 100, [{ x: 100, z: 100 }], { x: 0, z: 1 });
    const at = (x: number, z: number): number => r.data[Math.floor((z - r.origin.z) / 2) * 64 + Math.floor((x - r.origin.x) / 2)];
    expect(at(100, 100)).toBeGreaterThan(0);
    expect(at(100, 100 - REVEAL.towardCamera)).toBeGreaterThan(0);
    expect(at(100, 100 + REVEAL.towardCamera + REVEAL.radius + 2)).toBe(0);
    expect(REVEAL.radius).toBeLessThanOrEqual(6);
  });
});

describe('reveal upload only on change', () => {
  it('does not re-upload the map when nothing moved', () => {
    const r = new RevealMap(64, 2);
    r.update(100, 100, [{ x: 100, z: 100 }], { x: 0, z: 1 });
    const v = r.texture.version;
    r.update(100, 100, [{ x: 100, z: 100 }], { x: 0, z: 1 });
    expect(r.texture.version).toBe(v);
    r.update(100, 100, [{ x: 104, z: 100 }], { x: 0, z: 1 });
    expect(r.texture.version).toBeGreaterThan(v);
  });
});

import { rockPlants, speciesFamily as famOf, type VegTerrain as VT } from '../src/render/vegetation/placement';
import { vegTier as tierOf } from '../src/render/vegetation/vegTiers';

describe('rocks (replace the 4.x scatter icosahedra)', () => {
  // A 400 m map: a steep ridge in the east (x > 250), a river along z 190-210, a road at x 100.
  const t: VT = {
    width: 400, depth: 400, maxHeight: 60,
    groundAt: (x, z) => (z > 190 && z < 210 ? 5 : Math.abs(x - 100) < 4 ? 1 : 0),
    heightAt: (x) => (x > 250 ? (x - 250) * 0.6 : 2),
    trees: [], towns: [],
  };
  const rocks = rockPlants(t);

  it('are deterministic rocks on steep or high ground', () => {
    expect(rockPlants(t)).toEqual(rocks);
    expect(rocks.length).toBeGreaterThan(20);
    for (const r of rocks) expect(famOf(r.sp)).toBe('rock');
    expect(rocks.filter((r) => r.x > 250).length).toBeGreaterThan(rocks.length * 0.9);
  });

  it('never stand in or right beside water, on a road', () => {
    for (const r of rocks) {
      for (const [dx, dz] of [[0, 0], [6, 0], [-6, 0], [0, 6], [0, -6]]) expect([5, 6]).not.toContain(t.groundAt(r.x + dx, r.z + dz));
      expect(t.groundAt(r.x, r.z)).not.toBe(1);
    }
  });

  it('come partly in tight groups of 2-4 with a larger leader (stage 4)', () => {
    const near = (a: typeof rocks[number], b: typeof rocks[number]): boolean => a !== b && Math.hypot(a.x - b.x, a.z - b.z) < 3;
    const grouped = rocks.filter((r) => rocks.some((o) => near(r, o)));
    expect(grouped.length).toBeGreaterThan(rocks.length * 0.25);
    expect(grouped.length).toBeLessThan(rocks.length * 0.9);
    for (const r of rocks) expect(rocks.filter((o) => near(r, o)).length).toBeLessThanOrEqual(5);
  });

  it('stage 5: full mesh only near hero zoom; both levels cast so a shadow never pops at the switch', () => {
    expect(VEG_LOD.rock[0]).toBeGreaterThanOrEqual(9);
    expect(castLevels('rock', 2)).toBe(2);
    expect(castLevels('bush', 2)).toBe(1);
    expect(castLevels('tree', 2)).toBe(0);
    expect(ROCK_CAST_MIN).toBeGreaterThan(0.5);
    expect(ROCK_CAST_MIN).toBeLessThan(1);
  });

  it('are drawn on the high tier only, as the 4.x scatter', () => {
    expect(tierOf(0).rocks).toBe(true);
    expect(tierOf(1).rocks).toBe(false);
    expect(tierOf(2).rocks).toBe(false);
  });
});

describe('stone shadow filter (stage 5)', () => {
  it('the shared depth material drops stones below ROCK_CAST_MIN', async () => {
    const THREE = await import('three');
    const { vegDepthMaterial, newVegUniforms } = await import('../src/render/vegetation/vegMaterial');
    const tex = new THREE.Texture();
    const m = vegDepthMaterial({ albedo: tex, normal: tex } as never, newVegUniforms(0));
    const shader = { uniforms: {}, vertexShader: '#include <common>\n#include <begin_vertex>\n', fragmentShader: '' };
    m.onBeforeCompile(shader as never, undefined as never);
    expect(shader.vertexShader).toContain(`length(instanceMatrix[0].xyz) < ${ROCK_CAST_MIN.toFixed(2)}`);
  });
});
