import * as THREE from 'three';
import { missileRound } from '../sim/indirectTable';
import type { Projectile } from '../sim/types';
import { hardwareSurface } from './hardwareSurface';
import { tintedMaterial, trs } from './instancing';
import { Kit, paint } from './modelKit';
import { body } from './planeModels';
import { VEHICLE_SCALE } from './unitModels';

/**
 * A missile in flight (ballistic, or the smaller tactical one): the same missile as on its truck (assets-src/units/make_trucks.py), its tail at the
 * place of the projectile. It leaves the truck slowly and gathers way: for the first RISE_S seconds it is drawn a little behind the sim's
 * own, which has its full speed at once, and from then on where that is. The small rockets (of a salvo, of a squad) are drawn here too.
 */
const MAX = 60;
const RISE_S = 4;
const G = 9.81;

export const isMissile = (p: Projectile): boolean => missileRound(p.weapon?.id);
/** How large it is beside the ballistic one, whose shape it has. */
export const missileSize = (p: Projectile): number => (p.weapon?.id === 'missile' ? 1 : 0.62);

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
const BAND = new THREE.Color('#15130f');

function missileGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hue = paint(0.95);
  const r = 0.44;
  const ring = (x: number, q: number): readonly [number, number, number, number] => [x, r * q, r * q, 0];
  body(k, [ring(8.42, 0.02), ring(8.2, 0.2), ring(7.85, 0.42), ring(7.35, 0.66), ring(6.75, 0.86), ring(6.2, 0.97), ring(5.9, 1)], [PALE, 0], 14);
  body(k, [ring(5.9, 1), ring(0.35, 1)], hue, 14);
  body(k, [ring(0.35, 1), ring(0, 0.86), ring(0.02, 0.6), ring(0.3, 0.4)], [STEEL, 0], 14);
  body(k, [ring(0.05, 0.4), ring(-0.25, 0.62), ring(-0.2, 0.5), ring(0.2, 0.05)], [DARK, 0], 10);
  for (const x of [1.4, 5.35]) body(k, [ring(x + 0.3, 1.03), ring(x, 1.03)], [BAND, 0.95], 14);
  for (let i = 0; i < 4; i++) k.child(trs(0, 0, 0, Math.PI / 4 + (i * Math.PI) / 2, 0, 0)).box(1.05, 0.5, 0.05, 0.55, r + 0.2, 0, ...hue, 0, 0, -0.2);
  return k.build();
}

/** A rocket of a salvo (or of a squad), its tail at the origin: a dart a few pixels long, so no more than that. */
function rocketGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const ring = (x: number, q: number): readonly [number, number, number, number] => [x, q, q, 0];
  body(k, [ring(2.5, 0.01), ring(2.25, 0.08), ring(1.8, 0.13)], [PALE, 0], 6);
  body(k, [ring(1.8, 0.13), ring(0, 0.12), ring(0.05, 0.01)], paint(0.95), 6);
  for (const a of [Math.PI / 4, -Math.PI / 4]) k.box(0.5, 0.62, 0.03, 0.27, 0, 0, STEEL, 0, a);
  return k.build();
}

const MAX_ROCKETS = 450;
/** How large each is drawn (times rocketGeometry). */
const ROCKET_SIZE: Readonly<Record<string, number>> = { salvo_rocket: 1.25, rocket_launcher: 0.5 };

export class MissileView {
  readonly group = new THREE.Group();
  private readonly mat = hardwareSurface(tintedMaterial(0.6, 0.15), 'aircraft');
  private readonly rocketMat = tintedMaterial(0.6, 0.15);
  private readonly mesh = new THREE.InstancedMesh(missileGeometry(), this.mat, MAX);
  private readonly rockets = new THREE.InstancedMesh(rocketGeometry(), this.rocketMat, MAX_ROCKETS);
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
    for (const m of [this.mesh, this.rockets]) {
      m.frustumCulled = false;
      m.count = 0;
      this.group.add(m);
    }
  }

  /** `sizeAt`: how much larger than life hardware is drawn there (unitArt.hardwareScaleAt). */
  update(list: readonly Projectile[], alpha: number, dt: number, sizeAt: (x: number, y: number, z: number) => number): void {
    let n = 0;
    let k = 0;
    for (const p of list) {
      const rocket = ROCKET_SIZE[p.weapon?.id ?? ''] ?? 0;
      if (rocket > 0) {
        if (k >= MAX_ROCKETS) continue;
        this.p.set(p.prev.x + (p.pos.x - p.prev.x) * alpha, p.prev.y + (p.pos.y - p.prev.y) * alpha, p.prev.z + (p.pos.z - p.prev.z) * alpha);
        this.d.set(p.vel.x, p.vel.y, p.vel.z).normalize();
        this.put(this.rockets, k++, p.owner, rocket * sizeAt(this.p.x, this.p.y, this.p.z));
      } else if (isMissile(p) && n < MAX) {
        missileAt(p, alpha, dt, this.p, this.d);
        this.put(this.mesh, n++, p.owner, missileSize(p) * VEHICLE_SCALE * sizeAt(this.p.x, this.p.y, this.p.z));
      }
    }
    this.show(this.mesh, n);
    this.show(this.rockets, k);
  }

  private put(mesh: THREE.InstancedMesh, i: number, owner: number, size: number): void {
    this.q.setFromUnitVectors(this.x, this.d);
    mesh.setMatrixAt(i, this.m.compose(this.p, this.q, this.s.setScalar(size)));
    mesh.setColorAt(i, this.c.set(this.colorOf(owner)));
  }

  private show(mesh: THREE.InstancedMesh, n: number): void {
    mesh.count = n;
    mesh.visible = n > 0;
    if (!n) return;
    mesh.instanceMatrix.needsUpdate = true;
    if (mesh.instanceColor) mesh.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const m of [this.mesh, this.rockets]) { m.geometry.dispose(); m.dispose(); }
    this.mat.dispose();
    this.rocketMat.dispose();
  }
}
