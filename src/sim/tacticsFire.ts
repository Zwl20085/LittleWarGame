import { findCover } from './behaviorUtil';
import { moveTo, stop } from './movement';
import { boundsNow, HALT_FIRE_AB } from './fireHalt';
import { inOpen } from './tacticsCover';
import { reverseSlopeSpot } from './tacticsHeight';
import { TACTICS } from './tacticsTable';
import { slotOf } from './trenchSlots';
import type { Sense } from './tacticsSense';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.1 item 2, reaction to fire. Under MG or shell fire a squad goes to ground (`Unit.groundUntil`:
 * slower, fires less often, harder to hit: combat.ts reads groundHitMul / groundIntervalMul),
 * crawls to cover only if it is very close, and disperses out of an artillery beaten zone.
 * Crews displace sideways after being shelled. Shell bursts come from shelter.noteShellBurst.
 */

interface Ring { readonly x: Float64Array; readonly z: Float64Array; readonly t: Float64Array; head: number }
const rings = new WeakMap<World, Ring>();

function ring(world: World): Ring {
  let r = rings.get(world);
  if (!r) {
    const n = TACTICS.burstRing;
    r = { x: new Float64Array(n), z: new Float64Array(n), t: new Float64Array(n).fill(-1e9), head: 0 };
    rings.set(world, r);
  }
  return r;
}

/** Record a shell burst (called from shelter.noteShellBurst). */
export function noteBurst(world: World, at: V2): void {
  const r = ring(world);
  r.x[r.head] = at.x;
  r.z[r.head] = at.z;
  r.t[r.head] = world.time;
  r.head = (r.head + 1) % r.x.length;
}

/** Bursts within r of p in the last s seconds; their centre is written to `out` (when > 0). */
export function burstsNear(world: World, p: V2, r: number, s: number, out: { x: number; z: number }): number {
  const g = rings.get(world);
  if (!g) return 0;
  let n = 0;
  let sx = 0;
  let sz = 0;
  const since = world.time - s;
  for (let i = 0; i < g.x.length; i++) {
    if (g.t[i] < since) continue;
    const dx = g.x[i] - p.x;
    const dz = g.z[i] - p.z;
    if (dx * dx + dz * dz > r * r) continue;
    n++;
    sx += g.x[i];
    sz += g.z[i];
  }
  if (n > 0) {
    out.x = sx / n;
    out.z = sz / n;
  }
  return n;
}

/**
 * Behaviour hook: under fire with enough suppression a foot squad goes to ground: flat where it
 * is, or a short crawl to cover. Returns true when it controlled the unit.
 */
export function goToGround(world: World, u: Unit, sn: Sense, threat: V2): boolean {
  if (u.def.kind === 'vehicle') return false;
  const hit = sn.underFire && (u.suppression >= TACTICS.groundSuppression || u.moraleState !== 'normal');
  if (hit) u.groundUntil = world.time + TACTICS.groundHoldS;
  if ((u.groundUntil ?? -1) <= world.time) return false;
  if (u.def.kind === 'crew') return false; // a crew stays on its gun; it is just harder to hit
  // 5.1 engagement round: ordered forward, a squad that is not pinned gets up when its turn to bound comes.
  if (boundsNow(world, u)) return false;
  const reach = !HALT_FIRE_AB.on ? TACTICS.crawlM : u.moraleState === 'pinned' ? TACTICS.crawlPinnedM : TACTICS.crawlOpenM;
  const c = inOpen(world, u) ? findCover(world, u, u.pos, reach, threat) : null;
  if (c && dist(c, u.pos) > 3) {
    moveTo(world, u, c);
    u.status = HALT_FIRE_AB.on ? 'status.toCover' : 'status.suppressed';
    return true;
  }
  stop(u);
  u.status = 'status.suppressed';
  return true;
}

interface Scatter { dest: V2 | null; until: number; displacedAt: number }
const scatters = new WeakMap<Unit, Scatter>();
const C = { x: 0, z: 0 };

function scatterOf(u: Unit): Scatter {
  let s = scatters.get(u);
  if (!s) scatters.set(u, (s = { dest: null, until: -1e9, displacedAt: -1e9 }));
  return s;
}

/** Unit vector away from the burst centre (sideways by id parity when standing on it). */
function awayFrom(u: Unit, c: V2, threat: V2): { x: number; z: number } {
  let dx = u.pos.x - c.x;
  let dz = u.pos.z - c.z;
  if (Math.hypot(dx, dz) < 3) {
    const tx = threat.x - u.pos.x;
    const tz = threat.z - u.pos.z;
    const side = u.id % 2 === 0 ? 1 : -1;
    dx = -tz * side;
    dz = tx * side;
  }
  const l = Math.hypot(dx, dz) || 1;
  return { x: dx / l, z: dz / l };
}

/**
 * Behaviour hook: a foot squad caught in an artillery beaten zone (and not dug in) disperses out
 * of it, to cover near the new spot when there is any. Returns true while dispersing.
 */
export function disperse(world: World, u: Unit, threat: V2): boolean {
  if (u.def.kind !== 'infantry' || u.worksFacing !== null || u.fortId !== null || slotOf(world, u) !== null) return false;
  const s = scatterOf(u);
  if (s.dest && world.time < s.until && dist(u.pos, s.dest) > 4) {
    moveTo(world, u, s.dest);
    u.status = 'status.dispersing';
    return true;
  }
  s.dest = null;
  if (burstsNear(world, u.pos, TACTICS.beatenR, TACTICS.beatenS, C) < TACTICS.beatenBursts) return false;
  const a = awayFrom(u, C, threat);
  const p = { x: u.pos.x + a.x * TACTICS.disperseM, z: u.pos.z + a.z * TACTICS.disperseM };
  // Under observed shelling: a reverse slope (masked from the enemy's observers) first, then cover.
  s.dest = reverseSlopeSpot(world, u, p, threat) ?? findCover(world, u, p, TACTICS.disperseCoverR, threat) ?? world.navFor(u).nearestPassable(p, 30) ?? p;
  s.until = world.time + TACTICS.disperseM / 1.5;
  moveTo(world, u, s.dest);
  u.status = 'status.dispersing';
  return true;
}

/**
 * Crew displacement after being shelled: a new post sideways of the threat axis (inside crewai's
 * hold radius so the post sticks). Returns the new post, or null (not shelled / cooling down).
 */
export function displacement(world: World, u: Unit, threat: V2): V2 | null {
  if (u.def.kind !== 'crew' || u.fixed) return null;
  const s = scatterOf(u);
  if (world.time - s.displacedAt < TACTICS.displaceCooldownS) return null;
  if (burstsNear(world, u.pos, TACTICS.beatenR, TACTICS.beatenS, C) < TACTICS.beatenBursts) return null;
  const gun = u.def.id === 'howitzer' || u.def.id === 'mortar';
  const m = gun ? TACTICS.displaceGunM : TACTICS.displaceCrewM;
  const tx = threat.x - u.pos.x;
  const tz = threat.z - u.pos.z;
  const l = Math.hypot(tx, tz) || 1;
  // Sideways (alternating per displacement) and away from the burst centre.
  const side = (Math.floor(s.displacedAt) + u.id) % 2 === 0 ? 1 : -1;
  const a = awayFrom(u, C, threat);
  const px = (-tz / l) * side * 0.7 + a.x * 0.3;
  const pz = (tx / l) * side * 0.7 + a.z * 0.3;
  const pl = Math.hypot(px, pz) || 1;
  const p = { x: u.pos.x + (px / pl) * m, z: u.pos.z + (pz / pl) * m };
  s.displacedAt = world.time;
  return world.navFor(u).nearestPassable(p, 30) ?? p;
}
