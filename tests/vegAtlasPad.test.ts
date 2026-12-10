import { describe, expect, it } from 'vitest';
import { PAD_ALPHA, PAD_FRAGMENT, padReference } from '../src/render/vegetation/atlasPad';

// Stage 10 (Lead): the level-1 leaf cut showed a dark rim from the bake's clear colour; the atlases are
// padded outward with the crown's own colour, invisibly (alpha 1/255), within each frame cell.

function img(w: number, h: number): Uint8Array {
  const d = new Uint8Array(w * h * 4);
  for (let i = 0; i < w * h; i++) d.set([20, 30, 10, 0], i * 4);
  return d;
}

describe('atlas edge padding', () => {
  it('fills empty texels with the neighbours colour, N texels out, alpha 1/255', () => {
    const d = img(16, 8);
    d.set([200, 100, 50, 255], (4 * 16 + 4) * 4);
    const p = padReference(d, 16, 8, 8, 2);
    const at = (x: number, y: number): number[] => [...p.slice((y * 16 + x) * 4, (y * 16 + x) * 4 + 4)];
    expect(at(4, 4)).toEqual([200, 100, 50, 255]);
    expect(at(5, 5)).toEqual([200, 100, 50, 1]);
    expect(at(6, 6)).toEqual([200, 100, 50, 1]);
    expect(at(7, 4)).toEqual([20, 30, 10, 0]);
    expect(Math.round(PAD_ALPHA * 255)).toBe(1);
  });

  it('never crosses a frame cell and never changes filled texels', () => {
    const d = img(16, 8);
    d.set([200, 100, 50, 255], (3 * 16 + 7) * 4);
    d.set([9, 9, 9, 128], (0 * 16 + 0) * 4);
    const p = padReference(d, 16, 8, 8, 4);
    expect([...p.slice((3 * 16 + 8) * 4, (3 * 16 + 8) * 4 + 4)]).toEqual([20, 30, 10, 0]);
    expect([...p.slice(0, 4)]).toEqual([9, 9, 9, 128]);
    expect(p[(3 * 16 + 6) * 4 + 3]).toBe(1);
  });

  it('the GPU pass is the same rule', () => {
    expect(PAD_FRAGMENT).toContain('if (c.a > 0.5 / 255.0) { padOut = c; return; }');
    expect(PAD_FRAGMENT).toContain('if (ivec2(floor(vec2(q) / uCell)) != cellOf) continue;');
  });
});
