import { freeForWorks } from './unitIntent';
import { attackAxes, polyDist } from './drawnOrders';
import { clearDuty, dutyOf, setDuty } from './engineerDuty';
import { BREACH, ENGINEER_AB } from './engineerTable';
import { onRepairDuty } from './bridgeRepair';
import { moveTo, stop } from './movement';
import { dropJob } from './structures';
import { onTransportJob } from './transportjobs';
import type { Faction, Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage C engineers in the attack (docs/V6_DESIGN.md 4.5): the engineers of an attack axis (drawnAxis.ts, read
 * only: `attackAxes`) go ahead to the hostile wire and minefields in the axis' corridor and clear them, by the rules
 * those works already have (wire.ts: engineers at a section cut it; minefields.ts: engineers in a field clear it).
 * This file only sends them there and holds them at it (a duty, engineerDuty.ts). Crossings on an axis are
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

const fit = (world: World, u: Unit): boolean =>
  u.hp > 0 && u.def.id === 'engineer' && !u.manual && !u.routing && !u.rail && !u.mounted && !u.fixed && !onTransportJob(world, u);

/** Once per second (sim.ts): every live axis keeps its engineers on the obstacles ahead of it. */
export function breachSecond(world: World): void {
  if (!ENGINEER_AB.breach) return;
  for (const f of world.factions) {
    if (!f.alive) continue;
    for (const a of attackAxes(f)) {
      if (a.state === 'done' || a.state === 'failed' || a.points.length < 2) continue;
      planAxis(world, f, a.points, a.force);
    }
  }
}

function planAxis(world: World, f: Faction, points: readonly V2[], forceIds: readonly number[]): void {
  const force: Unit[] = [];
  for (const id of forceIds) { const u = world.unitAlive(id); if (u && u.hp > 0) force.push(u); }
  if (force.length === 0) return;
  const obstacles = obstaclesOn(world, f.id, points, force);
  if (obstacles.length === 0) return;
  // The force's own engineers; with none, the nearest free ones.
  let hands = force.filter((u) => fit(world, u));
  if (hands.length === 0) {
    const first = obstacles[0];
    hands = world.unitsOf(f.id)
      .filter((u) => fit(world, u) && (dutyOf(u, world.time)?.kind === 'breach' || !onRepairDuty(world, u)) && dist(u.pos, first.pos) <= BREACH.poolM && (dutyOf(u, world.time)?.kind === 'breach' || freeForWorks(u)))
      .sort((x, y) => dist(x.pos, first.pos) - dist(y.pos, first.pos) || x.id - y.id);
  }
  hands = hands.slice(0, BREACH.max);
  for (const u of hands) {
    const cur = dutyOf(u, world.time);
    if (cur && cur.kind !== 'breach') continue;
    const keep = cur ? obstacles.find((o) => o.id === cur.target) : undefined;
    const target = keep ?? obstacles.reduce((b, o) => (dist(o.pos, u.pos) < dist(b.pos, u.pos) ? o : b));
    dropJob(u);
    setDuty(u, 'breach', target.id, world.time);
  }
}

/** Unit hook (behavior.thinkUnit): an engineer on a breach walks onto the obstacle and stays while it stands. */
export function breachDuty(world: World, u: Unit): boolean {
  if (u.def.id !== 'engineer') return false;
  const d = dutyOf(u, world.time);
  if (!d || d.kind !== 'breach') return false;
  const fort = world.fortById(d.target);
  if (!fort || !isObstacle(fort) || u.manual || u.routing) {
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
