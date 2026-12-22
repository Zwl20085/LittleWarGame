import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.1 how many units come to the help of trucks under fire (behaviorOps.thinkEscort; .probe/5.1/crowd). Every armed
 * unit within 300 m went to stand at the truck: seed 13, 2160 s, 52 squads of a storm round one truck at (2038, 830).
 * Now the first `max` that answer do, for all trucks within `convoyM` of one another together; the rest go on with their task.
 */
export const ESCORT_CAP = {
  /** Escorts of one truck / convoy. */
  max: 6,
  /** Trucks this near one another are one convoy (m). */
  convoyM: 120,
  /** An escort that has not asked again for this long has left (s; units think about once a second). */
  staleS: 3,
} as const;

/** A/B switch (scripts and tests): off = every unit in reach. */
export const ESCORT_CAP_AB = { on: true };

interface Claim { readonly truck: number; readonly at: number }
/** Escorts per world: unit id -> the truck it goes to and when it last asked. */
const claims = new WeakMap<World, Map<number, Claim>>();

function claimsOf(world: World): Map<number, Claim> {
  let m = claims.get(world);
  if (!m) claims.set(world, (m = new Map()));
  return m;
}

/** May `u` escort `truck`? True keeps or takes a place in the convoy's escort (asked again at every think). */
export function takesEscort(world: World, u: Unit, truck: Unit): boolean {
  if (!ESCORT_CAP_AB.on) return true;
  const m = claimsOf(world);
  let others = 0;
  for (const [id, c] of m) {
    const o = world.unitAlive(id);
    const t = world.unitAlive(c.truck);
    if (!o || !t || world.time - c.at > ESCORT_CAP.staleS) m.delete(id);
    else if (id !== u.id && o.owner === u.owner && dist(t.pos, truck.pos) <= ESCORT_CAP.convoyM) others++;
  }
  if (others >= ESCORT_CAP.max) {
    m.delete(u.id);
    return false;
  }
  m.set(u.id, { truck: truck.id, at: world.time });
  return true;
}
