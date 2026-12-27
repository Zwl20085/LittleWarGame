import { freeP } from './purse';
import { trySpend } from './economy';
import { addBay, bayExists, digSlotReachM, markDigIn, traceOnWorld } from './fieldworks';
import { FRONTAGE, SECTORS } from './sectorTable';
import { bayPoints, trenchPieces } from './trenchSlots';
import type { Faction, Fort } from './types';
import { dist, type V2 } from './vec';
import { WORKS } from './works';
import type { World } from './world';

/** 6.0 the short trench bays a squad digs where it stands, one per fire team (asked by the sectors and by groups/proposeWork.ts). */

/** The nearest fire slot of a finished own bay within `r` of p. */
export function ownBay(world: World, owner: number, p: V2, r: number): V2 | null {
  let best: V2 | null = null;
  let bd = r;
  for (const w of trenchPieces(world)) {
    if (w.owner !== owner || w.progress < 1 || Math.abs(w.pos.x - p.x) > r + 30 || Math.abs(w.pos.z - p.z) > r + 30) continue;
    for (const q of bayPoints(w)) {
      const d = dist(q, p);
      if (d < bd) { bd = d; best = q; }
    }
  }
  return best;
}

/**
 * Begin a bay for each place of `offsets` (m along the line through `post`, square to `facing`) that has none yet, for
 * SECTORS.autoDigCostP. `ids`: the bays begun; `centre`: the one nearest the post; `have`: places that had one already.
 */
export function beginTeamBays(world: World, f: Faction, post: V2, facing: number, offsets: readonly number[]): { ids: number[]; centre: Fort | null; have: number } {
  const tx = -Math.sin(facing);
  const tz = Math.cos(facing);
  const h = FRONTAGE.teamBayM / 2;
  const ids: number[] = [];
  let centre: Fort | null = null;
  let have = 0;
  for (const o of offsets) {
    const c = { x: post.x + tx * o, z: post.z + tz * o };
    if (ownBay(world, f.id, c, digSlotReachM())) { have++; continue; }
    const segs = traceOnWorld(world, { x: c.x - tx * h, z: c.z - tz * h }, { x: c.x + tx * h, z: c.z + tz * h }, facing)
      .flatMap((r) => r.slice(1).map((e, i) => [r[i], e] as const)).filter(([p, q]) => !bayExists(world, p, q));
    const cost = segs.reduce((sum, [p, q]) => sum + SECTORS.autoDigCostP * (dist(p, q) / WORKS.trench.length), 0) * (world.data.rules.proposed_defaults.army_scale ?? 1);
    if (cost > 0 && (freeP(f) < cost || !trySpend(f, cost, 0).ok)) continue;
    for (const [p, q] of segs) {
      const fort = addBay(world, f.id, p, q, facing);
      markDigIn(world, fort);
      ids.push(fort.id);
      if (!centre || dist(fort.pos, post) < dist(centre.pos, post)) centre = fort;
    }
  }
  return { ids, centre, have };
}
