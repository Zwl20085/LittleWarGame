import * as THREE from 'three';
import { inTheAir, type Bomb, type Plane } from '../sim/air';
import { AIR, PLANE_KINDS } from '../sim/airTable';
import { tintedMaterial, trs } from './instancing';
import { cylGeo, Kit, paint, sphereGeo } from './modelKit';

/**
 * 6.1 aircraft (sim/air.ts): a high-winged observation machine and a low-winged ground-attack one, their propellers, and the
 * bombs on their way down. A model looks along +x, y is up, and it is drawn larger than life like the trains: from the
 * height the battle is watched from a true wing would be a hyphen. Only what is in the air is drawn; on the ground they stand under
 * nets at the capital. Bank and pitch come from the flight itself (the change of heading and height).
 */
const MAX = 40;
const MAX_BOMBS = 160;
const SCALE = 1.75;

const GLASS = new THREE.Color('#2c3a40');
const STEEL = new THREE.Color('#4a4b48');
const RUBBER = new THREE.Color('#26241f');
const BELLY = new THREE.Color('#9aa39c');
const BOMB = new THREE.Color('#3c4034');

/** A flat wing from root to tip: tapered, with a little dihedral (`rise` m at the tip); `side` 1 or -1. */
function wing(k: Kit, x: number, y: number, z0: number, span: number, root: number, tip: number, sweep: number, rise: number, thick: number, side: number, c: THREE.Color, tint: number): void {
  const t = thick / 2;
  const z1 = z0 + span;
  const p = (px: number, py: number, pz: number): number[] => [px, py, pz * side];
  // leading and trailing edge at the root and at the tip, above and below (the edges are thin, the spar is not)
  const lr = x + root * 0.45;
  const tr = x - root * 0.55;
  const lt = lr - sweep;
  const tt = lt - tip;
  const sr = lr - root * 0.32;
  const st = lt - tip * 0.32;
  const top = [p(lr, y, z0), p(sr, y + t, z0), p(tr, y, z0), p(lt, y + rise, z1), p(st, y + rise + t * 0.6, z1), p(tt, y + rise, z1)];
  const bot = [p(lr, y, z0), p(sr, y - t, z0), p(tr, y, z0), p(lt, y + rise, z1), p(st, y + rise - t * 0.6, z1), p(tt, y + rise, z1)];
  const v: number[] = [];
  const tri = (a: number[], b: number[], d: number[], up: boolean): void => { const f = up === side > 0; v.push(...a, ...(f ? d : b), ...(f ? b : d)); };
  for (const [q, up] of [[top, true], [bot, false]] as const) {
    tri(q[0], q[1], q[3], !up); tri(q[1], q[4], q[3], !up);
    tri(q[1], q[2], q[4], !up); tri(q[2], q[5], q[4], !up);
  }
  tri(top[3], top[4], top[5], false);
  tri(bot[3], bot[4], bot[5], true);
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  k.geo(g, new THREE.Matrix4(), c, tint);
}

const X_AXIS = -Math.PI / 2;

/** The body as a row of rings along x: [x, half height, half width, centre y]. */
function hull(k: Kit, rings: readonly (readonly [number, number, number, number])[], c: THREE.Color, tint: number, seg = 10, z = 0): void {
  const v: number[] = [];
  const at = (r: readonly [number, number, number, number], i: number): number[] => {
    const a = (i / seg) * Math.PI * 2;
    return [r[0], r[3] + Math.cos(a) * r[1], z + Math.sin(a) * r[2]];
  };
  for (let n = 0; n + 1 < rings.length; n++) for (let i = 0; i < seg; i++) {
    const [a, b, d, e] = [at(rings[n], i), at(rings[n], i + 1), at(rings[n + 1], i), at(rings[n + 1], i + 1)];
    v.push(...a, ...d, ...b, ...b, ...d, ...e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(v, 3));
  g.computeVertexNormals();
  k.geo(g, new THREE.Matrix4(), c, tint);
}

/** The observation machine: a long wing on struts over a glazed cabin, legs that hang, a narrow tail. */
export function reconGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const [c, t] = paint(1.02);
  const [band, bt] = [new THREE.Color('#15130f'), 0.95];
  hull(k, [[3.5, 0.42, 0.42, 0], [2.9, 0.62, 0.55, 0], [1.7, 0.72, 0.62, 0.05], [-0.4, 0.75, 0.62, 0.05], [-2.4, 0.42, 0.36, 0.12], [-5, 0.16, 0.12, 0.3]], c, t);
  k.geo(cylGeo(0.36, 0.42, 10), trs(3.55, 0, 0, 0, 0, X_AXIS, 1, 0.3, 1), STEEL);
  k.geo(sphereGeo(0.2, 8, 6), trs(3.8, 0, 0), STEEL);
  // cabin, its frames, and the wing over it
  k.box(2.1, 0.95, 1.12, 0.7, 0.78, 0, GLASS);
  for (const x of [1.72, 1.0, 0.3, -0.35]) k.box(0.07, 1, 1.16, x, 0.8, 0, c, t);
  k.box(1.9, 0.1, 1.2, 0.7, 1.28, 0, c, t);
  for (const s of [1, -1]) {
    wing(k, 0.85, 1.38, 0.1, 7.2, 1.75, 1.45, 0.12, 0.22, 0.2, s, c, t);
    wing(k, 0.84, 1.41, 5.0, 0.75, 1.5, 1.48, 0.02, 0.02, 0.24, s, band, bt);
    // the two struts of the wing, and the leg with its wheel
    k.geo(cylGeo(0.05, 0.05, 6), strut([1.1, -0.35, 0.5 * s], [1.15, 1.42, 3.5 * s]), c, t);
    k.geo(cylGeo(0.05, 0.05, 6), strut([0.4, -0.35, 0.5 * s], [0.35, 1.42, 3.5 * s]), c, t);
    k.geo(cylGeo(0.06, 0.06, 6), strut([1.5, -0.4, 0.45 * s], [1.6, -1.55, 1.05 * s]), STEEL);
    k.geo(cylGeo(0.05, 0.05, 6), strut([0.6, -0.45, 0.45 * s], [1.6, -1.5, 1.05 * s]), STEEL);
    k.wheel(0.34, 0.16, 10, 1.6, -1.6, 1.1 * s, RUBBER);
    wing(k, -4.6, 0.42, 0.05, 1.75, 1.05, 0.7, 0.18, 0, 0.1, s, c, t);
  }
  k.box(1.0, 1.35, 0.1, -4.85, 1.0, 0, c, t, 0, 0, 0.16);
  k.box(0.35, 1.0, 0.12, -5.2, 0.95, 0, band, bt, 0, 0, 0.16);
  k.wheel(0.14, 0.1, 8, -4.7, -0.12, 0, RUBBER);
  return k.build();
}

/** The attacker: a radial engine, a thick low wing with guns, an armoured cockpit, two bombs under it. */
export function attackGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const [c, t] = paint(0.92);
  const [band, bt] = [new THREE.Color('#15130f'), 0.95];
  hull(k, [[4.1, 0.72, 0.72, 0], [3.7, 0.88, 0.86, 0], [2.4, 0.86, 0.8, 0], [0.4, 0.86, 0.7, 0.03], [-2.2, 0.62, 0.48, 0.1], [-5.4, 0.2, 0.14, 0.28]], c, t, 12);
  k.geo(cylGeo(0.66, 0.66, 12), trs(4.12, 0, 0, 0, 0, X_AXIS, 1, 0.1, 1), RUBBER);
  k.geo(sphereGeo(0.3, 10, 8), trs(4.3, 0, 0), STEEL);
  for (let i = 0; i < 9; i++) { const a = (i / 9) * Math.PI * 2; k.box(0.14, 0.36, 0.13, 4.16, Math.cos(a) * 0.45, Math.sin(a) * 0.45, STEEL, 0, a); }
  k.box(1.5, 0.12, 1.0, 1.6, -0.8, 0, BELLY);
  // the canopy: a glazed hump that runs out into the back
  hull(k, [[1.5, 0.05, 0.3, 0.8], [0.9, 0.42, 0.42, 0.82], [-0.3, 0.46, 0.4, 0.84], [-1.5, 0.12, 0.2, 0.72]], GLASS, 0, 8);
  for (const x of [0.92, 0.3, -0.3]) k.box(0.08, 0.5, 0.86, x, 1.05, 0, c, t);
  for (const s of [1, -1]) {
    wing(k, 1.2, -0.38, 0.3, 6.1, 2.5, 1.35, 0.55, 0.62, 0.34, s, c, t);
    wing(k, 0.83, -0.02, 3.85, 0.8, 1.72, 1.6, 0.07, 0.09, 0.36, s, band, bt);
    k.rod(0.06, 1.2, 6, 2.5, -0.22, 2.0 * s, STEEL);
    k.rod(0.06, 1.0, 6, 2.4, -0.18, 2.35 * s, STEEL);
    // the housing of the wheel, and the bomb on its rack
    k.geo(sphereGeo(0.4, 8, 6), trs(1.1, -0.62, 1.7 * s, 0, 0, 0, 2.1, 0.7, 0.75), c, t);
    k.geo(sphereGeo(0.24, 8, 6), trs(1.2, -0.98, 0.95 * s, 0, 0, 0, 2.6, 1, 1), BOMB);
    wing(k, -5.0, 0.36, 0.05, 2.15, 1.3, 0.8, 0.28, 0.05, 0.13, s, c, t);
  }
  k.box(1.2, 1.6, 0.14, -5.1, 1.15, 0, c, t, 0, 0, 0.22);
  k.box(0.4, 1.2, 0.16, -5.5, 1.05, 0, band, bt, 0, 0, 0.22);
  return k.build();
}

/** The bomber: a long body with a glazed nose and a turret on its back, a long wing with four engines, twin fins. */
export function bomberGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const [c, t] = paint(0.84);
  const [band, bt] = [new THREE.Color('#15130f'), 0.95];
  hull(k, [[8.6, 0.25, 0.25, -0.1], [8.2, 0.8, 0.75, -0.05], [6.6, 1.15, 1.0, 0], [1.5, 1.25, 1.05, 0], [-3.5, 1.05, 0.85, 0.15], [-8.8, 0.35, 0.3, 0.55]], c, t, 14);
  hull(k, [[8.75, 0.2, 0.2, -0.1], [8.3, 0.82, 0.77, -0.05], [7.5, 0.98, 0.9, -0.02]], GLASS, 0, 10);
  hull(k, [[6.4, 0.1, 0.4, 1.1], [5.7, 0.55, 0.6, 1.1], [4.4, 0.55, 0.55, 1.1], [3.4, 0.1, 0.35, 1.1]], GLASS, 0, 10);
  k.geo(sphereGeo(0.62, 10, 7), trs(-1.6, 1.2, 0, 0, 0, 0, 1, 0.8, 1), GLASS);
  for (const z of [-0.16, 0.16]) k.rod(0.05, 1.2, 5, -2.4, 1.45, z, STEEL);
  k.box(5.4, 0.1, 1.3, 2.0, -1.2, 0, BELLY);
  for (const s of [1, -1]) {
    wing(k, 2.4, -0.2, 0.6, 14.2, 3.9, 1.7, 0.9, 1.1, 0.5, s, c, t);
    wing(k, 1.95, 0.42, 8.6, 1.2, 2.7, 2.5, 0.08, 0.1, 0.52, s, band, bt);
    for (const [z, y] of [[3.9, 0], [7.8, 0.32]] as const) {
      hull(k, [[4.5, 0.62, 0.62, 0], [4.1, 0.74, 0.74, 0], [2.2, 0.62, 0.6, 0], [0.4, 0.2, 0.2, 0.05]].map(([x, h, w, cy]) => [x, h, w, cy + y - 0.05] as const), c, t, 10, z * s);
      k.geo(cylGeo(0.56, 0.56, 10), trs(4.52, y - 0.05, z * s, 0, 0, X_AXIS, 1, 0.1, 1), RUBBER);
      k.geo(sphereGeo(0.24, 8, 6), trs(4.7, y - 0.05, z * s), STEEL);
    }
    wing(k, -7.8, 0.75, 0.1, 4.2, 2.1, 1.5, 0.35, 0.1, 0.22, s, c, t);
    k.box(2.0, 2.2, 0.2, -8.1, 1.3, 4.2 * s, c, t, 0, 0, 0.1);
    k.box(0.6, 1.6, 0.22, -8.7, 1.3, 4.2 * s, band, bt, 0, 0, 0.1);
  }
  return k.build();
}
/** Its propellers (x, y, z). */
const BOMBER_PROPS = [[4.75, -0.05, 3.9], [4.75, -0.05, -3.9], [4.75, 0.27, 7.8], [4.75, 0.27, -7.8]] as const;

const UP = new THREE.Vector3(0, 1, 0);

/** The transform that lays a unit cylinder from a to b. */
function strut(a: readonly [number, number, number], b: readonly [number, number, number]): THREE.Matrix4 {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const l = d.length();
  return new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()), new THREE.Vector3(1, l, 1));
}

function bombGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  k.geo(sphereGeo(0.42, 8, 6), trs(0, 0, 0, 0, 0, 0, 2.4, 1, 1), BOMB);
  for (const a of [0, Math.PI / 2]) k.box(0.7, 0.9, 0.06, -1.0, 0, 0, STEEL, 0, a);
  return k.build();
}

interface Pose { bank: number; pitch: number; heading: number; smoke: number }

export class PlaneView {
  readonly group = new THREE.Group();
  private readonly mat = tintedMaterial(0.62, 0.18);
  private readonly discMat = new THREE.MeshBasicMaterial({ color: '#d8d5c8', transparent: true, opacity: 0.2, depthWrite: false, side: THREE.DoubleSide });
  private readonly bodies: Record<Plane['kind'], THREE.InstancedMesh>;
  private readonly discs: THREE.InstancedMesh;
  private readonly bombs: THREE.InstancedMesh;
  private readonly poses = new Map<number, Pose>();
  private readonly m = new THREE.Matrix4();
  private readonly p = new THREE.Vector3();
  private readonly q = new THREE.Quaternion();
  private readonly e = new THREE.Euler();
  private readonly s = new THREE.Vector3();
  private readonly c = new THREE.Color();
  /** Smoke of a machine that has been hit (effects.chimneySmoke). */
  onSmoke: ((x: number, y: number, z: number) => void) | null = null;

  constructor(private readonly colorOf: (owner: number) => string) {
    this.group.name = 'planes';
    const mesh = (g: THREE.BufferGeometry, mat: THREE.Material, n: number, shadow: boolean): THREE.InstancedMesh => {
      const x = new THREE.InstancedMesh(g, mat, n);
      x.count = 0;
      x.castShadow = shadow;
      x.frustumCulled = false;
      this.group.add(x);
      return x;
    };
    this.bodies = { recon: mesh(reconGeometry(), this.mat, MAX, true), attack: mesh(attackGeometry(), this.mat, MAX, true), bomber: mesh(bomberGeometry(), this.mat, MAX, true) };
    this.discs = mesh(new THREE.CircleGeometry(1, 20).rotateY(Math.PI / 2), this.discMat, MAX * 6, false);
    this.bombs = mesh(bombGeometry(), this.mat, MAX_BOMBS, false);
  }

  /** Every frame, between the last two ticks (`alpha`). */
  update(planes: readonly Plane[], falling: readonly Bomb[], time: number, alpha: number, dt: number): void {
    const n = { recon: 0, attack: 0, bomber: 0 };
    let discs = 0;
    let bombs = 0;
    for (const b of falling) {
      if (bombs >= MAX_BOMBS) break;
      const f = Math.min(1, Math.max(0, 1 - (b.at - time) / AIR.bombFallS));
      // it starts under the machine and noses over as it falls
      const back = (1 - f) * AIR.rows.attack.speed * AIR.bombFallS;
      const g = this.groundY(b.x, b.z);
      this.e.set(0, -b.heading, -f * 1.2, 'YXZ');
      this.p.set(b.x - Math.cos(b.heading) * back, g + (b.y - g) * (1 - f * f), b.z - Math.sin(b.heading) * back);
      this.bombs.setMatrixAt(bombs++, this.m.compose(this.p, this.q.setFromEuler(this.e), this.s.setScalar(SCALE)));
    }
    for (const p of planes) {
      if (!inTheAir(p) || n[p.kind] >= MAX) continue;
      let o = this.poses.get(p.id);
      if (!o) this.poses.set(p.id, (o = { bank: 0, pitch: 0, heading: p.heading, smoke: 0 }));
      const x = p.px + (p.x - p.px) * alpha;
      const y = p.py + (p.y - p.py) * alpha;
      const z = p.pz + (p.z - p.pz) * alpha;
      if (dt > 0) {
        const turn = Math.atan2(Math.sin(p.heading - o.heading), Math.cos(p.heading - o.heading));
        const ease = Math.min(1, dt * 2.2);
        // the rate of turn of its row at full bank
        const rate = Math.min(1, Math.max(-1, turn / Math.max(1e-3, dt) / ((AIR.rows[p.kind].turnDegps * Math.PI) / 180)));
        o.heading = p.heading;
        o.bank += (rate * 0.75 - o.bank) * ease;
        const way = Math.hypot(p.x - p.px, p.z - p.pz);
        o.pitch += ((way > 0.01 ? Math.atan2(p.y - p.py, way) : 0) * 0.7 - o.pitch) * ease;
        o.smoke -= dt;
        if (p.hp < AIR.rows[p.kind].hp * 0.5 && o.smoke <= 0) { this.onSmoke?.(x - Math.cos(p.heading) * 4, y + 0.5, z - Math.sin(p.heading) * 4); o.smoke = 0.12; }
      }
      this.e.set(o.bank, -p.heading, o.pitch, 'YZX');
      this.q.setFromEuler(this.e);
      this.p.set(x, y, z);
      const body = this.bodies[p.kind];
      const i = n[p.kind]++;
      body.setMatrixAt(i, this.m.compose(this.p, this.q, this.s.setScalar(SCALE)));
      body.setColorAt(i, this.c.set(this.colorOf(p.owner)));
      const nose = p.kind === 'recon' ? 3.85 : 4.45;
      const r = p.kind === 'recon' ? 1.35 : 1.75;
      for (const [px, py, pz] of p.kind === 'bomber' ? BOMBER_PROPS : [[nose, 0, 0]]) {
        this.p.set(x, y, z).add(this.s.set(px * SCALE, py * SCALE, pz * SCALE).applyQuaternion(this.q));
        this.discs.setMatrixAt(discs++, this.m.compose(this.p, this.q, this.s.setScalar(r * SCALE)));
      }
    }
    if (this.poses.size > 40) for (const id of [...this.poses.keys()]) if (!planes.some((p) => p.id === id)) this.poses.delete(id);
    for (const k of PLANE_KINDS) this.flush(this.bodies[k], n[k]);
    this.flush(this.discs, discs);
    this.flush(this.bombs, bombs);
  }

  groundY: (x: number, z: number) => number = () => 0;

  private flush(m: THREE.InstancedMesh, n: number): void {
    m.count = n;
    m.visible = n > 0;
    m.instanceMatrix.needsUpdate = true;
    if (m.instanceColor) m.instanceColor.needsUpdate = true;
  }

  dispose(): void {
    for (const m of [this.bodies.recon, this.bodies.attack, this.bodies.bomber, this.discs, this.bombs]) { m.geometry.dispose(); m.dispose(); }
    this.mat.dispose();
    this.discMat.dispose();
  }
}
