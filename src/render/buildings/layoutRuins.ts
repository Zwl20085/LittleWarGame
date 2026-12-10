import { rand } from './look';
import { eachBay, faces, type Ctx, type Rows } from './layoutCore';

/**
 * Ruins of the town kinds (5.0 Phase 5, stage 2). A collapsed building keeps large sections and
 * corners standing where the walls happened to hold and low stubs elsewhere: the surviving height
 * round the perimeter is a smooth field of a few incommensurate waves plus a lift at the corners,
 * so neighbouring bays agree and nothing repeats. Each bay picks a wall section by that height
 * (full, mid, low or gone) with its own scale; one or two corners stand as tall piers; a floor
 * remnant hangs from a standing corner; rubble fills the footprint and spills onto the street.
 *
 * Nominal module sizes (ruin_modules.py): ruin_full 6.0, ruin_mid 3.3, ruin_low 1.4 m high,
 * ruin_corner 7.0 (an L of two 2.4 m wall returns); rubble a field for a 10 m footprint, 3 m high
 * (its debris apron reaches 1.5 m past the walls at that size).
 */

/** Nominal footprint and height of the rubble field module. */
export const RUBBLE_SIZE = 10;
export const RUBBLE_HEIGHT = 3;

const NOMINAL = { ruin_full: 6.0, ruin_mid: 3.3, ruin_low: 1.4, ruin_corner: 7.0, rubbleSize: RUBBLE_SIZE, rubbleHeight: RUBBLE_HEIGHT } as const;

/** Rubble height (m) of a building whose walls were `fallen` m high: what came down piles up. */
export function rubbleHeight(fallen: number): number {
  return Math.max(1.2, Math.min(5, fallen * 0.16));
}

/** Height the walls of a ruined town building can still reach: a third to a half of tall ones. */
export function ruinTop(H: number, ruinHeight: number): number {
  return Math.min(H, Math.max(ruinHeight, H * 0.55));
}

export interface RuinSpec {
  readonly w: number;
  readonly d: number;
  /** Height the standing walls can reach (the building's walls, capped). */
  readonly top: number;
  /** Height of the walls that came down (the rubble volume follows it). */
  readonly fallen: number;
  readonly rows: Rows | null;
  /** Bay width the ruined walls are divided into. */
  readonly bay: number;
}

/** Surviving height (0..1) at perimeter position s (m) of a perimeter P: smooth, not periodic. */
export function survival(seed: number, s: number, P: number, w: number, d: number): number {
  let v = 0;
  for (let k = 0; k < 3; k++) {
    const len = P / [1.3, 2.7, 5.1][k];
    v += Math.cos((2 * Math.PI * s) / len + rand(seed, 900 + k) * 6.283) * [0.5, 0.3, 0.2][k];
  }
  // Distance to the nearest corner along the perimeter: walls hold best at the corners.
  const corners = [0, w, w + d, 2 * w + d, P];
  const dc = Math.min(...corners.map((c) => Math.abs(s - c)));
  const lift = Math.max(0, 1 - dc / 2.5) * 0.45;
  return Math.max(0, Math.min(1, 0.45 + v * 0.55 + lift));
}

export function ruins(c: Ctx, r: RuinSpec): void {
  const { seed } = c.inp;
  const P = 2 * (r.w + r.d);
  const starts = [0, r.w + r.d, r.w, 2 * r.w + r.d];
  const town = c.dims.town;
  const scale = r.top / town.ruinHeight;
  for (const f of faces(r.w, r.d, r.bay)) {
    eachBay(f, (i, x, z, yaw, bw) => {
      const s = starts[f.index] + (i + 0.5) * bw;
      const v = survival(seed, s, P, r.w, r.d) + (rand(seed, 950 + f.index * 41 + i) - 0.5) * 0.12;
      const sx = bw / town.bay;
      if (v > 0.68) c.e.add('ruin_full', x, 0, z, yaw, sx, Math.max(0.55, scale * (0.75 + v * 0.35)), 1);
      else if (v > 0.42) c.e.add('ruin_mid', x, 0, z, yaw, sx, Math.max(0.6, scale * (0.7 + v * 0.5)), 1);
      else if (v > 0.16) c.e.add('ruin_low', x, 0, z, yaw, sx, 0.6 + v * 1.6, 1);
    });
  }
  // Standing corners: one always, a second on larger buildings.
  const corners: [number, number, number][] = [[r.w / 2, r.d / 2, Math.PI / 2], [-r.w / 2, -r.d / 2, -Math.PI / 2], [r.w / 2, -r.d / 2, Math.PI], [-r.w / 2, r.d / 2, 0]];
  const first = Math.floor(rand(seed, 960) * 4);
  const picks = r.w * r.d > 90 ? [first, (first + 1 + Math.floor(rand(seed, 961) * 3)) % 4] : [first];
  // Tall buildings keep a wider core (a stair well) at the corner.
  const core = Math.min(1.8, Math.max(1, r.top / 8));
  for (const k of picks) {
    const [x, z, yaw] = corners[k];
    c.e.add('ruin_corner', x, 0, z, yaw, core, Math.max(0.5, (r.top * (0.9 + rand(seed, 962 + k) * 0.3)) / NOMINAL.ruin_corner), core);
  }
  // A floor remnant hanging from the first standing corner, at the first floor.
  const [fx, fz, fyaw] = corners[first];
  const floorY = r.rows ? r.rows.groundTop : Math.min(3.5, r.top * 0.5);
  c.e.add('ruin_floor', fx, floorY, fz, fyaw, Math.min(1.3, r.w / 6), 1, Math.min(1.3, r.d / 6));
  // Rubble in the footprint and spilling out past the walls onto the street.
  const rubbleH = rubbleHeight(r.fallen);
  // Turned by quarter turns only, so the field keeps to the footprint it was scaled to.
  const turn = Math.floor(rand(seed, 963) * 4);
  const [fw, fd] = turn % 2 ? [r.d, r.w] : [r.w, r.d];
  c.e.add('rubble', 0, 0, 0, (turn * Math.PI) / 2, fw / NOMINAL.rubbleSize, rubbleH / NOMINAL.rubbleHeight, fd / NOMINAL.rubbleSize);
  const spills = 2 + Math.floor(rand(seed, 964) * 3);
  for (let k = 0; k < spills; k++) {
    const side = Math.floor(rand(seed, 965 + k) * 4);
    const along = (rand(seed, 970 + k) - 0.5) * 0.7;
    const out = 1.2 + rand(seed, 975 + k) * 2.0;
    const [x, z, yaw] = side === 0 ? [along * r.w, r.d / 2 + out, 0] : side === 1 ? [along * r.w, -r.d / 2 - out, Math.PI] : side === 2 ? [r.w / 2 + out, along * r.d, Math.PI / 2] : [-r.w / 2 - out, along * r.d, -Math.PI / 2];
    const s = 0.8 + rand(seed, 980 + k) * 0.7;
    c.e.add('rubble_spill', x, 0, z, yaw, s * 1.2, s * Math.max(0.6, rubbleH / 2.5), s);
  }
}
