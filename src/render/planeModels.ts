import * as THREE from 'three';
import { trs } from './instancing';
import { cylGeo, Kit, paint, sphereGeo } from './modelKit';

/**
 * The aircraft of planes.ts, built in code: bodies lofted through rings, wings through sections of a real profile, both smooth. +x is the
 * nose, y up; metres before planes.ts scales them. hardwareSurface.ts paints them.
 */
const GLASS = new THREE.Color('#1c2a31');
const FRAME = new THREE.Color('#3b3d34');
const STEEL = new THREE.Color('#4a4b48');
const RUBBER = new THREE.Color('#26241f');
const BOMB = new THREE.Color('#3c4034');
const PALE = new THREE.Color('#c9c5b4');
const SOOT = new THREE.Color('#1d1b18');
const BAND: readonly [THREE.Color, number] = [new THREE.Color('#15130f'), 0.95];
const X_AXIS = -Math.PI / 2;

/** Body ring along x: [x, half height, half width, centre y]. */
type RingRow = readonly [number, number, number, number];
/** Wing section: [span z, leading edge x, chord, y, thickness]. */
type Section = readonly [number, number, number, number, number];
type Hue = readonly [THREE.Color, number];

/** A skin through a grid of points (rows x cols, closed round each row): smooth normals, `flip` turns it inside out. */
function skin(k: Kit, rows: readonly (readonly number[])[][], [c, tint]: Hue, flip = false): void {
  const n = rows[0].length;
  const pos = rows.flat().flat();
  const idx: number[] = [];
  for (let r = 0; r + 1 < rows.length; r++) for (let i = 0; i < n; i++) {
    const [a, b, d, e] = [r * n + i, r * n + ((i + 1) % n), (r + 1) * n + i, (r + 1) * n + ((i + 1) % n)];
    if (flip) idx.push(a, b, d, b, e, d); else idx.push(a, d, b, b, d, e);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  k.geo(g.toNonIndexed(), new THREE.Matrix4(), c, tint);
  g.dispose();
}

export function body(k: Kit, rings: readonly RingRow[], hue: Hue, seg = 16, z = 0): void {
  skin(k, rings.map((r) => Array.from({ length: seg }, (_, i) => {
    const a = (i / seg) * Math.PI * 2;
    return [r[0], r[3] + Math.cos(a) * r[1], z + Math.sin(a) * r[2]];
  })), hue);
}

/** The profile of a wing, trailing edge over the top to the nose and back underneath: [share of the chord from the nose, share of the thickness]. */
const PROFILE: readonly (readonly [number, number])[] = [[1, 0], [0.7, 0.3], [0.35, 0.58], [0.12, 0.5], [0, 0], [0.12, -0.32], [0.4, -0.38], [0.75, -0.18]];

/** A wing (or tail plane) on side `s` through its sections; the last one closes on itself. */
function wing(k: Kit, sections: readonly Section[], s: number, hue: Hue): void {
  skin(k, sections.map(([z, x, chord, y, t]) => PROFILE.map(([u, v]) => [x - u * chord, y + v * t, z * s])), hue, s < 0);
}

/** A fin standing up: the same sections with y for the span (z of the section is its height). */
function fin(k: Kit, sections: readonly Section[], z: number, hue: Hue): void {
  skin(k, sections.map(([h, x, chord, , t]) => PROFILE.map(([u, v]) => [x - u * chord, h, z + v * t])), hue, true);
}

/** The side's mark on a wing: a disc of its colour in a pale ring, lying on the skin. */
function mark(k: Kit, x: number, y: number, z: number, r: number, rx = 0): void {
  k.geo(cylGeo(1, 1, 18), trs(x, y, z, rx, 0, 0, r, 0.02, r), PALE);
  k.geo(cylGeo(1, 1, 18), trs(x, y + 0.012, z, rx, 0, 0, r * 0.76, 0.02, r * 0.76), ...BAND);
}

const UP = new THREE.Vector3(0, 1, 0);

/** The transform that lays a unit cylinder from a to b. */
function strut(a: readonly [number, number, number], b: readonly [number, number, number]): THREE.Matrix4 {
  const d = new THREE.Vector3(b[0] - a[0], b[1] - a[1], b[2] - a[2]);
  const l = d.length();
  return new THREE.Matrix4().compose(new THREE.Vector3((a[0] + b[0]) / 2, (a[1] + b[1]) / 2, (a[2] + b[2]) / 2), new THREE.Quaternion().setFromUnitVectors(UP, d.normalize()), new THREE.Vector3(1, l, 1));
}

/** A radial engine at nose x: a cowling with a dark mouth, the cylinders in it, the hub, exhaust stains behind. */
function engine(k: Kit, x: number, y: number, z: number, r: number, hue: Hue): void {
  body(k, [[x - r * 0.45, r * 1.06, r * 1.06, y], [x - r * 1.5, r * 1.02, r * 1.02, y], [x - r * 2.1, r * 0.86, r * 0.86, y]], hue, 16, z);
  body(k, [[x - r * 0.33, r * 0.75, r * 0.75, y], [x, r * 0.86, r * 0.86, y], [x - r * 0.12, r, r, y], [x - r * 0.46, r * 1.06, r * 1.06, y]], BAND, 16, z);
  k.geo(cylGeo(r * 0.76, r * 0.76, 14), trs(x - r * 0.3, y, z, 0, 0, X_AXIS, 1, 0.05, 1), SOOT);
  for (let i = 0; i < 7; i++) { const a = (i / 7) * Math.PI * 2; k.box(0.1, r * 0.5, r * 0.2, x - r * 0.2, y + Math.cos(a) * r * 0.46, z + Math.sin(a) * r * 0.46, STEEL, 0, a); }
  k.geo(sphereGeo(1, 10, 8), trs(x + r * 0.08, y, z, 0, 0, 0, r * 0.42, r * 0.3, r * 0.3), STEEL);
}

/** The observation machine: a long wing on struts over a glazed cabin, legs that hang, a narrow tail. */
export function reconGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hull = paint(1.02);
  const [c, t] = hull;
  body(k, [[3.45, 0.4, 0.4, 0], [3.2, 0.52, 0.48, 0], [2.6, 0.64, 0.56, 0], [1.7, 0.72, 0.62, 0.05], [0.4, 0.76, 0.63, 0.05], [-0.8, 0.68, 0.55, 0.07], [-2.4, 0.42, 0.36, 0.14], [-4, 0.25, 0.2, 0.25], [-5.2, 0.12, 0.08, 0.33]], hull);
  engine(k, 3.72, 0, 0, 0.44, hull);
  // cabin: glass between its frames, the wing over it
  body(k, [[1.95, 0.05, 0.4, 0.6], [1.62, 0.42, 0.53, 0.82], [0.4, 0.5, 0.56, 0.86], [-0.6, 0.46, 0.5, 0.82], [-1.7, 0.08, 0.26, 0.6]], [GLASS, 0], 12);
  for (const x of [1.66, 1.0, 0.3, -0.45]) k.box(0.06, 0.92, 1.12, x, 0.82, 0, FRAME);
  k.box(2.3, 0.05, 0.06, 0.6, 1.33, 0, FRAME);
  for (const s of [1, -1]) {
    wing(k, [[0, 1.55, 1.75, 1.42, 0.26], [4.7, 1.5, 1.68, 1.52, 0.24]], s, hull);
    wing(k, [[4.7, 1.5, 1.68, 1.52, 0.24], [5.5, 1.48, 1.64, 1.54, 0.23]], s, BAND);
    wing(k, [[5.5, 1.48, 1.64, 1.54, 0.23], [6.8, 1.4, 1.45, 1.58, 0.19], [7.2, 1.15, 0.95, 1.6, 0.12], [7.36, 0.8, 0.35, 1.6, 0.03]], s, hull);
    mark(k, 0.7, 1.655, 3.4 * s, 0.52);
    // the two struts of the wing, and the leg with its wheel
    k.geo(cylGeo(0.05, 0.05, 6), strut([1.1, -0.35, 0.5 * s], [1.15, 1.42, 3.5 * s]), c, t);
    k.geo(cylGeo(0.05, 0.05, 6), strut([0.4, -0.35, 0.5 * s], [0.35, 1.42, 3.5 * s]), c, t);
    k.geo(cylGeo(0.06, 0.06, 6), strut([1.5, -0.4, 0.45 * s], [1.6, -1.55, 1.05 * s]), STEEL);
    k.geo(cylGeo(0.05, 0.05, 6), strut([0.6, -0.45, 0.45 * s], [1.6, -1.5, 1.05 * s]), STEEL);
    k.wheel(0.36, 0.17, 14, 1.6, -1.6, 1.1 * s, RUBBER);
    k.wheel(0.18, 0.19, 10, 1.6, -1.6, 1.1 * s, STEEL);
    wing(k, [[0, -4.0, 1.15, 0.42, 0.12], [1.4, -4.2, 0.85, 0.42, 0.09], [1.75, -4.45, 0.4, 0.42, 0.03]], s, hull);
    // the big letters of old: a square of the side's colour on the flank
    k.box(0.75, 0.42, 0.02, -2.35, 0.2, 0.385 * s, ...BAND, 0, -0.13 * s);
  }
  fin(k, [[0.3, -3.9, 1.3, 0, 0.12], [1.1, -4.4, 0.95, 0, 0.1], [1.6, -4.75, 0.5, 0, 0.04]], 0, hull);
  k.box(0.34, 0.85, 0.09, -5.2, 0.85, 0, ...BAND, 0, 0, 0.1);
  k.wheel(0.14, 0.1, 8, -4.7, -0.08, 0, RUBBER);
  return k.build();
}

/** The fighter: a slim body behind a long engine, a pointed wing, a small canopy far back, a deep radiator under it. */
export function fighterGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hull = paint(1.06);
  body(k, [[4.05, 0.3, 0.29, 0.02], [3.7, 0.44, 0.4, 0.02], [2.6, 0.58, 0.48, 0], [1.2, 0.68, 0.52, 0], [-0.2, 0.68, 0.5, 0.04], [-1.6, 0.52, 0.4, 0.1], [-3.2, 0.31, 0.24, 0.19], [-4.7, 0.12, 0.08, 0.28]], hull, 16);
  k.geo(sphereGeo(1, 12, 8), trs(4.1, 0.02, 0, 0, 0, 0, 0.5, 0.29, 0.29), STEEL);
  body(k, [[0.95, 0.05, 0.22, 0.62], [0.6, 0.34, 0.31, 0.68], [0, 0.4, 0.33, 0.7], [-0.7, 0.3, 0.27, 0.66], [-1.5, 0.05, 0.12, 0.56]], [GLASS, 0], 12);
  for (const x of [0.58, 0.05, -0.55]) k.box(0.04, 0.36, 0.62, x, 0.88, 0, FRAME);
  body(k, [[0.2, 0.05, 0.2, -0.62], [0, 0.22, 0.28, -0.72], [-1, 0.24, 0.28, -0.66], [-1.9, 0.04, 0.14, -0.42]], hull, 12);
  k.box(0.05, 0.3, 0.44, 0.06, -0.74, 0, SOOT);
  for (const s of [1, -1]) {
    wing(k, [[0.2, 1.75, 2.3, -0.36, 0.3], [1.6, 1.62, 2.15, -0.24, 0.27], [3.0, 1.4, 1.75, -0.1, 0.21]], s, hull);
    wing(k, [[3.0, 1.4, 1.75, -0.1, 0.21], [3.7, 1.24, 1.5, -0.03, 0.18]], s, BAND);
    wing(k, [[3.7, 1.24, 1.5, -0.03, 0.18], [4.6, 0.9, 1.0, 0.06, 0.11], [5.05, 0.5, 0.45, 0.1, 0.05], [5.2, 0.2, 0.12, 0.11, 0.02]], s, hull);
    mark(k, 0.55, -0.02, 2.35 * s, 0.48, -0.1 * s);
    for (const z of [1.7, 2.0]) k.rod(0.035, 0.55, 6, 1.75, -0.22, z * s, STEEL);
    for (let i = 0; i < 4; i++) k.rod(0.05, 0.16, 5, 3.3 - i * 0.32, 0.22, 0.46 * s, SOOT);
    k.box(1.7, 0.1, 0.02, 1.6, 0.2, 0.51 * s, SOOT);
    wing(k, [[0, -3.4, 1.05, 0.3, 0.12], [1.25, -3.65, 0.75, 0.32, 0.08], [1.6, -3.9, 0.35, 0.33, 0.02]], s, hull);
    k.box(0.6, 0.34, 0.02, -2.3, 0.14, 0.34 * s, ...BAND, 0, -0.11 * s);
  }
  fin(k, [[0.25, -3.2, 1.35, 0, 0.12], [1.0, -3.75, 0.95, 0, 0.09], [1.5, -4.05, 0.5, 0, 0.03]], 0, hull);
  k.box(0.32, 0.8, 0.09, -4.6, 0.8, 0, ...BAND, 0, 0, 0.12);
  return k.build();
}

/** The attacker: a radial engine, a thick low wing with guns, an armoured cockpit, two bombs under it. */
export function attackGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hull = paint(0.92);
  body(k, [[2.95, 0.6, 0.6, 0], [2.6, 0.88, 0.84, 0], [1.6, 0.9, 0.8, 0], [0.4, 0.88, 0.72, 0.03], [-1, 0.78, 0.6, 0.07], [-2.4, 0.6, 0.45, 0.12], [-4, 0.36, 0.27, 0.22], [-5.6, 0.15, 0.1, 0.32]], hull, 18);
  engine(k, 4.32, 0, 0, 0.82, hull);
  // the canopy: a glazed hump that runs out into the back
  body(k, [[1.5, 0.05, 0.3, 0.78], [1.05, 0.4, 0.4, 0.84], [0.2, 0.5, 0.42, 0.86], [-0.7, 0.42, 0.36, 0.84], [-1.7, 0.08, 0.16, 0.7]], [GLASS, 0], 12);
  for (const x of [1.02, 0.42, -0.2, -0.75]) k.box(0.05, 0.46, 0.8, x, 1.1, 0, FRAME);
  k.box(1.9, 0.05, 0.05, 0.15, 1.36, 0, FRAME);
  for (const s of [1, -1]) {
    wing(k, [[0.2, 2.45, 2.75, -0.42, 0.44], [1.9, 2.25, 2.4, -0.3, 0.4], [3.7, 1.85, 1.95, -0.06, 0.32]], s, hull);
    wing(k, [[3.7, 1.85, 1.95, -0.06, 0.32], [4.5, 1.7, 1.78, 0.04, 0.29]], s, BAND);
    wing(k, [[4.5, 1.7, 1.78, 0.04, 0.29], [5.7, 1.4, 1.4, 0.19, 0.2], [6.2, 1.05, 0.9, 0.25, 0.12], [6.42, 0.6, 0.3, 0.28, 0.03]], s, hull);
    mark(k, 1.05, 0.03, 2.75 * s, 0.6, -0.12 * s);
    for (const z of [2.05, 2.4]) k.rod(0.05, 1.0, 6, 2.6, -0.26, z * s, STEEL);
    // the housing of the wheel, the bomb on its rack, the exhaust and its trail
    k.geo(sphereGeo(0.4, 10, 8), trs(1.1, -0.62, 1.7 * s, 0, 0, 0, 2.1, 0.7, 0.75), ...hull);
    k.geo(sphereGeo(0.24, 10, 8), trs(1.2, -0.98, 0.95 * s, 0, 0, 0, 2.6, 1, 1), BOMB);
    k.rod(0.07, 0.5, 6, 2.4, -0.28, 0.86 * s, SOOT);
    k.box(1.9, 0.16, 0.02, 1.3, -0.26, 0.795 * s, SOOT, 0, 0, 0.05 * s);
    wing(k, [[0, -4.1, 1.45, 0.36, 0.16], [1.7, -4.35, 1.05, 0.4, 0.11], [2.15, -4.65, 0.5, 0.41, 0.03]], s, hull);
    k.box(0.9, 0.5, 0.02, -2.75, 0.16, 0.44 * s, ...BAND, 0, -0.12 * s);
  }
  fin(k, [[0.3, -3.8, 1.75, 0, 0.16], [1.3, -4.45, 1.2, 0, 0.13], [1.85, -4.85, 0.7, 0, 0.05]], 0, hull);
  k.box(0.42, 1.0, 0.13, -5.5, 1.0, 0, ...BAND, 0, 0, 0.14);
  return k.build();
}

/** The bomber: a long body with a glazed nose and a turret on its back, a long wing with four engines, twin fins. */
export function bomberGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  const hull = paint(0.84);
  body(k, [[7.4, 1.02, 0.93, -0.02], [6.4, 1.17, 1.02, 0], [4, 1.24, 1.06, 0], [1.5, 1.25, 1.05, 0], [-1, 1.19, 0.98, 0.05], [-3.5, 1.02, 0.84, 0.17], [-6.2, 0.7, 0.56, 0.38], [-8.8, 0.35, 0.28, 0.6], [-9.2, 0.12, 0.1, 0.62]], hull, 20);
  body(k, [[8.7, 0.04, 0.04, -0.1], [8.6, 0.32, 0.3, -0.1], [8.25, 0.68, 0.63, -0.06], [7.4, 1.02, 0.93, -0.02]], [GLASS, 0], 16);
  for (const x of [8.2, 7.75, 7.35]) { const r = x > 8 ? 0.73 : x > 7.5 ? 0.93 : 1.03; k.geo(new THREE.TorusGeometry(r, 0.035, 5, 20).rotateY(Math.PI / 2).toNonIndexed(), trs(x, -0.04, 0, 0, 0, 0, 1, 1, 0.92), FRAME); }
  body(k, [[6.5, 0.05, 0.35, 1.05], [5.9, 0.5, 0.58, 1.12], [4.6, 0.56, 0.58, 1.12], [3.3, 0.06, 0.3, 1.08]], [GLASS, 0], 14);
  for (const x of [5.8, 5.2, 4.6]) k.box(0.06, 0.6, 1.12, x, 1.36, 0, FRAME);
  k.geo(sphereGeo(0.62, 14, 9), trs(-1.6, 1.2, 0, 0, 0, 0, 1, 0.8, 1), GLASS);
  k.box(0.06, 0.5, 1.2, -1.6, 1.42, 0, FRAME);
  for (const z of [-0.16, 0.16]) k.rod(0.05, 1.2, 5, -2.4, 1.45, z, STEEL);
  k.box(5.2, 0.05, 0.06, 2.0, -1.25, 0, SOOT); // the doors of the bay
  for (const s of [1, -1]) {
    wing(k, [[0.6, 4.2, 4.1, -0.25, 0.66], [4, 3.95, 3.55, 0.02, 0.56], [8.3, 3.55, 2.8, 0.36, 0.42]], s, hull);
    wing(k, [[8.3, 3.55, 2.8, 0.36, 0.42], [9.6, 3.42, 2.55, 0.46, 0.38]], s, BAND);
    wing(k, [[9.6, 3.42, 2.55, 0.46, 0.38], [13.2, 2.95, 1.9, 0.75, 0.24], [14.3, 2.45, 1.2, 0.84, 0.14], [14.8, 1.8, 0.4, 0.88, 0.03]], s, hull);
    mark(k, 2.25, 0.8, 11.4 * s, 0.85, -0.08 * s);
    for (const [z, y] of [[3.9, -0.05], [7.8, 0.27]] as const) {
      body(k, [[3.6, 0.45, 0.45, y], [3.4, 0.64, 0.64, y], [2.2, 0.6, 0.6, y], [0.9, 0.38, 0.36, y + 0.02], [-0.3, 0.06, 0.06, y + 0.05]], hull, 14, z * s);
      engine(k, 4.66, y, z * s, 0.66, hull);
      k.box(2.2, 0.05, 0.22, 1.7, y + 0.52, (z + 0.3) * s, SOOT, 0, 0, 0, -0.1);
    }
    wing(k, [[0, -6.9, 2.3, 0.75, 0.26], [4.2, -7.15, 1.7, 0.85, 0.18], [4.5, -7.4, 1.2, 0.86, 0.04]], s, hull);
    fin(k, [[0.0, -7.4, 1.2, 0, 0.1], [0.5, -6.95, 2.1, 0, 0.2], [1.9, -7.15, 1.8, 0, 0.17], [2.5, -7.6, 1.0, 0, 0.05]], 4.2 * s, hull);
    k.box(0.55, 1.6, 0.2, -8.85, 1.3, 4.2 * s, ...BAND);
    k.box(1.5, 0.75, 0.02, -4.9, 0.3, 0.72 * s, ...BAND, 0, -0.11 * s);
  }
  return k.build();
}

/** A bomb on its way down. */
export function bombGeometry(): THREE.BufferGeometry {
  const k = new Kit();
  k.geo(sphereGeo(0.42, 8, 6), trs(0, 0, 0, 0, 0, 0, 2.4, 1, 1), BOMB);
  for (const a of [0, Math.PI / 2]) k.box(0.7, 0.9, 0.06, -1.0, 0, 0, STEEL, 0, a);
  return k.build();
}
