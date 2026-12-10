import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { WATER_TIME_WRAP, WaterClock } from '../src/render/water/waterClock';
import { WaterSurface } from '../src/render/water/waterSurface';
import { ShorePropsView } from '../src/render/water/shorePropsView';

const cam = new THREE.PerspectiveCamera();
const sun = new THREE.Vector3(0, 1, 0);

/** A 4x4 grid with one water cell: enough for a real surface instance. */
function surface(): WaterSurface {
  const ws = new Array(16).fill(Number.NaN);
  ws[5] = 0;
  return new WaterSurface({ nx: 4, nz: 4, cell: 8, ground: new Array(16).fill(0), waterSurface: ws }, new Array(25).fill(1), [], []);
}

function warm(s: WaterSurface, p: ShorePropsView, frames: number, dt: number): void {
  for (let i = 0; i < frames; i++) {
    s.update(dt, cam, sun, false, 4);
    p.update(dt, 4);
  }
}

describe('water time pin (frozen-frame captures)', () => {
  it('two instances with different warm-up are equal after the pin and stay pinned', () => {
    const a = [surface(), new ShorePropsView([], [])] as const;
    const b = [surface(), new ShorePropsView([], [])] as const;
    warm(a[0], a[1], 17, 1 / 60);
    warm(b[0], b[1], 290, 1 / 37);
    expect(a[0].uniforms.uTime.value).not.toBe(b[0].uniforms.uTime.value);
    for (const [s, p] of [a, b]) { s.setTime(0); p.setTime(0); }
    warm(a[0], a[1], 90, 1 / 60);
    warm(b[0], b[1], 5, 0.5);
    expect(a[0].uniforms.uTime.value).toBe(0);
    expect(b[0].uniforms.uTime.value).toBe(0);
    expect(a[1].time).toBe(0);
    expect(b[1].time).toBe(0);
  });

  it('pins to exactly t, then null resumes from t without a jump', () => {
    const s = surface();
    const p = new ShorePropsView([], []);
    warm(s, p, 30, 1 / 60);
    s.setTime(12.25);
    p.setTime(12.25);
    warm(s, p, 10, 1 / 60);
    expect(s.uniforms.uTime.value).toBe(12.25);
    s.setTime(null);
    p.setTime(null);
    warm(s, p, 1, 0.5);
    expect(s.uniforms.uTime.value).toBe(12.75);
    expect(p.time).toBe(12.75);
  });

  it('clock wraps when running, keeps an exact pin, rejects non-finite', () => {
    const c = new WaterClock();
    c.advance(WATER_TIME_WRAP - 1);
    c.advance(3);
    expect(c.uniform.value).toBeCloseTo(2, 9);
    c.set(5000);
    expect(c.isPinned).toBe(true);
    expect(c.uniform.value).toBe(5000);
    expect(() => c.set(Number.NaN)).toThrow();
  });
});
