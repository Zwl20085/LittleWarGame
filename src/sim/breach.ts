import { polyDist } from './drawnOrders';
import { liveAxes } from './groups/groupAxes';
import { clearDuty, dutyOf, type Need } from './engineerDuty';
import { BREACH, ENGINEER_AB } from './engineerTable';
import { moveTo, stop } from './movement';
import type { Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage C engineers in the attack (docs/V6_DESIGN.md 4.5): the engineers of an attack axis (drawnAxis.ts, read
 * only: `attackAxes`) go ahead to the hostile wire and minefields in the axis' corridor and clear them, by the rules
 * those works already have (wire.ts: engineers at a section cut it; minefields.ts: engineers in a field clear it).
 * This file asks for them (engineerDuty.ts deals) and holds them at it. Crossings on an axis are
 * pontoon.ts (`planAxisPontoons`: repair of a fallen bridge, or a pontoon).
 */

const isObstacle = (f: Fort): boolean => (f.kind === 'wire' || f.kind === 'minefield') && f.hp > 0 && f.progress >= 1;

/** Nearest point of the obstacle's line to p (the engineer stands on it). */
function standAt(f: Fort, p: V2): V2 {
  const a = f.start ?? f.pos;
  const b = f.end ?? f.pos;
  const vx = b.x - a.x;
  const vz = b.z - a.z;
  const l2 = vx * vx + vz * vz;
  const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * vx + (p.z - a.z) * vz) / l2)) : 0;
  return { x: a.x + vx * t, z: a.z + vz * t };
}

/** Hostile wire and minefields in the corridor of an axis, no farther than `aheadM` from one of `force`. Nearest the tail first. */
export function obstaclesOn(world: World, owner: number, points: readonly V2[], force: readonly Unit[]): Fort[] {
  const out: Fort[] = [];
  for (const f of world.forts) {
    if (!isObstacle(f) || f.owner < 0 || !world.isHostile(owner, f.owner)) continue;
    if (polyDist(f.pos, points) > BREACH.corridorM) continue;
    if (!force.some((u) => dist(u.pos, f.pos) <= BREACH.aheadM)) continue;
    out.push(f);
  }
  const tail = points[0];
  return out.sort((x, y) => dist(x.pos, tail) - dist(y.pos, tail) || x.id - y.id);
}

/** Every live axis wants its own engineers on the obstacles ahead of it; with none of its own, the nearest free ones. */
export function breachNeeds(world: World): Need[] {
  const out: Need[] = [];
  if (!ENGINEER_AB.breach) return out;
  for (const f of world.factions) {
    if (!f.alive) continue;
    for (const a of liveAxes(f)) {
      const force = a.force.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && u.hp > 0);
      const targets = force.length > 0 ? obstaclesOn(world, f.id, a.points, force) : [];
      if (targets.length > 0) out.push({ kind: 'breach', owner: f.id, targets, want: BREACH.max, reachM: BREACH.poolM, hands: a.force, handsOnly: true, takesWorks: true });
    }
  }
  return out;
}

/** Unit hook (behavior.thinkUnit): an engineer on a breach walks onto the obstacle and stays while it stands. */
export function breachDuty(world: World, u: Unit): boolean {
  const d = dutyOf(u);
  if (!d || d.kind !== 'breach') return false;
  const fort = world.fortById(d.target);
  if (!fort || !isObstacle(fort)) {
    clearDuty(u);
    return false;
  }
  const at = standAt(fort, u.pos);
  if (dist(u.pos, at) > BREACH.standM) {
    if (u.moraleState !== 'pinned') moveTo(world, u, at);
  } else stop(u);
  u.status = 'status.breaching';
  return true;
}
