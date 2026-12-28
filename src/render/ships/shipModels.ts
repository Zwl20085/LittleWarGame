import * as THREE from 'three';
import { Kit } from '../modelKit';

/**
 * The ships, built in code (docs/V6_DESIGN.md 11): a lofted hull, superstructures out of plates and tubes, turrets that train by themselves.
 * Own designs after the ships of the war years, no named one. Model space: +x the bow, y up from the waterline, +z starboard; metres.
 */
export interface ShipModel {
  readonly hull: THREE.BufferGeometry;
  /** One gun house and where each stands (`aft`: trained astern when at rest). */
  readonly turret: THREE.BufferGeometry | null;
  readonly mounts: readonly { x: number; y: number; aft: boolean }[];
  /** The side's colour: a band round the funnels and a square on the foredeck, to be told from the air. */
  readonly band: THREE.BufferGeometry;
  readonly funnels: readonly { x: number; y: number }[];
  readonly lengthM: number;
  readonly beamM: number;
}

const C = {
  hull: new THREE.Color('#6c767b'), low: new THREE.Color('#3f4a50'), boot: new THREE.Color('#2a2523'), deck: new THREE.Color('#8b7a5e'), steel: new THREE.Color('#5a6266'),
  house: new THREE.Color('#87908f'), light: new THREE.Color('#a2a9a5'), dark: new THREE.Color('#2f3437'), glass: new THREE.Color('#1d2a30'), wood: new THREE.Color('#9c8358'),
  rust: new THREE.Color('#6d4c3a'), cargo: new THREE.Color('#7b7a4f'), canvas: new THREE.Color('#8d8a68'), white: new THREE.Color('#c9c7b8'),
};

interface Form { L: number; B: number; bow: number; mid: number; stern: number; fine: number; full: number; transom: number }

/** Half beam (share) at station t: 0 the stern, 1 the bow. */
const halfBeam = (f: Form, t: number): number => {
  const fore = 1 - Math.pow(Math.max(0, (t - (1 - f.fine)) / f.fine), 1.7);
  const aft = 1 - (1 - f.transom) * Math.pow(Math.max(0, (f.full - t) / f.full), 1.8);
  return Math.max(0.015, Math.min(fore, aft));
};
const sheer = (f: Form, t: number): number => (t > 0.55 ? f.mid + (f.bow - f.mid) * Math.pow((t - 0.55) / 0.45, 1.6) : f.mid + (f.stern - f.mid) * Math.pow((0.55 - t) / 0.55, 2));

/** Sides (flared at the bow), boot topping and deck of a hull. */
function hull(k: Kit, f: Form): void {
  const N = 26;
  const ring = (t: number): { x: number; deck: number; h: number; water: number } => {
    const b = (f.B / 2) * halfBeam(f, t);
    return { x: (t - 0.5) * f.L, deck: b, h: sheer(f, t), water: b * (t > 0.7 ? 1 - 0.45 * ((t - 0.7) / 0.3) : 0.96) };
  };
  const tri = (pos: number[], ...p: number[][]): void => { for (const q of p) pos.push(q[0], q[1], q[2]); };
  const quad = (pos: number[], a: number[], b: number[], c: number[], d: number[]): void => { tri(pos, a, b, c); tri(pos, a, c, d); };
  const side: number[] = [];
  const low: number[] = [];
  const boot: number[] = [];
  const deck: number[] = [];
  for (let i = 0; i < N; i++) {
    const a = ring(i / N);
    const b = ring((i + 1) / N);
    for (const s of [1, -1]) {
      const P = (r: typeof a, y: number, z: number): number[] => [r.x + (y / f.bow) * (r.x > f.L * 0.42 ? f.L * 0.018 : 0), y, z * s];
      const lay = (out: number[], y0: number, z0a: number, z0b: number, y1a: number, y1b: number, z1a: number, z1b: number): void => {
        const q = [P(a, y0, z0a), P(b, y0, z0b), P(b, y1b, z1b), P(a, y1a, z1a)];
        if (s > 0) quad(out, q[3], q[2], q[1], q[0]); else quad(out, q[0], q[1], q[2], q[3]);
      };
      lay(boot, -3, a.water * 0.9, b.water * 0.9, 0.45, 0.45, a.water, b.water);
      const ma = a.h * 0.42;
      const mb = b.h * 0.42;
      const za = a.water + (a.deck - a.water) * 0.35;
      const zb = b.water + (b.deck - b.water) * 0.35;
      lay(low, 0.45, a.water, b.water, ma, mb, za, zb);
      const q = [P(a, ma, za), P(b, mb, zb), P(b, b.h, b.deck), P(a, a.h, a.deck)];
      if (s > 0) quad(side, q[3], q[2], q[1], q[0]); else quad(side, q[0], q[1], q[2], q[3]);
    }
    const D = (r: typeof a, z: number): number[] => [r.x + (r.x > f.L * 0.42 ? f.L * 0.018 : 0), r.h - 0.25, z];
    quad(deck, D(a, -a.deck), D(a, a.deck), D(b, b.deck), D(b, -b.deck));
  }
  const st = ring(0);
  quad(side, [st.x, -3, -st.water], [st.x, -3, st.water], [st.x, st.h, st.deck], [st.x, st.h, -st.deck]);
  const I = new THREE.Matrix4();
  for (const [pos, c] of [[side, C.hull], [low, C.hull], [boot, C.boot], [deck, C.deck]] as const) {
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    k.geo(g, I, c);
    g.dispose();
  }
}

const mast = (k: Kit, x: number, y: number, h: number): void => {
  k.cyl(0.18, 0.3, h, 6, x, y + h / 2, 0, C.dark);
  k.box(0.2, 0.2, h * 0.42, x, y + h * 0.78, 0, C.dark);
  k.box(0.9, 0.7, 0.9, x, y + h * 0.6, 0, C.steel);
};
const funnel = (k: Kit, x: number, y: number, h: number, r: number, rake = 0.12): void => {
  k.cyl(r, r * 1.12, h, 12, x - (h / 2) * rake, y + h / 2, 0, C.house, 0, 0, 0, rake);
  k.cyl(r * 1.04, r * 1.04, 0.7, 12, x - h * rake, y + h - 0.2, 0, C.dark, 0, 0, 0, rake);
};
const boat = (k: Kit, x: number, y: number, z: number, l = 6): void => { k.box(l, 0.9, 1.7, x, y, z, C.white); k.box(l * 0.9, 0.25, 1.4, x, y + 0.5, z, C.canvas); };
const rails = (k: Kit, f: Form, from: number, to: number): void => {
  for (let i = 0; i < 16; i++) {
    const t0 = from + ((to - from) * i) / 16;
    const t = t0 + (to - from) / 32;
    const b = (f.B / 2) * halfBeam(f, t) - 0.15;
    for (const s of [1, -1]) k.box(((to - from) * f.L) / 16 - 0.1, 0.08, 0.08, (t - 0.5) * f.L, sheer(f, t) + 0.75, s * b, C.light);
  }
};
const aaGun = (k: Kit, x: number, y: number, z: number): void => {
  k.cyl(1.1, 1.2, 0.6, 8, x, y + 0.3, z, C.steel);
  k.rod(0.09, 2.6, 5, x + 0.8, y + 1.3, z - 0.25, C.dark, 0);
  k.rod(0.09, 2.6, 5, x + 0.8, y + 1.3, z + 0.25, C.dark, 0);
  k.box(0.8, 0.8, 1, x, y + 1, z, C.house);
};

function gunHouse(len: number, w: number, h: number, barrels: number, calibre: number, reach: number): THREE.BufferGeometry {
  const k = new Kit();
  k.cyl(w * 0.42, w * 0.46, h * 0.5, 14, 0, h * 0.2, 0, C.steel);
  k.box(len * 0.72, h, w, -len * 0.06, h * 0.75, 0, C.house);
  k.box(len * 0.34, h * 0.8, w * 0.86, len * 0.38, h * 0.66, 0, C.house, 0, 0, 0, -0.18);
  k.box(len * 0.2, h * 0.24, w * 0.3, -len * 0.18, h * 1.33, 0, C.steel);
  for (const s of [1, -1]) k.box(0.5, 0.5, 0.5, 0, h * 1.3, s * w * 0.42, C.dark);
  for (let i = 0; i < barrels; i++) {
    const z = barrels === 1 ? 0 : (i - (barrels - 1) / 2) * w * 0.29;
    k.rod(calibre, reach, 8, len * 0.45 + reach / 2, h * 0.82, z, C.steel, 0, calibre * 1.5);
    k.rod(calibre * 1.7, reach * 0.18, 8, len * 0.48, h * 0.82, z, C.canvas);
  }
  return k.build();
}

function supplyShip(): ShipModel {
  const f: Form = { L: 58, B: 10, bow: 7.2, mid: 4.2, stern: 5.2, fine: 0.24, full: 0.2, transom: 0.6 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(10, 1.6, 9, 23, sheer(f, 0.9) - 0.7, 0, C.hull); // forecastle
  // Bridge and engine house aft of the middle, the funnel behind it.
  k.box(12, 3, 8, -8, d + 1.3, 0, C.house);
  k.box(9, 2.6, 7.2, -7.5, d + 4, 0, C.white);
  k.box(5, 2.4, 7.6, -5, d + 6.4, 0, C.house);
  k.box(0.2, 0.9, 6.6, -2.45, d + 6.8, 0, C.glass);
  funnel(k, -11.5, d + 5, 5, 1.3);
  for (const s of [1, -1]) boat(k, -10, d + 3.6, s * 4.6);
  k.box(6, 2, 8, -23, sheer(f, 0.1) + 0.6, 0, C.house);
  mast(k, 6, d, 12);
  mast(k, -18, d, 10);
  for (const [x, r] of [[6, 1], [6, -1], [-18, -1]] as const) k.rod(0.16, 9, 5, x + r * 4, d + 5, 0, C.dark);
  // Holds with their cargo, trucks lashed on the deck forward.
  for (const x of [12, 1.5]) { k.box(7, 0.9, 6, x, d + 0.2, 0, C.steel); k.box(6.4, 0.5, 5.4, x, d + 0.85, 0, C.canvas); }
  k.box(3, 1.4, 2.2, 13, d + 1.8, 1.3, C.cargo); k.box(2.4, 1.2, 2, 10.4, d + 1.7, -1.4, C.wood); k.box(2.2, 1.6, 2.4, 1, d + 1.9, 0.8, C.cargo);
  for (const z of [2.4, -2.4]) { k.box(4.4, 1.5, 1.9, -17 + 0.2, d + 1, z, C.cargo); k.box(1.4, 1.5, 1.9, -13.8, d + 0.95, z, C.steel); }
  aaGun(k, 21, sheer(f, 0.88) + 0.2, 0);
  aaGun(k, -23, sheer(f, 0.1) + 1.6, 0);
  rails(k, f, 0.06, 0.8);
  const b = new Kit();
  b.cyl(1.42, 1.45, 1.3, 12, -11.9, d + 8.2, 0, C.white, 0, 0, 0, 0.12);
  b.box(4.4, 0.12, 4.4, 22, sheer(f, 0.9) + 0.16, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: -12.2, y: d + 10.4 }], lengthM: f.L, beamM: f.B };
}

/** A freighter: bridge amidships, long holds under derricks fore and aft, crates and drums on deck. */
function merchantShip(): ShipModel {
  const f: Form = { L: 66, B: 11, bow: 7, mid: 4, stern: 5.4, fine: 0.22, full: 0.2, transom: 0.55 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(9, 1.5, 9.6, 27, sheer(f, 0.91) - 0.6, 0, C.rust);
  k.box(8, 1.6, 9, -28, sheer(f, 0.08) - 0.2, 0, C.rust);
  k.box(11, 3, 9, 0, d + 1.3, 0, C.white);
  k.box(8, 2.6, 8, 0.4, d + 4, 0, C.white);
  k.box(4.4, 2.3, 8.6, 2, d + 6.4, 0, C.wood);
  k.box(0.2, 0.9, 7.4, 4.25, d + 6.8, 0, C.glass);
  funnel(k, -4, d + 5, 5.4, 1.5);
  for (const s of [1, -1]) boat(k, -2.5, d + 3.6, s * 5);
  for (const x of [14.5, -14.5]) {
    mast(k, x, d, 13);
    for (const r of [1, -1]) k.rod(0.17, 10, 5, x + r * 4.4, d + 5.4, 0, C.dark);
  }
  for (const x of [20, 9.5, -9.8, -20]) { k.box(7, 0.9, 6.6, x, d + 0.2, 0, C.steel); k.box(6.4, 0.5, 6, x, d + 0.85, 0, C.canvas); }
  k.box(2.6, 1.8, 2.4, 20.6, d + 2, 1.2, C.wood); k.box(2.2, 1.4, 2, 18.2, d + 1.8, -1.4, C.cargo); k.box(3, 1.6, 2.4, -20.4, d + 1.9, -0.8, C.cargo); k.box(2, 2, 2, -18, d + 2.1, 1.6, C.wood);
  for (let i = 0; i < 6; i++) k.cyl(0.5, 0.5, 1.2, 8, 7.4 + (i % 3) * 1.2, d + 1.7, 1 + Math.floor(i / 3) * 1.2, C.rust);
  rails(k, f, 0.06, 0.8);
  const b = new Kit();
  b.cyl(1.62, 1.65, 1.5, 12, -4.45, d + 8.4, 0, C.white, 0, 0, 0, 0.12);
  b.box(4.4, 0.12, 4.4, 26.5, sheer(f, 0.9) + 0.24, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: -4.7, y: d + 10.8 }], lengthM: f.L, beamM: f.B };
}

function destroyer(): ShipModel {
  const f: Form = { L: 76, B: 8.6, bow: 6.6, mid: 3.4, stern: 2.9, fine: 0.4, full: 0.3, transom: 0.55 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(17, 2.2, 6.2, 17, d + 1, 0, C.hull);
  k.box(9, 2.6, 5.6, 12, d + 3.3, 0, C.house);
  k.box(5.4, 2.3, 5, 12.6, d + 5.7, 0, C.light);
  k.box(0.2, 0.8, 4.4, 15.35, d + 6.1, 0, C.glass);
  k.cyl(1.1, 1.2, 1.4, 10, 11.5, d + 7.5, 0, C.steel);
  mast(k, 8.5, d + 2, 13);
  funnel(k, 3.5, d, 6.2, 1.5, 0.16);
  funnel(k, -6, d, 5.8, 1.5, 0.16);
  k.box(8, 1.4, 4.6, -1, d + 0.5, 0, C.house);
  // Torpedo tubes in fours on the centre line, depth charges aft.
  for (const x of [-1.6, -11.5]) for (let i = 0; i < 4; i++) k.rod(0.32, 6.4, 7, x, d + 1.5 + (x < -5 ? -0.4 : 0.2), (i - 1.5) * 0.75, C.dark);
  k.box(7, 2.1, 4.8, -19, d + 0.8, 0, C.house);
  aaGun(k, -16.5, d + 1.9, 1.4); aaGun(k, -16.5, d + 1.9, -1.4); aaGun(k, 6.2, d + 2.1, 2.6); aaGun(k, 6.2, d + 2.1, -2.6);
  for (let i = 0; i < 5; i++) for (const s of [1, -1]) k.cyl(0.35, 0.35, 0.9, 7, -35 + i * 1.1, sheer(f, 0.05) + 0.25, s * 1.8, C.dark, 0, Math.PI / 2);
  for (const s of [1, -1]) boat(k, 4.5, d + 1.8, s * 3.5, 5);
  rails(k, f, 0.04, 0.78);
  const b = new Kit();
  b.cyl(1.62, 1.64, 1.2, 12, 2.75, d + 4.6, 0, C.white, 0, 0, 0, 0.16);
  b.cyl(1.62, 1.64, 1.2, 12, -6.7, d + 4.3, 0, C.white, 0, 0, 0, 0.16);
  b.box(4, 0.12, 4, -27, sheer(f, 0.15) + 0.06, 0, C.white);
  return {
    hull: k.build(), turret: gunHouse(3.6, 2.9, 1.9, 2, 0.13, 4.2), band: b.build(),
    mounts: [{ x: 27, y: sheer(f, 0.86) - 0.2, aft: false }, { x: 21.5, y: d + 2.1, aft: false }, { x: -21, y: d + 1.9, aft: true }, { x: -29.5, y: sheer(f, 0.1) - 0.1, aft: true }],
    funnels: [{ x: 2.4, y: d + 6.6 }, { x: -7, y: d + 6.2 }], lengthM: f.L, beamM: f.B,
  };
}

function battleship(): ShipModel {
  const f: Form = { L: 112, B: 17, bow: 8.6, mid: 5.2, stern: 4.6, fine: 0.38, full: 0.32, transom: 0.4 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  // Belt armour, main deckhouse.
  for (const s of [1, -1]) k.box(58, 1.6, 0.5, -2, 1.9, s * 8.45, C.steel);
  k.box(44, 2.8, 11, -3, d + 1.1, 0, C.house);
  k.box(30, 2.4, 9, -2, d + 3.6, 0, C.hull);
  // The tower: bridges one over the other, the director on top.
  k.box(9, 3, 8, 11, d + 6.2, 0, C.house);
  k.box(7, 3, 6.6, 10.6, d + 9.1, 0, C.light);
  k.box(0.2, 0.9, 6, 14.15, d + 9.6, 0, C.glass);
  k.box(5.4, 3, 5.4, 10.2, d + 12, 0, C.house);
  k.box(6.6, 0.5, 6.6, 10.2, d + 13.6, 0, C.steel);
  k.cyl(1.7, 1.9, 2.2, 12, 10.2, d + 14.9, 0, C.steel);
  k.box(1.2, 1, 7.6, 10.2, d + 15.4, 0, C.dark);
  mast(k, 6.6, d + 4, 17);
  funnel(k, 0, d + 4, 9.5, 2.5, 0.08);
  k.box(7, 3, 6, -11, d + 6, 0, C.house);
  k.cyl(1.4, 1.6, 2, 12, -11, d + 8.5, 0, C.steel);
  k.box(1, 0.9, 6, -11, d + 8.8, 0, C.dark);
  mast(k, -14.6, d + 4, 13);
  // Secondary guns in small houses along each side, light guns above them.
  for (const s of [1, -1]) {
    for (const x of [16, 8.5, -7, -15]) {
      k.box(3.6, 1.8, 2.8, x, d + 3.2, s * 6.6, C.house);
      for (const z of [-0.5, 0.5]) k.rod(0.14, 3.6, 6, x + 3, d + 3.4, s * 6.6 + z, C.steel);
    }
    for (const x of [3, -3]) aaGun(k, x, d + 4.8, s * 5);
    aaGun(k, 38, sheer(f, 0.84) - 0.2, s * 3); aaGun(k, -45, sheer(f, 0.1), s * 3);
    boat(k, -4, d + 5.4, s * 3.6, 8);
  }
  for (const s of [1, -1]) k.box(1.6, 0.5, 0.6, 48, sheer(f, 0.93), s * 1.4, C.dark);
  k.box(7, 0.4, 1.4, -51, d + 0.4, 0, C.steel); // catapult
  rails(k, f, 0.04, 0.76);
  const b = new Kit();
  b.cyl(2.66, 2.68, 1.8, 14, -0.56, d + 10.4, 0, C.white, 0, 0, 0, 0.08);
  b.box(6.5, 0.14, 6.5, 45, sheer(f, 0.9) + 0.02, 0, C.white);
  return {
    hull: k.build(), turret: gunHouse(9.6, 8.2, 3, 3, 0.34, 10), band: b.build(),
    mounts: [{ x: 33, y: sheer(f, 0.8) - 0.2, aft: false }, { x: 21.5, y: d + 2.6, aft: false }, { x: -31, y: d + 0.2, aft: true }],
    funnels: [{ x: -0.8, y: d + 13.8 }], lengthM: f.L, beamM: f.B,
  };
}

/** The gun of a port's battery on its concrete ring. */
export function coastalGun(): { base: THREE.BufferGeometry; gun: THREE.BufferGeometry } {
  const concrete = new THREE.Color('#a19c8c');
  const b = new Kit();
  b.cyl(9.2, 9.8, 1.6, 24, 0, 0.5, 0, concrete);
  b.cyl(6.4, 6.4, 0.5, 20, 0, 1.4, 0, C.dark);
  for (let i = 0; i < 9; i++) { const a = Math.PI * 0.62 + (i / 8) * Math.PI * 0.76; b.box(3.6, 2.4, 1.6, Math.cos(a) * 8.2, 2, Math.sin(a) * 8.2, concrete, 0, 0, -a + Math.PI / 2, 0); }
  b.box(6, 3.2, 5, -12, 1.4, 0, concrete); b.box(0.2, 2, 1.4, -8.95, 1.2, 0, C.dark);
  // The mole beside it: a stone pier out to the berth, bollards, stacked cargo and a crane.
  const z = 19;
  b.box(34, 5, 8, 6, -1.1, z, concrete);
  b.box(34, 0.25, 7.2, 6, 1.45, z, C.wood);
  for (let i = 0; i < 7; i++) for (const s of [1, -1]) b.cyl(0.32, 0.4, 0.9, 8, -8 + i * 5, 1.9, z + s * 3.5, C.dark);
  for (const [x, q, c] of [[-6, -1.4, C.cargo], [-3.2, 1.2, C.wood], [-7.4, 1.6, C.wood], [0.5, -1.7, C.cargo]] as const) b.box(2.2, 1.5, 1.8, x, 2.3, z + q, c);
  b.box(2.6, 4.4, 2.6, 12, 3.7, z, C.steel);
  b.box(3, 1.7, 3, 12, 6.6, z, C.house);
  b.cyl(0.18, 0.3, 15, 6, 17.6, 10.4, z, C.steel, 0, 0, 0, 0.62 - Math.PI / 2);
  return { base: b.build(), gun: gunHouse(6.4, 5, 2.6, 2, 0.26, 8.6) };
}

/** One of the heavy guns of a home port: a long barrel in an armoured house behind a concrete parapet. */
export function homeGun(): { base: THREE.BufferGeometry; gun: THREE.BufferGeometry } {
  const concrete = new THREE.Color('#a19c8c');
  const b = new Kit();
  b.cyl(9.6, 10.4, 2.4, 24, 0, 0.4, 0, concrete);
  b.cyl(6.6, 6.6, 0.5, 20, 0, 1.8, 0, C.dark);
  for (let i = 0; i < 11; i++) { const a = -Math.PI * 0.42 + (i / 10) * Math.PI * 0.84; b.box(2.7, 2, 1.8, Math.cos(a) * 8.9, 2.4, Math.sin(a) * 8.9, concrete, 0, 0, -a + Math.PI / 2, 0); }
  b.box(5.4, 3, 7, -11.6, 1.2, 0, concrete); b.box(0.2, 1.9, 1.6, -8.85, 1.1, 0, C.dark);
  return { base: b.build(), gun: gunHouse(9.4, 7.4, 3.8, 1, 0.46, 14) };
}

const cache = new Map<string, ShipModel>();
export function shipModel(id: string): ShipModel {
  let m = cache.get(id);
  if (!m) cache.set(id, (m = id === 'battleship' ? battleship() : id === 'destroyer' ? destroyer() : id === 'merchant_ship' ? merchantShip() : supplyShip()));
  return m;
}
