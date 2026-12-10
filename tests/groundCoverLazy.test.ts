import { describe, expect, it } from 'vitest';
import type * as THREE from 'three';
import { GroundCover } from '../src/render/ground/cover/groundCover';
import type { PlanBytes } from '../src/render/ground/cover/coverPlace';
import { encodeDist, encodePair, BASE_ID } from '../src/render/ground/planLayout';

/** Placeholder hedgerows are built only when the old shrubs are asked for (vegetation's showOld). */

function plan(w: number, h: number, dist: (i: number, j: number) => number): PlanBytes {
  const data = new Uint8Array(w * h * 4);
  for (let j = 0; j < h; j++) {
    for (let i = 0; i < w; i++) {
      const o = (j * w + i) * 4;
      data[o] = encodePair(BASE_ID, BASE_ID);
      data[o + 2] = encodeDist(dist(i, j));
      data[o + 3] = 255;
    }
  }
  return { data, w, h, texel: 1.4 };
}

const TIER = { hedges: true, tufts: 0, clods: 100 };
const flat = (): number => 0;
// A 280 m hedge along row 10 (z ~ 14.7 m).
const P = plan(200, 30, (_i, j) => Math.abs(j - 10) * 1.4 - 0.7);
const T = { nx: 60, nz: 10, cell: 5, groundAt: (): number => 0 };
const make = (shown: boolean): GroundCover => new GroundCover(T, P, new Float32Array(600), flat, TIER, false, null, shown);
const CRATERS: [number, number, number][] = [[40, 15, 4], [120, 14, 6], [200, 16, 3], [60, 80, 5]];

/** All hedge instance matrices, tile by tile (the drawn state). */
function matrices(c: GroundCover): Float32Array[] {
  const out: Float32Array[] = [];
  c.hedgerows?.group.traverse((o) => {
    const m = o as THREE.InstancedMesh;
    if (m.isInstancedMesh) out.push((m.instanceMatrix.array as Float32Array).slice());
  });
  return out;
}

describe('lazy placeholder hedgerows', () => {
  it('are not built while hidden: craters and updates touch nothing, hedge points still exported', () => {
    const c = make(false);
    expect(c.hedgePoints.length).toBeGreaterThan(50);
    expect(c.hedgerows).toBeNull();
    for (const [x, z, r] of CRATERS) c.crater(x, z, r, 1);
    for (let i = 0; i < 10; i++) c.update(5, 100, 15);
    expect(c.hedgerows).toBeNull();
    // No hedge group under the cover (the crater debris keeps its own group of shape rings there).
    expect(c.group.children.some((o) => o.type === 'Group' && o !== c.clods?.group)).toBe(false);
  });

  it('built later, they show every crater that landed while absent (same as built up front)', () => {
    const eager = make(true);
    const lazy = make(false);
    for (const [x, z, r] of CRATERS) {
      eager.crater(x, z, r, 1);
      lazy.crater(x, z, r, 1);
    }
    lazy.showHedges(true);
    expect(lazy.hedgerows).not.toBeNull();
    expect(lazy.hedgerows?.group.parent).toBe(lazy.group);
    const a = matrices(eager), b = matrices(lazy);
    expect(b).toHaveLength(a.length);
    a.forEach((m, k) => expect(b[k]).toEqual(m));
    // The craters did clear bushes (otherwise the test proves nothing).
    const fresh = matrices(make(true));
    expect(a.some((m, k) => m.some((v, i) => v !== fresh[k][i]))).toBe(true);
  });

  it('hidden again after being built: detached, not updated, craters replayed on the next show', () => {
    const c = make(true);
    const ref = make(true);
    c.showHedges(false);
    expect(c.hedgerows?.group.parent ?? null).toBeNull();
    const before = matrices(c);
    for (const [x, z, r] of CRATERS) {
      c.crater(x, z, r, 1);
      ref.crater(x, z, r, 1);
    }
    expect(matrices(c)).toEqual(before);
    c.showHedges(true);
    expect(c.hedgerows?.group.parent).toBe(c.group);
    const a = matrices(ref), b = matrices(c);
    a.forEach((m, k) => expect(b[k]).toEqual(m));
  });
});
