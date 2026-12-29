import * as THREE from 'three';
import { GATE, HALL } from '../../sim/wonder';
import { stuff, type Mason } from './mason';

const CAST = stuff('#918b7e', 1, 0.35, 0.3);
const PALE = stuff('#a59e8e', 1, 0.3, 0.2);
const SHADE = stuff('#625d54', 0.8, 0.4, 0.3);
const VOID = stuff('#141210', 0, 0.2, 0);

export type Section = readonly [y: number, x0: number, x1: number, z0: number, z1: number];

/** A cast mass through level rectangles, lowest first. */
export function mass(k: Mason, cuts: readonly Section[], s = CAST, tone = 1): void {
  const ring = ([y, x0, x1, z0, z1]: Section): THREE.Vector3[] => [new THREE.Vector3(x0, y, z1), new THREE.Vector3(x1, y, z1), new THREE.Vector3(x1, y, z0), new THREE.Vector3(x0, y, z0)];
  for (let i = 0; i + 1 < cuts.length; i++) {
    const [lo, hi] = [ring(cuts[i]), ring(cuts[i + 1])];
    for (let e = 0; e < 4; e++) k.face([lo[e], lo[(e + 1) % 4], hi[(e + 1) % 4], hi[e]], s, tone);
  }
  k.face(ring(cuts[cuts.length - 1]), s, tone * 1.04);
}

/** The gate: two cast slabs as high as a cathedral, a man's road between them, and a drum hung in the gap that nobody has heard. */
export function gate(k: Mason): void {
  const { cleftM, thickM, highM, longM, plinthM } = GATE;
  const outAt = (y: number): number => cleftM + thickM * (0.3 + 0.7 * (1 - y / highM) ** 1.35);
  const longAt = (y: number): number => longM * (1 - 0.2 * (y / highM));
  for (const s of [-1, 1]) {
    const x = (a: number, b: number): [number, number] => (s > 0 ? [a, b] : [-b, -a]);
    const high = s > 0 ? highM : highM * 0.93;
    // The slab in five lifts, each set back a little from the one under it.
    for (let i = 0; i < 5; i++) {
      const [y0, y1] = [(i * high) / 5, ((i + 1) * high) / 5];
      const [o0, o1] = [outAt(y0) - i * 0.6, outAt(y1) - i * 0.6 + 0.9];
      mass(k, [[y0 - 1, ...x(cleftM + i * 0.25, o0), -longAt(y0) + i, longAt(y0) - i], [y1 - 1.6, ...x(cleftM + i * 0.25, o1), -longAt(y1) + i, longAt(y1) - i], [y1, ...x(cleftM + i * 0.25 + 0.8, o1 - 1.6), -longAt(y1) + i + 1.6, longAt(y1) - i - 1.6]], i % 2 ? PALE : CAST);
    }
    // Fins down its outer face, and the deep slots between them.
    for (let i = 0; i < 9; i++) {
      const z = -56 + i * 14;
      const top = high * (i % 2 ? 0.78 : 0.62);
      mass(k, [[-2, ...x(outAt(0) - 6, outAt(0) + 9), z - 2.6, z + 2.6], [top * 0.5, ...x(outAt(top * 0.5) - 6, outAt(top * 0.5) + 6.5), z - 2.4, z + 2.4], [top, ...x(outAt(top) - 5, outAt(top) + 2.4), z - 2.1, z + 2.1]], PALE);
      if (i < 8) mass(k, [[plinthM, ...x(outAt(plinthM) - 4, outAt(plinthM) + 0.7), z + 5, z + 9], [high * 0.5, ...x(outAt(high * 0.5) - 5, outAt(high * 0.5) + 0.7), z + 5.4, z + 8.6]], VOID);
    }
    // The end walls: one tall reveal, a stack of ledges in it.
    for (const e of [-1, 1]) {
      const z = (y: number, off: number): number => e * (longAt(y) + off);
      const cut = (y: number, off: number, a: number, b: number): Section => { const [p, q] = [z(y, -7), z(y, off)]; return [y, ...x(a, b), Math.min(p, q), Math.max(p, q)]; };
      mass(k, [cut(9, 0.6, cleftM + 6, cleftM + 21), cut(high * 0.72, -2.2, cleftM + 6, cleftM + 13)], VOID);
      for (let i = 0; i < 7; i++) { const y = 17 + i * 9.6; mass(k, [cut(y, 3.2 - i * 0.3, cleftM + 4.4, cleftM + 22 - i * 1.1), cut(y + 2.4, 3 - i * 0.3, cleftM + 4.4, cleftM + 21.6 - i * 1.1)], PALE); }
    }
    // The plinth, stepped.
    for (let i = 0; i < 3; i++) mass(k, [[-2, ...x(cleftM - 0.4, outAt(0) + 14 - i * 4.4), -longM - 11 + i * 3.6, longM + 11 - i * 3.6], [((i + 1) * plinthM) / 3, ...x(cleftM - 0.4, outAt(0) + 13 - i * 4.4), -longM - 10 + i * 3.6, longM + 10 - i * 3.6]], i === 1 ? CAST : SHADE);
  }
  // The drum between them, and the beams it hangs on.
  const [y, r] = [highM * 0.7, 21];
  const drum = (rad: number, z0: number, z1: number, s: typeof CAST, tone = 1): void => {
    const ring = (z: number): THREE.Vector3[] => Array.from({ length: 32 }, (_, i) => new THREE.Vector3(Math.cos((i / 32) * Math.PI * 2) * rad, y + Math.sin((i / 32) * Math.PI * 2) * rad, z));
    const [a, b] = [ring(z0), ring(z1)];
    k.face(b, s, tone);
    k.face([...a].reverse(), s, tone);
    for (let i = 0; i < 32; i++) k.face([a[i], a[(i + 1) % 32], b[(i + 1) % 32], b[i]], s, tone);
  };
  drum(r, -46, 46, CAST);
  drum(r + 2.2, -30, -22, PALE);
  drum(r + 2.2, 22, 30, PALE);
  drum(r - 5, -46.6, 46.6, SHADE);
  k.glow = () => 0.9;
  drum(r - 9, -46.9, 46.9, PALE);
  k.glow = () => 0;
  drum(r - 9.8, -47.4, 47.4, VOID);
  for (const b of [-1, 1]) mass(k, [[y + r - 3, -cleftM - 6, cleftM + 6, b * 14 - 4, b * 14 + 4], [y + r + 7, -cleftM - 6, cleftM + 6, b * 14 - 4, b * 14 + 4]], SHADE);
  // Marker slabs along the road through it.
  for (const e of [-1, 1]) for (let i = 0; i < 2; i++) for (const s of [-1, 1]) k.box(s * 13, 3, e * (92 + i * 13), 1.6, 9 - i * 2, 5, PALE, { rough: 0.1 });
}

/** The hall: a ribbed crater of concrete with a black eye, four long porches, and a blade beside it that carries no name. */
export function hall(k: Mason): void {
  const { footM, topM, highM, eyeM, porchM, porchHalfM, bladeX, bladeZ, bladeHighM } = HALL;
  const N = 96;
  const lathe = (profile: readonly (readonly [number, number])[], s: typeof CAST, tone = 1): void => {
    for (let i = 0; i + 1 < profile.length; i++) for (let a = 0; a < N; a++) {
      const p = (n: number, [r, y]: readonly [number, number]): THREE.Vector3 => new THREE.Vector3(Math.cos((n / N) * Math.PI * 2) * r, y, Math.sin((n / N) * Math.PI * 2) * r);
      k.face([p(a + 1, profile[i]), p(a, profile[i]), p(a, profile[i + 1]), p(a + 1, profile[i + 1])], s, tone);
    }
  };
  const rAt = (y: number): number => footM - 5 - (footM - 5 - topM) * (y / highM) ** 0.8;
  // The shell in three lifts with dark joints; then the rim and the eye.
  for (let i = 0; i < 3; i++) {
    const [y0, y1] = [(i * highM) / 3, ((i + 1) * highM) / 3];
    lathe([[rAt(y0), y0 - 2], [rAt(y1) + 1.5, y1 - 1.8]], i === 1 ? PALE : CAST);
    lathe([[rAt(y1) + 1.5, y1 - 1.8], [rAt(y1) - 1.4, y1 - 1.8], [rAt(y1) - 1.4, y1]], SHADE, 0.6);
  }
  lathe([[topM, highM - 1], [topM + 3, highM], [topM + 3, highM + 5], [topM - 4, highM + 7], [eyeM + 6, highM + 4]], PALE);
  lathe([[eyeM + 6, highM + 4], [eyeM + 3, highM - 3], [eyeM + 3, highM - 6]], SHADE, 0.8);
  k.glow = () => 0.55;
  lathe([[eyeM + 3, highM - 6], [eyeM + 2.4, highM - 7.4]], PALE);
  k.glow = () => 0;
  lathe([[eyeM + 2.4, highM - 7.4], [eyeM - 6, highM - 26], [0.5, highM - 30]], VOID);
  // Ribs, every sixth one a buttress that runs out over the ground.
  for (let i = 0; i < 48; i++) {
    const a = ((i + 0.5) / 48) * Math.PI * 2;
    const great = i % 6 === 2 || i % 6 === 3;
    const c = new THREE.Matrix4().makeRotationY(-a);
    const [foot, w] = [great ? footM + 9 : footM - 1, great ? 2.6 : 1.5];
    const p = (r: number, y: number, z: number): THREE.Vector3 => new THREE.Vector3(r, y, z).applyMatrix4(c);
    const out = [[foot, -2], [great ? footM - 4 : footM - 7, highM * 0.42], [topM + 7, highM + (great ? 9 : 2)], [topM - 1, highM + (great ? 9 : 2)]] as const;
    const back = [[footM - 20, -2], [rAt(highM * 0.42) - 4, highM * 0.42], [topM - 3, highM - 2], [topM - 3, highM - 2]] as const;
    for (let e = 0; e < 3; e++) {
      const [r0, y0] = out[e];
      const [r1, y1] = out[e + 1];
      k.face([p(r0, y0, w), p(r0, y0, -w), p(r1, y1, -w), p(r1, y1, w)], great ? PALE : CAST);
      for (const s of [-1, 1]) {
        const q = [p(back[e][0], back[e][1], s * w), p(r0, y0, s * w), p(r1, y1, s * w), p(back[e + 1][0], back[e + 1][1], s * w)];
        k.face(s > 0 ? q : q.reverse(), great ? PALE : CAST, 0.94);
      }
    }
  }
  // Four porches: long low boxes with a mouth far too big for men.
  for (let side = 0; side < 4; side++) {
    const m = new THREE.Matrix4().makeRotationY((side * Math.PI) / 2);
    const box = (x: number, y: number, z: number, w: number, h: number, d: number, s: typeof CAST): void => k.block(new THREE.Matrix4().makeTranslation(x, y, z).premultiply(m), w, h, d, s);
    const [h, end] = [26, porchM];
    const from = 60;
    for (const s of [-1, 1]) box(s * (porchHalfM - 2.5), h / 2 - 1, (from + end) / 2, 5, h + 2, end - from, CAST);
    box(0, h - 2.5, (from + end) / 2 - 1, porchHalfM * 2 + 4, 5, end - from + 4, PALE);
    box(0, h + 1.4, (from + end) / 2 - 8, porchHalfM * 2 - 8, 3, end - from - 8, CAST);
    box(0, h / 2, end - 9, porchHalfM * 2 - 9, h - 2, 1, VOID);
    for (let i = 0; i < 4; i++) box(-7.5 + i * 5, h / 2 - 1, end - 3, 1, h, 3, SHADE);
    for (let i = 0; i < 3; i++) box(0, 1.2 - i * 0.9, end + 2 + i * 2.4, porchHalfM * 2 + 8 + i * 5, 2, 5, SHADE);
  }
  // The blade.
  const m = new THREE.Matrix4().makeRotationY(-0.72).setPosition(bladeX, 0, bladeZ);
  const put = (x: number, y0: number, y1: number, z: number, w: number, d: number, s: typeof CAST, top: readonly [number, number]): void => k.block(new THREE.Matrix4().makeTranslation(x, (y0 + y1) / 2, z).premultiply(m), w, y1 - y0, d, s, 0, top);
  put(0, 0, bladeHighM * 0.62, 0, 18, 52, CAST, [0.8, 0.84]);
  put(0, bladeHighM * 0.62, bladeHighM, 0, 12.6, 43, PALE, [0.55, 0.62]);
  for (const s of [-1, 1]) {
    put(s * 7.2, 20, bladeHighM * 0.95, 0, 6, 5, SHADE, [0.55, 0.8]);
    for (let i = 0; i < 5; i++) put(s * 7.6, bladeHighM * 0.6 - i * 7, bladeHighM * 0.6 - i * 7 + 2.4, -10 - i, 5, 12, VOID, [1, 1]);
  }
}
