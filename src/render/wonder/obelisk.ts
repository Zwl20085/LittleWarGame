import { OBELISK } from '../../sim/wonder';
import { mass, type Section } from './monoliths';
import { stuff, type Mason } from './mason';

const STONE = stuff('#a39b8b', 0.7, 0.4, 0.25);
const PALE = stuff('#bcb29d', 0.6, 0.35, 0.2);
const SHADE = stuff('#716a5e', 0.5, 0.45, 0.3);
const VOID = stuff('#1a1815', 0, 0.25, 0);
const CAP = stuff('#5d564c', 0, 0.3, 0.75);

/** `cut`, turned about the upright by `side` quarter turns. */
const turned = ([y, x0, x1, z0, z1]: Section, side: number): Section =>
  side === 0 ? [y, x0, x1, z0, z1] : side === 1 ? [y, z0, z1, -x1, -x0] : side === 2 ? [y, -x1, -x0, -z1, -z0] : [y, -z1, -z0, x0, x1];

/**
 * The obelisk on the summit: a dark core between four corner piers, in lifts with open joints, its faces covered with signs in
 * relief that nobody reads, a slit of light up the middle of each, and a point of rusted metal.
 */
export function obelisk(k: Mason): void {
  const { footM, shoulderM, shaftM, pointM, stepM, stepHighM } = OBELISK;
  /** Half the shaft's width at height y. */
  const half = (y: number): number => footM - (footM - shoulderM) * (y / shaftM);
  const foot = stepHighM;
  const LIFTS = 8;
  const liftY = (i: number): number => foot + 26 + ((shaftM - foot - 26) * i) / LIFTS;

  // The steps, and a stair up the middle of each side.
  for (let i = 0; i < 4; i++) {
    const r = stepM - i * 4;
    mass(k, [[i ? (i * stepHighM) / 4 - 1 : -6, -r, r, -r, r], [((i + 1) * stepHighM) / 4, -r + 0.7, r - 0.7, -r + 0.7, r - 0.7]], i % 2 ? STONE : SHADE);
  }
  for (let side = 0; side < 4; side++) {
    for (let i = 0; i < 12; i++) {
      const z = stepM + 3 - i * 1.25;
      mass(k, [turned([-4, -7, 7, z - 8, z], side), turned([(i + 1) * (stepHighM / 12) - 0.2, -7, 7, z - 8, z], side)], PALE);
    }
    for (const s of [-1, 1]) mass(k, [turned([-4, s * 9 - 2, s * 9 + 2, stepM - 14, stepM + 3.6], side), turned([stepHighM + 1.5, s * 9 - 1.7, s * 9 + 1.7, stepM - 14, stepM - 6], side)], STONE);
  }

  // The core; then the socle: a block wider than the shaft, a deep door in each side.
  const inset = 2.6;
  mass(k, [[foot - 1, -half(foot) + inset, half(foot) - inset, -half(foot) + inset, half(foot) - inset], [shaftM, -shoulderM + inset, shoulderM - inset, -shoulderM + inset, shoulderM - inset]], VOID);
  const b = footM + 3;
  for (let side = 0; side < 4; side++) {
    for (const s of [-1, 1]) {
      const x = (y: number, a: number): [number, number] => (s > 0 ? [a, b - y * 0.05] : [-b + y * 0.05, -a]);
      mass(k, [turned([foot - 1, ...x(0, 5), footM - 8, b], side), turned([foot + 19, ...x(19, 3.6), footM - 8, b - 0.95], side), turned([foot + 24, ...x(24, 3.6), footM - 8, b - 3], side)], STONE);
    }
    mass(k, [turned([foot + 17, -5, 5, footM - 8, b + 1.2], side), turned([foot + 22, -5, 5, footM - 8, b + 1.2], side)], PALE);
    // A buttress at each corner of the socle.
    const c = turned([0, footM - 3, footM + 7, footM - 3, footM + 7], side);
    const d = turned([0, footM - 4, footM - 0.5, footM - 4, footM - 0.5], side);
    mass(k, [[foot - 1, c[1], c[2], c[3], c[4]], [foot + 14, (c[1] * 2 + d[1]) / 3, (c[2] * 2 + d[2]) / 3, (c[3] * 2 + d[3]) / 3, (c[4] * 2 + d[4]) / 3], [foot + 62, d[1] * 0.94, d[2] * 0.94, d[3] * 0.94, d[4] * 0.94]], PALE);
  }
  mass(k, [[foot + 23, -footM + 1, footM - 1, -footM + 1, footM - 1], [foot + 26, -footM + 1.4, footM - 1.4, -footM + 1.4, footM - 1.4]], SHADE);

  // The shaft, lift on lift.
  for (let i = 0; i < LIFTS; i++) {
    const [y0, y1] = [liftY(i), liftY(i + 1) - 1.5];
    const [h0, h1] = [half(y0), half(y1)];
    for (let side = 0; side < 4; side++) {
      // (one corner has lost a piece, long ago)
      const lost = side === 1 && i === 5;
      const top = lost ? y0 + (y1 - y0) * 0.45 : y1;
      const ht = half(top);
      const s = (i + side) % 3 === 0 ? PALE : STONE;
      mass(k, [turned([y0, h0 * 0.52, h0, h0 * 0.52, h0], side), turned([top - 0.8, ht * 0.52, ht - (lost ? 3 : 0), ht * 0.52, ht], side), turned([top, ht * 0.52, ht - (lost ? 5 : 0.8), ht * 0.52, ht - (lost ? 3 : 0.8)], side)], s, k.r(0.94, 1.05));
      // A rib either side of the slit.
      for (const e of [-1, 1]) {
        const x = (h: number): [number, number] => (e > 0 ? [h * 0.09, h * 0.19] : [-h * 0.19, -h * 0.09]);
        mass(k, [turned([y0, ...x(h0), h0 - 4, h0 - 0.5], side), turned([y1, ...x(h1), h1 - 4, h1 - 0.5], side)], PALE);
      }
      // The signs: blocks of many depths in the two sunk panels.
      for (const e of [-1, 1]) for (let y = y0 + 0.6; y < y1 - 3;) {
        const high = Math.min(y1 - y - 0.4, k.r(2.2, 7));
        const h = half(y + high);
        const cut = k.r(0, 1);
        const parts = cut < 0.35 ? [[0.2, 0.51]] : cut < 0.7 ? [[0.2, 0.34], [0.37, 0.51]] : [[0.2, 0.29], [0.31, 0.51]];
        for (const [p, q] of parts) {
          const deep = k.r(0.4, 2.3);
          const x: [number, number] = e > 0 ? [h * p, h * q] : [-h * q, -h * p];
          mass(k, [turned([y, ...x, h - 5, h - deep], side), turned([y + high, ...x, h - 5, h - deep - 0.15], side)], deep > 1.6 ? SHADE : STONE, k.r(0.88, 1.08));
        }
        y += high + k.r(0.4, 1);
      }
    }
  }
  // The slits of light.
  k.glow = (p) => 0.5 + 0.5 * Math.min(1, Math.max(0, (p.y - 30) / shaftM));
  for (let side = 0; side < 4; side++) {
    const [h0, h1] = [half(foot + 28), half(shaftM - 6)];
    mass(k, [turned([foot + 28, -0.8, 0.8, h0 - 4, h0 - 2.2], side), turned([shaftM - 6, -0.6, 0.6, h1 - 4, h1 - 2.2], side)], PALE);
  }
  // The head: a collar, a joint with light in it, and the point.
  const n = shoulderM;
  mass(k, [[shaftM + 1, -n + 2, n - 2, -n + 2, n - 2], [shaftM + 4, -n + 2, n - 2, -n + 2, n - 2]], PALE);
  k.glow = () => 0;
  mass(k, [[shaftM - 1.5, -n - 0.8, n + 0.8, -n - 0.8, n + 0.8], [shaftM + 1.2, -n - 0.8, n + 0.8, -n - 0.8, n + 0.8]], PALE);
  mass(k, [[shaftM + 3.4, -n - 0.8, n + 0.8, -n - 0.8, n + 0.8], [shaftM + 6, -n, n, -n, n], [shaftM + pointM, -0.5, 0.5, -0.5, 0.5]], CAP);

  // What fell from it, and the stones that stand about it.
  for (let i = 0; i < 26; i++) {
    const a = k.r(-0.3, 1.5);
    const r = k.r(stepM + 5, 77);
    if (Math.abs(Math.cos(a) * r) < stepM && Math.abs(Math.sin(a) * r) < stepM) continue;
    k.rubble(Math.cos(a) * r, -Math.sin(a) * r, k.r(1, 4.5), i % 2 ? STONE : PALE);
  }
}
