import { REC } from './layout';
import { positionAt, sizeAt, velocityAt, type Vec3 } from './motion';

/** Spin decay rate of the sprite shader (SPRITE_VERT: rot = r0 + spin (1 - e^(-k age)) / k). */
const SPIN_DECAY = 0.35;

const _m = { drag: 0, grav: 0, wind: 0 };
const _p0: Vec3 = { x: 0, y: 0, z: 0 };
const _v0: Vec3 = { x: 0, y: 0, z: 0 };
const _p: Vec3 = { x: 0, y: 0, z: 0 };
const _v: Vec3 = { x: 0, y: 0, z: 0 };

/**
 * Rewrite a sprite record in place so that, born `a0` s later than written, it continues the
 * same particle: position and velocity at age a0 (the closed-form motion restarts exactly), size,
 * colour, opacity and spin carried over, life shortened by a0. Only the fade-in is new
 * (`fadeIn` s from the new birth), so a plume that comes into view can fade in instead of popping
 * while every particle then follows the path it would have had. The turbulent wander and the
 * flipbook phase restart (not visible: the particle is transparent at its new birth).
 */
export function preAge(rec: Float32Array, a0: number, wind: Vec3, fadeIn: number): void {
  const life = rec[REC.life];
  const age = Math.min(Math.max(0, a0), life);
  rec[REC.fadeIn] = fadeIn;
  if (age <= 0) return;
  _m.drag = rec[REC.drag];
  _m.grav = rec[REC.grav];
  _m.wind = rec[REC.wind];
  _p0.x = rec[REC.px]; _p0.y = rec[REC.py]; _p0.z = rec[REC.pz];
  _v0.x = rec[REC.vx]; _v0.y = rec[REC.vy]; _v0.z = rec[REC.vz];
  positionAt(_p0, _v0, _m, wind, age, _p);
  velocityAt(_v0, _m, wind, age, _v);
  rec[REC.px] = _p.x; rec[REC.py] = _p.y; rec[REC.pz] = _p.z;
  rec[REC.vx] = _v.x; rec[REC.vy] = _v.y; rec[REC.vz] = _v.z;
  const x = age / life;
  rec[REC.size0] = sizeAt(rec[REC.size0], rec[REC.size1], rec[REC.grow], x);
  // Opacity: (1 - age / life)^fadeOut over the remaining life differs by a constant factor.
  rec[REC.alpha] *= (1 - x) ** rec[REC.fadeOut];
  // Colour is linear in age up to colT.
  const colT = rec[REC.colT];
  const k = Math.min(1, age / colT);
  rec[REC.r0] += (rec[REC.r1] - rec[REC.r0]) * k;
  rec[REC.g0] += (rec[REC.g1] - rec[REC.g0]) * k;
  rec[REC.b0] += (rec[REC.b1] - rec[REC.b0]) * k;
  rec[REC.colT] = Math.max(1e-3, colT - age);
  const decay = Math.exp(-SPIN_DECAY * age);
  rec[REC.rot] += (rec[REC.spin] * (1 - decay)) / SPIN_DECAY;
  rec[REC.spin] *= decay;
  rec[REC.t0] += age;
  rec[REC.life] = life - age;
}
