import { spares } from './pactRules';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Whose ground: the holder of the nearest held place or capital. */
export function groundOf(w: World, p: V2): number {
  let best = -1;
  let bd = Infinity;
  for (const f of w.factions) if (f.alive) { const d = dist(w.hqPos(f.id), p); if (d < bd) { bd = d; best = f.id; } }
  for (const o of w.objectives) if (o.owner >= 0) { const d = dist(o.pos, p); if (d < bd) { bd = d; best = o.owner; } }
  return best;
}

/** Ground of a side `f` is in a pact with, and none of the enemy's known units there: no arrow or barrage may be laid on it. */
export function allyGround(w: World, f: number, p: V2): boolean {
  const g = w.pacts?.pact ? groundOf(w, p) : -1;
  return g >= 0 && w.inPact(f, g) && !w.aliveUnits.some((u) => u.hp > 0 && dist(u.pos, p) < 200 && w.isHostile(f, u.owner) && w.knows(f, u));
}

/** Ground of a side that the pact of `f` lets be (pactRules.spares). */
export const sparedGround = (w: World, f: number, p: V2): boolean => !!w.pacts?.pact && spares(w, f, groundOf(w, p));
