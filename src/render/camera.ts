import * as THREE from 'three';
import { clamp } from '../sim/vec';

/**
 * Camera projection (5.0 Phase 0 spike). `perspective` (default): one narrow-angle perspective
 * camera whose field of view widens with zoom; `ortho`: the 4.x orthographic camera, unchanged
 * (`?cam=ortho`), kept so before / after can be compared and the spike reverted with one flag.
 */
export type CameraProjection = 'perspective' | 'ortho';

/** `?cam=ortho` selects the old orthographic camera; anything else is the perspective one. */
export function projectionFromSearch(search: string): CameraProjection {
  return new URLSearchParams(search).get('cam') === 'ortho' ? 'ortho' : 'perspective';
}

/** The 4.x orthographic camera: fixed distance from the target and fixed clip planes. */
export const ORTHO = { distance: 4500, near: 1, far: 12000 } as const;

/**
 * Zoom limits. The player's closest zoom was 6 (about 17 px/m at 900 px high) until 5.0 Phase 4
 * stage 3, which raised it to HERO_ZOOM so the authored units' hero view (about 35 px/m at
 * 1600x900) is reachable in game. The farthest zoom is per map (`CameraRig.minZoom`, between
 * MIN_ZOOM_FLOOR and MIN_ZOOM_CEIL).
 */
export const LEGACY_MAX_ZOOM = 6;
export const HERO_ZOOM = 13;
export const MAX_ZOOM = HERO_ZOOM;
export const MIN_ZOOM_FLOOR = 0.08;
export const MIN_ZOOM_CEIL = 0.35;

/**
 * Perspective tuning, all in one place. The vertical field of view is a smoothstep in log-zoom:
 * `fovFarDeg` at the rig's minimum zoom (reads as orthographic), `fovNearDeg` from `fullZoom` up.
 * The clip planes are refitted every frame around the visible ground volume (heights between
 * the terrain minimum − `footroom` and maximum + `headroom`), with the near plane never closer
 * than `nearFraction` × the camera distance (keeps depth precision; only geometry higher than
 * about 0.4 × that distance above the target at the bottom screen edge could be clipped).
 */
export const PERSPECTIVE = {
  fovFarDeg: 8,
  fovNearDeg: 22,
  fullZoom: 1,
  headroom: 400,
  footroom: 30,
  nearFraction: 0.2,
  /** Relative slack on the fitted far plane. */
  farMargin: 1.02,
} as const;

const DEG = Math.PI / 180;
const smoothstep = (t: number): number => (t <= 0 ? 0 : t >= 1 ? 1 : t * t * (3 - 2 * t));

/** Vertical field of view (degrees) at a zoom, for a rig whose farthest zoom is `minZoom`. */
export function fovForZoom(zoom: number, minZoom: number): number {
  const lo = Math.log(minZoom);
  const hi = Math.log(PERSPECTIVE.fullZoom);
  const t = hi > lo ? (Math.log(Math.max(1e-6, zoom)) - lo) / (hi - lo) : 1;
  return PERSPECTIVE.fovFarDeg + (PERSPECTIVE.fovNearDeg - PERSPECTIVE.fovFarDeg) * smoothstep(t);
}

/** Camera distance at which a vertical field of view shows `halfHeight` metres above / below the target. */
export function distanceForView(halfHeight: number, fovDeg: number): number {
  return halfHeight / Math.tan((fovDeg * DEG) / 2);
}

const _right = new THREE.Vector3();
const _up = new THREE.Vector3();
const _fwd = new THREE.Vector3();
const _dir = new THREE.Vector3();

/**
 * World direction of the perspective ray through NDC (x, y) from the camera's world matrix and
 * its field of view / aspect (no projection matrix needed, so it can run before it is rebuilt).
 */
function rayDir(cam: THREE.PerspectiveCamera, x: number, y: number, out: THREE.Vector3): THREE.Vector3 {
  const e = cam.matrixWorld.elements;
  _right.set(e[0], e[1], e[2]).normalize();
  _up.set(e[4], e[5], e[6]).normalize();
  _fwd.set(-e[8], -e[9], -e[10]).normalize();
  const ty = Math.tan((cam.fov * DEG) / 2);
  return out.copy(_fwd).addScaledVector(_right, x * ty * cam.aspect).addScaledVector(_up, y * ty).normalize();
}

const CORNERS: readonly (readonly [number, number])[] = [[-1, -1], [1, -1], [1, 1], [-1, 1]];

/**
 * Near / far (view-axis depths) enclosing the part of the perspective frustum between heights
 * `lo` and `hi`: the frustum ∩ slab is a convex polytope whose vertices lie on the four corner
 * rays (or at the apex when the camera is inside the slab), so its depth range is found there.
 */
export function depthRange(cam: THREE.PerspectiveCamera, lo: number, hi: number, distance: number): { near: number; far: number } {
  const e = cam.matrixWorld.elements;
  const cy = e[13];
  _fwd.set(-e[8], -e[9], -e[10]).normalize();
  let near = Infinity;
  let far = 0;
  for (const [x, y] of CORNERS) {
    const d = rayDir(cam, x, y, _dir);
    const cosAxis = d.dot(_fwd);
    if (d.y >= -1e-6) {
      far = Infinity;
      near = Math.min(near, cy > hi ? Infinity : 0);
      continue;
    }
    near = Math.min(near, cy > hi ? ((cy - hi) / -d.y) * cosAxis : 0);
    far = Math.max(far, cy > lo ? ((cy - lo) / -d.y) * cosAxis : 0);
  }
  const n = Math.max(PERSPECTIVE.nearFraction * distance, Number.isFinite(near) ? near : 0, 0.1);
  const f = Number.isFinite(far) && far > 0 ? far * PERSPECTIVE.farMargin : distance * 8;
  return { near: n, far: Math.max(f, n * 1.5) };
}

/**
 * Elevation is measured from the ground plane (45° default, 35°–70°, VISUAL_UX §3.1); yaw
 * rotates 360°; zoom is smoothed. `zoom` means the same in both projections: the visible ground
 * half-height at the target, measured perpendicular to the view axis, is `baseHalfHeight / zoom`,
 * so pixels per metre at the target (and every ppm-gated level of detail) is unchanged.
 */
export class CameraRig {
  readonly camera: THREE.PerspectiveCamera | THREE.OrthographicCamera;
  readonly projection: CameraProjection;
  readonly target = new THREE.Vector3();
  yaw = Math.PI / 2;
  elevationDeg = 45;
  zoom = 1;
  private zoomGoal = 1;
  private elevGoal = 45;
  private yawGoal = Math.PI / 2;
  readonly baseHalfHeight = 160;
  /** Viewport width / height (set by `resize`). */
  aspect = 1;
  /** Camera-to-target distance of the last update (metres). */
  distance: number = ORTHO.distance;
  /** Terrain height band the perspective clip planes enclose (renderer sets it from the terrain). */
  private heightLo = -50;
  private heightHi = 300;
  follow: (() => { readonly x: number; readonly z: number } | null) | null = null;
  shake = 0;
  /**
   * Easing rate (1/s) of zoom, elevation and yaw toward their goals (3.0 camera modes lower it
   * during a mode transition for a slower, eased move).
   */
  easeRate = 10;
  /** Easing rate (1/s) of the follow target (null = `easeRate`). */
  followRate: number | null = null;
  /** Counts manual pans (keyboard / middle drag): camera modes drop out of follow on a change. */
  panCount = 0;
  /** Counts `lookAt` jumps (minimap, "go to" buttons): camera modes tell theirs from the UI's. */
  lookCount = 0;

  /** Farthest zoom: the whole table fits on screen. */
  readonly minZoom: number;

  constructor(private readonly bounds: { w: number; d: number }, projection: CameraProjection = 'perspective') {
    this.projection = projection;
    this.camera = projection === 'ortho'
      ? new THREE.OrthographicCamera(-1, 1, 1, -1, ORTHO.near, ORTHO.far)
      : new THREE.PerspectiveCamera(PERSPECTIVE.fovNearDeg, 1, 1, 12000);
    this.minZoom = clamp((this.baseHalfHeight * 2) / (Math.max(bounds.w, bounds.d) * 0.85), MIN_ZOOM_FLOOR, MIN_ZOOM_CEIL);
    this.target.set(bounds.w / 2, 0, bounds.d / 2);
  }

  get isPerspective(): boolean {
    return this.projection === 'perspective';
  }

  resize(w: number, h: number): void {
    const aspect = w / h;
    this.aspect = aspect;
    const cam = this.camera;
    if (cam instanceof THREE.OrthographicCamera) {
      const hh = this.baseHalfHeight;
      cam.left = -hh * aspect;
      cam.right = hh * aspect;
      cam.top = hh;
      cam.bottom = -hh;
    } else cam.aspect = aspect;
    cam.updateProjectionMatrix();
  }

  /** Heights (m) of the lowest and highest terrain: the perspective clip planes enclose them. */
  setHeightRange(lo: number, hi: number): void {
    this.heightLo = lo - PERSPECTIVE.footroom;
    this.heightHi = hi + PERSPECTIVE.headroom;
  }

  /** Visible ground half-height (m) at the target, perpendicular to the view axis. */
  get halfHeight(): number {
    return this.baseHalfHeight / this.zoom;
  }

  /** Screen pixels per metre at the target for a viewport `viewportH` pixels high. */
  pixelsPerMetre(viewportH: number): number {
    return viewportH / (2 * this.halfHeight);
  }

  /** Lowest pitch `setElevation` allows (5.1: the start-screen camera lowers it for cinematic shots). */
  minElevation = 35;

  setElevation(deg: number): void {
    this.elevGoal = clamp(deg, this.minElevation, 70);
  }
  get elevationGoal(): number {
    return this.elevGoal;
  }

  rotate(delta: number): void {
    this.yawGoal += delta;
  }

  get yawTarget(): number {
    return this.yawGoal;
  }
  get zoomTarget(): number {
    return this.zoomGoal;
  }

  /** Set the yaw goal (radians, unwrapped: callers pick the nearest turn to avoid a spin). */
  setYawGoal(yaw: number): void {
    this.yawGoal = yaw;
  }

  /** Face the camera so that `headingRad` (sim heading) points up the screen. */
  faceHeading(headingRad: number, instant = false): void {
    this.yawGoal = headingRad + Math.PI;
    if (instant) this.yaw = this.yawGoal;
  }

  zoomBy(factor: number): void {
    this.zoomGoal = clamp(this.zoomGoal * factor, this.minZoom, MAX_ZOOM);
  }

  setZoom(z: number): void {
    this.zoomGoal = clamp(z, this.minZoom, MAX_ZOOM);
  }

  /** Pan in screen-aligned ground directions (metres). */
  pan(right: number, forward: number): void {
    this.follow = null;
    this.panCount++;
    const fx = Math.cos(this.yaw);
    const fz = Math.sin(this.yaw);
    // Forward on screen = direction the camera looks across the ground.
    this.target.x += -fx * forward + -fz * right * -1;
    this.target.z += -fz * forward + fx * right * -1;
    this.clampTarget();
  }

  lookAt(x: number, z: number): void {
    this.lookCount++;
    this.target.x = x;
    this.target.z = z;
    this.clampTarget();
  }

  private clampTarget(): void {
    this.target.x = clamp(this.target.x, -50, this.bounds.w + 50);
    this.target.z = clamp(this.target.z, -50, this.bounds.d + 50);
    if (!Number.isFinite(this.target.x) || !Number.isFinite(this.target.z)) this.target.set(this.bounds.w / 2, 0, this.bounds.d / 2);
  }

  update(dt: number, groundY: (x: number, z: number) => number): void {
    const k = 1 - Math.exp(-dt * this.easeRate);
    this.zoom += (this.zoomGoal - this.zoom) * k;
    this.elevationDeg += (this.elevGoal - this.elevationDeg) * k;
    this.yaw += (this.yawGoal - this.yaw) * k;
    if (this.follow) {
      const p = this.follow();
      if (p) {
        const kf = 1 - Math.exp(-dt * (this.followRate ?? this.easeRate));
        this.target.x += (p.x - this.target.x) * kf;
        this.target.z += (p.z - this.target.z) * kf;
      } else this.follow = null;
    }
    this.target.y = groundY(this.target.x, this.target.z);
    const sx = this.shake > 0 ? (Math.random() - 0.5) * this.shake * 3 : 0;
    const sz = this.shake > 0 ? (Math.random() - 0.5) * this.shake * 3 : 0;
    this.place(sx, sz);
  }

  /** Pose the camera from target / yaw / elevation / zoom (plus a shake offset in metres). */
  private place(sx: number, sz: number): void {
    const cam = this.camera;
    const el = (this.elevationDeg * Math.PI) / 180;
    let dist: number = ORTHO.distance;
    if (cam instanceof THREE.PerspectiveCamera) {
      cam.fov = fovForZoom(this.zoom, this.minZoom);
      dist = distanceForView(this.halfHeight, cam.fov);
    }
    this.distance = dist;
    cam.position.set(
      this.target.x + Math.cos(this.yaw) * Math.cos(el) * dist + sx,
      this.target.y + Math.sin(el) * dist,
      this.target.z + Math.sin(this.yaw) * Math.cos(el) * dist + sz,
    );
    cam.lookAt(this.target.x + sx, this.target.y, this.target.z + sz);
    if (cam instanceof THREE.OrthographicCamera) cam.zoom = this.zoom;
    cam.updateMatrixWorld();
    if (cam instanceof THREE.PerspectiveCamera) {
      const r = depthRange(cam, this.heightLo, this.heightHi, dist);
      cam.near = r.near;
      cam.far = r.far;
    }
    cam.updateProjectionMatrix();
  }

  /** Ground-plane corners of the view (approximate, at target height) for the minimap. */
  viewCorners(): THREE.Vector3[] {
    const out: THREE.Vector3[] = [];
    const plane = new THREE.Plane(new THREE.Vector3(0, 1, 0), -this.target.y);
    const ray = new THREE.Raycaster();
    for (const [x, y] of CORNERS) {
      ray.setFromCamera(new THREE.Vector2(x, y), this.camera);
      const p = new THREE.Vector3();
      if (ray.ray.intersectPlane(plane, p)) out.push(p);
    }
    return out;
  }

  /**
   * Perspective only: the four screen-corner rays hit the plane y = `y` at `out[0..3]` (bottom
   * left, bottom right, top right, top left). False when a ray misses the plane (or ortho).
   */
  footprint(y: number, out: readonly THREE.Vector3[]): boolean {
    const cam = this.camera;
    if (!(cam instanceof THREE.PerspectiveCamera)) return false;
    const o = cam.position;
    for (let i = 0; i < 4; i++) {
      const d = rayDir(cam, CORNERS[i][0], CORNERS[i][1], _dir);
      if (d.y >= -1e-6 || o.y <= y) return false;
      out[i].copy(o).addScaledVector(d, (o.y - y) / -d.y);
    }
    return true;
  }
}
