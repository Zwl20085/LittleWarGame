import * as THREE from 'three';
import { Rng } from '../../sim/rng';

export type P3 = readonly [number, number, number];

/** What a surface is made of: its colour, and how its texture works (wonderMaterial.ts): casting seams, cracks and pits, rust and stains, 0..1. */
export interface Stuff { readonly c: THREE.Color; readonly seam: number; readonly crack: number; readonly rust: number }
export const stuff = (hex: string, seam: number, crack: number, rust: number): Stuff => ({ c: new THREE.Color(hex), seam, crack, rust });

const SNOW = new THREE.Color('#e8ecf0');
const V = (p: P3): THREE.Vector3 => new THREE.Vector3(p[0], p[1], p[2]);

export interface LimbOptions {
  readonly sides?: number;
  readonly steps?: number;
  /** Across the limb / along its up-side: 1 is round. */
  readonly flat?: number;
  /** The up-side of a flat limb. */
  readonly up?: P3;
  /** How uneven it is (m). */
  readonly rough?: number;
  readonly open?: boolean;
}

/**
 * Builds a wonder's triangles in its own axes: x along its turn, z across, y above its level ground. Dirt and drifted earth
 * climb what stands in the ground (`dirt`), snow lies on what faces the sky in winter.
 */
export class Mason {
  private readonly pos: number[] = [];
  private readonly nor: number[] = [];
  private readonly col: number[] = [];
  private readonly surf: number[] = [];
  readonly rng: Rng;
  /** Light that falls on a surface from the wonder itself (0..1). */
  glow: (p: THREE.Vector3, n: THREE.Vector3) => number = () => 0;

  /** `ground`: the drawn ground at (x, z), over the wonder's level. */
  constructor(seed: number, private readonly winter: boolean, readonly ground: (x: number, z: number) => number, private readonly dirt: THREE.Color, private readonly dirtM: number) {
    this.rng = new Rng(seed);
  }

  r(a: number, b: number): number { return this.rng.range(a, b); }

  private vertex(p: THREE.Vector3, n: THREE.Vector3, s: Stuff, tone: number): void {
    this.pos.push(p.x, p.y, p.z);
    this.nor.push(n.x, n.y, n.z);
    const blot = 0.5 + 0.25 * Math.sin(p.x * 0.11 + p.y * 0.17) + 0.25 * Math.sin(p.z * 0.13 - p.y * 0.08 + 1.7);
    const low = Math.max(0, 1 - Math.max(0, p.y) / this.dirtM);
    const t = s.c.clone().multiplyScalar(tone * (0.88 + 0.2 * blot)).lerp(this.dirt, Math.min(0.85, 0.75 * low * low + 0.3 * Math.max(0, n.y - 0.4) * blot));
    if (this.winter && n.y > 0.35) t.lerp(SNOW, Math.min(0.92, (n.y - 0.35) * 1.8));
    this.col.push(t.r, t.g, t.b);
    this.surf.push(s.seam, s.crack, s.rust, this.glow(p, n));
  }

  private tri(a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, s: Stuff, tone: number): void {
    const n = new THREE.Vector3().subVectors(b, a).cross(new THREE.Vector3().subVectors(c, a));
    if (n.lengthSq() < 1e-10) return;
    n.normalize();
    for (const p of [a, b, c]) this.vertex(p, n, s, tone);
  }

  /** A flat face through its corners, counter-clockwise from outside. */
  face(corners: readonly THREE.Vector3[], s: Stuff, tone = 1): void {
    for (let i = 1; i + 1 < corners.length; i++) this.tri(corners[0], corners[i], corners[i + 1], s, tone);
  }

  /** A smooth sheet of nu x nv cells (`round`: its u closes on itself), seen from the side where u x v points out. `tone`: light or dark there. */
  sheet(nu: number, nv: number, at: (u: number, v: number) => THREE.Vector3, s: Stuff, round = false, tone: (u: number, v: number) => number = () => 1): void {
    const w = nu + 1;
    const p: THREE.Vector3[] = [];
    for (let j = 0; j <= nv; j++) for (let i = 0; i <= nu; i++) p.push(round && i === nu ? p[j * w].clone() : at(i / nu, j / nv));
    const g = (i: number, j: number): THREE.Vector3 => p[Math.min(nv, Math.max(0, j)) * w + (round ? (i + nu) % nu : Math.min(nu, Math.max(0, i)))];
    const n = p.map((_, k) => {
      const i = k % w;
      const j = (k - i) / w;
      const out = new THREE.Vector3().subVectors(g(i + 1, j), g(i - 1, j)).cross(new THREE.Vector3().subVectors(g(i, j + 1), g(i, j - 1)));
      return out.lengthSq() < 1e-12 ? new THREE.Vector3(0, 1, 0) : out.normalize();
    });
    for (let j = 0; j < nv; j++) for (let i = 0; i < nu; i++) {
      const q = [j * w + i, j * w + i + 1, (j + 1) * w + i + 1, (j + 1) * w + i];
      for (const k of [q[0], q[1], q[2], q[0], q[2], q[3]]) this.vertex(p[k], n[k], s, tone((k % w) / nu, Math.floor(k / w) / nv));
    }
  }

  /** A box w x h x d on matrix `m`, its corners knocked about by up to `rough` m; `top`: how much narrower (x, z) it is at its head, 1 = not. */
  block(m: THREE.Matrix4, w: number, h: number, d: number, s: Stuff, rough = 0, top: readonly [number, number] = [1, 1]): void {
    const q: THREE.Vector3[] = [];
    for (let i = 0; i < 8; i++) {
      const [tx, tz] = i & 2 ? top : [1, 1];
      q.push(new THREE.Vector3((i & 1 ? 0.5 : -0.5) * w * tx + this.r(-rough, rough), (i & 2 ? 0.5 : -0.5) * h + this.r(-rough, rough) * 0.6, (i & 4 ? 0.5 : -0.5) * d * tz + this.r(-rough, rough)).applyMatrix4(m));
    }
    const tone = this.r(0.9, 1.08);
    for (const [a, b, e, f] of [[0, 4, 6, 2], [1, 3, 7, 5], [2, 6, 7, 3], [0, 1, 5, 4], [0, 2, 3, 1], [4, 5, 7, 6]] as const) this.face([q[a], q[b], q[e], q[f]], s, tone);
  }

  /** A box about (x, y, z), turned about the upright and tilted. */
  box(x: number, y: number, z: number, w: number, h: number, d: number, s: Stuff, o: { turn?: number; rough?: number; tilt?: number; top?: readonly [number, number] } = {}): void {
    const tilt = o.tilt ?? 0;
    this.block(new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(tilt, o.turn ?? 0, tilt * 0.6)).setPosition(x, y, z), w, h, d, s, o.rough, o.top);
  }

  /** A box lying on the drawn ground, sunk a little: rubble. */
  rubble(x: number, z: number, size: number, s: Stuff): void {
    this.box(x, this.ground(x, z) + size * 0.1, z, size * this.r(0.8, 1.3), size * this.r(0.6, 0.9), size * this.r(0.8, 1.2), s, { turn: this.r(0, 3), rough: size * 0.14, tilt: this.r(-0.4, 0.4) });
  }

  /** A limb through `path`, its radius read at each point; its ends closed. */
  limb(path: readonly P3[], radii: readonly number[], s: Stuff, o: LimbOptions = {}): void {
    const curve = new THREE.CatmullRomCurve3(path.map(V));
    const spans = path.length - 1;
    const sides = o.sides ?? 7;
    const n = spans * (o.steps ?? 3);
    const flat = o.flat ?? 1;
    const up = V(o.up ?? [0, 1, 0.01]).normalize();
    const phase = this.r(0, 9);
    const at = (u: number, v: number): THREE.Vector3 => {
      const T = curve.getTangent(v);
      const B = new THREE.Vector3().crossVectors(T, up);
      if (B.lengthSq() < 1e-4) B.crossVectors(T, new THREE.Vector3(1, 0, 0.1));
      B.normalize();
      const N = new THREE.Vector3().crossVectors(B, T);
      const k = Math.min(spans - 1, Math.floor(v * spans));
      const a = u * Math.PI * 2;
      const r = radii[k] + (radii[k + 1] - radii[k]) * (v * spans - k) + (o.rough ?? 0) * Math.sin(a * 2 + v * 17 + phase) * Math.sin(v * 41 + a + phase * 2);
      return curve.getPoint(v).addScaledVector(N, Math.cos(a) * r).addScaledVector(B, Math.sin(a) * r * flat);
    };
    this.sheet(sides, n, at, s, true);
    if (o.open) return;
    for (const end of [0, 1]) {
      const ring = Array.from({ length: sides }, (_, i) => at(i / sides, end));
      this.face(end ? ring : ring.reverse(), s, 0.8);
    }
  }

  geometry(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(this.pos, 3));
    g.setAttribute('normal', new THREE.Float32BufferAttribute(this.nor, 3));
    g.setAttribute('color', new THREE.Float32BufferAttribute(this.col, 3));
    g.setAttribute('aSurf', new THREE.Float32BufferAttribute(this.surf, 4));
    g.computeBoundingSphere();
    return g;
  }
}
