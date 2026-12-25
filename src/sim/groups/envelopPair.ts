import { dist, type V2 } from '../vec';

/**
 * WHEN DOES THE RING OF A PAIR OF ENTRIES STAND, AND WHO IS STILL INSIDE (asked for every pair: straight ways and
 * paces, no way finding; envelop.planEnvelop contracts the real ways of the best few afterwards).
 *
 *   spearheads  the two groups that are soonest at the two entries (armour where there is any), one go for both: they
 *               meet when the slower one is round.
 *   the ring    everybody else, from where he stands NOW to the entry of his arm and round behind the spearhead. The
 *               ring is dealt by the metre, each group as much as it holds standing (a chain of its units, no way
 *               through between two of them), from the junction back: who is there first goes furthest. Armour is part
 *               of it: at four times the pace of foot it is what shuts a wide ring in time.
 *   the body    each unit from the first break-through on, straight to the junction (in his favour): at his own pace,
 *               in contact with our line at half of it (he goes back by turns, our pins hold him that long).
 */
export interface PairGroup { id: number; armour: boolean; at: V2; mps: number; standM: number }
export interface PairEnemy { at: V2; mps: number; worth: number; held: boolean }
export interface PairGround { tails: readonly V2[]; breaks: readonly V2[]; junction: V2 }
export interface PairTime {
  /** Both spearheads at their entries; the first through; both at the junction; the ring stood on (s from now; Infinity: never). */
  goS: number;
  knowS: number;
  meetS: number;
  ringS: number;
  /** Ring that nobody is left to stand on (m). */
  shortM: number;
  /** Worth of those who cannot be out before the ring stands. */
  caught: number;
  /** The ring's groups: whom, which arm, when. */
  ring: { id: number; arm: 0 | 1; at: number }[];
}

export function pairTime(p: PairGround, groups: readonly PairGroup[], body: readonly PairEnemy[]): PairTime {
  const never: PairTime = { goS: Infinity, knowS: Infinity, meetS: Infinity, ringS: Infinity, shortM: Infinity, caught: 0, ring: [] };
  const leg1 = [0, 1].map((k) => dist(p.tails[k], p.breaks[k]));
  const run = [0, 1].map((k) => leg1[k] + dist(p.breaks[k], p.junction));
  const come = (g: PairGroup, k: number): number => dist(g.at, p.tails[k]) / g.mps;
  const heads = groups.filter((g) => g.armour).length >= 2 ? groups.filter((g) => g.armour) : groups;
  let a: PairGroup | null = null, b: PairGroup | null = null, goS = Infinity;
  for (const x of heads) for (const y of heads) {
    if (x === y) continue;
    const go = Math.max(come(x, 0), come(y, 1));
    if (go < goS - 1e-9) { goS = go; a = x; b = y; }
  }
  if (!a || !b) return never;
  const knowS = goS + Math.min(leg1[0] / a.mps, leg1[1] / b.mps);
  const meetS = goS + Math.max(run[0] / a.mps, run[1] / b.mps);

  // Metre by metre from the junction back: `open[k]` of the way of arm k is not stood on yet.
  const open = [run[0], run[1]];
  const free = groups.filter((g) => g !== a && g !== b);
  const ring: PairTime['ring'] = [];
  let ringS = meetS;
  while (open[0] > 0 || open[1] > 0) {
    let best: { g: PairGroup; k: 0 | 1; t: number } | null = null;
    for (const g of free) for (const k of [0, 1] as const) {
      if (open[k] <= 0) continue;
      const t = Math.max(goS, come(g, k)) + open[k] / g.mps;
      if (!best || t < best.t - 1e-9) best = { g, k, t };
    }
    if (!best) break;
    free.splice(free.indexOf(best.g), 1);
    open[best.k] -= Math.max(1, best.g.standM);
    ringS = Math.max(ringS, best.t);
    ring.push({ id: best.g.id, arm: best.k, at: best.t });
  }
  const shortM = Math.max(0, open[0]) + Math.max(0, open[1]);
  if (shortM > 0) ringS = Infinity;
  const caught = body.reduce((n, e) => n + (knowS + dist(e.at, p.junction) / (Math.max(0.5, e.mps) * (e.held ? 0.5 : 1)) > ringS ? e.worth : 0), 0);
  return { goS, knowS, meetS, ringS, shortM, caught, ring };
}
