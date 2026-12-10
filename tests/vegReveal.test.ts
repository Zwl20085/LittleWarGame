import { describe, expect, it } from 'vitest';
import { REVEAL, RevealMap } from '../src/render/vegetation/reveal';

describe('canopy reveal around infantry', () => {
  it('marks a disc around each soldier inside the window, nothing outside', () => {
    const r = new RevealMap(64, 2);
    r.update(100, 100, [{ x: 100, z: 100 }, { x: 5000, z: 5000 }]);
    const d = r.data;
    const at = (x: number, z: number): number => {
      const o = r.origin;
      return d[Math.floor((z - o.z) / 2) * 64 + Math.floor((x - o.x) / 2)];
    };
    expect(at(100, 100)).toBe(255);
    expect(at(100 + REVEAL.radius - 1, 100)).toBeGreaterThan(0);
    expect(at(100 + REVEAL.radius + 4, 100)).toBe(0);
    expect(d.reduce((n, v) => n + (v > 0 ? 1 : 0), 0)).toBeLessThan(100);
  });

  it('clears the previous marks when soldiers move, and keeps the window texel-aligned', () => {
    const r = new RevealMap(64, 2);
    r.update(100, 100, [{ x: 100, z: 100 }]);
    r.update(101.3, 100.7, [{ x: 120, z: 100 }]);
    expect(r.origin.x % 2).toBe(0);
    const o = r.origin;
    expect(r.data[Math.floor((100 - o.z) / 2) * 64 + Math.floor((100 - o.x) / 2)]).toBe(0);
    expect(r.data[Math.floor((100 - o.z) / 2) * 64 + Math.floor((120 - o.x) / 2)]).toBe(255);
  });
});
