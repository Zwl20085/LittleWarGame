import { describe, expect, it } from 'vitest';
import { APPROACH, applyApproachRamps } from '../src/render/water/approach';

/** Flat ground at 6 m on a 4 m grid; a bridge along +x centred at (200, 200), 40 m long, deck road at 4 m. */
const nx = 101;
const flat = new Float32Array(nx * nx).fill(6);
const ramp = { x: 200, z: 200, angle: 0, length: 40, halfWidth: 4.5, deck: 4, endLen: 4 };
const at = (h: Float32Array, x: number, z: number) => h[Math.round(z / 4) * nx + Math.round(x / 4)];

describe('bridge approach ramps', () => {
  it('brings the drawn road to the deck height at the bridge end and over the abutment', () => {
    const h = applyApproachRamps(flat, { nx, nz: nx, cell: 4 }, [ramp]);
    expect(at(h, 220, 200)).toBeCloseTo(4, 5);
    expect(at(h, 180, 200)).toBeCloseTo(4, 5);
    expect(at(h, 216, 200)).toBeCloseTo(4, 5);
  });

  it('blends back to the ground over the ramp length and the shoulders', () => {
    const h = applyApproachRamps(flat, { nx, nz: nx, cell: 4 }, [ramp]);
    const mid = at(h, 220 + APPROACH.length / 2, 200);
    expect(mid).toBeGreaterThan(4);
    expect(mid).toBeLessThan(6);
    expect(at(h, 220 + APPROACH.length + 4, 200)).toBe(6);
    expect(at(h, 220, 200 + 4.5 + APPROACH.shoulder + 4)).toBe(6);
  });

  it('leaves the river span under the bridge and the input untouched', () => {
    const h = applyApproachRamps(flat, { nx, nz: nx, cell: 4 }, [ramp]);
    expect(at(h, 200, 200)).toBe(6);
    expect(at(h, 208, 200)).toBe(6);
    expect(flat[50 * nx + 55]).toBe(6);
  });

  it('cuts a bump as well as filling a dip', () => {
    const low = new Float32Array(nx * nx).fill(2);
    const h = applyApproachRamps(low, { nx, nz: nx, cell: 4 }, [ramp]);
    expect(at(h, 220, 200)).toBeCloseTo(4, 5);
    expect(at(h, 224, 200)).toBeGreaterThan(2);
  });
});
