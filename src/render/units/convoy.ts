import { vhash } from '../formations';
import { snapSoldier } from '../soldierMotion';
import type { UnitView } from './unitView';

/**
 * Riding units' layout (split out of unitViews.ts, 5.0 Phase 4 stage 4): the two-truck column of
 * mounted motorised infantry, troops jumping down from it, and resting a rigid body on the ground.
 */

/** Motorized column: lead truck ahead of the unit centre, second truck trailing at GAP. */
export const CONVOY_LEAD = 6;
export const CONVOY_GAP = 12.5;

/**
 * Rest a rigid body of half-extents (a along, b across, metres) on the ground `g`: four samples
 * give pitch and roll; the centre sits on the higher of the centre sample and the mean of the
 * four (so a hull bridges a dip and rides over a crest without sinking). out = [y, pitch, roll].
 */
export function restOnGround(g: (x: number, z: number) => number, x: number, z: number, heading: number, a: number, b: number, out: Float32Array): Float32Array {
  const ch = Math.cos(heading);
  const sh = Math.sin(heading);
  const hA = g(x + ch * a, z + sh * a);
  const hB = g(x - ch * a, z - sh * a);
  const hR = g(x - sh * b, z + ch * b);
  const hL = g(x + sh * b, z - ch * b);
  const hC = g(x, z);
  out[0] = Math.max(hC, (hA + hB + hR + hL) * 0.25);
  out[1] = Math.atan2(hA - hB, 2 * a);
  out[2] = Math.atan2(hR - hL, 2 * b);
  return out;
}

/**
 * Step a mounted column: the lead truck rides just ahead of the unit centre (written to
 * lead = [x, z]); the second follows on a distance constraint (v.convoy = [x, z, heading]), so it
 * trails through turns. A fresh or broken column re-forms straight behind the lead. `backM`: it is still coming up from
 * behind the squad, or drives off again (ridePose).
 */
export function stepConvoy(v: UnitView, lead: Float32Array, backM = 0): Float32Array {
  const ch = Math.cos(v.heading);
  const sh = Math.sin(v.heading);
  const lx = v.x + ch * (CONVOY_LEAD - backM);
  const lz = v.z + sh * (CONVOY_LEAD - backM);
  lead[0] = lx;
  lead[1] = lz;
  const c = v.convoy ?? (v.convoy = new Float32Array(3));
  const dx = lx - c[0];
  const dz = lz - c[1];
  const d = Math.sqrt(dx * dx + dz * dz);
  if (!v.mounted || backM > 0 || d > CONVOY_GAP * 2.5) {
    c[0] = lx - ch * CONVOY_GAP;
    c[1] = lz - sh * CONVOY_GAP;
    c[2] = v.heading;
    v.mounted = true;
  } else if (d > CONVOY_GAP) {
    c[0] = lx - (dx / d) * CONVOY_GAP;
    c[1] = lz - (dz / d) * CONVOY_GAP;
    c[2] = Math.atan2(dz, dx);
  }
  return lead;
}

/**
 * GETTING ON AND OFF TAKES TIME TO SEE. `ride` goes from 0 (on foot, no truck) to 1 (all aboard) over RIDE_VIEW_S: in the first half
 * the trucks come up from behind the squad, in the second the men climb in one after another; down again the men are off at once and
 * the trucks back away. The view's own clock: the simulation only says mounted or not.
 */
export const RIDE_VIEW_S = 5;
const RIDE_BACK_M = 45;
export function stepRide(v: UnitView, mounted: boolean, dt: number): void {
  const d = dt / RIDE_VIEW_S;
  v.ride = mounted ? Math.min(1, v.ride + d) : Math.max(0, Math.min(0.5, v.ride) - d);
}
/** How far behind its place the column is (m), and how many of the squad's men are still on the ground. */
export const rideBackM = (ride: number): number => { const k = Math.max(0, 1 - ride * 2); return RIDE_BACK_M * k * k; };
export const menOut = (ride: number, men: number): number => Math.max(0, Math.ceil(men * Math.min(1, 2 * (1 - ride)) - 1e-6));

/** Troops jump down from the trucks: start every soldier at his truck (then they ease out). */
export function dismountLayout(v: UnitView): void {
  v.mounted = false;
  const c = v.convoy;
  if (!c) return;
  const lx = Math.cos(v.heading) * CONVOY_LEAD;
  const lz = Math.sin(v.heading) * CONVOY_LEAD;
  const half = Math.ceil(v.members / 2);
  for (let k = 0; k < v.members; k++) {
    const jx = (vhash(v.id, k, 61) - 0.5) * 4;
    const jz = (vhash(v.id, k, 62) - 0.5) * 4;
    snapSoldier(v.sol, k, (k < half ? v.x + lx : c[0]) + jx, (k < half ? v.z + lz : c[1]) + jz, v.heading);
  }
  v.trail?.reset(v.x, v.z);
  v.drawn = true;
  v.laidOut = true;
  v.settled = false;
  v.pattern = '';
  v.cacheN = -1;
}

/**
 * 6.0 stage E: a towed gun behind its truck (sim/tow.ts). The truck's centre rides TOW_LEAD ahead of the unit centre;
 * the gun's centre follows on a distance constraint TOW_GAP behind it (v.convoy = [x, z, heading of the tow bar]),
 * so it swings wide through a turn as a trailer does. `gapK` scales the lengths (the mid-zoom hardware boost);
 * `slack` adds to the gap while the truck backs up to the gun or pulls away from it (hitching, unhitching).
 */
export const TOW_LEAD = 5.5;
export const TOW_GAP = 11.5;
export function stepTow(v: UnitView, lead: Float32Array, gapK: number, slack: number): Float32Array {
  const ch = Math.cos(v.heading);
  const sh = Math.sin(v.heading);
  const lx = v.x + ch * (TOW_LEAD + slack) * gapK;
  const lz = v.z + sh * (TOW_LEAD + slack) * gapK;
  lead[0] = lx;
  lead[1] = lz;
  const gap = (TOW_GAP + slack) * gapK;
  const c = v.convoy ?? (v.convoy = new Float32Array(3));
  const dx = lx - c[0];
  const dz = lz - c[1];
  const d = Math.sqrt(dx * dx + dz * dz);
  if (!v.mounted || d > gap * 2.5 || d < gap * 0.4) {
    c[0] = lx - ch * gap;
    c[1] = lz - sh * gap;
    c[2] = v.heading;
    v.mounted = true;
  } else {
    // The gun stays on the bar: pulled along when the truck moves, never pushed.
    c[0] = lx - (dx / d) * gap;
    c[1] = lz - (dz / d) * gap;
    c[2] = Math.atan2(dz, dx);
  }
  return lead;
}
