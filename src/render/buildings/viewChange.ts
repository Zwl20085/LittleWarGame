import * as THREE from 'three';

/**
 * Whether the view moved enough since the last rebuild to change a cull or level decision: the
 * camera moved 0.2 % of its distance (plus 2 cm), turned 0.05 degrees, or the scale or the
 * projection changed 0.3 %. Compared with the pose of the last rebuild, not the last frame, so a
 * camera that eases by tiny steps cannot trigger a rebuild every frame. `shake` (the rig's shake
 * amplitude) widens the position test: a shake frozen while the
 * war is paused would otherwise move the camera, and rebuild, every frame.
 */
/** Largest distance between two shaken poses per unit of amplitude: 1.5 per axis on x and z (camera.ts), both ends. */
const SHAKE_REACH = 1.5 * Math.SQRT2 * 2;

export class ViewChange {
  private readonly pos = new THREE.Vector3(Infinity, 0, 0);
  private readonly quat = new THREE.Quaternion();
  private ppm = 0;
  private proj = 0;

  moved(camera: THREE.Camera, ppm: number, dist: number, shake = 0): boolean {
    const p = camera.projectionMatrix.elements[5];
    return camera.position.distanceTo(this.pos) > 0.002 * dist + 0.02 + SHAKE_REACH * shake
      || 1 - Math.abs(camera.quaternion.dot(this.quat)) > 1e-7
      || Math.abs(ppm / (this.ppm || 1) - 1) > 0.003
      || Math.abs(p / (this.proj || 1) - 1) > 0.003;
  }

  keep(camera: THREE.Camera, ppm: number): void {
    this.pos.copy(camera.position);
    this.quat.copy(camera.quaternion);
    this.ppm = ppm;
    this.proj = camera.projectionMatrix.elements[5];
  }

  reset(): void {
    this.pos.set(Infinity, 0, 0);
  }
}
