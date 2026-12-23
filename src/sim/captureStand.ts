import { formationOf } from './formationTable';
import { CAPTURE_STAND } from './rearTable';
import { standPoint } from './standPoint';
import type { Objective, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

const GOLDEN = Math.PI * (3 - Math.sqrt(5));

/** `n` points spread evenly over the ring r0 … r1 round `c`, inside out. Pure. */
export function spiral(c: V2, r0: number, r1: number, n: number): V2[] {
  return Array.from({ length: n }, (_, k) => {
    const r = Math.sqrt(r0 * r0 + ((r1 * r1 - r0 * r0) * k) / Math.max(1, n - 1));
    return { x: c.x + Math.cos(k * GOLDEN) * r, z: c.z + Math.sin(k * GOLDEN) * r };
  });
}

/** Radius of the circle in which a standing squad surely counts for the capture (m). */
export const captureRoom = (o: Pick<Objective, 'radius'>): number => Math.max(CAPTURE_STAND.minRadiusM, o.radius - CAPTURE_STAND.insetM);

/** First point (from `skip` on) `u` can reach and stand on, within `maxR` of the place, at its class gap from `mates`. */
function firstFree(world: World, u: Unit, o: Objective, pts: readonly V2[], maxR: number, mates: readonly V2[], skip: number): V2 | null {
  const gap = formationOf(u).minGapM;
  const nav = world.navFor(u);
  for (let k = 0; k < pts.length; k++) {
    const p = pts[(k + skip) % pts.length];
    if (!nav.passableXZ(p.x, p.z) || mates.some((m) => dist(m, p) < gap)) continue;
    const s = standPoint(world, u, p, { withinM: CAPTURE_STAND.slackM });
    if (s.verdict !== 'unreachable' && dist(s.point, o.pos) <= maxR && mates.every((m) => dist(m, s.point) >= gap)) return s.point;
  }
  return null;
}

/**
 * 5.2 where squad `u` stands to take `o`: a point inside the capture circle that it can reach, apart from its `mates`
 * (each squad its own; the old rule sent all to one point that nobody checked). Squads beyond the room of a small
 * circle, and vehicles (they cannot capture), stand on the ring round it. `tryNo` moves on to other points after a
 * failed approach. Null = no ground inside the circle can be reached.
 */
export function captureStand(world: World, u: Unit, o: Objective, mates: readonly V2[], tryNo = 0): V2 | null {
  const room = captureRoom(o);
  const skip = tryNo * 5;
  if (u.def.kind === 'infantry') {
    const p = firstFree(world, u, o, spiral(o.pos, 0, room, CAPTURE_STAND.inner), room, mates, skip);
    if (p) return p;
    const any = standPoint(world, u, o.pos, { withinM: room });
    if (any.verdict === 'unreachable') return null;
    if (!mates.some((m) => dist(m, o.pos) <= room)) return any.point;
  }
  const far = o.radius + CAPTURE_STAND.outerFarM;
  return firstFree(world, u, o, spiral(o.pos, o.radius + CAPTURE_STAND.outerNearM, far, CAPTURE_STAND.outer), far + CAPTURE_STAND.slackM, mates, skip);
}
