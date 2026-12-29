import { spares } from './pactRules';
import { placeMap } from './sectorLine';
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

/** Per cell of the place map: 1 where the ground of `f` hangs together with its capital's. */
function homeGround(w: World, f: number): Uint8Array {
  const { nx, nz, cell, owner } = placeMap(w);
  const out = new Uint8Array(nx * nz);
  const hq = w.hqPos(f);
  const start = Math.min(nz - 1, Math.floor(hq.z / cell)) * nx + Math.min(nx - 1, Math.floor(hq.x / cell));
  const open = [start];
  out[start] = 1;
  while (open.length) {
    const k = open.pop()!;
    const i = k % nx;
    const near = [i > 0 ? k - 1 : -1, i < nx - 1 ? k + 1 : -1, k - nx, k + nx];
    for (const q of near) if (q >= 0 && q < owner.length && !out[q] && owner[q] === f) { out[q] = 1; open.push(q); }
  }
  return out;
}

/** The places of `f` (indices into world.objectives) whose ground is cut off from its capital's. */
export function cutOffPlaces(w: World, f: number): number[] {
  const { nx, nz, cell } = placeMap(w);
  const home = homeGround(w, f);
  const out: number[] = [];
  w.objectives.forEach((o, k) => {
    if (o.owner === f && !home[Math.min(nz - 1, Math.floor(o.pos.z / cell)) * nx + Math.min(nx - 1, Math.floor(o.pos.x / cell))]) out.push(k);
  });
  return out;
}
