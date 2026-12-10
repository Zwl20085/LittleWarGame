import { aliveMembers } from '../../sim/formulas';
import type { Unit } from '../../sim/types';
import { snapSoldier } from '../soldierMotion';
import { writeYZcs } from '../unitMatrices';
import { SOLDIER_SCALE } from '../unitModels';
import { UnitArt } from './unitArt';
import type { UnitView } from './unitView';
import type { ViewHost } from './viewHost';

/**
 * Tank Desant (units stage 12): the squad riding a tank kneels on its rear engine deck. With the new
 * art the riders are art soldiers (kneeling clip), placed on the hull's own tilted frame so they pitch
 * and roll with it on slopes; without it (asset not loaded, `?units=old`) the 4.x kneeling model as
 * before. Riders who fall leave bodies on the ground beside the hull. Called after the unit loop, so the tank's
 * view has this frame's pose.
 */

/** Deck spots (forward, right) in metres from the hull origin, leader first; at most RIDERS drawn. */
const RIDERS = 5;
const DECK_UP = 1.05;
const spotFwd = (k: number): number => (k === 0 ? -0.9 : k <= 2 ? -1.4 : -1.95);
const spotRight = (k: number): number => (k === 0 ? 0 : (k & 1) !== 0 ? -0.85 : 0.85);
const spotFace = (k: number): number => (k === 0 ? 0 : (k & 1) !== 0 ? -0.45 : 0.45);

/**
 * World place of deck spot k on a hull at the pose of view t (writeTilted's frame). `spots`: the
 * hull's own deck (model units, TankArt.deck) times the hull's scale, whatever draws the riders;
 * null (the tank has no art either, `?units=old`): the 4.x constants, already in metres.
 */
function deckSpot(t: UnitView, k: number, out: Float64Array, spots: Float32Array | null): void {
  const ch = Math.cos(t.heading); const sh = Math.sin(t.heading);
  const cp = Math.cos(t.pitch); const sp = Math.sin(t.pitch);
  const cr = Math.cos(t.roll); const sr = Math.sin(t.roll);
  const fx = cp * ch; const fy = sp; const fz = cp * sh;
  const ux = -sp * ch; const uy = cp; const uz = -sp * sh;
  const zx = -sh; const zz = ch;
  // Up and side after roll (writeTilted's second and third columns).
  const Ux = ux * cr - zx * sr; const Uy = uy * cr; const Uz = uz * cr - zz * sr;
  const Sx = zx * cr + ux * sr; const Sy = uy * sr; const Sz = zz * cr + uz * sr;
  const s = t.spec.scale;
  const f = spots ? spots[k * 3] * s : spotFwd(k);
  const up = spots ? spots[k * 3 + 1] * s : DECK_UP;
  const r = spots ? spots[k * 3 + 2] * s : spotRight(k);
  out[0] = t.x + fx * f + Ux * up + Sx * r;
  out[1] = t.y + fy * f + Uy * up + Sy * r;
  out[2] = t.z + fz * f + Uz * up + Sz * r;
}

/** Out from the hull's side to the ground: half the hull's width plus this (m). */
const FALL_OUT = 0.6;

/**
 * Where rider k lands when he falls off (x, z in out[0], out[2]): level with his deck spot along the
 * hull, out on his own side (the leader's side by seed) to the hull's half width hw + FALL_OUT.
 */
export function besideHull(t: UnitView, k: number, spots: Float32Array | null, hw: number, seed: number, out: Float64Array): void {
  const fwd = spots ? spots[k * 3] * t.spec.scale : spotFwd(k);
  const right = spots ? spots[k * 3 + 2] : spotRight(k);
  const side = right > 0 ? 1 : right < 0 ? -1 : (seed & 1) === 0 ? 1 : -1;
  const ch = Math.cos(t.heading); const sh = Math.sin(t.heading);
  const r = side * (hw + FALL_OUT);
  // Forward (ch, sh) and side (-sh, ch), as writeTilted's frame on flat ground.
  out[0] = t.x + ch * fwd - sh * r;
  out[2] = t.z + sh * fwd + ch * r;
}

const _p = new Float64Array(3);
/** The squad's id at the hull's place (squadLodOf). */
const _at = { id: 0, x: 0, y: 0, z: 0 };

/** Draw squad view v (unit u) riding the tank whose view is `tank` (its own view if the tank is not drawn). */
export function drawDesant(h: ViewHost, v: UnitView, u: Unit, tank: UnitView | undefined, draw: boolean): void {
  const t = tank ?? v;
  const sol = v.sol;
  const art = h.art?.soldierFor(u.def.id);
  // The deck of the carrying tank's own mesh whenever the tank has art, for art riders and 4.x
  // riders alike (the 4.x constants fit only the 4.x hull: on an art hull they sank ~2.7 m into it).
  const spots = tank ? h.art?.tankFor(tank.unitType)?.deck ?? null : null;
  const alive = aliveMembers(u.def, u.hp, u.def.maxHp);
  // Riders who fell: a body on their deck spot (the ones not drawn just leave the count).
  while (v.members > alive && v.members > 0) {
    v.members--;
    if (v.members >= RIDERS || !art || !h.art) continue;
    // He falls off the hull: beside it on his own side, on the ground, never under the tank.
    const seed = u.vseed + v.members * 13;
    const ext = tank && h.art!.tankFor(tank.unitType) ? h.art!.tankFor(tank.unitType)!.hullExtents : null;
    const hl = ext ? ext[0] * t.spec.scale : t.spec.foot[0] * t.spec.scale;
    const hw = ext ? ext[1] * t.spec.scale : t.spec.foot[1] * t.spec.scale;
    besideHull(t, v.members, spots, hw, seed, _p);
    const ch = Math.cos(t.heading); const sh = Math.sin(t.heading);
    const underHull = (x: number, z: number): boolean => {
      const dx = x - t.x; const dz = z - t.z;
      return Math.abs(dx * ch + dz * sh) <= hl && Math.abs(-dx * sh + dz * ch) <= hw;
    };
    h.art.killSoldier(art, v.id, v.members, _p[0], h.ground(_p[0], _p[2]), _p[2], t.heading + spotFace(v.members), SOLDIER_SCALE, v.color, UnitArt.variant(art, v.members, v.spec.gunner !== null, v.spec.soldier), seed, underHull);
  }
  const n = Math.min(RIDERS, v.members);
  if (draw && art && h.art) {
    _at.id = v.id; _at.x = t.x; _at.y = t.y; _at.z = t.z;
    h.art.squadLodOf(art, _at, n);
  }
  const kneelB = draw && !art ? h.batch('soldierKneel') : null;
  for (let k = 0; k < v.members; k++) {
    deckSpot(t, k < RIDERS ? k : RIDERS - 1, _p, spots);
    snapSoldier(sol, k, _p[0], _p[2], t.heading);
    if (!draw || k >= n) continue;
    const face = t.heading + spotFace(k);
    if (art && h.art) {
      h.art.drawSoldier(art, v.id, n, k, _p[0], _p[1], _p[2], Math.cos(face), Math.sin(face), 'kneel', 0, false, UnitArt.variant(art, k, v.spec.gunner !== null, v.spec.soldier), v.color, SOLDIER_SCALE, u.vseed);
    } else if (kneelB) {
      const at = kneelB.next(v.color, 0);
      writeYZcs(kneelB.matrices, at, _p[0], _p[1], _p[2], Math.cos(face), -Math.sin(face), 0, SOLDIER_SCALE);
    }
  }
  v.trail?.reset(v.x, v.z);
  v.drawn = true;
  v.settled = false;
  v.cacheN = -1;
}
