import { describe, expect, it } from 'vitest';
import * as THREE from 'three';
import { AirHeight, CLEAR_M } from '../src/render/airHeight';
import { CameraRig } from '../src/render/camera';
import { AIR, PLANE_KINDS } from '../src/sim/airTable';

const GROUND = 20;
/** The camera at `zoom` over (1000, 1000), and where on the screen (-1..1, up) an aircraft right above that place is drawn. */
function over(zoom: number, elevation: number, altM: number, high: AirHeight | null): THREE.Vector3 {
  const rig = new CameraRig({ w: 3000, d: 3000 });
  rig.resize(1600, 900);
  rig.setHeightRange(0, 150);
  rig.lookAt(1000, 1000);
  rig.setZoom(zoom);
  rig.setElevation(elevation);
  for (let i = 0; i < 200; i++) rig.update(0.1, () => GROUND);
  high?.setView(rig.halfHeight, rig.elevationDeg, rig.target.y);
  const y = GROUND + altM;
  return new THREE.Vector3(1000, high ? high.drawn(y, GROUND) : y, 1000).project(rig.camera);
}

describe('how high aircraft are drawn', () => {
  it('keeps every aircraft over the place looked at inside the picture, from the overview to the closest a battle is watched from', () => {
    expect(over(3, 45, AIR.rows.bomber.altM, null).y).toBeGreaterThan(1); // (its true height: above the upper edge)
    for (const kind of PLANE_KINDS) for (const zoom of [0.2, 0.5, 1, 1.5, 2, 3, 4, 6]) for (const el of [35, 45, 70]) {
      const p = over(zoom, el, AIR.rows[kind].altM, new AirHeight());
      expect(p.y, `${kind} at zoom ${zoom}, pitch ${el}`).toBeLessThan(0.9);
      expect(Math.abs(p.z)).toBeLessThan(1);
    }
  });

  it('leaves the true height from afar and near the ground, and the higher one the higher one', () => {
    const h = new AirHeight();
    h.setView(320, 45, GROUND);
    for (const kind of PLANE_KINDS) expect(h.drawn(GROUND + AIR.rows[kind].altM, GROUND)).toBe(GROUND + AIR.rows[kind].altM);
    h.setView(40, 45, GROUND);
    expect(h.drawn(GROUND + 2, GROUND)).toBe(GROUND + 2);
    let last = 0;
    for (let y = GROUND; y < 400; y += 5) { const d = h.drawn(y, GROUND); expect(d).toBeGreaterThanOrEqual(last); expect(d).toBeLessThanOrEqual(y); last = d; }
  });

  it('stays clear of a hill higher than the ground looked at', () => {
    const h = new AirHeight();
    h.setView(40, 45, GROUND);
    expect(h.drawn(260, 200)).toBeGreaterThanOrEqual(200 + CLEAR_M);
    // what stands on that hill is drawn where it is
    expect(h.drawn(202, 200)).toBe(202);
  });
});
