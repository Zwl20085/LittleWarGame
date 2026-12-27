import * as THREE from 'three';
import type { MapFeature } from '../sim/mapdef';
import { Rng } from '../sim/rng';
import { RING, SKULL, TEMPLE } from '../sim/wonder';

/**
 * The wonder of a generated map (sim/wonder.ts): the skeleton of a dragon, the broken ring of a lost machine, or a stepped
 * temple. One mesh built in code at load (4-8 thousand triangles, one material, no texture), so it is one draw and one shadow
 * draw at any zoom. Weather is in the vertex colours: moss from the ground up and on what faces the sky, snow in winter.
 */

type P3 = readonly [number, number, number];

const BONE = new THREE.Color('#cfc3a2');
const BONE_OLD = new THREE.Color('#8f8161');
const HOLLOW = new THREE.Color('#2a241c');
const STONE = new THREE.Color('#a5a192');
const STONE_DARK = new THREE.Color('#77756c');
const SAND = new THREE.Color('#b9ab89');
const BRONZE = new THREE.Color('#5b9480');
const MOSS = new THREE.Color('#5f7238');
const SNOW = new THREE.Color('#e8ecf0');

/** Triangles in the wonder's own axes: x along `turn`, z across it, y above the ground at its foot. */
class Mason {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  readonly rng: Rng;

  constructor(seed: number, private readonly winter: boolean) { this.rng = new Rng(seed); }

  r(a: number, b: number): number { return this.rng.range(a, b); }

  private vertex(p: THREE.Vector3, n: THREE.Vector3, c: THREE.Color, moss: number): void {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    const blot = 0.5 + 0.25 * Math.sin(p.x * 0.31 + p.y * 0.47) + 0.25 * Math.sin(p.z * 0.37 - p.y * 0.23 + 1.7);
    const low = Math.max(0, 1 - p.y / 9);
    const k = Math.min(0.8, moss * (0.55 * low * low + 0.75 * Math.max(0, n.y - 0.25)) * (0.35 + 0.9 * blot));
    const t = c.clone().multiplyScalar(0.86 + 0.24 * blot).lerp(MOSS, k);
    if (this.winter && n.y > 0.35) t.lerp(SNOW, Math.min(0.92, (n.y - 0.35) * 1.8));
    this.col.push(t.r, t.g, t.b);
  }

  /** A box of w x h x d on matrix `m`, its corners knocked about by up to `rough` m. */
  block(m: THREE.Matrix4, w: number, h: number, d: number, c: THREE.Color, rough = 0, moss = 1): void {
    const q: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      q.push(new THREE.Vector3((i & 1 ? 0.5 : -0.5) * w + this.r(-rough, rough), (i & 2 ? 0.5 : -0.5) * h + this.r(-rough, rough) * 0.6, (i & 4 ? 0.5 : -0.5) * d + this.r(-rough, rough)).applyMatrix4(m));
    }
    const tone = c.clone().multiplyScalar(this.r(0.88, 1.1));
    for (const [a, b, e, f] of [[0, 4, 6, 2], [1, 3, 7, 5], [2, 6, 7, 3], [0, 1, 5, 4], [0, 2, 3, 1], [4, 5, 7, 6]] as const) {
      const n = new THREE.Vector3().subVectors(q[b], q[a]).cross(new THREE.Vector3().subVectors(q[f], q[a])).normalize();
      for (const i of [a, b, e, a, e, f]) this.vertex(q[i], n, tone, moss);
    }
  }

  boxAt(x: number, y: number, z: number, w: number, h: number, d: number, c: THREE.Color, turn = 0, rough = 0, tilt = 0, moss = 1): void {
    this.block(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, turn, tilt * 0.6)).setPosition(x, y, z), w, h, d, c, rough, moss);
  }

  /** A round limb through `path`, its radius read at each point; both ends closed. `knots`: bulges per path step (vertebrae). */
  limb(path: readonly P3[], radii: readonly number[], c: THREE.Color, sides = 7, knots = 0, moss = 1, steps = 6): void {
    const curve = new THREE.CatmullRomCurve3(path.map((p) => new THREE.Vector3(...p)));
    const n = (path.length - 1) * Math.max(steps, knots * 4);
    const rings: { p: THREE.Vector3; n: THREE.Vector3 }[][] = [];
    const frames = curve.computeFrenetFrames(n, false);
    for (let i = 0; i <= n; i++) {
      const t = i / n;
      const at = curve.getPoint(t);
      const u = t * (path.length - 1);
      const k = Math.min(path.length - 2, Math.floor(u));
      const T = curve.getTangent(t);
      let r = radii[k] + (radii[k + 1] - radii[k]) * (u - k);
      if (knots > 0) r *= 0.78 + 0.42 * Math.abs(Math.cos(u * knots * Math.PI));
      // (Frenet frames are laid out by arc length, the points by parameter: only the plane across the limb matters)
      const N = frames.normals[i].clone().addScaledVector(T, -frames.normals[i].dot(T)).normalize();
      const B = new THREE.Vector3().crossVectors(T, N);
      const ring = [];
      for (let s = 0; s < sides; s++) {
        const a = (s / sides) * Math.PI * 2;
        const dir = N.clone().multiplyScalar(Math.cos(a)).addScaledVector(B, Math.sin(a));
        ring.push({ p: at.clone().addScaledVector(dir, r), n: dir });
      }
      rings.push(ring);
    }
    for (let i = 0; i < n; i++) for (let s = 0; s < sides; s++) {
      const [a, b, e, f] = [rings[i][s], rings[i][(s + 1) % sides], rings[i + 1][(s + 1) % sides], rings[i + 1][s]];
      for (const v of [a, b, e, a, e, f]) this.vertex(v.p, v.n, c, moss);
    }
    for (const [ring, end] of [[rings[0], -1], [rings[n], 1]] as const) {
      const axis = curve.getTangent(end < 0 ? 0 : 1).multiplyScalar(end);
      for (let s = 1; s + 1 < sides; s++) for (const v of end < 0 ? [ring[0], ring[s + 1], ring[s]] : [ring[0], ring[s], ring[s + 1]]) this.vertex(v.p, axis, c, moss);
    }
  }

  /** The knob where two bones met. */
  knob(p: P3, r: number, c: THREE.Color): void {
    const g = new THREE.IcosahedronGeometry(r, 1);
    const at = g.getAttribute('position');
    for (let i = 0; i < at.count; i++) {
      const v = new THREE.Vector3().fromBufferAttribute(at, i);
      this.vertex(v.clone().add(new THREE.Vector3(...p)), v.normalize(), c, 0.8);
    }
    g.dispose();
  }

  /** A closed hull through cross sections [x, half width, bottom, top] along local x on matrix `m` (the skull). */
  hull(m: THREE.Matrix4, sections: readonly (readonly [number, number, number, number])[], c: THREE.Color): void {
    const sides = 8;
    const rings = sections.map(([x, w, lo, hi]) => Array.from({ length: sides }, (_, s) => {
      const a = ((s + 0.5) / sides) * Math.PI * 2;
      const sq = (v: number): number => Math.sign(v) * Math.abs(v) ** 0.7; // (between a round and a box)
      return new THREE.Vector3(x, (lo + hi) / 2 + (sq(Math.sin(a)) * (hi - lo)) / 2, sq(Math.cos(a)) * w).applyMatrix4(m);
    }));
    const face = (...q: THREE.Vector3[]): void => {
      const n = new THREE.Vector3().subVectors(q[1], q[0]).cross(new THREE.Vector3().subVectors(q[2], q[0])).normalize();
      for (const p of q) this.vertex(p, n, c, 0.6);
    };
    for (let i = 0; i + 1 < rings.length; i++) for (let s = 0; s < sides; s++) {
      const [a, b, e, f] = [rings[i][s], rings[i + 1][s], rings[i + 1][(s + 1) % sides], rings[i][(s + 1) % sides]];
      face(a, b, e);
      face(a, e, f);
    }
    for (let s = 1; s + 1 < sides; s++) {
      const [h, t] = [rings[0], rings[rings.length - 1]];
      face(h[0], h[s], h[s + 1]);
      face(t[0], t[s + 1], t[s]);
    }
  }

  build(f: MapFeature, foot: (x: number, z: number) => number): THREE.BufferGeometry {
    const turn = f.wonder!.turn;
    const cs = Math.cos(turn);
    const sn = Math.sin(turn);
    const { pos, nor } = this;
    for (let i = 0; i < pos.length; i += 3) {
      const [x, z] = [pos[i], pos[i + 2]];
      const [wx, wz] = [f.pos.x + x * cs - z * sn, f.pos.z + x * sn + z * cs];
      pos[i] = wx;
      pos[i + 2] = wz;
      pos[i + 1] += foot(x, z); // (the lie of the land, not the bosses of rock raised under the massive parts)
      const [nx, nz] = [nor[i], nor[i + 2]];
      nor[i] = nx * cs - nz * sn;
      nor[i + 2] = nx * sn + nz * cs;
    }
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.computeBoundingSphere();
    return g;
  }
}

function dragon(k: Mason): void {
  // Tail, hips, back, shoulders, neck.
  const spine: P3[] = [[-88, 0.6, 34], [-74, 1.2, 25], [-58, 3, 12], [-40, 9.5, 1], [-22, 16, -4], [-4, 19, -4], [14, 18, 0], [30, 14, 7], [46, 10.5, 9], [60, 10, 2], [SKULL.x - 9, 11.5, SKULL.z + 6]];
  k.limb(spine, [0.3, 0.7, 1.2, 1.9, 2.2, 2.3, 2.2, 1.8, 1.6, 1.5, 1.7], BONE, 8, 3, 0.7);
  const line = new THREE.CatmullRomCurve3(spine.map((p) => new THREE.Vector3(...p)));
  for (let i = 3; i < 60; i++) {
    const t = i / 62;
    const p = line.getPoint(t);
    const h = 1.2 + 3.2 * Math.sin(Math.PI * Math.min(1, t * 1.15)) ** 2;
    k.limb([[p.x, p.y, p.z], [p.x - 0.9, p.y + h * 0.7, p.z], [p.x - 2, p.y + h + 1.2, p.z]], [0.6, 0.45, 0.12], BONE, 4, 0, 0.3, 2);
  }
  // Ribs: a cage that men and tanks pass through; some broken off.
  for (let i = 0; i < 13; i++) {
    const p = line.getPoint(0.33 + i * 0.023);
    const w = 9 + 8.5 * Math.sin(((i + 1.5) / 15) * Math.PI);
    for (const side of [-1, 1]) {
      const bone: P3[] = [[p.x, p.y, p.z], [p.x + 0.6, p.y + 0.4, p.z + side * w * 0.55], [p.x + 1.4, p.y * 0.68, p.z + side * w], [p.x + 1.2, p.y * 0.3, p.z + side * w * 1.02], [p.x + 0.2, -0.6, p.z + side * w * 0.8]];
      const broken = k.r(0, 1) < 0.2;
      k.limb(broken ? bone.slice(0, 3) : bone, broken ? [0.95, 0.9, 0.5] : [0.95, 0.95, 0.85, 0.7, 0.4], BONE, 6);
      if (broken) k.limb([[p.x + 5, 0.4, p.z + side * (w + 3)], [p.x + 1, 0.9, p.z + side * (w + 6)], [p.x - 4, 0.4, p.z + side * (w + 6)]], [0.7, 0.6, 0.3], BONE_OLD, 6);
    }
  }
  for (const s of [-1, 1]) {
    // Wings, fallen open on the ground.
    k.limb([[12, 17, s * 2], [4, 21, s * 15], [0, 17, s * 29]], [1.7, 1.2, 1.4], BONE);
    k.limb([[0, 17, s * 29], [12, 11, s * 40], [24, 1.6, s * 50]], [1.4, 0.9, 1.3], BONE);
    for (const [x, z] of [[44, 77], [18, 87], [-8, 84], [-32, 70]] as const) k.limb([[24, 1.6, s * 50], [24 + (x - 24) * 0.45, 5, s * (50 + (z - 50) * 0.5)], [x, 0.2, s * z]], [1.1, 0.7, 0.2], BONE, 6);
    for (const [p, rad] of [[[0, 17, s * 29], 1.9], [[24, 1.6, s * 50], 1.7], [[-30, 9, s * 15], 2], [[27, 7, s * 13], 1.6], [[-43, 1.8, s * 21], 1.5], [[20, 1, s * 20], 1.2]] as const) k.knob(p, rad, BONE);
    // Shoulder blades, legs and claws.
    k.limb([[14, 17, s * 3], [6, 13, s * 6], [-2, 11, s * 8]], [0.8, 1.9, 0.5], BONE_OLD, 5);
    k.limb([[-40, 10, s * 2], [-30, 9, s * 15]], [1.9, 1.6], BONE);
    k.limb([[-30, 9, s * 15], [-43, 1.8, s * 21]], [1.5, 1.2], BONE);
    k.limb([[18, 14, s * 3], [27, 7, s * 13]], [1.5, 1.2], BONE);
    k.limb([[27, 7, s * 13], [20, 1, s * 20]], [1.2, 0.9], BONE);
    for (const d of [-1, 0, 1]) {
      k.limb([[-43, 1.6, s * 21], [-39 + d, 1.6, s * 24 + d * 2.5], [-34 + d, 0, s * 26 + d * 5]], [0.8, 0.6, 0.15], BONE, 5, 0, 1, 3);
      k.limb([[20, 0.9, s * 20], [23, 1.3, s * 22 + d * 2], [27, 0, s * 23 + d * 4]], [0.7, 0.5, 0.12], BONE, 5, 0, 1, 3);
    }
  }
  // The skull on its boss of rock, looking along the neck.
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0, 0.75, -0.1, 'YXZ')).setPosition(SKULL.x - 6, SKULL.highM + 2.2, SKULL.z + 4);
  const on = (x: number, y: number, z: number): P3 => { const v = new THREE.Vector3(x, y, z).applyMatrix4(m); return [v.x, v.y, v.z]; };
  k.hull(m, [[-5, 2.6, 0.5, 5.4], [-1, 4.6, -0.6, 7.4], [4, 4.9, -0.2, 7.2], [8, 3.4, 0.3, 5.2], [14, 2.5, 0.4, 3.9], [19, 2.2, 0.4, 3.6], [21.5, 1.2, 0.6, 2.4]], BONE);
  for (const s of [-1, 1]) {
    for (const [x, y, z, r] of [[3.6, 4.6, 4.35, 1.5], [18.6, 2.9, 1.75, 0.6], [-1.8, 3.4, 4.0, 1.1]] as const) k.limb([on(x - 0.2, y, s * (z - 0.9)), on(x, y, s * (z + 0.22))], [r, r * 0.9], HOLLOW, 9, 0, 0, 1);
    k.limb([on(5.5, 7, s * 3.2), on(2, 8.3, s * 4), on(-2, 7.6, s * 4.4)], [0.5, 0.9, 0.3], BONE, 5);
    k.limb([on(-2, 6.4, s * 3), on(-8, 9, s * 5.5), on(-14, 13, s * 6.5), on(-18, 18.5, s * 5)], [1.5, 1.2, 0.75, 0.1], BONE_OLD, 7, 0, 0.3);
    k.limb([on(-1, 3.5, s * 4.3), on(-6, 4, s * 7.5), on(-10, 6, s * 9)], [0.9, 0.6, 0.08], BONE_OLD, 6, 0, 0.3);
    k.limb([on(-1, 0.4, s * 3.9), on(6, -2.6, s * 3.4), on(14, -2.6, s * 2.2), on(20.5, -1.6, 0.5 * s)], [1.1, 1.1, 0.8, 0.6], BONE, 6);
    for (let i = 0; i < 8; i++) {
      const x = 7 + i * 1.8;
      const z = 3.2 - i * 0.18;
      const long = i % 3 === 0 ? 2.2 : 1.3;
      k.limb([on(x, 0.7, s * z), on(x + 0.2, 0.7 - long, s * z)], [0.42, 0.05], BONE, 4, 0, 0, 1);
    }
  }
}

function brokenRing(k: Mason): void {
  const up = 36; // (its middle, along its own plane from the ground)
  // It leans on nothing: half of it is still in the ground.
  const lean = new THREE.Matrix4().makeRotationX(-RING.lean);
  const N = 40;
  for (let i = 0; i < N; i++) {
    const a = ((i + 0.5) / N) * Math.PI * 2;
    const deg = (a * 180) / Math.PI;
    if (deg > 34 && deg < 76) continue; // (broken out)
    const y = up + Math.sin(a) * RING.r;
    if (y < -7) continue;
    const ragged = (deg > 25 && deg < 85 ? 0.8 : 0.25);
    const at = (r: number, off = 0): THREE.Matrix4 => lean.clone().multiply(new THREE.Matrix4().makeRotationZ(a + k.r(-1, 1) * 0.012 * ragged).setPosition(Math.cos(a) * r, up + Math.sin(a) * r, off));
    const arc = (2 * Math.PI * RING.r) / N;
    const collar = i % 5 === 0;
    k.block(at(RING.r), collar ? 9.4 : 7.4, arc * 0.98, collar ? 10.4 : 8.2, collar ? STONE_DARK : STONE, ragged * 0.45, 0.8);
    // The band of green bronze let into its inner face and both cheeks.
    if (k.r(0, 1) > 0.12) k.block(at(RING.r - 3.7), 0.9, arc * 0.9, 4.2, BRONZE, 0.05, 0.2);
    for (const s of [-1, 1]) if (!collar && k.r(0, 1) > 0.2) k.block(at(RING.r, s * 4.15), 2, arc * 0.9, 0.7, BRONZE, 0.05, 0.2);
    if (collar) k.block(at(RING.r + 5.6), 3, 3, 4, STONE_DARK, 0.3, 0.8);
  }
  // Footings, and what fell out of it.
  for (const s of [-1, 1]) {
    for (let i = 0; i < 9; i++) {
      const a = (i / 9) * Math.PI * 2 + k.r(-0.2, 0.2);
      k.boxAt(s * RING.footX + Math.cos(a) * 9.5, k.r(1.5, 3.4), Math.sin(a) * 9.5, k.r(6, 9), k.r(6, 10), k.r(5, 7), STONE_DARK, -a, 0.7, k.r(-0.12, 0.12));
    }
    k.boxAt(s * RING.footX, 4.5, 0, 15, 13, 14, STONE_DARK, 0, 0.8);
  }
  for (const [x, z, w] of [[34, 21, 9], [45, 27, 8], [24, 31, 7], [52, 14, 6.5], [-14, -30, 6], [39, 38, 5]] as const) {
    k.boxAt(x, w * 0.28, z, w, w * 0.85, w * 1.05, STONE, k.r(0, 3), 0.6, k.r(-0.35, 0.35));
    k.boxAt(x + k.r(-6, 6), 0.5, z + k.r(-6, 6), k.r(1.5, 3), 2, k.r(1.5, 3), STONE, k.r(0, 3), 0.4, 0.3);
  }
}

function temple(k: Mason): void {
  const { baseM, topM, highM, tiers } = TEMPLE;
  const stepH = highM / tiers;
  const lift = 1.2; // (over the raised ground)
  for (let t = 0; t < tiers; t++) {
    const half = baseM - (t * (baseM - topM)) / tiers + 1.6;
    const top = (t + 1) * stepH + lift;
    const n = Math.round((2 * half) / 7);
    const w = (2 * half) / n;
    // The core shows where a facing stone is gone.
    k.boxAt(0, top - stepH / 2 - 1.4, 0, 2 * half - 3, stepH + 1.4, 2 * half - 3, STONE_DARK, 0, 0, 0, 0.8);
    k.boxAt(0, top - 0.5, 0, 2 * half - 2.4, 0.9, 2 * half - 2.4, SAND, 0, 0, 0, 0.9);
    for (let side = 0; side < 4; side++) {
      const turn = (side * Math.PI) / 2;
      for (let i = 0; i < n; i++) for (const course of [0, 1]) {
        if (k.r(0, 1) < 0.05 + 0.05 * course) continue;
        const x = -half + (i + 0.5) * w;
        const h = (stepH + 1) / 2;
        const p = new THREE.Vector3(x, top - h * (1.5 - course), half - 1.3 - k.r(0, 0.45)).applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
        k.boxAt(p.x, p.y, p.z, w * 0.985, h * 0.97, 3, SAND, turn, 0.16);
      }
    }
  }
  // A stair up each side, and its cheeks.
  const run = ((baseM - topM) / tiers) * (tiers + 0.2);
  const steps = 20;
  for (let side = 0; side < 4; side++) {
    const turn = (side * Math.PI) / 2;
    const put = (x: number, y: number, z: number, w: number, h: number, d: number, c: THREE.Color): void => {
      const p = new THREE.Vector3(x, y, z).applyAxisAngle(new THREE.Vector3(0, 1, 0), turn);
      k.boxAt(p.x, p.y, p.z, w, h, d, c, turn, 0.12);
    };
    for (let i = 0; i < steps; i++) {
      const y = ((i + 1) / steps) * (highM + lift);
      const z = baseM + 9.5 - ((i + 0.5) / steps) * run;
      put(0, y - 1.6, z, 11, 3.2, run / steps + 0.6, STONE);
      if (i % 2 === 0) for (const s of [-1, 1]) put(s * 6.6, y - 0.6, z - run / steps / 2, 2.4, 4.6, (2 * run) / steps + 0.3, SAND);
    }
  }
  // On top: a hall that lost its roof.
  const floor = highM + lift;
  k.boxAt(0, floor + 0.7, 0, 22, 1.4, 22, STONE);
  for (const [i, [x, z]] of ([[-8.5, -8.5], [0, -8.5], [8.5, -8.5], [-8.5, 0], [8.5, 0], [-8.5, 8.5], [0, 8.5], [8.5, 8.5]] as const).entries()) {
    const h = i === 7 ? 4 : i === 4 ? 6.5 : 11;
    k.limb([[x, floor + 1, z], [x, floor + 1 + h, z]], [1.35, 1.15], SAND, 9, 0, 0.6, 1);
    if (h > 10) k.boxAt(x, floor + 1.8 + h, z, 3.6, 1.6, 3.6, SAND, 0, 0.1);
  }
  for (const [x, z, w, d] of [[-4.2, -8.5, 12, 3], [5, -8.5, 9.5, 3], [-8.5, -4, 3, 11], [-8.5, 5, 3, 9]] as const) k.boxAt(x, floor + 14.2, z, w, 2.2, d, STONE, 0, 0.25);
  k.boxAt(0, floor + 3, 0, 5, 3.4, 5, STONE_DARK, 0.2, 0.2);
  // Four pillars before the stairs, one fallen.
  for (const [i, [x, z]] of ([[52, 17], [52, -17], [-52, 17], [-52, -17]] as const).entries()) {
    if (i === 1) { k.limb([[x - 2, 1, z - 4], [x + 6, 1.3, z - 24]], [2.4, 1.5], STONE, 4, 0, 1, 1); k.boxAt(x, 1.5, z, 7, 4, 7, STONE, 0, 0.4); continue; }
    k.boxAt(x, 1.2, z, 7, 4, 7, STONE, 0, 0.3);
    k.limb([[x, 3, z], [x, 23, z], [x, 26.5, z]], [2.7, 1.7, 0.1], STONE, 4, 0, 0.6, 1);
  }
}

/** The wonder's mesh, or null: this map has none. `heightAt`: the drawn ground. */
export function buildWonder(f: MapFeature | undefined, heightAt: (x: number, z: number) => number, winter: boolean): THREE.Mesh | null {
  if (!f?.wonder) return null;
  const k = new Mason(Math.round(f.pos.x * 31 + f.pos.z * 17), winter);
  if (f.wonder.look === 'dragon') dragon(k); else if (f.wonder.look === 'ring') brokenRing(k); else temple(k);
  const { x: px, z: pz } = f.pos;
  const cs = Math.cos(f.wonder.turn);
  const sn = Math.sin(f.wonder.turn);
  // The lie of the land round it, read outside the ground raised for its massive parts.
  const rim = Array.from({ length: 16 }, (_, i) => heightAt(px + Math.cos((i * Math.PI) / 8) * f.radius * 0.95, pz + Math.sin((i * Math.PI) / 8) * f.radius * 0.95));
  const mean = rim.reduce((a, b) => a + b, 0) / rim.length;
  const ax = rim.reduce((a, h, i) => a + (h - mean) * Math.cos((i * Math.PI) / 8), 0) / (8 * f.radius * 0.95);
  const az = rim.reduce((a, h, i) => a + (h - mean) * Math.sin((i * Math.PI) / 8), 0) / (8 * f.radius * 0.95);
  const temple0 = f.wonder.look === 'temple' ? heightAt(px, pz) - TEMPLE.highM : 0;
  const foot = (x: number, z: number): number => {
    if (f.wonder!.look === 'temple') return temple0;
    const [dx, dz] = [x * cs - z * sn, x * sn + z * cs];
    return mean + ax * dx + az * dz;
  };
  const mesh = new THREE.Mesh(k.build(f, foot), new THREE.MeshLambertMaterial({ vertexColors: true }));
  mesh.name = 'wonder';
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  mesh.matrixAutoUpdate = false;
  return mesh;
}
