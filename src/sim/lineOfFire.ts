import type { WeaponDef } from '../data/types';
import { hostileMask } from './spatial';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E: a direct-fire gun does not shoot through a friendly hull. Its rounds hit any vehicle they cross
 * (combat.apCollision; foot lets them pass), so a tank behind another put its shells into its tail. A masked gun keeps
 * its round, looks again after `recheckS`, and for `memoryS` rates that target lower, so it takes another one it can
 * see past the friend (tacticsTarget.targetBias).
 */
export const LINE_OF_FIRE = {
  /** Half width of the lane kept clear (m): the collision radius of a hull (2.6) and what a hull drives in the round's flight. */
  halfWidthM: 4,
  /** The lane goes on this far behind the target (long misses). */
  beyondM: 6,
  /** A hull this much higher or lower than the round's way is not in it (combat.apCollision: 3.5). */
  heightM: 4,
  recheckS: 0.5,
  memoryS: 4,
  /** Target score taken off a target a friend masked a moment ago. */
  penalty: 0.3,
  /** Masked from one target this long without a break (looks no further apart than memoryS): the target is dropped and not taken again for restS, so the crew looks for a better spot or another target instead of waiting behind a parked friend for ever. */
  giveUpS: 8,
  restS: 8,
} as const;

export const LINE_OF_FIRE_AB = { on: true };

const SC: Unit[] = [];
const masked = new WeakMap<Unit, { id: number; at: number; since: number; dropAt: number }>();

/** A friendly vehicle in the lane from `u` (standing at `from`) to `t` (the first found), or null. */
export function friendInLane(world: World, u: Unit, t: Unit, from: V2 = u.pos): Unit | null {
  const d = dist(from, t.pos);
  if (d < 1) return null;
  const len = d + LINE_OF_FIRE.beyondM;
  const dx = (t.pos.x - from.x) / d;
  const dz = (t.pos.z - from.z) / d;
  const mid: V2 = { x: from.x + (dx * len) / 2, z: from.z + (dz * len) / 2 };
  const friends = ((1 << world.factions.length) - 1) & ~hostileMask(world, u.owner);
  for (const o of world.spatial.queryOwners(mid.x, mid.z, len / 2 + LINE_OF_FIRE.halfWidthM, friends, SC)) {
    if (o === u || o === t || o.hp <= 0 || o.def.kind !== 'vehicle') continue;
    const x = o.pos.x - from.x;
    const z = o.pos.z - from.z;
    const along = x * dx + z * dz;
    if (along <= 0 || along > len || Math.abs(z * dx - x * dz) > LINE_OF_FIRE.halfWidthM) continue;
    if (Math.abs(u.y + (t.y - u.y) * (along / d) - o.y) <= LINE_OF_FIRE.heightM) return o;
  }
  return null;
}

/** combat.updateWeapons, a round ready: true when `u` must keep it (a friendly hull is in the lane). */
export function holdsForFriend(world: World, u: Unit, w: WeaponDef, t: Unit): boolean {
  if (!LINE_OF_FIRE_AB.on || w.fireMode !== 'direct_projectile' || !friendInLane(world, u, t)) return false;
  const m = masked.get(u);
  const same = !!m && m.id === t.id && world.time - m.at < LINE_OF_FIRE.memoryS;
  const since = same ? m.since : world.time;
  const dropAt = world.time - since >= LINE_OF_FIRE.giveUpS ? world.time : same ? m.dropAt : -Infinity;
  masked.set(u, { id: t.id, at: world.time, since, dropAt });
  // (the player's own target stays: behavior.runManual drives a vehicle round the friend)
  if (dropAt === world.time && u.targetId === t.id && u.manual?.type !== 'focus') u.targetId = null;
  return true;
}

/** Target-score term: a target a friend masked a moment ago counts for less. */
export function maskedPenalty(world: World, u: Unit, t: Unit): number {
  const m = LINE_OF_FIRE_AB.on ? masked.get(u) : undefined;
  return m && m.id === t.id && world.time - m.at < LINE_OF_FIRE.memoryS ? LINE_OF_FIRE.penalty : 0;
}

/** Has a friend masked `t` from `u` for so long that it gave the target up (tacticsTarget: not to be taken again for restS)? */
export function maskedLong(world: World, u: Unit, t: Unit): boolean {
  const m = LINE_OF_FIRE_AB.on ? masked.get(u) : undefined;
  return !!m && m.id === t.id && world.time - m.dropAt < LINE_OF_FIRE.restS;
}
