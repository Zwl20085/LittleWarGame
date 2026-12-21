import * as THREE from 'three';
import { vhash } from './formations';
import type { SweepArrays } from './trenchSweep';

/**
 * 5.1 traced trench lines drawn as a CUT, not a rampart. The ground is not carved, so the cut is a
 * near-flat sheet over it (polygon offset) that must read as going DOWN from every camera side
 * (r4 stills): no band on the near side catches light like a wall face. Rear toe → front toe: the
 * rear lip is flush and short and drops straight into shade; the opening is a smooth dark gradient,
 * darkest on the floor; the front (revetted) face climbs out of the dark to a LOW spoil bank on the
 * enemy side only (a parapet ~0.9 m drawn, topped by a sandbag course: trenchParapet.ts), whose crest is
 * no lighter than bare soil, then a glacis back to the ground. The
 * toes carry the colour of the bare-earth scar stamped under the cut (fieldWorksBays.stampBayEarth),
 * so the outline is not a hard edge. Colours are per profile vertex (gradients, no facet banding),
 * mottled per path point (continuous along the line). Every path point carries a depth `k` (0..1,
 * the bay's progress): an unfinished bay is a shallow, narrow scrape of bare soil that widens and
 * darkens and grows its spoil as it is dug.
 */

// Calibrated on r4 stills (rendered ≈ 0.85 × input on bare earth): the toes come out at the mean
// tone of the bare-earth scar (pits included) so the outer edge is not a line; the bank is fresh
// spoil a shade darker; only the opening is dark, darkest on the floor.
const C = {
  toe: new THREE.Color('#957a62'),
  rim: new THREE.Color('#957a62'),
  wall: new THREE.Color('#2a2018'),
  floor: new THREE.Color('#120e0a'),
  faceLow: new THREE.Color('#2a2018'),
  faceHigh: new THREE.Color('#4e3d2d'),
  crest: new THREE.Color('#86694f'),
  spoil: new THREE.Color('#82664d'),
  glacis: new THREE.Color('#8c7158'),
};

/** Rear toe → front toe: [lateral toward the enemy (m), height above ground (m), colour at this point]. */
const PROFILE: readonly (readonly [number, number, THREE.Color])[] = [
  [-1.9, 0.0, C.toe],
  [-1.3, 0.02, C.rim],
  [-1.2, 0.02, C.wall],
  [-0.65, 0.02, C.floor],
  [0.45, 0.02, C.floor],
  [0.6, 0.1, C.faceLow],
  [0.72, 0.78, C.faceHigh],
  [1.1, 0.88, C.crest],
  [1.9, 0.82, C.spoil],
  [3.0, 0.32, C.glacis],
  [4.1, 0.0, C.toe],
];

/**
 * The enemy-side parapet (5.1 trench depth): the profile point of its earth crest. The front face
 * climbs straight from the floor's front edge to it, so a man standing at the fire step
 * (CUT_FLOOR.fireStepL) is hidden from the enemy side well above the ground line (chest-deep with
 * the sandbag course on top, trenchParapet.ts), while the rear stays a flush lip (waist-deep from
 * behind). The glacis falls away over ~2 m, so it reads as a bank, not a wall face.
 */
const CREST_I = 7;
export const CUT_CREST = { lat: PROFILE[CREST_I][0], y: PROFILE[CREST_I][1] } as const;

/** Profile indices of the floor band's rear and front edges (C.floor). */
const FLOOR_REAR = 3;
const FLOOR_FRONT = 4;

/**
 * The drawn floor band, unscaled lateral (m, + toward the enemy): its centre and rear edge. Men in a
 * bay are placed with these (trenchPose.ts), through `cutLateral`, so they stand on what is drawn.
 */
export const CUT_FLOOR = {
  centreL: (PROFILE[FLOOR_REAR][0] + PROFILE[FLOOR_FRONT][0]) / 2,
  rearL: PROFILE[FLOOR_REAR][0],
  /** The front row stands at the fire step: this far inside the floor's front edge (jitter stays on the floor). */
  fireStepL: PROFILE[FLOOR_FRONT][0] - 0.2,
} as const;

/** Drawn lateral offset (m) of profile lateral `l` at dig depth `k` (0..1): the scale sweepCut uses. */
export function cutLateral(l: number, k: number, lateralMul: number): number {
  return l * lateralMul * (0.55 + 0.45 * Math.max(0, Math.min(1, k)));
}

/** Added to a facet normal's y before renormalising (lighting sees ~half the tilt). */
const NORMAL_UP = 1;

/** Mottling of the cut's colours per path point (± half this). */
const MOTTLE = 0.12;
/** Mottling per profile vertex (± half this): breaks the smooth bank into turned earth. */
const GRAIN = 0.16;

const _n = new THREE.Vector3();
const _e1 = new THREE.Vector3();
const _e2 = new THREE.Vector3();
const _c = new THREE.Color();

function segNormal(path: readonly number[], i: number, j: number): [number, number] {
  const dx = path[j * 2] - path[i * 2];
  const dz = path[j * 2 + 1] - path[i * 2 + 1];
  const l = Math.hypot(dx, dz) || 1;
  return [-dz / l, dx / l];
}

/** Mitred unit offset direction at path point i (toward the enemy for side +1), stretched at corners. */
export function mitre(path: readonly number[], i: number, n: number, side: number): [number, number] {
  const i0 = Math.max(0, i - 1);
  const i1 = Math.min(n - 1, i + 1);
  const a = segNormal(path, i0 === i ? i : i0, i0 === i ? i1 : i);
  const b = segNormal(path, i1 === i ? i0 : i, i1 === i ? i : i1);
  let mx = a[0] + b[0];
  let mz = a[1] + b[1];
  const ml = Math.hypot(mx, mz) || 1;
  mx /= ml;
  mz /= ml;
  const stretch = 1 / Math.max(0.65, mx * a[0] + mz * a[1]);
  return [mx * stretch * side, mz * stretch * side];
}

interface Vert {
  readonly p: THREE.Vector3;
  readonly c: THREE.Color;
  /** Opacity: 0 at the outer toes (the cut fades into the ground), 1 elsewhere. */
  readonly a: number;
}

class Tris {
  readonly pos: number[] = [];
  readonly nor: number[] = [];
  readonly col: number[] = [];

  /** One flat-shaded, upward-facing triangle (the profile is a height field across the trench); colours per vertex. */
  tri(a: Vert, b: Vert, c: Vert): void {
    _n.crossVectors(_e1.subVectors(b.p, a.p), _e2.subVectors(c.p, a.p));
    const flip = _n.y < 0;
    if (flip) _n.negate();
    // Half the facet's tilt (lit as a softer bank): full tilt read as a rounded pipe (r4f stills).
    _n.normalize();
    _n.y += NORMAL_UP;
    _n.normalize();
    for (const v of flip ? [a, c, b] : [a, b, c]) {
      this.pos.push(v.p.x, v.p.y, v.p.z);
      this.nor.push(_n.x, _n.y, _n.z);
      this.col.push(v.c.r, v.c.g, v.c.b, v.a);
    }
  }
}

/**
 * Sweep the cut along `path` (flat x,z pairs) with per-point depth `k` (0..1). `side` = +1 when
 * the enemy lies on the path's left ((-dz, dx)). `lateralMul` scales the width; `seed` the mottling.
 */
export function sweepCut(path: readonly number[], k: readonly number[], side: number, heightAt: (x: number, z: number) => number, lateralMul: number, seed: number): SweepArrays {
  const n = path.length / 2;
  if (n < 2) return { pos: new Float32Array(0), nor: new Float32Array(0), col: new Float32Array(0) };
  const rings: Vert[][] = [];
  for (let i = 0; i < n; i++) {
    const [mx, mz] = mitre(path, i, n, side);
    const d = Math.max(0, Math.min(1, k[i]));
    const w = cutLateral(1, d, lateralMul);
    // A shallow scrape is bare soil; the dug colours come in with depth.
    const m = 1 - MOTTLE / 2 + MOTTLE * vhash(seed, i, 75);
    const dug = Math.min(1, d * 1.2);
    rings.push(PROFILE.map(([l, y, col], j) => {
      const x = path[i * 2] + mx * l * w;
      const z = path[i * 2 + 1] + mz * l * w;
      return { p: new THREE.Vector3(x, heightAt(x, z) + 0.04 + y * d, z), c: _c.copy(C.toe).lerp(col, dug).multiplyScalar(m * (1 - GRAIN / 2 + GRAIN * vhash(seed, i * 16 + j, 76))).clone(), a: j === 0 || j === PROFILE.length - 1 ? 0 : 1 };
    }));
  }
  const t = new Tris();
  for (let i = 0; i + 1 < n; i++) {
    const r0 = rings[i];
    const r1 = rings[i + 1];
    for (let j = 0; j + 1 < PROFILE.length; j++) {
      t.tri(r0[j], r1[j], r1[j + 1]);
      t.tri(r0[j], r1[j + 1], r0[j + 1]);
    }
  }
  return { pos: new Float32Array(t.pos), nor: new Float32Array(t.nor), col: new Float32Array(t.col) };
}
