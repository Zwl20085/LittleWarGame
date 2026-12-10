import { describe, expect, it } from 'vitest';
import { TWIG, paintTwigs, twigCover } from '../src/render/vegetation/twigTexture';

describe('winter twig texture (stage 6)', () => {
  const px = paintTwigs();
  it('is deterministic and a fine tangle: sparse cover, not empty, not solid', () => {
    expect(paintTwigs()).toEqual(px);
    const c = twigCover(px);
    expect(c).toBeGreaterThan(0.12);
    expect(c).toBeLessThan(0.5);
  });
  it('tiles: the left and right columns carry cover alike', () => {
    const col = (x: number): number => { let n = 0; for (let y = 0; y < TWIG.size; y++) if (px[(y * TWIG.size + x) * 4 + 3] > 127) n++; return n; };
    expect(col(0)).toBeGreaterThan(0);
    expect(col(TWIG.size - 1)).toBeGreaterThan(0);
  });
});

describe('second field on the same species (town trees, stage 6 fix)', () => {
  it('gets its own geometry per level, reused across rebuilds (InstanceLayer owns one geometry each)', async () => {
    const THREE = await import('three');
    const { GeometryCopies } = await import('../src/render/vegetation/geometryCopies');
    const a = new THREE.BoxGeometry(), b = new THREE.BoxGeometry();
    const copies = new GeometryCopies();
    const first = copies.of('oak', [a, b]);
    expect(first[0]).not.toBe(a);
    expect(first[1]).not.toBe(b);
    expect(first[0].getAttribute('position').count).toBe(a.getAttribute('position').count);
    expect(copies.of('oak', [a, b])).toEqual(first);
    expect(copies.of('oak', [a, b])[0]).toBe(first[0]);
    copies.dispose();
    expect(copies.of('oak', [a, b])[0]).not.toBe(first[0]);
  });
});
