import * as THREE from 'three';
import type { Projectile } from '../sim/types';
import { tintedMaterial, trs } from './instancing';
import { cylGeo, Kit, paint } from './modelKit';
import { VEHICLE_SCALE } from './unitModels';

/**
 * The ballistic missile in flight (weapon `missile`): the same missile as on its truck (assets-src/units/make_trucks.py), its tail at the
 * place of the projectile. It leaves the truck slowly and gathers way: for the first RISE_S seconds it is drawn a little behind the sim's
 * own, which has its full speed at once, and from then on where that is.
 */
const MAX = 12;
const RISE_S = 4;
const G = 9.81;

export const isMissile = (p: Projectile): boolean => p.weapon?.id === 'missile';

/** Where to draw missile `p`, `alpha` of the way between two ticks (position; its way goes into `dir`, unit length). */
export function missileAt(p: Projectile, alpha: number, dt: number, out: THREE.Vector3, dir: THREE.Vector3): void {
  out.set(p.prev.x + (p.pos.x - p.prev.x) * alpha, p.prev.y + (p.pos.y - p.prev.y) * alpha, p.prev.z + (p.pos.z - p.prev.z) * alpha);
  const age = Math.max(0, p.age - (1 - alpha) * dt);
  const u = Math.min(1, age / RISE_S);
  const back = RISE_S * u * u * (2 - u) - Math.min(age, RISE_S); // (0 or less: so far behind on its way)
  out.x += p.vel.x * back;
  out.y += p.vel.y * back - 0.5 * G * back * back;
  out.z += p.vel.z * back;
  // it stands upright first and leans into its way as it climbs
  const lean = u * u;
  dir.set(p.vel.x * lean, p.vel.y - G * back, p.vel.z * lean).normalize();
}

/** The way that is left to it: where and in how many seconds it comes down (flat ground at the height of the place, corrected once). */
export function missileFall(p: Projectile, heightAt: (x: number, z: number) => number, out: { x: number; z: number; s: number }): void {
  let y = heightAt(p.pos.x, p.pos.z);
  for (let i = 0; i < 3; i++) {
    out.s = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * G * (p.pos.y - y)))) / G;
    out.x = p.pos.x + p.vel.x * out.s;
    out.z = p.pos.z + p.vel.z * out.s;
    y = heightAt(out.x, out.z);
  }
}

const PALE = new THREE.Color('#c9c5b4');
const DARK = new THREE.Color('#2b2a26');
const STEEL = new THREE.Color('#5a5b55');
const X_AXIS = -Math.PI / 2;

function missileGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const [c, t] = paint(0.95);
  const r = 0.44;
  const tube = (r0: number, r1: number, x0: number, x1: number, col: THREE.Color, tint = 0): void => { k.geo(cylGeo(r1, r0, 14), trs((x0 + x1) / 2, 0, 0, 0, 0, X_AXIS, 1, x1 - x0, 1), col, tint); };
  tube(r * 0.62, r * 0.4, -0.25, 0.05, DARK);
  tube(r * 0.86, r, 0, 0.36, STEEL);
  tube(r, r, 0.35, 5.9, c, t);
  tube(r + 0.012, r + 0.012, 1.4, 1.7, new THREE.Color('#15130f'), 0.95);
  tube(r + 0.012, r + 0.012, 5.35, 5.65, new THREE.Color('#15130f'), 0.95);
  tube(r, r * 0.9, 5.9, 6.65, PALE);
  tube(r * 0.9, r * 0.66, 6.65, 7.4, PALE);
  tube(r * 0.66, r * 0.34, 7.4, 8.03, PALE);
  tube(r * 0.34, 0.02, 8.03, 8.4, STEEL);
  for (let i = 0; i < 4; i++) {
    const fin = k.child(trs(0, 0, 0, Math.PI / 4 + (i * Math.PI) / 2, 0, 0));
    fin.box(1.05, 0.5, 0.05, 0.55, r + 0.2, 0, c, t, 0, 0, -0.2);
  }
  return k.build();
}

export class MissileView {
  readonly group = new THREE.Group();
  private readonly mat = tintedMaterial(0.6, 0.15);
  private readonly mesh = new THREE.InstancedMesh(missileGeometry(), this.mat, MAX);
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly d = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  private readonly x = new THREE.Vector3(1, 0, 0);

  constructor(private readonly colorOf: (owner: number) => string) {
    this.group.name = 'missiles';
    this.mesh.castShadow = true;
    this.mesh.frustumCulled = false;
    this.mesh.count = 0;
    this.group.add(this.mesh);
  }

  /** `sizeAt`: how much larger than life hardware is drawn there (unitArt.hardwareScaleAt). */
  update(list: readonly Projectile[], alpha: number, dt: number, sizeAt: (x: number, y: number, z: number) => number): void {
    let n = 0;
    for (const p of list) {
      if (!isMissile(p) || n >= MAX) continue;
      missileAt(p, alpha, dt, this.p, this.d);
      this.q.setFromUnitVectors(this.x, this.d);
      this.mesh.setMatrixAt(n, this.m.compose(this.p, this.q, this.s.setScalar(VEHICLE_SCALE * sizeAt(this.p.x, this.p.y, this.p.z))));
      this.mesh.setColorAt(n++, this.c.set(this.colorOf(p.owner)));
    }
    this.mesh.count = n;
    this.mesh.visible = n > 0;
    if (!n) return;
    this.mesh.instanceMatrix.needsUpdate = true;
    if (this.mesh.instanceColor) this.mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    this.mesh.geometry.dispose();
    this.mesh.dispose();
    this.mat.dispose();
  }
}
