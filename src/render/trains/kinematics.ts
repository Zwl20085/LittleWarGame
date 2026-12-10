import type { TrainRig } from './manifest';

/**
 * Running gear of the authored locomotive (5.0): how far the train has run poses every wheel and
 * rod. This is the reference the vertex shader (trainMaterial.ts) mirrors line for line; the tests
 * check it (rods stay rigid and stay on their pins, the crosshead stays on its slide).
 *
 * Model frame (three.js): +x forward, +y up, +z right. Parts (vertex attribute aPart):
 *   4  wheel: turns about its axle aAxle.xy by -d / aAxle.z (rolling forward turns the top forward)
 *   8  coupling rod: every point follows its side's crank pin (pure translation on a circle)
 *   9  main rod: one end on the middle driver's crank pin, the other on the crosshead
 *   10 crosshead and piston rod: slide along x with the crosshead
 * Rods carry their side's crank phase in aAxle.z and the driving axle in aAxle.xy.
 */

export const PART = { body: 0, wheel: 4, rod: 8, mainRod: 9, crosshead: 10, cargo: 12 } as const;

/** Wheel angle (rad) after running `d` metres on a wheel of radius r. */
export function wheelAngle(d: number, r: number): number {
  return -d / Math.max(0.02, r);
}

/** Crank pin of a side (phase) at crank angle a: [x, y]. */
export function crankPin(ax: number, ay: number, rc: number, phase: number, a: number): [number, number] {
  return [ax + rc * Math.cos(phase + a), ay + rc * Math.sin(phase + a)];
}

/** Crosshead x for a crank pin: the rod of length L reaches forward to the slide at axle height. */
export function crossheadX(pinX: number, pinY: number, ay: number, L: number): number {
  const dy = pinY - ay;
  return pinX + Math.sqrt(Math.max(0, L * L - dy * dy));
}

/** Pose of a vertex of part `part` (model frame) after `d` metres; returns the new [x, y]. */
export function poseVertex(part: number, x: number, y: number, axle: readonly [number, number, number], d: number, rig: TrainRig): [number, number] {
  if (part === PART.wheel) {
    const a = wheelAngle(d, axle[2]);
    const c = Math.cos(a);
    const s = Math.sin(a);
    const qx = x - axle[0];
    const qy = y - axle[1];
    return [axle[0] + c * qx - s * qy, axle[1] + s * qx + c * qy];
  }
  if (part < PART.rod || part > PART.crosshead) return [x, y];
  const a = wheelAngle(d, rig.driverR);
  const ph = axle[2];
  const [ax, ay] = [axle[0], axle[1]];
  const [p0x, p0y] = crankPin(ax, ay, rig.crankR, ph, 0);
  const [p1x, p1y] = crankPin(ax, ay, rig.crankR, ph, a);
  if (part === PART.rod) return [x + p1x - p0x, y + p1y - p0y];
  const c0 = crossheadX(p0x, p0y, ay, rig.rodL);
  const c1 = crossheadX(p1x, p1y, ay, rig.rodL);
  if (part === PART.crosshead) return [x + c1 - c0, y];
  // Main rod: rigid, turned from the rest direction (pin -> crosshead) to the new one about the pin.
  const r = Math.atan2(ay - p1y, c1 - p1x) - Math.atan2(ay - p0y, c0 - p0x);
  const c = Math.cos(r);
  const s = Math.sin(r);
  const qx = x - p0x;
  const qy = y - p0y;
  return [p1x + c * qx - s * qy, p1y + s * qx + c * qy];
}

/** Distance (m) to carry forward without losing float32 precision in the shader (whole wheel turns of every radius used are not common, so wrap far out). */
export const DISTANCE_WRAP = 65536;

/** Accumulate distance run, wrapped. */
export function addDistance(d: number, step: number): number {
  const n = d + step;
  return n >= DISTANCE_WRAP ? n - DISTANCE_WRAP : n;
}
