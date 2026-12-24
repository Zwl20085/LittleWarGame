import { artilleryObserves } from './visionArtillery';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E section 6 (docs/STAGE_E_SPEC.md 6.2, 6.3): WHAT DOES SIDE f KNOW OF UNIT u, from its own eyes, in both
 * information modes (World.knows says "everything" in open mode, the default). Seen now, remembered for as long as
 * its posture says, or nothing.
 *
 * GUNS FIRE ONLY AT WHAT IS SEEN (the owner, 2026-12-24: question 6). `guns`: a mortar or howitzer fires by itself only at
 * an enemy that somebody of its side sees NOW, in every information mode (`shellable`, asked by combat.canEngage when it picks
 * a target and again before every round), and the HQ's fire missions only at a place somebody sees (fireMission.ts). A round in
 * the air flies on. The memory is for planning (where to look, where to go), not for fire. `memory`: the variant that also
 * fires at what is remembered, for comparison. Both off: as before 6.0 stage E (open mode: at everything).
 */
export const OBSERVE_AB = { guns: true, memory: false };

export const OBSERVE = {
  /** Memory (s): a unit that was moving or may have; a set gun or a dug-in squad; a fixed work. */
  memoryS: 15,
  memorySetS: 45,
  memoryFixedS: 90,
  /** A place is empty when an own unit sees it from within its vision and the unit is not within movedM of it. */
  movedM: 60,
} as const;

export interface Knowledge { readonly pos: V2; readonly ageS: number; readonly quality: 'seen' | 'remembered' | 'none' }

export const memoryOf = (u: Unit): number => (u.fixed ? OBSERVE.memoryFixedS : u.setup === 'set' || (u.cover >= 2 && !u.moving) || u.fortId !== null ? OBSERVE.memorySetS : OBSERVE.memoryS);

const SC: Unit[] = [];
function placeEmpty(world: World, f: number, p: V2): boolean {
  const y = world.terrain.heightAt(p.x, p.z) + 1;
  for (const o of world.spatial.query(p.x, p.z, 170, SC)) if (o.owner === f && o.hp > 0 && dist(o.pos, p) <= o.def.vision && world.terrain.los(o.pos.x, o.y + 1.7, o.pos.z, p.x, y, p.z)) return true;
  return false;
}

export function knowledgeOf(world: World, f: number, u: Unit): Knowledge {
  if (u.owner === f || world.visibleTo[f].has(u.id) || artilleryObserves(world, f, u)) return { pos: u.pos, ageS: 0, quality: 'seen' };
  const s = world.lastSeen[f].get(u.id);
  if (!s) return { pos: u.pos, ageS: Infinity, quality: 'none' };
  const ageS = (world.tick - s.tick) / world.tickHz;
  if (ageS > memoryOf(u) || (dist(u.pos, s.pos) > OBSERVE.movedM && placeEmpty(world, f, s.pos))) return { pos: s.pos, ageS, quality: 'none' };
  return { pos: s.pos, ageS, quality: 'remembered' };
}

/** Must somebody see the place an HQ fire mission is laid on when it is fired at? (The player's own barrage may go by the map.) */
export const eyesNeeded = (): boolean => OBSERVE_AB.guns && !OBSERVE_AB.memory;

/**
 * May a gun of side `f` fire at `u` by itself? One look into the side's shared visibility (sim.updateVisibility: every own
 * unit's sight, the settlements' and the capital's watch), never a sight line of its own.
 */
export function shellable(world: World, f: number, u: Unit): boolean {
  return !OBSERVE_AB.guns || world.visibleTo[f].has(u.id) || (OBSERVE_AB.memory && knowledgeOf(world, f, u).quality !== 'none');
}
