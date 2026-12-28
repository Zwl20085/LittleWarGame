import * as THREE from 'three';
import { expect, it } from 'vitest';
import type { FxUniforms } from '../src/render/fx/fxUniforms';
import { Ribbons, type TrailLook } from '../src/render/fx/ribbons';

it('a rocket whose motor burns out lays the thinner smoke of its new look from the next segment on', () => {
  const u = { uTime: { value: 0 }, uWind: { value: new THREE.Vector2() } } as unknown as FxUniforms;
  const r = new Ribbons(16, u, false, {});
  const burn: TrailLook = { width: 2, grow: 1, life: 5, alpha: 0.75, spacing: 5, maxGap: 1, rise: 0, wind: 0 };
  const coast: TrailLook = { ...burn, width: 0.5, life: 2, alpha: 0.25 };
  for (let i = 0; i <= 4; i++) {
    u.uTime.value = i * 0.1;
    r.begin();
    r.track(1, i * 6, 0, 0, i < 2 ? burn : coast, 0);
    r.end();
  }
  const s = r.mesh.geometry.getAttribute('rS');
  // (the segment that crosses the change is still the burning one)
  expect([0, 1, 2, 3].map((i) => [s.getX(i), s.getZ(i), s.getW(i)])).toEqual([[2, 5, 0.75], [2, 5, 0.75], [0.5, 2, 0.25], [0.5, 2, 0.25]]);
});
