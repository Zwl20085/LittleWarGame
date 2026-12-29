import * as THREE from 'three';
import { RAIL_GUNS } from '../sim/railGunTable';
import { trs } from './instancing';
import { cylGeo, Kit, paint as armyPaint } from './modelKit';
import { GAUGE_M, RAIL_TOP_M } from './trains/trackGeometry';

/**
 * The three railway guns, built in code like the ships and the aircraft (own designs after the guns of the war years). Metres as they are
 * drawn, +x the way the gun points, y up from the rail tops, the middle of the carriage at x 0. The mounting turns on the carriage, which stays
 * on the rails; the barrel is a part of its own that is raised about its trunnions; its length and how far it is raised follow from where the sim has the muzzle (railGunTable.ts muzzleM, muzzleUpM).
 */
export interface RailGunModel {
  readonly carriage: THREE.BufferGeometry;
  readonly barrel: THREE.BufferGeometry;
  /** What turns on the carriage, about its middle: the ring, the cheeks that carry the trunnions, the crew's platforms. */
  readonly mount: THREE.BufferGeometry;
  /** Trunnions (x, y) on the mounting, and the barrel's angle when it fires and when it travels (rad). */
  readonly pivot: readonly [number, number];
  readonly raised: number;
  readonly low: number;
  /** Half the way between the middles of its bogies (m). */
  readonly baseM: number;
  readonly widthM: number;
  /** How far the barrel runs back (m). */
  readonly recoilM: number;
}

const C = {
  steel: new THREE.Color('#4b504f'), dark: new THREE.Color('#2b2e2d'), wheel: new THREE.Color('#35383a'), rim: new THREE.Color('#77746c'), plank: new THREE.Color('#7d6c4f'),
  shell: new THREE.Color('#9b7a3a'), canvas: new THREE.Color('#8d8a68'),
};
const WHEEL_R = 0.78;
/** Brighter than the vehicles' paint: these are large dark shapes, and nothing is painted on them. */
const paint = (shade = 1): [THREE.Color, number] => armyPaint(shade * 1.6);

/** A bogie of `axles` axles in the middle of x, `z` off the centre line; returns nothing: its top is at 1.9 m. */
function bogie(k: Kit, x: number, z: number, axles: number, pitch = 2): void {
  const [pc, pt] = paint(0.85);
  const len = (axles - 1) * pitch + 1.9;
  for (let i = 0; i < axles; i++) {
    const wx = x + (i - (axles - 1) / 2) * pitch;
    for (const s of [-1, 1]) {
      k.wheel(WHEEL_R, 0.22, 14, wx, WHEEL_R, z + (s * GAUGE_M) / 2, C.wheel);
      k.wheel(WHEEL_R * 0.72, 0.28, 12, wx, WHEEL_R, z + (s * GAUGE_M) / 2 + s * 0.02, C.rim);
      k.box(0.6, 0.55, 0.3, wx, WHEEL_R, z + s * (GAUGE_M / 2 + 0.42), C.dark);
    }
    k.wheel(0.12, GAUGE_M, 6, wx, WHEEL_R, z, C.dark);
  }
  for (const s of [-1, 1]) {
    k.box(len, 0.5, 0.18, x, WHEEL_R + 0.42, z + s * (GAUGE_M / 2 + 0.36), pc, pt);
    for (let i = 0; i + 1 < axles; i++) k.box(pitch * 0.55, 0.16, 0.2, x + (i - (axles - 2) / 2) * pitch, WHEEL_R + 0.02, z + s * (GAUGE_M / 2 + 0.38), C.dark);
  }
  k.box(len - 0.6, 0.45, GAUGE_M * 0.95, x, WHEEL_R + 0.75, z, C.steel);
}

const rail = (k: Kit, x0: number, x1: number, y: number, z: number): void => {
  const n = Math.max(1, Math.round((x1 - x0) / 1.7));
  for (let i = 0; i <= n; i++) k.box(0.07, 1.0, 0.07, x0 + ((x1 - x0) * i) / n, y + 0.5, z, C.steel);
  for (const h of [0.55, 1.0]) k.box(x1 - x0, 0.07, 0.07, (x0 + x1) / 2, y + h, z, C.steel);
};
const buffers = (k: Kit, x: number, y: number): void => {
  const s = Math.sign(x);
  k.box(0.25, 0.6, 2.9, x, y, 0, C.dark);
  for (const z of [-0.95, 0.95]) { k.rod(0.14, 0.7, 8, x + s * 0.4, y, z, C.steel); k.rod(0.34, 0.12, 12, x + s * 0.76, y, z, C.rim); }
};
/** A side girder that is deep in the middle and drawn up over the bogies: points (x, y) of the lower edge, straight above. */
function girder(k: Kit, low: readonly (readonly [number, number])[], top: readonly (readonly [number, number])[], z: number, thick: number, shade: number): void {
  const sh = new THREE.Shape();
  low.forEach(([x, y], i) => (i ? sh.lineTo(x, y) : sh.moveTo(x, y)));
  for (const [x, y] of [...top].reverse()) sh.lineTo(x, y);
  const g = new THREE.ExtrudeGeometry(sh, { depth: thick, bevelEnabled: false }).toNonIndexed();
  const [pc, pt] = paint(shade);
  k.geo(g, trs(0, 0, z - thick / 2), pc, pt);
  g.dispose();
  // stiffeners down the outer face
  const x0 = Math.max(low[0][0], top[0][0]) + 0.8;
  const x1 = Math.min(low[low.length - 1][0], top[top.length - 1][0]) - 0.8;
  const at = (l: readonly (readonly [number, number])[], x: number): number => { for (let i = 1; i < l.length; i++) if (x <= l[i][0]) { const [a, b] = [l[i - 1], l[i]]; return a[1] + ((b[1] - a[1]) * (x - a[0])) / Math.max(1e-6, b[0] - a[0]); } return l[l.length - 1][1]; };
  const n = Math.round((x1 - x0) / 1.8);
  for (let i = 0; i <= n; i++) {
    const x = x0 + ((x1 - x0) * i) / n;
    const y0 = at(low, x);
    const y1 = at(top, x);
    k.box(0.12, y1 - y0, 0.14, x, (y0 + y1) / 2, z + Math.sign(z) * (thick / 2 + 0.05), pc.clone().multiplyScalar(0.8), pt * 0.8);
  }
}

/** The tube along +x from the trunnions: steps down toward the muzzle; the breech behind them. */
function tube(len: number, r: number, back: number): Kit {
  const k = new Kit();
  const [pc, pt] = paint(0.92);
  const part = (x0: number, x1: number, a: number, b: number, c: THREE.Color, t: number, seg = 16): void => k.geo(cylGeo(b, a, seg), trs((x0 + x1) / 2, 0, 0, 0, 0, -Math.PI / 2, 1, x1 - x0, 1), c, t);
  part(-back, len * 0.16, r * 1.75, r * 1.7, pc, pt);
  part(len * 0.16, len * 0.42, r * 1.42, r * 1.32, pc, pt);
  part(len * 0.42, len - 0.02, r * 1.2, r * 0.92, pc, pt);
  part(len * 0.955, len, r * 1.18, r * 1.18, pc, pt);
  part(len - 0.03, len + 0.02, r * 0.6, r * 0.6, C.dark, 0, 12); // the bore
  for (const x of [len * 0.16, len * 0.42]) part(x - r * 0.3, x + r * 0.3, r * 1.82, r * 1.82, C.steel, 0);
  // breech: block, screw and lever
  part(-back - r * 1.5, -back, r * 2.05, r * 2.05, C.steel, 0);
  part(-back - r * 1.9, -back - r * 1.5, r * 1.05, r * 1.15, C.rim, 0, 12);
  k.box(r * 0.3, r * 2.2, r * 0.3, -back - r * 1.8, -r * 0.4, r * 1.2, C.dark, 0, 0.4);
  // cradle and the recoil cylinders over and under
  k.box(len * 0.2, r * 1.5, r * 3.9, len * 0.02, -r * 1.2, 0, C.steel);
  for (const [y, z] of [[r * 2.15, r * 0.8], [r * 2.15, -r * 0.8], [-r * 2.3, 0]] as const) k.geo(cylGeo(r * 0.42, r * 0.42, 10), trs(len * 0.05, y, z, 0, 0, -Math.PI / 2, 1, len * 0.26, 1), C.dark);
  k.geo(cylGeo(r * 0.75, r * 0.75, 12), trs(0, 0, 0, Math.PI / 2, 0, 0, 1, r * 5.2, 1), C.steel);
  return k;
}

const crane = (k: Kit, x: number, y: number, z: number, h: number, dir: number): void => {
  k.cyl(0.16, 0.22, h, 8, x, y + h / 2, z, C.steel);
  k.box(h * 0.8, 0.2, 0.2, x + dir * h * 0.36, y + h, z, C.steel, 0, 0, 0, dir * 0.18);
  k.cyl(0.04, 0.04, h * 0.45, 4, x + dir * h * 0.72, y + h * 0.84, z, C.dark);
  k.box(0.35, 0.35, 0.35, x + dir * h * 0.72, y + h * 0.58, z, C.dark);
};
const shell = (k: Kit, x: number, y: number, z: number, r: number, l: number): void => {
  k.geo(cylGeo(r, r, 10), trs(x, y, z, 0, 0, -Math.PI / 2, 1, l * 0.65, 1), C.shell);
  k.geo(cylGeo(r * 0.12, r, 10), trs(x + l * 0.5, y, z, 0, 0, -Math.PI / 2, 1, l * 0.36, 1), C.steel);
};

/** Light: a coast gun on a flat car, its platforms folded down at the sides, a shield in front of the crew. */
function light(): Omit<RailGunModel, 'raised' | 'barrel' | 'low'> {
  const k = new Kit();
  const [pc, pt] = paint();
  for (const x of [-5.3, 5.3]) bogie(k, x, 0, 2, 2.1);
  k.box(16.6, 0.55, 3.4, 0, 2.15, 0, pc, pt);
  k.box(9, 0.6, 2.2, 0, 1.6, 0, C.steel);
  for (const s of [-1, 1]) { k.box(7.6, 0.14, 1.5, -1.4, 2.35, s * 2.35, C.plank); rail(k, -5, 2.2, 2.4, s * 3.0); }
  for (const x of [-8.3, 8.3]) buffers(k, x, 1.75);
  // the mounting: a ring, two cheeks, a shield with its slot
  const t = new Kit();
  t.cyl(1.55, 1.7, 0.5, 18, 0, 2.65, 0, C.steel);
  for (const s of [-1, 1]) girder(t, [[-1.8, 2.6], [1.8, 2.6]], [[-1.4, 3.6], [-0.7, 4.9], [0.3, 4.9], [1.5, 3.4]], s * 0.95, 0.24, 0.95);
  for (const s of [-1, 1]) t.box(0.12, 2.6, 1.1, 2.1, 3.9, s * 1.35, pc, pt, 0, 0, -0.22);
  t.box(0.12, 0.7, 1.8, 2.32, 2.95, 0, pc, pt, 0, 0, -0.22);
  k.box(2.6, 1.3, 2.4, 6.4, 3.05, 0, pc, pt); k.box(2.8, 0.14, 2.6, 6.4, 3.75, 0, C.steel);
  for (let i = 0; i < 4; i++) shell(k, -6.4, 2.65, -0.9 + i * 0.6, 0.2, 1.5);
  k.box(1.7, 0.9, 2.6, -4.3, 2.85, 0, C.canvas);
  crane(k, -6.9, 2.4, 1.3, 2.6, 1);
  return { carriage: k.build(), mount: t.build(), pivot: [-0.2, 4.4], baseM: 5.3, widthM: 3.6, recoilM: 0.9 };
}

/** Heavy: a long tube on a turntable in the middle of a carriage that hangs between two bogies of five axles. */
function heavy(): Omit<RailGunModel, 'raised' | 'barrel' | 'low'> {
  const k = new Kit();
  const [pc, pt] = paint();
  for (const x of [-9.2, 9.2]) bogie(k, x, 0, 5, 1.75);
  for (const s of [-1, 1]) girder(k, [[-13, 2.6], [-6, 2.4], [-4.6, 1.5], [4.6, 1.5], [6, 2.4], [13, 2.6]], [[-13, 3.5], [-5, 3.4], [5, 3.4], [13, 3.4]], s * 1.55, 0.34, 1);
  k.box(8.4, 0.3, 3.4, 0, 3.4, 0, C.steel);
  k.box(6.4, 0.3, 2.9, 9.7, 3.3, 0, pc, pt); k.box(6.2, 0.3, 2.9, -9.9, 3.4, 0, C.plank);
  k.box(9, 0.25, 2.8, 0, 1.75, 0, C.steel);
  for (const x of [-13.1, 13.1]) buffers(k, x, 2.55);
  for (const s of [-1, 1]) { k.box(9, 0.14, 1.0, -8.6, 3.55, s * 2.15, C.plank); rail(k, -13, -4.4, 3.6, s * 2.6); k.box(8.4, 0.12, 0.9, 8.4, 3.35, s * 2.1, C.plank); rail(k, 4.4, 12.6, 3.4, s * 2.5); }
  // the loading end: shell trolley, hoist, power house in front
  for (let i = 0; i < 3; i++) shell(k, -11, 3.95, -0.8 + i * 0.8, 0.3, 2.3);
  crane(k, -12.4, 3.5, 1.4, 3.8, 1);
  k.box(2.7, 1.7, 2.5, 11, 4.3, 0, pc, pt); k.box(2.9, 0.16, 2.7, 11, 5.2, 0, C.steel); k.cyl(0.2, 0.2, 0.9, 8, 11.6, 5.7, 0.7, C.dark);
  for (const z of [-0.7, 0.7]) k.box(0.05, 0.6, 0.6, 12.38, 4.5, z, C.dark);
  const t = new Kit();
  t.cyl(2.1, 2.3, 0.5, 22, 0, 3.75, 0, C.steel);
  t.box(7.4, 0.3, 3.6, -0.4, 4.1, 0, pc, pt);
  for (const s of [-1, 1]) {
    girder(t, [[-4, 4.1], [3.2, 4.1]], [[-3.6, 5.2], [-2, 6.9], [0.2, 6.9], [2.8, 4.9]], s * 1.45, 0.34, 1);
    t.box(5.6, 0.12, 0.9, -1.2, 5.1, s * 2.1, C.plank); rail(t, -3.9, 1.5, 5.15, s * 2.5);
  }
  for (const s of [-1, 1]) t.geo(cylGeo(0.85, 0.85, 18), trs(-0.9, 6.1, s * 1.7, Math.PI / 2, 0, 0, 1, 0.3, 1), C.steel);
  return { carriage: k.build(), mount: t.build(), pivot: [-0.9, 6.1], baseM: 9.2, widthM: 4.4, recoilM: 1.6 };
}

/** Super-heavy: as high as a house, on four long bogies of the one track, its mounting on a turntable as wide as a road, with galleries, ladders and two shell cranes. */
function superHeavy(): Omit<RailGunModel, 'raised' | 'barrel' | 'low'> {
  const k = new Kit();
  const [pc, pt] = paint();
  for (const x of [-16.4, -7, 7, 16.4]) bogie(k, x, 0, 5, 1.75);
  // the carriage: a deep bearer on either side, cross girders between, the deck
  for (const s of [-1, 1]) {
    girder(k, [[-20.8, 2.2], [-13, 2.0], [13, 2.0], [20.8, 2.2]], [[-20.8, 3.4], [-12, 4.4], [12, 4.4], [20.8, 3.4]], s * 1.9, 0.7, 0.92);
    k.box(11, 0.16, 1.4, -14.4, 4.2, s * 2.9, C.plank); rail(k, -19.6, -9.2, 4.3, s * 3.5);
    k.box(9, 0.16, 1.2, 14.6, 4.2, s * 2.8, C.plank); rail(k, 10.4, 19, 4.3, s * 3.3);
    for (const x of [-13.4, 10.6]) for (let i = 0; i < 6; i++) k.box(0.5, 0.06, 0.4, x, 1.4 + i * 0.5, s * 3.6, C.steel);
  }
  for (const x of [-17, -11, -4, 4, 11, 17]) k.box(1.4, 1.4, 3.4, x, 3.0, 0, C.steel);
  k.box(40, 0.3, 3.8, 0, 4.3, 0, C.plank);
  for (const x of [-20.9, 20.9]) buffers(k, x, 2.5);
  // power house at the front with its lamps, shells and charges on the loading deck, the two cranes over it
  k.box(4.6, 2.2, 4.2, 16.6, 5.5, 0, pc, pt); k.box(4.9, 0.2, 4.6, 16.6, 6.7, 0, C.steel);
  for (const z of [-1.4, 0, 1.4]) k.box(0.06, 0.8, 0.9, 18.93, 5.8, z, C.dark);
  for (const z of [-1.2, 1.2]) k.cyl(0.3, 0.3, 1.0, 10, 15.8, 7.2, z, C.dark);
  for (const z of [-1.1, 0.2]) shell(k, -15.6, 5.0, z, 0.52, 4.2);
  for (let i = 0; i < 3; i++) k.wheel(0.5, 1.2, 12, -13.4 + i * 1.1, 4.95, 1.3, C.canvas);
  for (const s of [-1, 1]) crane(k, -18.8, 4.4, s * 1.7, 5.6, 1);
  // what turns: the table on its ring, two walls with the trunnions, galleries on two levels
  const t = new Kit();
  t.cyl(3.9, 4.2, 0.8, 30, 0, 4.85, 0, C.steel);
  t.box(17, 0.5, 6.4, -0.5, 5.45, 0, pc, pt);
  for (const s of [-1, 1]) {
    girder(t, [[-9, 5.6], [8, 5.6]], [[-8.6, 7.0], [-4.6, 10.6], [-0.2, 10.6], [4.4, 7.6], [8, 6.6]], s * 2.35, 0.6, 1);
    t.box(16, 0.16, 1.4, -0.6, 5.8, s * 3.6, C.plank); rail(t, -8.4, 7.2, 5.9, s * 4.25);
    t.box(8, 0.16, 1.2, -2.6, 8.7, s * 3.2, C.plank); rail(t, -6.5, 1.3, 8.8, s * 3.75);
    for (const dz of [-0.3, 0.3]) t.box(0.1, 3.3, 0.1, 1.6 + dz, 7.3, s * 4.2, C.steel);
    for (let i = 0; i < 6; i++) t.box(0.6, 0.06, 0.1, 1.6, 6.1 + i * 0.5, s * 4.2, C.steel);
    t.geo(cylGeo(1.5, 1.5, 20), trs(-2.4, 9.6, s * 2.75, Math.PI / 2, 0, 0, 1, 0.5, 1), C.steel);
    t.geo(cylGeo(0.7, 0.7, 14), trs(-2.4, 9.6, s * 3.05, Math.PI / 2, 0, 0, 1, 0.3, 1), C.rim);
  }
  return { carriage: k.build(), mount: t.build(), pivot: [-2.4, 9.6], baseM: 12, widthM: 8.6, recoilM: 2.6 };
}

const MAKE: Record<string, { make: () => Omit<RailGunModel, 'raised' | 'barrel' | 'low'>; calibre: number; back: number; low: number }> = {
  rail_gun_light: { make: light, calibre: 0.3, back: 1.9, low: 0.05 },
  rail_gun_heavy: { make: heavy, calibre: 0.46, back: 3.2, low: 0.035 },
  rail_gun_super: { make: superHeavy, calibre: 0.95, back: 5.6, low: 0.03 },
};
const made = new Map<string, RailGunModel>();
export function railGunModel(id: string): RailGunModel {
  let m = made.get(id);
  if (!m) {
    const q = MAKE[id];
    const row = RAIL_GUNS[id]!;
    const base = q.make();
    // (the muzzle stands where the shell of the sim leaves)
    const dx = row.muzzleM - base.pivot[0];
    const dy = row.muzzleUpM - RAIL_TOP_M - base.pivot[1];
    m = { ...base, barrel: tube(Math.hypot(dx, dy), q.calibre, q.back).build(), raised: Math.atan2(dy, dx), low: q.low };
    made.set(id, m);
  }
  return m;
}
