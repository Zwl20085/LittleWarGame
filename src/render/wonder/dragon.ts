import * as THREE from 'three';
import { DRAGON, dragonBodyM, ribAt } from '../../sim/wonder';
import { stuff, type Mason, type P3 } from './mason';

const BONE = stuff('#c2b494', 0, 0.45, 0.14);
const OLD = stuff('#9d8f72', 0, 0.6, 0.2);
const HORN = stuff('#7c6d56', 0, 0.5, 0);
const HOLLOW = stuff('#1d1813', 0, 0.4, 0);
const TOOTH = stuff('#d2c6a6', 0, 0.35, 0);

/** The dragon: a third of a kilometre of bones, half of them under the sand. */
export function dragon(k: Mason): void {
  const spine = new THREE.CatmullRomCurve3(DRAGON.spine.map((p) => new THREE.Vector3(...p)));
  const long = spine.getLength();
  const up = new THREE.Vector3(0, 1, 0);
  // Vertebrae: a waisted drum each, with a blade over it and a wing to either side; the blades of the back are the tallest.
  let at = 0;
  for (let i = 0; at < long - 6; i++) {
    const t = at / long;
    const body = Math.sin(Math.PI * Math.min(1, Math.max(0, (t - 0.06) / 0.86)));
    const size = dragonBodyM(t);
    const len = size * 1.75;
    const [p, q] = [spine.getPointAt(t), spine.getPointAt(Math.min(1, (at + len * 0.9) / long))];
    at += len;
    const T = q.clone().sub(p).normalize();
    const across = new THREE.Vector3().crossVectors(T, up).normalize();
    const mid = p.clone().lerp(q, 0.5);
    const on = (along: number, rise: number, out: number): P3 => { const v = mid.clone().addScaledVector(T, along).addScaledVector(up, rise).addScaledVector(across, out); return [v.x, v.y, v.z]; };
    const h = len * 0.45;
    k.limb([on(-h, 0, 0), on(-h * 0.7, 0, 0), on(0, 0, 0), on(h * 0.7, 0, 0), on(h, 0, 0)], [size * 0.86, size, size * 0.68, size, size * 0.86], BONE, { sides: 8, steps: 1, rough: size * 0.05 });
    if (mid.y < 3) continue;
    const blade = size * (1 + 2 * body ** 2) * k.r(0.8, 1.12);
    const whole = k.r(0, 1) > 0.16;
    const path = [on(0, size * 0.6, 0), on(-size * 0.25, size + blade * 0.5, k.r(-0.3, 0.3)), on(-size * 0.8, size + blade, k.r(-0.7, 0.7))];
    k.limb(whole ? path : path.slice(0, 2), whole ? [size * 0.62, size * 0.42, size * 0.24] : [size * 0.62, size * 0.36], BONE, { sides: 6, steps: 2, flat: 0.32, up: [T.x, T.y, T.z], rough: 0.15 });
    for (const s of [-1, 1]) if (k.r(0, 1) > 0.12) k.limb([on(0, size * 0.3, s * size * 0.5), on(-size * 0.2, size * 0.75, s * size * 1.5), on(-size * 0.5, size * 0.55, s * size * k.r(1.9, 2.5))], [size * 0.45, size * 0.3, size * 0.16], OLD, { sides: 5, steps: 1 });
  }
  // The cage of its ribs, sunk to the waist; some have come down.
  for (let i = 0; i < DRAGON.ribs; i++) for (const side of [-1, 1]) {
    const f = ribAt(i, side);
    const z0 = f.z - side * f.half;
    const w = f.half;
    const lean = -5 - i * 0.35 + k.r(-1.2, 1.2);
    const bone: P3[] = [
      [f.x + 1, f.y - 0.5, z0 + side * 2], [f.x, f.y + 2.4, z0 + side * w * 0.38], [f.x + lean * 0.25, f.y - 1, z0 + side * w * 0.8],
      [f.x + lean * 0.4, f.y * 0.62, z0 + side * w * 1.06], [f.x + lean * 0.3, f.y * 0.3, z0 + side * w * 1.08], [f.x, -1, z0 + side * w], [f.x + 1, -5, z0 + side * w * 0.9],
    ];
    const thick = [2.7, 2.7, 2.5, 2.3, 2.1, 1.9, 1.6];
    const fate = k.r(0, 1);
    const flat = { sides: 7, steps: 2, flat: 0.62, up: [1, 0, 0] as P3, rough: 0.16 };
    if (fate > 0.3) { k.limb(bone, thick, BONE, flat); continue; }
    // Broken off: a stump at the spine, one in the sand, and what lay between.
    const cut = fate > 0.14 ? 3 : 2;
    k.limb(bone.slice(0, cut + 1), [...thick.slice(0, cut), 0.55], BONE, flat);
    k.limb([[f.x, -3, f.z], [f.x + lean * 0.3, 3, f.z + side], [f.x + lean * 0.35, k.r(5, 9), f.z + side * 1.2]], [2, 1.9, 0.7], BONE, flat);
    const [x, z] = [f.x + k.r(-4, 4), f.z + side * k.r(9, 15)];
    k.limb([[x - 7, k.ground(x - 7, z) - 0.8, z], [x, k.ground(x, z) + 0.2, z + side * 3.4], [x + 8, k.ground(x + 8, z + side) - 0.9, z + side * 1.5]], [1.2, 1.5, 0.9], OLD, flat);
  }
  // One wing still stands out of the dunes: arm, wrist, and the fingers that held its skin. The other lies under them.
  const thin = { sides: 7, steps: 4, rough: 0.12 };
  k.limb([[52, 19, 6], [44, 33, -18], [33, 42, -44]], [5, 3.4, 4.6], BONE, { sides: 10, steps: 4, rough: 0.3 });
  k.limb([[33, 42, -44], [52, 41, -66], [72, 35, -84]], [4, 2.7, 3.5], BONE, { sides: 9, steps: 4, rough: 0.2 });
  k.limb([[36, 40, -44], [54, 39, -64], [70, 34, -82]], [1.7, 1.3, 1.6], OLD, thin);
  for (const p of [[33, 42, -44, 5], [72, 35, -84, 4.3], [52, 17, 6, 5.6]] as const) k.limb([[p[0] - 1.8, p[1] - 2, p[2]], [p[0], p[1], p[2]], [p[0] + 1.8, p[1] + 1.6, p[2] - 1]], [p[3] * 0.72, p[3], p[3] * 0.6], BONE, { sides: 9, steps: 3 });
  for (const [x, z, high, whole] of [[118, -96, 30, 1], [88, -132, 34, 1], [42, -140, 33, 1], [2, -124, 27, 0], [-24, -96, 20, 1]] as const) {
    const m: P3[] = [[72, 35, -84], [72 + (x - 72) * 0.34, high + 6, -84 + (z + 84) * 0.42], [72 + (x - 72) * 0.75, high * 0.55, -84 + (z + 84) * 0.8], [x, -3, z]];
    if (whole) k.limb(m, [2.5, 1.9, 1.4, 0.9], BONE, thin);
    else { k.limb(m.slice(0, 3), [2.5, 1.8, 0.5], BONE, thin); k.limb([[x - 6, -2, z - 2], [x - 1, 6, z + 1], [x + 5, 11, z + 5]], [1.4, 1.4, 0.4], BONE, thin); }
  }
  k.limb([[66, -3, 20], [58, 10, 42], [44, 7, 66], [36, -4, 78]], [4.4, 3.7, 4, 3.4], BONE, { sides: 9, steps: 4, rough: 0.25 });
  for (const [x, z, h] of [[20, 92, 13], [-2, 104, 17], [-28, 102, 14], [-54, 88, 9]] as const) k.limb([[x + 13, -3, z - 9], [x + 6, h * 0.75, z - 3], [x - 3, h, z + 2], [x - 13, h * 0.5, z + 5], [x - 19, -3, z + 6]], [1.8, 1.9, 1.6, 1.3, 0.8], OLD, thin);
  // Hip and shoulder blades, a hind leg drawn up, claws out of the sand.
  for (const s of [-1, 1]) {
    k.limb([[-66, 12, 2 + s * 3], [-70, 16, 2 + s * 10], [-62, 11, 2 + s * 17], [-54, 1, 2 + s * 20]], [3.4, 4.6, 3.6, 2], BONE, { sides: 9, steps: 3, flat: 0.45, rough: 0.3 });
    k.limb([[56, 19, 12 + s * 4], [46, 17, 12 + s * 13], [34, 10, 11 + s * 20]], [2.4, 5.2, 2.6], OLD, { sides: 9, steps: 3, flat: 0.28, up: [1, 0.4, 0], rough: 0.3 });
  }
  k.limb([[-60, 11, 20], [-44, 19, 38], [-40, 20, 44]], [4.2, 3, 4.3], BONE, { sides: 9, steps: 4, rough: 0.25 });
  k.limb([[-40, 20, 44], [-54, 9, 56], [-66, -2, 64]], [3.7, 2.6, 3.2], BONE, { sides: 9, steps: 4, rough: 0.2 });
  for (const [x, z, a] of [[-80, 62, 2.6], [-79, 72, 2.2], [-72, 80, 1.8], [96, 52, 0.6], [104, 45, 0.3], [107, 36, 0]] as const) {
    const [c, s] = [Math.cos(a), Math.sin(a)];
    k.limb([[x - c * 6, -2, z - s * 6], [x, 3.6, z], [x + c * 5, 3, z + s * 5], [x + c * 9, -1, z + s * 9]], [1.8, 2, 1.3, 0.12], HORN, { sides: 6, steps: 3 });
  }
  skull(k);
}

/** Its head, tipped over on one cheek, jaw down in the sand; x runs from the nape (0) to the nose (50), a third larger than that. */
function skull(k: Mason): void {
  const turn = Math.atan2(DRAGON.skull[1] - DRAGON.nose[1], DRAGON.nose[0] - DRAGON.skull[0]);
  const m = new THREE.Matrix4().makeRotationFromEuler(new THREE.Euler(0.24, turn, -0.13, 'YZX')).setPosition(DRAGON.skull[0], 7.5, DRAGON.skull[1]).scale(new THREE.Vector3(1.3, 1.3, 1.3));
  const on = (x: number, y: number, z: number): P3 => { const v = new THREE.Vector3(x, y, z).applyMatrix4(m); return [v.x, v.y, v.z]; };
  // [along, half width, bottom, top]
  const cut: readonly (readonly [number, number, number, number])[] = [[-3, 3.5, 0, 7], [1, 8, -2.5, 11.5], [7, 11, -3, 14], [14, 10.6, -2.5, 13.6], [20, 8, -1.8, 10.6], [28, 6.2, -1, 8.4], [37, 5.4, -0.6, 7.2], [45, 4.7, -0.4, 6.8], [50, 3, 0.2, 5.2], [52, 0.6, 1.4, 3]];
  /** The holes of the head: [along, height, half length, half height, depth], on both sides. */
  const holes = [[13.5, 8.6, 4.6, 3.1, 5], [24.5, 5.6, 4, 1.5, 2.4], [45.5, 5.2, 1.9, 1.1, 2], [3.5, 5.5, 2.6, 3.2, 4]] as const;
  const raw = (u: number, v: number): THREE.Vector3 => {
    const x = -3 + v * 55;
    let i = 0;
    while (i < cut.length - 2 && cut[i + 1][0] < x) i++;
    const t = THREE.MathUtils.smoothstep((x - cut[i][0]) / (cut[i + 1][0] - cut[i][0]), 0, 1);
    const [, w, lo, hi] = cut[i].map((a, n) => a + (cut[i + 1][n] - a) * t);
    const a = u * Math.PI * 2;
    const sq = (c: number, e: number): number => Math.sign(c) * Math.abs(c) ** e;
    const y = (lo + hi) / 2 + (sq(Math.sin(a), 0.8) * (hi - lo)) / 2;
    const roof = Math.max(0, Math.sin(a));
    // (narrower to the top, with a ridge down the nose and brows over the eyes)
    const brow = 1.9 * Math.exp(-(((x - 12) / 6) ** 2) - (((y - 12.2) / 1.6) ** 2));
    return new THREE.Vector3(x, y + 1.3 * Math.exp(-((Math.cos(a) / 0.16) ** 2)) * roof + brow, sq(Math.cos(a), 0.72) * (w * (1 - 0.3 * roof ** 2) + brow));
  };
  const sunk = (p: THREE.Vector3): number => Math.max(0, ...holes.map(([x, y, rx, ry]) => 1 - (((p.x - x) / rx) ** 2 + ((p.y - y) / ry) ** 2)));
  const at = (u: number, v: number): THREE.Vector3 => {
    const p = raw(u, v);
    for (const [x, y, rx, ry, deep] of holes) {
      const d = 1 - (((p.x - x) / rx) ** 2 + ((p.y - y) / ry) ** 2);
      if (d > 0 && Math.abs(p.z) > 1) p.z -= Math.sign(p.z) * Math.min(deep, Math.abs(p.z) - 0.6) * Math.min(1, d * 2.2);
    }
    p.y += 0.22 * Math.sin(p.x * 1.1 + p.z * 0.7);
    return p.applyMatrix4(m);
  };
  // (u runs from the left cheek over the roof: seen from outside, along x)
  k.sheet(44, 56, (u, v) => at(1 - u, v), BONE, true, (u, v) => 1 - 0.86 * Math.min(1, sunk(raw(1 - u, v)) * 2.6));
  for (const s of [-1, 1]) {
    k.limb([on(13, 8.4, s * 4), on(14, 8.4, s * 5.6)], [3, 2.4], HOLLOW, { sides: 9, steps: 1 });
    // Cheek bone, lower jaw, and the teeth between.
    k.limb([on(20, 3, s * 8), on(12, 1.6, s * 12), on(3, 1, s * 12), on(-3, 2, s * 9)], [0.9, 1.7, 1.8, 1], OLD, { sides: 7, rough: 0.15 });
    k.limb([on(-1, 1, s * 9), on(4, -5, s * 9.6), on(16, -6.8, s * 8), on(32, -6, s * 5.8), on(45, -4.6, s * 4), on(50, -3.4, s * 1.5)], [2.4, 2.6, 2.1, 1.6, 1.4, 1.2], BONE, { sides: 8, rough: 0.2 });
    for (let i = 0; i < 13; i++) {
      if (k.r(0, 1) < 0.17) continue;
      const x = 21 + i * 2.25;
      const z = s * (7.4 - i * 0.26);
      const l = i === 10 || i === 3 ? 5.4 : k.r(2.2, 3.4);
      k.limb([on(x, 0.4, z), on(x + 0.2, -l * 0.55, z * 1.02), on(x - 0.5, -l, z * 0.97)], [0.85, 0.6, 0.06], TOOTH, { sides: 5, steps: 1 });
    }
    // Horns, swept back over the neck; one is snapped.
    const horn = [on(4, 11, s * 6), on(-7, 17, s * 11), on(-19, 24, s * 15), on(-30, 34, s * 15), on(-36, 45, s * 11)];
    k.limb(s > 0 ? horn : [horn[0], horn[1], on(-13, 20, s * 13), on(-15, 21.5, s * 13.6)], s > 0 ? [3.2, 2.7, 2, 1.2, 0.12] : [3.2, 2.7, 2, 0.7], HORN, { sides: 9, steps: 5, rough: 0.14 });
    k.limb([on(2, 5, s * 10), on(-7, 6, s * 17), on(-14, 11, s * 21)], [1.9, 1.3, 0.1], HORN, { sides: 7, steps: 3 });
    for (const [x, y, z] of [[24, 9.6, 3.4], [31, 8.4, 2.8], [38, 7.6, 2.4]] as const) k.limb([on(x, y - 0.6, s * z), on(x - 1.6, y + 1.9, s * (z + 0.6))], [1, 0.1], HORN, { sides: 5, steps: 1 });
  }
}
