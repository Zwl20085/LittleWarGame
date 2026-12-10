import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { FIRE_LIGHT, FireLights } from '../src/render/fireLights';

describe('FireLights constant pool (tier steps never change the light count of a program)', () => {
  it('setActive keeps the pool size; lights beyond the active count stay at intensity 0', () => {
    const f = new FireLights(4);
    f.setActive(2);
    expect(f.count).toBe(4);
    for (let i = 0; i < 6; i++) f.explosion(i * 2, 0, 0, 10);
    f.update(0.016, FIRE_LIGHT.ppmFull + 1, 0, 0, 100);
    expect(f.group.visible).toBe(true);
    const lit = f.group.children.filter((l) => (l as THREE.PointLight).intensity > 0).length;
    expect(lit).toBeLessThanOrEqual(2);
    expect(f.group.children.length).toBe(4);
  });
  it('active 0 hides the pool at every zoom (the 0-light variant, the same as the overview)', () => {
    const f = new FireLights(4);
    f.setActive(0);
    f.explosion(0, 0, 0, 10);
    f.update(0.016, FIRE_LIGHT.ppmFull + 1, 0, 0, 100);
    expect(f.group.visible).toBe(false);
    expect(f.count).toBe(4);
  });
});
