import * as THREE from 'three';
import { trs } from '../instancing';
import { cylGeo, Kit, sphereGeo } from '../modelKit';

/**
 * The ships, built in code (docs/V6_DESIGN.md 11): a lofted hull, superstructures out of plates and tubes, turrets that train by themselves.
 * Own designs after the ships of the war years, no named one. Model space: +x the bow, y up from the waterline, +z starboard; metres.
 */
export interface ShipModel {
  readonly hull: THREE.BufferGeometry;
  /** The hull without its small parts (ports, rails, vents, rafts): for the zooms where none of them is a pixel. */
  readonly far: THREE.BufferGeometry;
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
  roof: new THREE.Color('#5d6463'), rust: new THREE.Color('#6d4c3a'), cargo: new THREE.Color('#7b7a4f'), canvas: new THREE.Color('#8d8a68'), white: new THREE.Color('#c9c7b8'),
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
  const N = fine ? 26 : 13;
  const ring = (t: number): { x: number; deck: number; h: number; water: number } => {
    const b = (f.B / 2) * halfBeam(f, t);
    return { x: (t - 0.5) * f.L, deck: b, h: sheer(f, t), water: b * (t > 0.7 ? 1 - 0.45 * ((t - 0.7) / 0.3) : 0.96) };
  };
  const st: ReturnType<typeof ring>[] = [];
  for (let i = 0; i <= N; i++) st.push(ring(i / N));
  // The plan of one side at height y: the stem leans forward with it.
  const P = (r: (typeof st)[number], y: number, z: number): number[] => [r.x + (y / f.bow) * (r.x > f.L * 0.42 ? f.L * 0.018 : 0), y, z];
  for (const s of [1, -1]) {
    const at = (r: (typeof st)[number], u: number): number[] => P(r, 0.45 + (r.h - 0.45) * u, s * (r.water + (r.deck - r.water) * (0.55 * u * u + 0.45 * u)));
    sheet(k, st.map((r) => [P(r, -3, s * r.water * 0.9), P(r, 0.45, s * r.water)]), C.boot, s < 0);
    sheet(k, st.map((r) => (fine ? [0, 0.3, 0.6, 0.85, 1] : [0, 0.6, 1]).map((u) => at(r, u))), C.hull, s < 0);
    // the rubbing strake and the rim of the bulwark
    sheet(k, st.map((r) => { const [x, y, z] = at(r, 1); return [[x, y - 0.32, z + s * 0.1], [x, y + 0.05, z + s * 0.1], [x, y + 0.05, z - s * 0.12]]; }), C.steel, s < 0);
    // ports along the side, below the deck
    if (fine) for (let t = 0.2; t < 0.74; t += 2.6 / f.L) { const r = ring(t); const [x, y, z] = at(r, 0.66); k.geo(PANE, trs(x, y, z + s * 0.06, 0, s > 0 ? 0 : Math.PI, 0, 0.36, 0.36, 1), C.glass); }
  }
  sheet(k, st.map((r) => { const x = P(r, r.h, 0)[0]; return [[x, r.h - 0.25, -r.deck], [x, r.h - 0.25, r.deck]]; }), C.deck, true);
  const a = st[0];
  sheet(k, [[[a.x, -3, -a.water], [a.x, -3, a.water]], [[a.x, a.h, -a.deck], [a.x, a.h, a.deck]]], C.hull, false);
}

/** Smooth-shaded copy of a grid of points (rows along the hull). */
function sheet(k: Kit, rows: readonly (readonly number[])[][], c: THREE.Color, flip: boolean): void {
  const n = rows[0].length;
  const idx: number[] = [];
  for (let a = 0; a + 1 < rows.length; a++) for (let i = 0; i + 1 < n; i++) {
    const [p, q, u, v] = [a * n + i, a * n + i + 1, (a + 1) * n + i, (a + 1) * n + i + 1];
    if (flip) idx.push(p, q, u, q, v, u); else idx.push(p, u, q, q, u, v);
  }
  const g = new THREE.BufferGeometry();
  g.setAttribute('position', new THREE.Float32BufferAttribute(rows.flat().flat(), 3));
  g.setIndex(idx);
  g.computeVertexNormals();
  k.geo(g.toNonIndexed(), new THREE.Matrix4(), c);
  g.dispose();
}

/** Building the near model: with the small parts (shipModel builds each ship twice). */
let fine = true;

const PANE = new THREE.PlaneGeometry(1, 1).toNonIndexed();
/** Rows of small panes (ports, windows) this far apart, and how high above the floor of their deck. */
const PORT = { gap: 1.55, size: 0.42, deckH: 2.6, up: 0.35 } as const;

/**
 * One storey (or more) of the superstructure: walls with rounded corners, a lip of deck over them, a row of ports to every deck.
 * Same size and place as the box it stands for (w along the ship, h up, d across; centre x, y).
 */
function house(k: Kit, w: number, h: number, d: number, x: number, y: number, c: THREE.Color): void {
  const r = Math.min(w, d) * 0.2;
  const plan: [number, number][] = [];
  for (const [cx, cz, a0] of [[1, 1, 0], [-1, 1, 1], [-1, -1, 2], [1, -1, 3]] as const) for (let i = 0; i <= 3; i++) {
    const a = (a0 + i / 3) * (Math.PI / 2);
    plan.push([cx * (w / 2 - r) + Math.cos(a) * r, cz * (d / 2 - r) + Math.sin(a) * r]);
  }
  plan.push(plan[0]);
  const wall = (y0: number, y1: number, out: number, col: THREE.Color): void => sheet(k, [y0, y1].map((q) => plan.map(([px, pz]) => [x + px * (1 + (2 * out) / w), q, pz * (1 + (2 * out) / d)])), col, false);
  const lid = (q: number, out: number, col: THREE.Color): void => {
    const pos: number[] = [];
    for (let i = 0; i + 1 < plan.length; i++) for (const [px, pz] of [[0, 0], plan[i + 1], plan[i]]) pos.push(x + px * (1 + (2 * out) / w), q, pz * (1 + (2 * out) / d));
    const g = new THREE.BufferGeometry();
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3));
    g.computeVertexNormals();
    k.geo(g, new THREE.Matrix4(), col);
    g.dispose();
  };
  const top = y + h / 2;
  wall(y - h / 2, top - 0.16, 0, c);
  wall(top - 0.16, top, 0.22, C.steel);
  lid(top, 0.22, C.roof);
  if (!fine) return;
  const decks = Math.max(1, Math.round(h / PORT.deckH));
  for (let i = 0; i < decks; i++) {
    const py = y - h / 2 + ((i + 0.5) * h) / decks + PORT.up * 0.5;
    const along = Math.floor((w - 2 * r) / PORT.gap);
    for (let n = 0; n <= along; n++) for (const s of [1, -1]) k.geo(PANE, trs(x + (n - along / 2) * PORT.gap, py, s * (d / 2 + 0.02), 0, s > 0 ? 0 : Math.PI, 0, PORT.size, PORT.size, 1), C.glass);
    const across = Math.floor((d - 2 * r) / PORT.gap);
    for (let n = 0; n <= across; n++) for (const s of [1, -1]) k.geo(PANE, trs(x + s * (w / 2 + 0.02), py, (n - across / 2) * PORT.gap, 0, (s * Math.PI) / 2, 0, PORT.size, PORT.size, 1), C.glass);
  }
}

/** Odds and ends of a deck: a cowl ventilator, a raft in its cradle, a winch, a coil of cable. */
const vent = (k: Kit, x: number, y: number, z: number, h = 1.5): void => {
  if (!fine) return;
  k.cyl(0.22, 0.26, h, 8, x, y + h / 2, z, C.house);
  k.geo(sphereGeo(0.42, 8, 6), trs(x + 0.12, y + h, z), C.house);
  k.geo(cylGeo(0.34, 0.34, 8), trs(x + 0.44, y + h, z, 0, 0, -Math.PI / 2, 1, 0.06, 1), C.dark);
};
const raft = (k: Kit, x: number, y: number, z: number): void => {
  if (!fine) return;
  k.box(2.4, 0.4, 1.3, x, y, z, C.canvas, 0, 0.35 * Math.sign(z)); k.box(1.8, 0.42, 0.7, x, y + 0.02, z, C.dark, 0, 0.35 * Math.sign(z));
};
const winch = (k: Kit, x: number, y: number, z: number): void => {
  if (!fine) return;
  k.wheel(0.42, 1.5, 10, x, y + 0.5, z, C.steel); k.box(0.7, 0.6, 0.3, x, y + 0.3, z + 0.9, C.dark); k.box(0.7, 0.6, 0.3, x, y + 0.3, z - 0.9, C.dark);
};
/** Anchor gear of a foredeck round x: capstans, the two chains out to the hawse. */
const anchors = (k: Kit, f: Form, x: number): void => {
  if (!fine) return;
  const y = sheer(f, x / f.L + 0.5) - 0.25;
  for (const s of [1, -1]) {
    k.cyl(0.4, 0.5, 0.7, 10, x, y + 0.35, s * 0.9, C.steel);
    k.box(f.L * 0.07, 0.12, 0.2, x + f.L * 0.035, y + 0.14, s * 0.95, C.dark);
  }
};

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
  if (!fine) return;
  for (let i = 0; i < 16; i++) {
    const t0 = from + ((to - from) * i) / 16;
    const t = t0 + (to - from) / 32;
    const b = (f.B / 2) * halfBeam(f, t) - 0.15;
    for (const s of [1, -1]) k.box(((to - from) * f.L) / 16 - 0.1, 0.08, 0.08, (t - 0.5) * f.L, sheer(f, t) + 0.75, s * b, C.light);
  }
};
const aaGun = (k: Kit, x: number, y: number, z: number): void => {
  if (!fine) return;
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

function supplyShip(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 58, B: 10, bow: 7.2, mid: 4.2, stern: 5.2, fine: 0.24, full: 0.2, transom: 0.6 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(10, 1.6, 9, 23, sheer(f, 0.9) - 0.7, 0, C.hull); // forecastle
  // Bridge and engine house aft of the middle, the funnel behind it.
  house(k, 12, 3, 8, -8, d + 1.3, C.house);
  house(k, 9, 2.6, 7.2, -7.5, d + 4, C.white);
  house(k, 5, 2.4, 7.6, -5, d + 6.4, C.house);
  k.box(0.2, 0.9, 6.6, -2.45, d + 6.8, 0, C.glass);
  funnel(k, -11.5, d + 5, 5, 1.3);
  for (const s of [1, -1]) boat(k, -10, d + 3.6, s * 4.6);
  house(k, 6, 2, 8, -23, sheer(f, 0.1) + 0.6, C.house);
  mast(k, 6, d, 12);
  mast(k, -18, d, 10);
  for (const [x, r] of [[6, 1], [6, -1], [-18, -1]] as const) k.rod(0.16, 9, 5, x + r * 4, d + 5, 0, C.dark);
  // Holds with their cargo, trucks lashed on the deck forward.
  for (const x of [12, 1.5]) { k.box(7, 0.9, 6, x, d + 0.2, 0, C.steel); k.box(6.4, 0.5, 5.4, x, d + 0.85, 0, C.canvas); }
  k.box(3, 1.4, 2.2, 13, d + 1.8, 1.3, C.cargo); k.box(2.4, 1.2, 2, 10.4, d + 1.7, -1.4, C.wood); k.box(2.2, 1.6, 2.4, 1, d + 1.9, 0.8, C.cargo);
  for (const z of [2.4, -2.4]) { k.box(4.4, 1.5, 1.9, -17 + 0.2, d + 1, z, C.cargo); k.box(1.4, 1.5, 1.9, -13.8, d + 0.95, z, C.steel); }
  for (const s of [1, -1]) { vent(k, -15.5, d, s * 2.6); vent(k, 5, d, s * 3.4, 1.2); raft(k, -4.6, d + 3.2, s * 4.3); }
  winch(k, 8.6, d - 0.1, 0); winch(k, -20.2, d, 0); anchors(k, f, 25.5);
  aaGun(k, 21, sheer(f, 0.88) + 0.2, 0);
  aaGun(k, -23, sheer(f, 0.1) + 1.6, 0);
  rails(k, f, 0.06, 0.8);
  const b = new Kit();
  b.cyl(1.42, 1.45, 1.3, 12, -11.9, d + 8.2, 0, C.white, 0, 0, 0, 0.12);
  b.box(4.4, 0.12, 4.4, 22, sheer(f, 0.9) + 0.16, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: -12.2, y: d + 10.4 }], lengthM: f.L, beamM: f.B };
}

/** A freighter: bridge amidships, long holds under derricks fore and aft, crates and drums on deck. */
function merchantShip(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 66, B: 11, bow: 7, mid: 4, stern: 5.4, fine: 0.22, full: 0.2, transom: 0.55 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(9, 1.5, 9.6, 27, sheer(f, 0.91) - 0.6, 0, C.rust);
  k.box(8, 1.6, 9, -28, sheer(f, 0.08) - 0.2, 0, C.rust);
  house(k, 11, 3, 9, 0, d + 1.3, C.white);
  house(k, 8, 2.6, 8, 0.4, d + 4, C.white);
  house(k, 4.4, 2.3, 8.6, 2, d + 6.4, C.wood);
  k.box(0.2, 0.9, 7.4, 4.25, d + 6.8, 0, C.glass);
  funnel(k, -4, d + 5, 5.4, 1.5);
  for (const s of [1, -1]) boat(k, -2.5, d + 3.6, s * 5);
  for (const x of [14.5, -14.5]) {
    mast(k, x, d, 13);
    for (const r of [1, -1]) k.rod(0.17, 10, 5, x + r * 4.4, d + 5.4, 0, C.dark);
  }
  for (const x of [20, 9.5, -9.8, -20]) { k.box(7, 0.9, 6.6, x, d + 0.2, 0, C.steel); k.box(6.4, 0.5, 6, x, d + 0.85, 0, C.canvas); }
  k.box(2.6, 1.8, 2.4, 20.6, d + 2, 1.2, C.wood); k.box(2.2, 1.4, 2, 18.2, d + 1.8, -1.4, C.cargo); k.box(3, 1.6, 2.4, -20.4, d + 1.9, -0.8, C.cargo); k.box(2, 2, 2, -18, d + 2.1, 1.6, C.wood);
  for (const s of [1, -1]) { vent(k, -6.6, d, s * 3); vent(k, 6.4, d, s * 3.4, 1.2); raft(k, 4.6, d + 3.2, s * 4.6); }
  winch(k, 12.4, d - 0.1, 0); winch(k, -12.6, d - 0.1, 0); anchors(k, f, 29.5);
  for (let i = 0; i < 6; i++) k.cyl(0.5, 0.5, 1.2, 8, 7.4 + (i % 3) * 1.2, d + 1.7, 1 + Math.floor(i / 3) * 1.2, C.rust);
  rails(k, f, 0.06, 0.8);
  const b = new Kit();
  b.cyl(1.62, 1.65, 1.5, 12, -4.45, d + 8.4, 0, C.white, 0, 0, 0, 0.12);
  b.box(4.4, 0.12, 4.4, 26.5, sheer(f, 0.9) + 0.24, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: -4.7, y: d + 10.8 }], lengthM: f.L, beamM: f.B };
}

function destroyer(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 76, B: 8.6, bow: 6.6, mid: 3.4, stern: 2.9, fine: 0.4, full: 0.3, transom: 0.55 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  house(k, 17, 2.2, 6.2, 17, d + 1, C.hull);
  house(k, 9, 2.6, 5.6, 12, d + 3.3, C.house);
  house(k, 5.4, 2.3, 5, 12.6, d + 5.7, C.light);
  k.box(0.2, 0.8, 4.4, 15.35, d + 6.1, 0, C.glass);
  k.cyl(1.1, 1.2, 1.4, 10, 11.5, d + 7.5, 0, C.steel);
  mast(k, 8.5, d + 2, 13);
  funnel(k, 3.5, d, 6.2, 1.5, 0.16);
  funnel(k, -6, d, 5.8, 1.5, 0.16);
  k.box(8, 1.4, 4.6, -1, d + 0.5, 0, C.house);
  for (const s of [1, -1]) { vent(k, 0.9, d + 1.1, s * 1.7, 1.1); vent(k, -8.6, d - 0.2, s * 1.9, 1.1); raft(k, 1.2, d + 1.5, s * 2.8); raft(k, -14.8, d + 0.6, s * 3); }
  anchors(k, f, 31.5);
  // Torpedo tubes in fours on the centre line, depth charges aft.
  for (const x of [-1.6, -11.5]) for (let i = 0; i < 4; i++) k.rod(0.32, 6.4, 7, x, d + 1.5 + (x < -5 ? -0.4 : 0.2), (i - 1.5) * 0.75, C.dark);
  house(k, 7, 2.1, 4.8, -19, d + 0.8, C.house);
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

function battleship(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 112, B: 17, bow: 8.6, mid: 5.2, stern: 4.6, fine: 0.38, full: 0.32, transom: 0.4 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  // Belt armour, main deckhouse.
  for (const s of [1, -1]) k.box(58, 1.6, 0.5, -2, 1.9, s * 8.45, C.steel);
  house(k, 44, 2.8, 11, -3, d + 1.1, C.house);
  house(k, 30, 2.4, 9, -2, d + 3.6, C.hull);
  // The tower: bridges one over the other, the director on top.
  house(k, 9, 3, 8, 11, d + 6.2, C.house);
  house(k, 7, 3, 6.6, 10.6, d + 9.1, C.light);
  k.box(0.2, 0.9, 6, 14.15, d + 9.6, 0, C.glass);
  house(k, 5.4, 3, 5.4, 10.2, d + 12, C.house);
  k.box(6.6, 0.5, 6.6, 10.2, d + 13.6, 0, C.steel);
  k.cyl(1.7, 1.9, 2.2, 12, 10.2, d + 14.9, 0, C.steel);
  k.box(1.2, 1, 7.6, 10.2, d + 15.4, 0, C.dark);
  mast(k, 6.6, d + 4, 17);
  funnel(k, 0, d + 4, 9.5, 2.5, 0.08);
  house(k, 7, 3, 6, -11, d + 6, C.house);
  k.cyl(1.4, 1.6, 2, 12, -11, d + 8.5, 0, C.steel);
  k.box(1, 0.9, 6, -11, d + 8.8, 0, C.dark);
  mast(k, -14.6, d + 4, 13);
  for (const s of [1, -1]) { for (const x of [5, -5.4, -8.6]) vent(k, x, d + 4.7, s * 3.1, 1.3); for (const x of [-18, -20.6, 19]) raft(k, x, d + 2.9, s * 4.2); }
  anchors(k, f, 46);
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

/** A submarine: a slim pressure hull with a flat casing, the tower amidships, one gun; at sea only the tower and a line of the casing show. */
function submarine(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 62, B: 6, bow: 2.6, mid: 1.7, stern: 1.2, fine: 0.42, full: 0.42, transom: 0.12 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  k.box(48, 0.35, 2.4, 0, d + 0.1, 0, C.steel);
  // The tower with its open bridge, periscopes, wireless mast.
  house(k, 8.5, 2.6, 2.8, 2, d + 1.4, C.house);
  house(k, 5, 1.8, 2.3, 2.6, d + 3.5, C.house);
  k.box(0.15, 0.6, 1.8, 5.15, d + 3.7, 0, C.glass);
  k.cyl(0.14, 0.18, 3.6, 6, 1.6, d + 6, 0, C.dark); k.cyl(0.1, 0.12, 4.6, 6, 0.6, d + 6.4, 0, C.dark);
  for (const s of [1, -1]) {
    k.box(3.4, 0.2, 2, 22, d - 0.5, s * 2.9, C.steel); // planes at the bow
    for (let i = 0; i < 9; i++) if (fine) k.box(1.1, 0.12, 0.3, -20 + i * 2.1, d + 0.02, s * 1.5, C.dark);
  }
  k.rod(0.12, 5, 6, 13.5, d + 1.7, 0, C.steel, 0); k.box(1.4, 1, 1, 11.4, d + 1, 0, C.house);
  aaGun(k, -3.4, d + 0.6, 0);
  rails(k, f, 0.3, 0.72);
  const b = new Kit();
  b.box(4.9, 0.5, 2.5, 2.6, d + 4.2, 0, C.white);
  b.box(3, 0.1, 2.2, 20, d + 0.36, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [], lengthM: f.L, beamM: f.B };
}

/** A carrier: a long flat deck over the hull, the island to starboard, light guns in galleries along the sides. */
function carrier(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 130, B: 17, bow: 5.6, mid: 4.6, stern: 4.6, fine: 0.34, full: 0.28, transom: 0.6 };
  const k = new Kit();
  hull(k, f);
  const d = 6.2;
  // The hangar, and the deck laid over it: planked, with its lines, lifts and arrester wires.
  k.box(104, 2.2, 14.4, -5, 4.9, 0, C.hull);
  if (fine) for (let i = 0; i < 9; i++) for (const s of [1, -1]) k.box(6.4, 1.3, 0.12, -47 + i * 10.6, 4.9, s * 7.26, C.dark);
  k.box(132, 0.5, 20, 0, d, 0, C.deck);
  for (const s of [1, -1]) k.box(131, 0.55, 0.35, 0, d - 0.02, s * 10, C.steel);
  for (let i = 0; i < 12; i++) k.box(5.4, 0.04, 0.45, -58 + i * 10.4, d + 0.27, 0, C.white);
  for (const s of [1, -1]) k.box(118, 0.04, 0.22, -2, d + 0.27, s * 7.8, C.white);
  for (const x of [33, -14]) { k.box(11, 0.06, 10.4, x, d + 0.26, 0, C.steel); k.box(10.4, 0.07, 9.8, x, d + 0.27, 0, C.wood); }
  if (fine) for (let i = 0; i < 6; i++) k.box(0.12, 0.1, 17, -56 + i * 3.6, d + 0.32, 0, C.dark);
  // The island to starboard: bridge, funnel, mast with its aerials.
  const q = k.child(trs(8, d, 8.2));
  house(q, 20, 3.4, 3.6, 0, 1.9, C.house);
  house(q, 9, 2.8, 3.4, 4.4, 5, C.light);
  house(q, 5, 2.2, 3, 5.2, 7.5, C.house);
  q.box(0.2, 0.8, 2.6, 7.75, 7.8, 0, C.glass);
  funnel(q, -4, 3.4, 6.6, 1.7, 0.1);
  mast(q, 1.4, 6, 11);
  q.box(0.3, 2.2, 4.2, 1.4, 15.4, 0, C.dark);
  for (const s of [1, -1]) for (const x of [44, 26, -26, -44]) { k.box(6, 0.3, 2.2, x, d - 1.1, s * 10.6, C.steel); aaGun(k, x + 1.4, d - 1, s * 10.7); aaGun(k, x - 1.4, d - 1, s * 10.7); }
  for (const s of [1, -1]) boat(k, -58, 4, s * 7.4, 6);
  const b = new Kit();
  b.box(8, 0.06, 8, 55, d + 0.29, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: 3.4, y: d + 9.4 }], lengthM: f.L, beamM: 20 };
}

/** A troop ship: a tall slab of cabins amidships, landing craft slung in davits all along both sides and more of them on the hatches. */
function troopShip(): Omit<ShipModel, 'far'> {
  const f: Form = { L: 84, B: 13, bow: 8, mid: 5, stern: 5.6, fine: 0.26, full: 0.22, transom: 0.5 };
  const k = new Kit();
  hull(k, f);
  const d = sheer(f, 0.5);
  house(k, 34, 3, 9.6, -1, d + 1.3, C.house);
  house(k, 26, 2.7, 8.6, -1, d + 4.1, C.house);
  house(k, 8, 2.6, 8.4, 9, d + 6.7, C.light);
  house(k, 5.6, 2.3, 9.4, 9.6, d + 9.1, C.house);
  k.box(0.2, 0.9, 8, 12.45, d + 9.5, 0, C.glass);
  funnel(k, -2, d + 5.4, 7, 1.9);
  for (const x of [24, -25]) {
    mast(k, x, sheer(f, x / f.L + 0.5) - 0.2, 14);
    for (const r of [1, -1]) k.rod(0.18, 9, 5, x + r * 4, d + 5.6, 0, C.dark);
  }
  // Her craft: three to a side in the davits, one on each hatch.
  const craft = (x: number, y: number, z: number): void => { k.box(9.4, 1.5, 2.9, x, y, z, C.steel); k.box(7.4, 0.3, 2.2, x - 0.4, y + 0.72, z, C.dark); k.box(0.3, 1.9, 2.9, x + 4.8, y + 0.2, z, C.light); };
  for (const s of [1, -1]) for (const x of [11.5, 0, -11.5]) {
    craft(x, d + 3.6, s * 6.3);
    if (fine) for (const e of [3.4, -3.4]) { k.box(0.3, 4.2, 0.3, x + e, d + 3.4, s * 4.75, C.dark); k.box(0.3, 0.3, 2, x + e, d + 5.5, s * 5.6, C.dark); }
  }
  for (const x of [28.5, 19.4, -20, -29.6]) { const y = sheer(f, x / f.L + 0.5); k.box(8, 0.9, 7, x, y + 0.2, 0, C.steel); craft(x, y + 1.5, 0); }
  for (const s of [1, -1]) { vent(k, -8, d + 5.4, s * 2.6); vent(k, 4, d + 5.4, s * 2.6, 1.2); raft(k, -11, d + 5.7, s * 2.8); raft(k, -14.4, d + 3, s * 2.6); }
  anchors(k, f, 37);
  aaGun(k, 34.4, sheer(f, 0.91) - 0.1, 0);
  aaGun(k, -36, sheer(f, 0.07) - 0.1, 0);
  for (const s of [1, -1]) aaGun(k, -13, d + 5.4, s * 2.8);
  rails(k, f, 0.05, 0.78);
  const b = new Kit();
  b.cyl(2.03, 2.06, 1.7, 14, -2.6, d + 10, 0, C.white, 0, 0, 0, 0.12);
  b.box(4.6, 0.12, 4.6, 36.4, sheer(f, 0.93) + 0.02, 0, C.white);
  return { hull: k.build(), turret: null, mounts: [], band: b.build(), funnels: [{ x: -2.9, y: d + 13 }], lengthM: f.L, beamM: f.B };
}

/** A landing craft with what it carries: a squad, helmet by helmet, or a vehicle under canvas; and the panel in the side's colour at its stern. */
export function landingCraft(): { foot: THREE.BufferGeometry; wheels: THREE.BufferGeometry; band: THREE.BufferGeometry } {
  const shell = (): Kit => {
    const k = new Kit();
    // (the floor lies above the foam she makes)
    k.box(11.4, 1.1, 3.6, 0.1, 0.55, 0, C.dark);
    for (const s of [1, -1]) { k.box(11.6, 1.9, 0.3, 0.2, 0.9, s * 1.9, C.steel); k.box(11.6, 0.18, 0.5, 0.2, 1.9, s * 1.9, C.hull); }
    // the ramp, leaning forward, and the engine box with the man at the wheel
    k.box(0.3, 2.5, 3.6, 6.2, 1.2, 0, C.hull, 0, 0, 0, -0.3);
    k.box(2.6, 1.5, 3.5, -4.4, 1.1, 0, C.hull);
    k.box(1.2, 1.1, 1.2, -4, 2.3, 0.8, C.house);
    k.geo(sphereGeo(0.3, 8, 6), trs(-4.9, 2.4, -0.6), C.cargo);
    return k;
  };
  const a = shell();
  for (let i = 0; i < 5; i++) for (const z of [-1.1, 0, 1.1]) { const x = 3.9 - i * 1.4 + (z === 0 ? 0.4 : 0); a.box(0.5, 0.9, 0.6, x, 1.5, z, C.canvas); a.geo(sphereGeo(0.32, 8, 6), trs(x, 2.15, z), C.cargo); }
  const b = shell();
  b.box(6, 1.4, 2.6, 1.2, 1.8, 0, C.cargo); b.box(3, 1, 2, 0.6, 2.9, 0, C.canvas); b.rod(0.12, 3.4, 6, 3.6, 2.9, 0, C.dark);
  const c = new Kit();
  c.box(0.2, 0.9, 2.6, -5.8, 1.5, 0, C.white); c.box(1.4, 0.1, 1.4, -5, 1.9, -0.7, C.white);
  return { foot: a.build(), wheels: b.build(), band: c.build() };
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

const BUILD: Readonly<Record<string, () => Omit<ShipModel, 'far'>>> = { battleship, carrier, submarine, destroyer, merchant_ship: merchantShip, supply_ship: supplyShip, troop_ship: troopShip };
const cache = new Map<string, ShipModel>();
export function shipModel(id: string): ShipModel {
  let m = cache.get(id);
  if (!m) {
    const build = BUILD[id] ?? supplyShip;
    fine = false;
    const { hull: far, turret, band } = build();
    turret?.dispose();
    band.dispose();
    fine = true;
    cache.set(id, (m = { ...build(), far }));
  }
  return m;
}
