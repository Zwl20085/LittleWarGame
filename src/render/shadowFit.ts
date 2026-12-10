import * as THREE from 'three';
import type { CameraRig } from './camera';
import { capHalfExtents, quantizeExtent, shadowTexel, snapToTexel } from './diet';

/** Largest half-extent (m) of the sun's shadow box (both projections). */
const MAX_EXT = 1700;
/** Shadow box slack around the perspective ground footprint: metres + fraction of its size. */
const FIT_PAD_M = 10;
const FIT_PAD_K = 0.06;

const _c = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _mid = new THREE.Vector3();
const _lx = new THREE.Vector3();
const _ly = new THREE.Vector3();
const UP = new THREE.Vector3(0, 1, 0);

/**
 * Fit the sun's shadow camera to the view and place the sun behind it. Orthographic rig: the
 * 4.x box, a square of 300/zoom m around the target. Perspective rig: the view footprint on
 * the ground is a trapezoid (wide and far at the top of the screen), so the box is the
 * footprint's bounding rectangle in light space, centred on it. Returns the radius (m) around
 * the target that counts as "in view" for near-view effects (chimney smoke).
 * `diet` (Phase 1a): the perspective box is capped at the orthographic 300/zoom half-extent
 * (still centred on the footprint), its half-extents are quantised and its centre snapped to
 * whole shadow texels, so shadow edges hold still while the camera pans.
 */
export function fitSunShadow(sun: THREE.DirectionalLight, sunDir: THREE.Vector3, rig: CameraRig, diet = true): number {
  const t = rig.target;
  const ext = Math.min(MAX_EXT, 300 / rig.zoom);
  const sc = sun.shadow.camera;
  let hx = ext;
  let hy = ext;
  _mid.copy(t);
  // Light-space axes of the shadow camera (Matrix4.lookAt with up = +Y, looking along -sunDir).
  _lx.crossVectors(UP, sunDir).normalize();
  _ly.crossVectors(sunDir, _lx);
  if (rig.isPerspective && rig.footprint(t.y, _c)) {
    let x0 = Infinity; let x1 = -Infinity; let y0 = Infinity; let y1 = -Infinity;
    for (const p of _c) {
      const dx = p.x - t.x; const dy = p.y - t.y; const dz = p.z - t.z;
      const u = dx * _lx.x + dy * _lx.y + dz * _lx.z;
      const v = dx * _ly.x + dy * _ly.y + dz * _ly.z;
      x0 = Math.min(x0, u); x1 = Math.max(x1, u); y0 = Math.min(y0, v); y1 = Math.max(y1, v);
    }
    const pad = FIT_PAD_M + FIT_PAD_K * Math.max(x1 - x0, y1 - y0);
    hx = Math.min(MAX_EXT, (x1 - x0) / 2 + pad);
    hy = Math.min(MAX_EXT, (y1 - y0) / 2 + pad);
    _mid.addScaledVector(_lx, (x0 + x1) / 2).addScaledVector(_ly, (y0 + y1) / 2);
    if (diet) ({ hx, hy } = capHalfExtents(hx, hy, ext));
  }
  if (diet) {
    hx = quantizeExtent(hx);
    hy = quantizeExtent(hy);
    const size = sun.shadow.mapSize.x;
    const u = _mid.dot(_lx);
    const v = _mid.dot(_ly);
    _mid.addScaledVector(_lx, snapToTexel(u, shadowTexel(hx, size)) - u).addScaledVector(_ly, snapToTexel(v, shadowTexel(hy, size)) - v);
  }
  const big = Math.max(hx, hy);
  sc.left = -hx; sc.right = hx; sc.top = hy; sc.bottom = -hy;
  sc.far = 3000 + big * 2;
  sc.updateProjectionMatrix();
  // ~1.5 shadow texels of normal offset: enough against acne on slopes, small enough that
  // shadows start at the feet and tracks.
  const texel = (2 * big) / Math.max(1, sun.shadow.mapSize.x);
  sun.shadow.normalBias = Math.min(0.6, Math.max(0.03, texel * 1.5));
  const back = 1500 + big;
  sun.position.set(_mid.x + sunDir.x * back, _mid.y + sunDir.y * back, _mid.z + sunDir.z * back);
  sun.target.position.copy(_mid);
  return ext;
}
