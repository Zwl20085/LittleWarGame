import { isCommander } from './formulas';
import type { Unit } from './types';
import { angleDiff, DEG, dist, headingTo, type V2 } from './vec';
import type { World } from './world';
import { moveScale } from './moveScale';

/**
 * 5.1 roaming enemy forces (used by roamHunt.ts): the known fighting units of one enemy outside its capital's
 * perimeter, grouped into bodies, with each body's course and where it is probably going. Only what the
 * observer knows is read: positions of known units over time, never an enemy unit's orders.
 */
export const ROAM = {
  /** Units within this of a body's member belong to it (m). */
  linkM: 220,
  /** A body slower than this stands still (m/s). */
  stillMps: 0.4,
  /** Its goal: the nearest place not its own within this far ahead (m) and this far off its course. */
  goalM: 1800,
  goalOffAxis: 35 * DEG,
  /** Interception is searched in steps of this (s) up to this far ahead (s). */
  stepS: 15,
  leadS: 300,
} as const;

export interface RoamBody {
  readonly id: number;
  readonly ids: readonly number[];
  readonly pos: V2;
  readonly value: number;
  /** Course (m/s), from its members' last known positions. */
  readonly vel: V2;
  /** Where the hunters meet it. */
  readonly aim: V2;
}

/** Combat value left in a unit. */
export const unitValue = (u: Unit): number => (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp);

const fighter = (u: Unit): boolean =>
  u.hp > 0 && !u.fixed && !u.routing && u.behavior !== 'evacuate' && u.def.id !== 'supply_truck' && !isCommander(u.def) && u.primary !== null;

/** Known fighting units of `enemy` farther than `homeR` from its capital. */
export function roamers(world: World, f: number, enemy: number, homeR: number): Unit[] {
  const hq = world.hqPos(enemy);
  return world.unitsOf(enemy).filter((u) => fighter(u) && dist(u.pos, hq) > homeR && world.knows(f, u));
}

/** Single-link groups of `units` (linkM), in unit order. */
export function groupUnits(units: readonly Unit[]): Unit[][] {
  const left = [...units];
  const out: Unit[][] = [];
  while (left.length > 0) {
    const g = [left.shift()!];
    for (let i = 0; i < g.length; i++) {
      for (let k = left.length - 1; k >= 0; k--) if (dist(left[k].pos, g[i].pos) <= ROAM.linkM) g.push(...left.splice(k, 1));
    }
    out.push(g);
  }
  return out;
}

/** The place a body on course `vel` is probably going to: the nearest one not `owner`'s ahead of it, or null. */
export function likelyGoal(world: World, owner: number, pos: V2, vel: V2): V2 | null {
  if (Math.hypot(vel.x, vel.z) < ROAM.stillMps * moveScale(world)) return null;
  const course = Math.atan2(vel.z, vel.x);
  let best: V2 | null = null;
  let bd: number = ROAM.goalM;
  for (const o of world.objectives) {
    if (o.owner === owner) continue;
    const d = dist(o.pos, pos);
    if (d < bd && d > 1 && Math.abs(angleDiff(headingTo(pos, o.pos), course)) <= ROAM.goalOffAxis) { bd = d; best = o.pos; }
  }
  return best;
}

/**
 * Where a hunter at `from` with `speed` meets a body at `pos` on course `vel`: the first point of its way it
 * reaches no later than the body (steps and horizon in march time, `scale`), going no farther than `goal`; the goal itself when it cannot be caught before.
 */
export function interceptPoint(from: V2, speed: number, pos: V2, vel: V2, goal: V2 | null, scale = 1): V2 {
  const v = Math.hypot(vel.x, vel.z);
  if (v < ROAM.stillMps * scale) return { x: pos.x, z: pos.z };
  const dir = goal ? headingTo(pos, goal) : Math.atan2(vel.z, vel.x);
  const end = goal ? dist(pos, goal) / v : ROAM.leadS / scale;
  const at = (t: number): V2 => ({ x: pos.x + Math.cos(dir) * v * t, z: pos.z + Math.sin(dir) * v * t });
  for (let t = 0; t < end; t += ROAM.stepS / scale) {
    const p = at(t);
    if (dist(from, p) / Math.max(0.5, speed) <= t) return p;
  }
  return goal ? { x: goal.x, z: goal.z } : at(end);
}
