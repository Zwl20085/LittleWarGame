import * as THREE from 'three';
import { describe, expect, it } from 'vitest';
import { CameraRig, distanceForView, fovForZoom, HERO_ZOOM, LEGACY_MAX_ZOOM, MAX_ZOOM, PERSPECTIVE, projectionFromSearch, type CameraProjection } from '../src/render/camera';
import { rayToGround, type PickTerrain } from '../src/render/picking';

/** 5.0 Phase 0 camera spike: the rig maths in both projections (no WebGL). */

const W = 3600;
const D = 3600;
const VIEW_W = 1600;
const VIEW_H = 900;

/** Rolling synthetic terrain (0–60 m) so picking is tested off a flat plane. */
const terrain: PickTerrain = {
  maxHeight: 60,
  surfaceAt: (x, z) => 30 + 18 * Math.sin(x / 210) + 12 * Math.cos(z / 170),
  inBounds: (x, z) => x >= 0 && z >= 0 && x <= W && z <= D,
};

function rig(projection: CameraProjection, zoom: number, elevation: number, yaw = 0.7, at = { x: 1700, z: 1900 }): CameraRig {
  const r = new CameraRig({ w: W, d: D }, projection);
  r.resize(VIEW_W, VIEW_H);
  r.setHeightRange(0, terrain.maxHeight);
  r.lookAt(at.x, at.z);
  r.setZoom(zoom);
  r.setElevation(elevation);
  r.setYawGoal(yaw);
  r.update(10, terrain.surfaceAt); // dt × ease rate ≫ 1: settled on the goals
  return r;
}

const ZOOMS = (r: CameraRig): number[] => [r.minZoom, 0.25, 0.45, 0.7, 1, 1.75, 2.5, 4, 6, MAX_ZOOM];
const ELEVATIONS = [35, 45, 70];

/** Camera-space axes (world) of a rig's camera. */
function axes(r: CameraRig): { right: THREE.Vector3; up: THREE.Vector3 } {
  const e = r.camera.matrixWorld.elements;
  return { right: new THREE.Vector3(e[0], e[1], e[2]).normalize(), up: new THREE.Vector3(e[4], e[5], e[6]).normalize() };
}

describe('camera projection switch', () => {
  it('defaults to perspective; ?cam=ortho restores the orthographic camera', () => {
    expect(projectionFromSearch('')).toBe('perspective');
    expect(projectionFromSearch('?quick&cam=ortho')).toBe('ortho');
    expect(projectionFromSearch('?cam=persp')).toBe('perspective');
    expect(rig('ortho', 1, 45).camera).toBeInstanceOf(THREE.OrthographicCamera);
    expect(rig('perspective', 1, 45).camera).toBeInstanceOf(THREE.PerspectiveCamera);
  });
});

describe('field of view vs zoom', () => {
  it('is ~8° at the minimum zoom, 22° from zoom 1 up, and never decreases', () => {
    const r = rig('perspective', 1, 45);
    expect(fovForZoom(r.minZoom, r.minZoom)).toBeCloseTo(PERSPECTIVE.fovFarDeg, 9);
    for (const z of [1, 1.5, 3, 6]) expect(fovForZoom(z, r.minZoom)).toBeCloseTo(PERSPECTIVE.fovNearDeg, 9);
    let prev = 0;
    for (let z = r.minZoom; z <= 6; z *= 1.05) {
      const f = fovForZoom(z, r.minZoom);
      expect(f).toBeGreaterThanOrEqual(prev - 1e-12);
      prev = f;
    }
  });
});

describe('zoom invariant: ground half-height at the target = baseHalfHeight / zoom', () => {
  for (const projection of ['perspective', 'ortho'] as const) {
    it(`${projection}: a point baseHalfHeight/zoom up the screen from the target projects to the top edge`, () => {
      for (const el of ELEVATIONS) {
        for (const z of ZOOMS(rig(projection, 1, el))) {
          const r = rig(projection, z, el);
          const hh = r.baseHalfHeight / r.zoom;
          const { up } = axes(r);
          const p = r.target.clone().addScaledVector(up, hh).project(r.camera);
          expect(Math.abs(p.y - 1)).toBeLessThan(1e-6);
          if (r.camera instanceof THREE.PerspectiveCamera) {
            const dist = r.camera.position.distanceTo(r.target);
            expect(Math.abs(dist * Math.tan((r.camera.fov * Math.PI) / 360) - hh) / hh).toBeLessThan(1e-6);
            expect(Math.abs(distanceForView(hh, r.camera.fov) - dist) / dist).toBeLessThan(1e-6);
          }
        }
      }
    });
  }

  it('pixels per metre at the target is the same in both projections (and matches projection)', () => {
    for (const el of ELEVATIONS) {
      for (const z of ZOOMS(rig('ortho', 1, el))) {
        const o = rig('ortho', z, el);
        const p = rig('perspective', z, el);
        expect(Math.abs(p.pixelsPerMetre(VIEW_H) / o.pixelsPerMetre(VIEW_H) - 1)).toBeLessThan(1e-6);
        // Measured: one metre along the screen-right axis at the target, in pixels.
        for (const r of [o, p]) {
          const a = r.target.clone().project(r.camera);
          const b = r.target.clone().addScaledVector(axes(r).right, 1).project(r.camera);
          const px = ((b.x - a.x) * VIEW_W) / 2;
          expect(Math.abs(px / r.pixelsPerMetre(VIEW_H) - 1)).toBeLessThan(1e-6);
        }
      }
    }
  });
});

describe('picking round trip (project a ground point, raycast back)', () => {
  const ray = new THREE.Raycaster();
  for (const projection of ['perspective', 'ortho'] as const) {
    it(`${projection}: error < 0.05 m at overview / mid / close and elevations 35 / 45 / 70`, () => {
      let worst = 0;
      for (const el of ELEVATIONS) {
        for (const z of [rig(projection, 1, el).minZoom, 0.7, 4]) {
          const r = rig(projection, z, el, 0.7, { x: 1800, z: 1800 });
          const hh = r.baseHalfHeight / r.zoom;
          // Points spread over the screen: the target and offsets toward every edge and corner.
          for (const [u, v] of [[0, 0], [0.8, 0], [-0.8, 0.3], [0.5, 0.7], [-0.6, -0.7], [0.9, -0.9], [-0.9, 0.85]]) {
            const gx = r.target.x + u * hh * 1.2 * Math.sin(r.yaw) - v * hh * Math.cos(r.yaw);
            const gz = r.target.z - u * hh * 1.2 * Math.cos(r.yaw) - v * hh * Math.sin(r.yaw);
            if (!terrain.inBounds(gx, gz)) continue;
            const g = new THREE.Vector3(gx, terrain.surfaceAt(gx, gz), gz);
            const ndc = g.clone().project(r.camera);
            if (Math.abs(ndc.x) > 1 || Math.abs(ndc.y) > 1) continue;
            ray.setFromCamera(new THREE.Vector2(ndc.x, ndc.y), r.camera);
            const hit = rayToGround(ray.ray, terrain);
            expect(hit).not.toBeNull();
            const err = Math.hypot(hit!.x - gx, hit!.z - gz);
            worst = Math.max(worst, err);
            expect(err).toBeLessThan(0.05);
          }
        }
      }
      expect(worst).toBeLessThan(0.05);
    });
  }
});

describe('perspective clip planes', () => {
  it('enclose every visible terrain point and keep a small far / near ratio', () => {
    const ratios: string[] = [];
    for (const el of ELEVATIONS) {
      for (const z of ZOOMS(rig('perspective', 1, el))) {
        const r = rig('perspective', z, el);
        const cam = r.camera as THREE.PerspectiveCamera;
        // Ground under the screen corners at the lowest and highest terrain: inside the depth range.
        const corners = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
        for (const y of [0, terrain.maxHeight]) {
          if (!r.footprint(y, corners)) continue;
          for (const c of corners) {
            const ndcZ = c.clone().project(cam).z;
            expect(ndcZ).toBeGreaterThan(-1);
            expect(ndcZ).toBeLessThan(1);
          }
        }
        expect(cam.far / cam.near).toBeLessThan(30);
        ratios.push(`zoom ${z.toFixed(3)} el ${el}: near ${cam.near.toFixed(1)} far ${cam.far.toFixed(1)} ratio ${(cam.far / cam.near).toFixed(2)}`);
      }
    }
    // Printed for the report (docs/archive/PERFORMANCE_LOG.md "Phase 0 camera spike").
    console.log(ratios.join('\n'));
  });

  it('footprint() matches the generic viewCorners() raycast', () => {
    const r = rig('perspective', 0.7, 40);
    const fp = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
    expect(r.footprint(r.target.y, fp)).toBe(true);
    const vc = r.viewCorners();
    expect(vc).toHaveLength(4);
    for (let i = 0; i < 4; i++) expect(fp[i].distanceTo(vc[i])).toBeLessThan(1e-3);
  });

  it('the orthographic rig keeps the 4.x clip planes and distance', () => {
    const r = rig('ortho', 0.7, 45);
    const cam = r.camera as THREE.OrthographicCamera;
    expect(cam.near).toBe(1);
    expect(cam.far).toBe(12000);
    expect(cam.zoom).toBeCloseTo(0.7, 9);
    expect(r.camera.position.distanceTo(r.target)).toBeCloseTo(4500, 6);
  });
});

describe('zoom limits (5.0 Phase 4 stage 3: hero zoom)', () => {
  it('clamps the closest zoom at MAX_ZOOM (the hero view), above the legacy 6', () => {
    expect(MAX_ZOOM).toBe(HERO_ZOOM);
    expect(HERO_ZOOM).toBeGreaterThan(LEGACY_MAX_ZOOM);
    for (const proj of ['perspective', 'ortho'] as const) {
      const r = new CameraRig({ w: W, d: D }, proj);
      r.setZoom(100);
      expect(r.zoomTarget).toBe(MAX_ZOOM);
      r.setZoom(LEGACY_MAX_ZOOM);
      r.zoomBy(10);
      expect(r.zoomTarget).toBe(MAX_ZOOM);
      r.setZoom(0.0001);
      expect(r.zoomTarget).toBe(r.minZoom);
    }
  });

  it('reaches about 35 px/m at 1600x900 at the hero zoom, in both projections', () => {
    for (const proj of ['perspective', 'ortho'] as const) {
      const r = rig(proj, MAX_ZOOM, 40);
      const ppm = r.pixelsPerMetre(VIEW_H);
      expect(ppm).toBeGreaterThan(30);
      expect(ppm).toBeLessThan(42);
    }
  });

  it('keeps a sane perspective camera at the hero zoom (near plane in front, fov at its near value)', () => {
    const r = rig('perspective', MAX_ZOOM, 40);
    const cam = r.camera as THREE.PerspectiveCamera;
    expect(cam.fov).toBeCloseTo(PERSPECTIVE.fovNearDeg, 3);
    expect(cam.near).toBeGreaterThan(0);
    expect(cam.near).toBeLessThan(r.distance);
    expect(cam.far).toBeGreaterThan(r.distance);
  });
});
