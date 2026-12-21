import type { Unit } from '../../sim/types';
import { wrapAngle } from '../soldierMotion';
import type { UnitView } from './unitView';

/** Facing interpolation of a unit view (split out of unitViews.ts, 5.1; behaviour unchanged). */

/** Interpolate angle a → b by t along the short way. */
function lerpAngle(a: number, b: number, t: number): number {
  return a + wrapAngle(b - a) * t;
}

/** Crew-served guns are manhandled: rendered traverse is capped (rad/s). */
const GUN_TRAVERSE = 100 * (Math.PI / 180);

/**
 * Hull/squad heading and turret yaw interpolated across the sim tick (the sim turns in
 * 20 Hz steps, up to 18° per tick for infantry). Crew-served guns are manhandled: their
 * rendered traverse is additionally rate-capped.
 */
export function interpolateFacing(v: UnitView, u: Unit, alpha: number, dt: number, tick: number): void {
  // Same inputs as last frame (a pause, or a sim that has not ticked while alpha is clamped): the
  // result is the same function of (hFrom, tFrom, u.heading, u.turret, alpha), so it is kept. Only
  // the crews' rate-capped traverse moves with dt (it converges over frames): never skipped then.
  if (v.tick === tick && v.facingAlpha === alpha && v.facingH === u.heading && v.facingT === u.turret && (dt === 0 || v.spec.crew.length === 0)) return;
  v.facingAlpha = alpha;
  v.facingH = u.heading;
  v.facingT = u.turret;
  if (v.tick !== tick) {
    v.tick = tick;
    v.hFrom = v.heading;
    v.tFrom = v.turretYaw;
  }
  const turret = v.spec.turret !== null;
  // Fast path: nothing is turning (most units, most frames).
  if (v.heading === u.heading && v.hFrom === u.heading && (!turret || (v.turretYaw === u.turret && v.tFrom === u.turret))) return;
  let h = lerpAngle(v.hFrom, u.heading, alpha);
  let ty = turret ? lerpAngle(v.tFrom, u.turret, alpha) : u.turret;
  if (v.spec.crew.length) {
    const lim = GUN_TRAVERSE * dt;
    const dh = wrapAngle(h - v.heading);
    const dtur = wrapAngle(ty - v.turretYaw);
    h = v.heading + (dh > lim ? lim : dh < -lim ? -lim : dh);
    ty = v.turretYaw + (dtur > lim ? lim : dtur < -lim ? -lim : dtur);
  }
  v.heading = h;
  v.turretYaw = ty;
  if (v.spec.turret && !u.fixed) v.turretRel = -(ty - h);
}
