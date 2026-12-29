import { spares } from './pactRules';
import { placeMap, type PlaceMap } from './sectorLine';
import { dist, type V2 } from './vec';
import type { World } from './world';

/** Whose ground: the holder of the nearest held place or capital, as the line has it (sectorLine.placeMap). */
export function groundOf(w: World, p: V2): number {
  const m = placeMap(w);
  return m.owner[cellAt(m, p)];
}

const cellAt = (m: PlaceMap, p: V2): number => Math.min(m.nz - 1, Math.max(0, Math.floor(p.z / m.cell))) * m.nx + Math.min(m.nx - 1, Math.max(0, Math.floor(p.x / m.cell)));

/** A post of the line may lie so far over the border: who stands there stands on his line. */
const BORDER_M = 120;

/** Is this no ground of `f`, nor within BORDER_M of it? */
export function farFrom(w: World, f: number, p: V2): boolean {
  if (groundOf(w, p) === f) return false;
  for (let k = 0; k < 8; k++) if (groundOf(w, { x: p.x + Math.cos((k * Math.PI) / 4) * BORDER_M, z: p.z + Math.sin((k * Math.PI) / 4) * BORDER_M }) === f) return false;
  return true;
}

/** Does an attack start from a partner's side while the pact is under notice? Whoever made it ready there would not go home. */
export const startsAbroad = (w: World, f: number, o: { readonly entry: V2; readonly axis: readonly V2[] }): boolean => !!w.pacts?.pact?.notice && [o.entry, o.axis[0]].some((p) => partnersSide(w, f, p) && farFrom(w, f, p));

/** The pact of `f` is under notice and this is a partner's side: none of its men has anything to do there now, nor in the free towns on it. */
export const partnersSide = (w: World, f: number, p: V2): boolean => !!w.pacts?.pact?.notice && w.inPact(f, groundOf(w, p));

/** Ground of a side `f` is in a pact with, and none of the enemy's known units there: no arrow or barrage may be laid on it. */
export function allyGround(w: World, f: number, p: V2): boolean {
  const g = w.pacts?.pact ? groundOf(w, p) : -1;
  return g >= 0 && w.inPact(f, g) && !w.aliveUnits.some((u) => u.hp > 0 && dist(u.pos, p) < 200 && w.isHostile(f, u.owner) && w.knows(f, u));
}

/** Ground of a side that the pact of `f` lets be (pactRules.spares). */
export const sparedGround = (w: World, f: number, p: V2): boolean => !!w.pacts?.pact && spares(w, f, groundOf(w, p));

/** Per cell of the place map: 1 where the ground of `f` hangs together with its capital's. */
function homeGround(w: World, f: number, m: PlaceMap): Uint8Array {
  const { nx, nz, owner } = m;
  const out = new Uint8Array(nx * nz);
  const start = cellAt(m, w.hqPos(f));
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
  const m = placeMap(w);
  const home = homeGround(w, f, m);
  const out: number[] = [];
  w.objectives.forEach((o, k) => { if (o.owner === f && !home[cellAt(m, o.pos)]) out.push(k); });
  return out;
}
