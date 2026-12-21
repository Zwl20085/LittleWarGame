import * as THREE from 'three';
import { vhash } from './formations';
import { CUT_CREST, cutLateral } from './trenchCut';
import type { SweepArrays } from './trenchSweep';

/**
 * 5.1 trench depth: a continuous low sandbag course on the enemy-side parapet of the dug cut
 * (trenchCut.ts), merged into the same earth sweep (one draw call, cached with the chain's cut).
 * Laid only where the cut is finished (k >= `fromK`), one bag every `pitchM` along the path, each
 * sat on the drawn earth crest of its own point (so it follows the cut's taper and the ground),
 * with stable per-bag jitter of length, lateral place, yaw and tone so the course reads as stacked
 * sacks, not a kerb. Generic period look: one course of plain tan sacks, no firing notches.
 */
export const PARAPET = {
  /** Depth (bay progress) from which the course is laid. */
  fromK: 0.98,
  /** Bag pitch along the path and bag size: length, height, depth across (m, drawn). */
  pitchM: 1.32,
  lenM: 1.28,
  hM: 0.42,
  dM: 0.72,
  /** Bags sit this far into the earth crest (m): no light gap under them. */
  bedM: 0.06,
  /**
   * Bag centre lateral, relative to the earth crest (m, + toward the enemy): on the trench side of
   * the crest, its inner edge over the revetted face, so the course's inner top edge (what hides the
   * men from the enemy side) is as close to the fire step as the bank allows.
   */
  latM: -0.05,
  /** Jitter: along (m), across (m), yaw (rad), length share, tone (± half each). */
  jitAlong: 0.12,
  jitLat: 0.1,
  jitYaw: 0.16,
  jitLen: 0.12,
  jitTone: 0.2,
  /** Top face inset (share of each half-size): a pillowed sack, not a brick. */
  topInset: 0.22,
} as const;

/** Sack cloth: dull khaki, darker than the bags of town barricades (they read too bright on the bank). */
const BAG = new THREE.Color('#7d6d50');
const BAG_GREY = new THREE.Color('#6c6658');

/** Drawn height above the ground of the course's top (m) at a finished bay: earth crest + bag. */
export function parapetTopM(): number {
  return CUT_CREST.y + PARAPET.hM - PARAPET.bedM;
}

const _c = new THREE.Color();
const _v = [new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3(), new THREE.Vector3()];
const _n = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();

interface Out {
  readonly pos: number[];
  readonly nor: number[];
  readonly col: number[];
}

function quad(o: Out, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, col: THREE.Color): void {
  _n.crossVectors(_e1.subVectors(b, a), _e2.subVectors(c, a)).normalize();
  for (const v of [a, b, c, a, c, d]) {
    o.pos.push(v.x, v.y, v.z);
    o.nor.push(_n.x, _n.y, _n.z);
    o.col.push(col.r, col.g, col.b, 1);
  }
}

/**
 * One sack at (x, y bottom, z), along (ux, uz), across toward the enemy (fx, fz): a box whose top
 * face is inset (pillowed). Five faces (no bottom); faces wound outward.
 */
function bag(o: Out, x: number, y: number, z: number, ux: number, uz: number, fx: number, fz: number, len: number, col: THREE.Color): void {
  const hl = len / 2;
  const hd = PARAPET.dM / 2;
  const ti = 1 - PARAPET.topInset;
  const h = PARAPET.hM;
  const put = (i: number, a: number, f: number, yy: number): void => { _v[i].set(x + ux * a + fx * f, y + yy, z + uz * a + fz * f); };
  put(0, -hl, -hd, 0); put(1, hl, -hd, 0); put(2, hl, hd, 0); put(3, -hl, hd, 0);
  put(4, -hl * ti, -hd * ti, h); put(5, hl * ti, -hd * ti, h); put(6, hl * ti, hd * ti, h); put(7, -hl * ti, hd * ti, h);
  const [b0, b1, b2, b3, t0, t1, t2, t3] = _v;
  // Winding: the along x across basis may be left- or right-handed (side), so orient each face by its centre.
  face(o, t0, t1, t2, t3, x, y, z, col);
  face(o, b0, b1, t1, t0, x, y, z, col);
  face(o, b1, b2, t2, t1, x, y, z, col);
  face(o, b2, b3, t3, t2, x, y, z, col);
  face(o, b3, b0, t0, t3, x, y, z, col);
}

/** Quad a-b-c-d wound so its normal points away from the bag's centre (x, y + h/2, z). */
function face(o: Out, a: THREE.Vector3, b: THREE.Vector3, c: THREE.Vector3, d: THREE.Vector3, x: number, y: number, z: number, col: THREE.Color): void {
  _n.crossVectors(_e1.subVectors(b, a), _e2.subVectors(c, a));
  const cx = (a.x + c.x) / 2 - x;
  const cy = (a.y + c.y) / 2 - (y + PARAPET.hM / 2);
  const cz = (a.z + c.z) / 2 - z;
  if (_n.x * cx + _n.y * cy + _n.z * cz < 0) quad(o, a, d, c, b, col);
  else quad(o, a, b, c, d, col);
}

/**
 * Sandbag course along `path` (flat x,z pairs) with per-point depth `k`, on the side `side` of the
 * cut (as sweepCut). Bags only along segments whose both ends are finished (k >= PARAPET.fromK).
 */
export function sweepParapet(path: readonly number[], k: readonly number[], side: number, heightAt: (x: number, z: number) => number, lateralMul: number, seed: number): SweepArrays {
  const o: Out = { pos: [], nor: [], col: [] };
  const n = path.length / 2;
  let carry = PARAPET.pitchM / 2;
  let bagNo = 0;
  for (let i = 0; i + 1 < n; i++) {
    const ax = path[i * 2]; const az = path[i * 2 + 1];
    const dx = path[i * 2 + 2] - ax; const dz = path[i * 2 + 3] - az;
    const len = Math.hypot(dx, dz);
    if (len < 1e-6) continue;
    const finished = k[i] >= PARAPET.fromK && k[i + 1] >= PARAPET.fromK;
    const ux = dx / len; const uz = dz / len;
    const fx = -uz * side; const fz = ux * side;
    const lat = cutLateral(CUT_CREST.lat, 1, lateralMul) + PARAPET.latM;
    let d = carry;
    for (; d < len; d += PARAPET.pitchM) {
      bagNo++;
      if (!finished) continue;
      const along = d + (vhash(seed, bagNo, 81) - 0.5) * PARAPET.jitAlong;
      const l = lat + (vhash(seed, bagNo, 82) - 0.5) * PARAPET.jitLat;
      const x = ax + ux * along + fx * l;
      const z = az + uz * along + fz * l;
      const yaw = (vhash(seed, bagNo, 83) - 0.5) * PARAPET.jitYaw;
      const cs = Math.cos(yaw); const sn = Math.sin(yaw);
      const bux = ux * cs - fx * sn; const buz = uz * cs - fz * sn;
      const bfx = fx * cs + ux * sn; const bfz = fz * cs + uz * sn;
      const bl = PARAPET.lenM * (1 + (vhash(seed, bagNo, 84) - 0.5) * PARAPET.jitLen);
      _c.copy(BAG).lerp(BAG_GREY, vhash(seed, bagNo, 85)).multiplyScalar(1 + (vhash(seed, bagNo, 86) - 0.5) * PARAPET.jitTone);
      const y = heightAt(x, z) + 0.04 + CUT_CREST.y - PARAPET.bedM;
      bag(o, x, y, z, bux, buz, bfx, bfz, bl, _c);
    }
    carry = d - len;
  }
  return { pos: new Float32Array(o.pos), nor: new Float32Array(o.nor), col: new Float32Array(o.col) };
}

/** Concatenate sweeps (cut + course) into one set of arrays. */
export function joinSweeps(a: SweepArrays, b: SweepArrays): SweepArrays {
  const cat = (x: Float32Array, y: Float32Array): Float32Array => {
    const r = new Float32Array(x.length + y.length);
    r.set(x, 0);
    r.set(y, x.length);
    return r;
  };
  return { pos: cat(a.pos, b.pos), nor: cat(a.nor, b.nor), col: cat(a.col, b.col) };
}
