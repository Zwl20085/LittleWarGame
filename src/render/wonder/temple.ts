import * as THREE from 'three';
import { TEMPLE } from '../../sim/wonder';
import { stuff, type Mason } from './mason';

const STONE = stuff('#a89c80', 0, 0.75, 0.25);
const PALE = stuff('#b9ad90', 0, 0.6, 0.15);
const CORE = stuff('#6f675a', 0, 1, 0.2);
const DARK = stuff('#26221d', 0, 0.3, 0);

/** The temple: seven steps of great blocks, one corner fallen in, a roofless hall on its head and four needles about it. */
export function temple(k: Mason): void {
  const { baseM, topM, highM, tiers } = TEMPLE;
  const stepH = highM / tiers;
  const halfOf = (t: number): number => baseM - (t * (baseM - topM)) / tiers;
  /** How far the fallen corner (+x, +z) has eaten into a tier's edge at (x, z). */
  const fallen = (x: number, z: number, t: number): number => Math.max(0, x + z - (2 * halfOf(t) - 34 - 5 * Math.sin(x * 0.21 + t * 2) - 7 * (t % 2)));
  const up = new THREE.Vector3(0, 1, 0);
  for (let t = 0; t < tiers; t++) {
    const half = halfOf(t);
    const top = (t + 1) * stepH;
    const c = 30;
    // The core, its fallen corner cut away.
    const plan = (h: number, cut: number): [number, number][] => [[-h, h], [-h, -h], [h, -h], [h, h - cut], [h - cut, h]];
    const [lo, hi] = [plan(half - 3, c), plan(half - 4.2, c)];
    for (let i = 0; i < 5; i++) {
      const [a, b, e, f] = [lo[(i + 1) % 5], lo[i], hi[i], hi[(i + 1) % 5]];
      k.face([new THREE.Vector3(a[0], top - stepH - 2, a[1]), new THREE.Vector3(b[0], top - stepH - 2, b[1]), new THREE.Vector3(e[0], top - 0.6, e[1]), new THREE.Vector3(f[0], top - 0.6, f[1])].reverse(), CORE, 0.8);
    }
    k.face(hi.map(([x, z]) => new THREE.Vector3(x, top - 0.6, z)).reverse(), STONE, 0.92);
    // Facing: three courses, a cornice of longer stones over them; stones are gone here and there.
    const n = Math.round((2 * half) / 10);
    const w = (2 * half) / n;
    for (let side = 0; side < 4; side++) for (let course = 0; course < 3; course++) for (let i = -1; i < n; i++) {
      const shift = course === 1 ? 0.5 : 0;
      const x = -half + (i + 0.5 + shift) * w;
      if (Math.abs(x) > half - w * 0.3 || (Math.abs(x) < 10 && t < tiers)) continue;
      const cornice = course === 2;
      const h = cornice ? stepH * 0.24 : stepH * 0.38;
      const y = top - stepH + (cornice ? stepH * 0.88 : stepH * (0.19 + 0.38 * course));
      const p = new THREE.Vector3(x, y, half - 2 - course * 0.6 + (cornice ? 1.1 : 0) - k.r(0, 0.5)).applyAxisAngle(up, (side * Math.PI) / 2);
      if (fallen(p.x, p.z, t) > 0 || k.r(0, 1) < (cornice ? 0.09 : 0.035)) continue;
      k.box(p.x, p.y, p.z, w * 0.98, h * 0.98, cornice ? 5 : 4.4, cornice ? PALE : STONE, { turn: (side * Math.PI) / 2, rough: 0.2, tilt: k.r(0, 1) < 0.05 ? 0.12 : 0 });
    }
    // Niches of a buried face of every tier: dark doors to nowhere.
    for (let side = 0; side < 4; side++) for (const s of [-1, 1]) for (let i = 0; i < Math.max(1, 4 - (t >> 1)); i++) {
      const x = s * (24 + i * 17);
      const p = new THREE.Vector3(x, top - stepH * 0.62, half - 0.6).applyAxisAngle(up, (side * Math.PI) / 2);
      if (x + 8 > half - 6 || fallen(p.x, p.z, t) > -8) continue;
      k.box(p.x, p.y, p.z, 4.4, stepH * 0.62, 2.4, DARK, { turn: (side * Math.PI) / 2, top: [0.75, 1] });
      const q = new THREE.Vector3(x, top - stepH * 0.27, half + 0.2).applyAxisAngle(up, (side * Math.PI) / 2);
      k.box(q.x, q.y, q.z, 7, 1.4, 3, PALE, { turn: (side * Math.PI) / 2, rough: 0.1 });
    }
  }
  // What came down from the corner, spread out below it.
  for (let i = 0; i < 230; i++) {
    const down = k.r(0, 1);
    const along = k.r(-1, 1) * (15 + 24 * down);
    const out = 44 + down * 98;
    const [x, z] = [(out + along) * 0.72, (out - along) * 0.72];
    if (Math.hypot(x, z) > 142) continue;
    const y = Math.max(k.ground(x, z), highM * 0.98 * (1 - (out - 26) / 98) - 1);
    const size = Math.max(x, z) > TEMPLE.baseM - 6 ? k.r(1, 2.2) : k.r(3, 8.5);
    k.box(x, y + size * 0.1, z, size * k.r(0.9, 1.5), size * 0.8, size, k.r(0, 1) < 0.5 ? STONE : CORE, { turn: k.r(0, 3), tilt: k.r(-0.5, 0.5), rough: size * 0.12 });
  }
  // A stair up each side between heavy cheeks.
  const run = baseM - topM + 12;
  const steps = 42;
  for (let side = 0; side < 4; side++) {
    const turn = (side * Math.PI) / 2;
    const put = (x: number, y: number, z: number, w: number, h: number, d: number, s = STONE, rough = 0.12): void => {
      const p = new THREE.Vector3(x, y, z).applyAxisAngle(up, turn);
      k.box(p.x, p.y, p.z, w, h, d, s, { turn, rough });
    };
    for (let i = 0; i < steps; i++) {
      const y = ((i + 1) / steps) * highM;
      const z = baseM + 12 - ((i + 0.5) / steps) * run;
      put(0, y - 3, z, 15, 6, run / steps + 0.8);
      if (i % 6 === 2) for (const s of [-1, 1]) put(s * 10, y + 0.6, z, 5, 15, (run / steps) * 6 + 0.4, PALE, 0.3);
    }
  }
  hall(k, highM);
  // The needles: one is snapped, its head beside it.
  for (const [i, [x, z]] of TEMPLE.needles.entries()) {
    k.box(x, 1, z, 13, 5, 13, STONE, { rough: 0.4 });
    k.box(x, 5, z, 9.5, 4, 9.5, PALE, { rough: 0.3 });
    const h = i === 1 ? 19 : 46;
    k.box(x, 6 + h / 2, z, 7.4, h, 7.4, STONE, { rough: 0.3, top: i === 1 ? [0.85, 0.85] : [0.6, 0.6] });
    if (i === 1) k.box(x + 7, k.ground(x + 7, z + 19) + 2.2, z + 19, 5.4, 25, 5.4, STONE, { turn: 0.3, tilt: 1.52, rough: 0.4, top: [0.6, 0.6] });
    else k.box(x, 6 + h + 2.4, z, 4.4, 5, 4.4, PALE, { top: [0.05, 0.05] });
  }
}

/** The hall on its head: columns twenty metres high, most of the beams fallen, a closed black shrine in the middle. */
function hall(k: Mason, floor: number): void {
  k.box(0, floor + 0.8, 0, 50, 2.4, 50, PALE, { rough: 0.2 });
  k.box(0, floor + 2.6, 0, 42, 1.8, 42, STONE, { rough: 0.2 });
  const y = floor + 3.4;
  const at = [-17, -8.5, 0, 8.5, 17];
  for (const [i, x] of at.entries()) for (const [j, z] of at.entries()) {
    if (i > 0 && i < 4 && j > 0 && j < 4) continue;
    const short = i + j > 5 && k.r(0, 1) < 0.75;
    const h = short ? k.r(3, 13) : 20;
    k.limb([[x, y - 1, z], [x, y + h * 0.5, z], [x, y + h, z]], [2.3, 2.1, 1.8], PALE, { sides: 10, steps: 2, up: [1, 0, 0], rough: 0.06 });
    k.box(x, y + 0.6, z, 5.6, 1.4, 5.6, STONE, { rough: 0.15 });
    if (short) continue;
    k.box(x, y + h + 0.8, z, 5.2, 2, 5.2, STONE, { rough: 0.15, top: [1.2, 1.2] });
    if (i < 4 && (j === 0 || j === 4) && i + j < 5) k.box(x + 4.25, y + h + 3.3, z, 8.6, 3.2, 5, PALE, { rough: 0.25 });
    if (j < 4 && (i === 0 || i === 4) && i + j < 5) k.box(x, y + h + 3.3, z + 4.25, 5, 3.2, 8.6, PALE, { rough: 0.25 });
  }
  k.box(0, y + 7, 0, 13, 15, 13, CORE, { rough: 0.2, top: [0.8, 0.8] });
  k.box(0, y + 15.6, 0, 13, 2.4, 13, PALE, { rough: 0.2 });
  k.box(0, y + 5, 5.8, 4.6, 10, 2.6, DARK, { top: [0.8, 1] });
}
