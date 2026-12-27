import * as THREE from 'three';
import { RING } from '../../sim/wonder';
import { stuff, type Mason, type P3 } from './mason';

const HULL = stuff('#a5a39c', 0.8, 0.55, 0.6);
const SCORCHED = stuff('#6b6863', 0.6, 0.8, 0.9);
const FRAME = stuff('#3a3632', 0.2, 0.5, 1);
const CORE = stuff('#1c1b1b', 0, 0.4, 0.5);
const STONE = stuff('#8b8679', 0, 0.8, 0.3);

/** The middle of the ring, where its light hangs, in the wonder's axes. */
export const RING_HEART: P3 = [0, Math.cos(RING.lean) * RING.up, RING.southM - Math.sin(RING.lean) * RING.up];

/**
 * The ring: the wreck of a machine, two hundred metres across and half on its back. Its skin of plates is torn; behind them stand
 * its frames. A piece is gone from its upper right. What it was built to hold still hangs in its middle (blackHole.ts).
 */
export function brokenRing(k: Mason): void {
  const { r: R, up, lean, thickM: W, southM }: Readonly<Record<keyof typeof RING, number>> = RING;
  const base = new THREE.Matrix4().makeRotationX(-lean).setPosition(0, 0, southM);
  const heart = new THREE.Vector3(...RING_HEART);
  // The light in its middle shines on what faces it.
  k.glow = (p, n) => {
    const to = heart.clone().sub(p);
    const d = to.length();
    return p.y < 0 ? 0 : 0.4 * Math.max(0, n.dot(to) / d) ** 1.5 * Math.min(1, (88 / d) ** 4);
  };
  const N = 72;
  const arc = (2 * Math.PI * R) / N;
  /** A frame at angle `a`: x outward, y along the ring, z across it. */
  const at = (a: number, r = R, z = 0, roll = 0): THREE.Matrix4 => base.clone().multiply(new THREE.Matrix4().makeRotationZ(a).setPosition(Math.cos(a) * r, up + Math.sin(a) * r, z)).multiply(new THREE.Matrix4().makeRotationY(roll));
  const point = (a: number, r: number, z: number): P3 => { const v = new THREE.Vector3(Math.cos(a) * r, up + Math.sin(a) * r, z).applyMatrix4(base); return [v.x, v.y, v.z]; };
  const deg = Math.PI / 180;
  for (let i = 0; i < N; i++) {
    const a = ((i + 0.5) / N) * Math.PI * 2;
    if (up + Math.sin(a) * R < -16 || (a > 33 * deg && a < 74 * deg)) continue;
    // 0 far from the break .. 1 at its lips.
    const torn = Math.max(0, 1 - Math.min(Math.abs(a - 33 * deg), Math.abs(a - 74 * deg)) / (26 * deg));
    k.block(at(a), W * 0.62, arc * 1.02, W * 0.7, CORE);
    if (torn > 0.93) continue;
    const frame = i % 3 === 0;
    if (frame) for (const [x, z, w, d] of [[W / 2, 0, 1.6, W * 1.25], [-W / 2, 0, 1.6, W * 1.25], [0, W * 0.6, W, 1.6], [0, -W * 0.6, W, 1.6]] as const) k.block(at(a, R + x, z), w, 1.8, d, FRAME, 0.1);
    // Pipes and rails that run through it, seen where the skin is gone.
    for (const [x, z] of [[-0.4, 0.42], [0.4, 0.42], [-0.42, 0], [0.42, -0.2]] as const) k.block(at(a, R + x * W, z * W), 1.3, arc * 1.04, 1.3, FRAME);
    const gone = 0.1 + torn * 0.55;
    /** A plate of the skin: `x`, `z` from the ring's middle line, `w` outward, `d` across. */
    const plate = (x: number, z: number, w: number, d: number, s = HULL): void => {
      if (k.r(0, 1) < gone) return;
      const loose = k.r(0, 1) < 0.1 + torn * 0.5;
      k.block(at(a + k.r(-0.004, 0.004), R + x + (loose ? Math.sign(x) * k.r(0.3, 1.8) : 0), z + (loose ? Math.sign(z) * k.r(0.3, 1.8) : 0), loose ? k.r(-0.16, 0.16) : 0), w, arc * 0.95, d, k.r(0, 1) < 0.2 + torn * 0.5 ? SCORCHED : s, 0.12 + torn * 0.4);
    };
    for (const s of [-1, 1]) {
      plate(-W * 0.24, s * W * 0.62, W * 0.44, 1.2);
      plate(W * 0.24, s * W * 0.6, W * 0.46, 1.4);
      plate(W * 0.55, s * W * 0.32, 1.4, W * 0.56);
      plate(-W * 0.55, s * W * 0.36, 1.2, W * 0.42);
    }
    // Every ninth: a heavy collar with a claw that points at the middle.
    if (i % 9 === 4) {
      k.block(at(a, R + W * 0.42), W * 0.5, arc * 1.5, W * 1.5, HULL, 0.3);
      for (const s of [-1, 1]) k.block(at(a, R, s * W * 0.72), W * 1.3, arc * 1.3, 2.6, SCORCHED, 0.25);
      k.block(at(a, R - W * 0.72), W * 0.55, arc * 0.62, W * 0.5, HULL, 0.2, [1, 0.7]);
      k.block(at(a, R - W * 1.12), W * 0.5, arc * 0.3, W * 0.22, FRAME, 0.1);
    } else if (i % 3 === 1 && k.r(0, 1) > gone) k.block(at(a, R + W * 0.72, k.r(-4, 4)), 3.4, arc * 0.6, k.r(4, 8), SCORCHED, 0.3);
  }
  // Spars and cables that hang out of the break.
  for (const [a, s] of [[33, 1], [74, -1]] as const) for (let i = 0; i < 9; i++) {
    const [r, z] = [R + k.r(-6, 6), k.r(-7, 7)];
    const reach = k.r(3, 11);
    k.limb([point(a * deg, r, z), point((a + s * reach * 0.5) * deg, r + k.r(-1, 1), z), point((a + s * reach) * deg, r + k.r(-5, 2), z + k.r(-3, 3))], [0.8, 0.6, 0.25], FRAME, { sides: 5, steps: 2 });
  }
  // Where it stands in the ground the earth is thrown up in broken slabs.
  const foot = Math.sqrt(R * R - up * up);
  for (const s of [-1, 1]) for (let i = 0; i < 16; i++) {
    const a = (i / 16) * Math.PI * 2 + k.r(-0.15, 0.15);
    const size = k.r(6, 11);
    k.box(s * foot + Math.cos(a) * 14, k.r(0.5, 3.5), southM + Math.sin(a) * 14, size, size * k.r(0.7, 1.3), size * 0.8, STONE, { turn: -a, tilt: k.r(-0.4, 0.4), rough: 0.9 });
  }
  // The missing piece lies before it, on its side.
  const c = Math.cos(0.35);
  const n = Math.sin(0.35);
  const lie = (u: number, y: number, v: number, w: number, h: number, d: number, st = HULL, tilt = 0): void => k.box(40 + u * c - v * n, y, 78 + u * n + v * c, w, h, d, st, { turn: -0.35, rough: 0.35, tilt });
  lie(0, 4.4, 0, 48, 9, 12, CORE);
  for (let i = 0; i < 9; i++) {
    const u = -22 + i * 5.6;
    if (i % 2 === 0) lie(u, 5, 0, 1.6, 13, 17, FRAME);
    if (k.r(0, 1) > 0.25) lie(u + 2.8, 9.8, k.r(-1, 1), 5.2, 1.3, 14, i % 3 ? HULL : SCORCHED, k.r(-0.1, 0.1));
    for (const s of [-1, 1]) if (k.r(0, 1) > 0.3) lie(u + 2.8, 4.4, s * 7.6, 5.2, 8.5, 1.3, i % 3 === 1 ? SCORCHED : HULL, k.r(-0.14, 0.14));
  }
  // Scraps: small enough to walk round.
  for (let i = 0; i < 70; i++) {
    const a = k.r(0, Math.PI * 2);
    const d = 20 + 92 * Math.sqrt(k.r(0, 1));
    const [x, z] = [Math.cos(a) * d, Math.sin(a) * d];
    if (k.r(0, 1) < 0.5) k.rubble(x, z, k.r(0.9, 2.6), k.r(0, 1) < 0.5 ? STONE : SCORCHED);
    else k.box(x, k.ground(x, z) + 0.1, z, k.r(2, 5), 0.5, k.r(2, 4), k.r(0, 1) < 0.5 ? HULL : SCORCHED, { turn: k.r(0, 3), tilt: k.r(-0.35, 0.35), rough: 0.3 });
  }
}
