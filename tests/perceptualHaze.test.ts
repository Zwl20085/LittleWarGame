import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { Haze, hazeRange, HAZE_OFF } from '../src/render/atmosphere';

const SPAN = 1800;
const DIST = 900;

describe('Haze keeps one fog object (no program relink at the zoom threshold)', () => {
  it('scene.fog is the same Fog instance across the threshold in both directions', () => {
    const scene = new THREE.Scene();
    const haze = new Haze(scene, SPAN, DIST);
    haze.update(0.3);
    const fog = scene.fog;
    expect(fog).toBeInstanceOf(THREE.Fog);
    for (const ppm of [0.5, 1.0, 1.25, 1.29, 1.3, 1.31, 2, 8, 30, 1.3, 1.2, 0.4, 0.1]) {
      haze.update(ppm);
      expect(scene.fog).toBe(fog);
    }
  });
  it('is set from the first update even when zoomed in', () => {
    const scene = new THREE.Scene();
    new Haze(scene, SPAN, DIST).update(10);
    expect(scene.fog).toBeInstanceOf(THREE.Fog);
  });
});

describe('hazeRange', () => {
  it('matches the 4.x band at full haze', () => {
    const r = hazeRange(0.3, DIST, SPAN);
    expect(r.near).toBeCloseTo(DIST - SPAN * 0.5, 9);
    expect(r.far).toBeCloseTo(DIST + SPAN * (3.4 + 18 * (1 - 1)), 9);
  });
  it('is exactly the off range (fog factor 0 everywhere in the scene) where 4.x had no fog', () => {
    for (const ppm of [1.3, 1.5, 4, 40]) expect(hazeRange(ppm, DIST, SPAN)).toEqual(HAZE_OFF);
    expect(HAZE_OFF.near).toBeGreaterThan(1e6);
    expect(HAZE_OFF.far).toBeGreaterThan(HAZE_OFF.near);
  });
  it('fades continuously: near rises towards far as the haze weakens, never above far', () => {
    let prevNear = -Infinity;
    for (let ppm = 1.0; ppm <= 1.29; ppm += 0.01) {
      const r = hazeRange(ppm, DIST, SPAN);
      expect(r.near).toBeLessThan(r.far);
      expect(r.near).toBeGreaterThanOrEqual(prevNear - 1e-9);
      prevNear = r.near;
    }
  });
  it('keeps near below far everywhere (smoothstep needs edge0 < edge1)', () => {
    for (let ppm = 0; ppm < 3; ppm += 0.005) {
      const r = hazeRange(ppm, DIST, SPAN);
      expect(r.near).toBeLessThan(r.far);
    }
  });
});
