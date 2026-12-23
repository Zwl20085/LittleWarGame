import { captureRoom } from './captureStand';
import type { Front, Objective, Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 a squad sent to take a place fights inside its capture circle (squadLadder.ts): positions, houses, dispersal and the
 * assault stay in it. Only the survive rung (losing badly, broken) takes it out; the capture task then shows it on its
 * way again or releases it (captureTask.reviewCapture).
 */
export interface Circle { readonly pos: V2; readonly r: number }

const wanted = (world: World, owner: number, o: Objective | undefined): o is Objective =>
  o !== undefined && o.owner !== owner && (o.owner < 0 || world.isHostile(owner, o.owner));

/** The capture circle squad `u` is to stand in, or null: its occupation, or a front slot dealt inside the place its front takes (frontCapture.ts). */
export function captureCircle(world: World, u: Unit, s: Front): Circle | null {
  if (u.def.kind !== 'infantry' || u.spearhead) return null;
  const id = u.opRole === 'occupy' ? u.opObjective : u.opRole === 'line' ? s.targetObjective : null;
  if (id === null) return null;
  const o = world.objectives.find((x) => x.id === id);
  if (!wanted(world, u.owner, o)) return null;
  const r = captureRoom(o);
  const slot = u.opRole === 'line' ? s.slots[u.id] : null;
  if (u.opRole === 'line' && (!slot || dist(slot, o.pos) > r)) return null;
  return { pos: o.pos, r };
}

/** Is p inside (no circle: anywhere)? */
export const inCircle = (c: Circle | null, p: V2): boolean => c === null || dist(c.pos, p) <= c.r;
