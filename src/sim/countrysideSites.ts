import type { Rng } from './rng';
import type { Building, BuildingKind } from './terrain';
import type { V2 } from './vec';

/**
 * 5.1 countryside building shapes and site layouts (countryside.ts places them). A site is laid
 * out in a local frame: origin p, `u` along the road / rail / river, `n` away from it. Every
 * cluster leaves at least one side open (no closed courtyard: nothing can be trapped inside).
 */

export type ShapeId = 'house' | 'villa' | 'farmhouse' | 'barn' | 'shed' | 'inn' | 'chapel' | 'station' | 'goods' | 'mill' | 'lodge' | 'works';

export interface Shape {
  readonly w: number;
  readonly d: number;
  readonly h: number;
  readonly kind: BuildingKind;
}

/** [w range, d range, h range, kind]: w along the frame's u (the frontage), d across it. */
const SHAPES: Readonly<Record<ShapeId, readonly [readonly [number, number], readonly [number, number], readonly [number, number], BuildingKind]>> = {
  house: [[7, 10], [6, 8], [4.6, 6.4], 'house'],
  villa: [[8.5, 11.5], [7.5, 9.5], [6.5, 8.5], 'house'],
  farmhouse: [[10, 14], [7, 9], [5, 6.8], 'house'],
  barn: [[15, 22], [8.5, 11], [7, 9.5], 'barn'],
  shed: [[6, 9], [4.5, 6], [4.2, 5.2], 'barn'],
  inn: [[12, 16], [8, 10], [8, 9.5], 'house'],
  chapel: [[10, 13], [6, 7.5], [7, 8], 'church'],
  station: [[14, 18], [8, 10], [7.5, 9], 'house'],
  goods: [[16, 22], [8, 10], [5.5, 6.5], 'barn'],
  mill: [[10, 13], [9, 11], [9, 11], 'house'],
  lodge: [[10, 12.5], [8, 9], [6.5, 8], 'house'],
  works: [[26, 38], [14, 20], [9, 12], 'factory'],
};

export function shape(id: ShapeId, rng: Rng): Shape {
  const [w, d, h, kind] = SHAPES[id];
  return { w: rng.range(w[0], w[1]), d: rng.range(d[0], d[1]), h: rng.range(h[0], h[1]), kind };
}

export interface Frame {
  readonly p: V2;
  readonly u: V2;
  readonly n: V2;
}

/** Frame at p with u along unit direction (ux, uz) and n on `side` (±1) of it. */
export function frame(p: V2, ux: number, uz: number, side: number): Frame {
  return { p, u: { x: ux, z: uz }, n: { x: -uz * side, z: ux * side } };
}

/** Building of shape s at (along, across) in frame f; turn = π/2 lays its long side across. */
export function at(f: Frame, along: number, across: number, s: Shape, turn = 0): Building {
  return {
    x: f.p.x + f.u.x * along + f.n.x * across,
    z: f.p.z + f.u.z * along + f.n.z * across,
    w: s.w, d: s.d, h: s.h, rot: -Math.atan2(f.u.z, f.u.x) + turn, kind: s.kind,
  };
}

/**
 * Farmstead with its front `front` m from the frame origin: an L (barn end-on beside the house),
 * parallel (barn behind a yard) or three-sided yard open to the road (house and shed flanking
 * the barn), sometimes a shed.
 */
export function farmstead(f: Frame, rng: Rng, front: number): Building[] {
  const house = shape('farmhouse', rng);
  const barn = shape('barn', rng);
  const side = rng.chance(0.5) ? 1 : -1;
  const style = rng.next();
  if (style < 0.42) {
    const out = [at(f, 0, front + house.d / 2, house), at(f, side * (house.w / 2 + rng.range(6, 10) + barn.d / 2), front + 1 + barn.w / 2, barn, Math.PI / 2)];
    if (rng.chance(0.5)) {
      const shed = shape('shed', rng);
      out.push(at(f, -side * rng.range(0, house.w / 3), front + house.d + rng.range(8, 12) + shed.d / 2, shed));
    }
    return out;
  }
  if (style < 0.72) {
    const yard = rng.range(9, 14);
    return [at(f, 0, front + house.d / 2, house), at(f, side * rng.range(0, 4), front + house.d + yard + barn.d / 2, barn)];
  }
  // Three-sided yard (open to the road): barn across the back, house and shed end-on at the sides.
  const shed = shape('shed', rng);
  const yardW = Math.max(barn.w - 2, house.d + shed.d + 10);
  const back = front + Math.max(house.w, shed.w) + rng.range(6, 9) + barn.d / 2;
  return [
    at(f, side * (yardW / 2), front + house.w / 2, house, Math.PI / 2),
    at(f, -side * (yardW / 2), front + shed.w / 2, shed, Math.PI / 2),
    at(f, 0, back, barn),
  ];
}

/** Rail halt beside the track: station house and goods shed along it, a few houses behind. */
export function halt(f: Frame, rng: Rng, railClear: number, houses: number): Building[] {
  const st = shape('station', rng);
  const goods = shape('goods', rng);
  const front = railClear + 5;
  const out = [at(f, 0, front + st.d / 2, st), at(f, st.w / 2 + 8 + goods.w / 2, front + goods.d / 2, goods)];
  for (let k = 0; k < houses; k++) {
    const h = shape('house', rng);
    out.push(at(f, -st.w / 2 - 6 + (k % 2 === 0 ? -1 : 1) * rng.range(0, 6) - Math.floor(k / 2) * 16, front + st.d + rng.range(16, 26) + (k % 2) * 16, h));
  }
  return out;
}

/** Water mill on the bank: the mill end-on to the river, a miller's house or barn behind it. */
export function mill(f: Frame, rng: Rng, bank: number): Building[] {
  const m = shape('mill', rng);
  const second = shape(rng.chance(0.5) ? 'house' : 'barn', rng);
  return [at(f, 0, bank + m.w / 2, m, Math.PI / 2), at(f, (rng.chance(0.5) ? 1 : -1) * (m.d / 2 + 7 + second.w / 2), bank + m.w * 0.6 + second.d / 2, second)];
}

/** Forest lodge beside a forest road, a shed behind. */
export function lodge(f: Frame, rng: Rng, front: number): Building[] {
  const l = shape('lodge', rng);
  const s = shape('shed', rng);
  return [at(f, 0, front + l.d / 2, l), at(f, rng.range(-3, 3), front + l.d + rng.range(7, 10) + s.d / 2, s)];
}

/** Small rail-side works: a factory hall along the track and one or two sheds. */
export function works(f: Frame, rng: Rng, railClear: number): Building[] {
  const hall = shape('works', rng);
  const front = railClear + 6;
  const out = [at(f, 0, front + hall.d / 2, hall)];
  const n = rng.chance(0.5) ? 2 : 1;
  for (let k = 0; k < n; k++) {
    const s = shape(rng.chance(0.5) ? 'goods' : 'shed', rng);
    out.push(at(f, (k === 0 ? 1 : -1) * (hall.w / 2 + 7 + s.w / 2), front + s.d / 2, s));
  }
  return out;
}
