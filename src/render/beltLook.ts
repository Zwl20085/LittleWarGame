import * as THREE from 'three';
import { CUT } from './fieldWorksBays';
import { vhash } from './formations';
import { trs } from './instancing';
import { FIRE_STEP, TRENCH_X } from './trenchSweep';

/**
 * 5.2: what a trench bay of level 2-4 shows on top of the 5.1 cut (fieldWorks.bayWork), so each level
 * reads differently at mid zoom:
 *  2 revetted: timber posts along the fire step, one coil of wire, a dugout behind every third bay;
 *  3 casemated: closer posts, a log-roofed shelter behind every bay, concrete over the middle of the parapet;
 *  4 fortress: a continuous concrete parapet, the obstacle strip far out (two coils and concrete teeth).
 */
export const LOOK = {
  postM: [4.2, 3, 3],
  wireM: 10,
  dugoutEvery: 3,
  shelter: { behindM: 3.4, len: 3.8, h: 0.55, depth: 2.4 },
  /** Concrete parapet: block length, height, depth (m), and how far its base sits below the crest. */
  parapet: { lenM: 3.9, h: 0.85, d: 1.25, sinkM: 0.3 },
  /** Obstacle strip (rules.json belts wire: 26 m out, 12 m deep): coil rows and the row of teeth (m out). */
  strip: { coils: [21.5, 30], teeth: 26, toothM: 2.6 },
} as const;

/** One bay: start point, unit vectors along it and toward the enemy, instance yaw and length. */
export interface BayFrame {
  readonly x: number; readonly z: number;
  readonly ux: number; readonly uz: number;
  readonly fx: number; readonly fz: number;
  readonly yaw: number;
  readonly len: number;
}

/** Batch indices of FieldWorks.put. */
const POST = 1;
const WIRE = 2;
const CRATE = 3;
const SLAB = 5;

type Put = (part: number, m: THREE.Matrix4, c: THREE.Color) => void;
type Ground = (x: number, z: number) => number;

const WHITE = new THREE.Color(1, 1, 1);
const CONCRETE = new THREE.Color('#8f8b80');
const LOG = new THREE.Color('#5c4c38');
const _m = new THREE.Matrix4();
const _c = new THREE.Color();

/** Lay the level furniture of one finished bay (`tier` 1..3 = level 2..4). */
export function layLevel(tier: number, id: number, b: BayFrame, ground: Ground, put: Put): void {
  /** Instance at `d` along the bay and `o` toward the enemy; `up` over the ground. */
  const at = (part: number, d: number, o: number, up: number, sx: number, sy: number, sz: number, c: THREE.Color, turn = 0): void => {
    const x = b.x + b.ux * d + b.fx * o;
    const z = b.z + b.uz * d + b.fz * o;
    put(part, trs(x, ground(x, z) + up, z, 0, b.yaw + turn, 0, sx, sy, sz, _m), c);
  };
  const step = LOOK.postM[Math.min(tier, LOOK.postM.length) - 1];
  for (let d = step / 2; d < b.len; d += step) at(POST, d, FIRE_STEP * TRENCH_X * 0.6, 0, 0.8, 0.75, 0.8, WHITE);
  if (tier < 3) at(WIRE, b.len / 2, LOOK.wireM, 0, b.len / 5.2, 1, 1, WHITE);
  if (tier === 1) {
    if (id % LOOK.dugoutEvery === 0) at(CRATE, b.len / 2, -2.6 * CUT.lateral, -0.5, 1.2, 0.8, 1.1, WHITE);
    return;
  }
  const s = LOOK.shelter;
  at(SLAB, b.len / 2, -s.behindM, 0, s.len, s.h, s.depth, _c.copy(LOG).multiplyScalar(0.9 + vhash(id, 0, 91) * 0.2));
  parapet(tier, id, b, at);
  if (tier >= 3) obstacles(id, b, at);
}

type At = (part: number, d: number, o: number, up: number, sx: number, sy: number, sz: number, c: THREE.Color, turn?: number) => void;

/** Concrete over the sandbag course: the middle block only at level 3, all of it at level 4. */
function parapet(tier: number, id: number, b: BayFrame, at: At): void {
  const p = LOOK.parapet;
  const n = Math.max(1, Math.round(b.len / p.lenM));
  const l = b.len / n;
  for (let i = 0; i < n; i++) {
    if (tier < 3 && i !== n >> 1) continue;
    at(SLAB, (i + 0.5) * l, CUT.crestLat * CUT.lateral + 0.1, CUT.crestY - p.sinkM, l * 0.95, p.h, p.d, _c.copy(CONCRETE).multiplyScalar(0.92 + vhash(id, i, 92) * 0.16));
  }
}

function obstacles(id: number, b: BayFrame, at: At): void {
  const s = LOOK.strip;
  for (const o of s.coils) at(WIRE, b.len / 2, o, 0, b.len / 5.2, 1.1, 1.1, WHITE);
  for (let i = 0, d = s.toothM / 2; d < b.len; d += s.toothM, i++) {
    at(SLAB, d, s.teeth + (i % 2 ? 0.9 : -0.9), 0, 0.85, 1.05, 1.05, _c.copy(CONCRETE).multiplyScalar(0.85 + vhash(id, i, 93) * 0.2), vhash(id, i, 94) * 0.5);
  }
}
