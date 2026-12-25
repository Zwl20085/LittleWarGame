import { dist, type V2 } from '../vec';
import { arriveS, marchS, whoRides, type Ride } from './arrive';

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
 *               Its foot rides to the entry when there are trucks for it, the farthest groups first (arrive.whoRides);
 *               from the entry on it walks: there the enemy is near.
 *   the body    each unit from the first break-through on, straight to the junction (in his favour): at his own pace,
 *               held by our line at half of it (he goes back by turns, our pins hold him that long).
 *   shut in     he goes to his rear: a man is shut in when all of the ring that lies BEHIND HIM stands (deeper than he
 *               is, from our line to the junction), not when the last group has reached the entry in our own line.
 *   caught      not all or nothing: a man who needs as long to get out as the ring needs to stand behind him is caught
 *               whole, one who needs half as long is between the arms for half of it and counts half (insideShare).
 *               Measured on two_wings at 3:1 (two seeds): of 100 in the ring 34 and 21 were out alive after 11 min and
 *               61 and 79 were lost, though no ring was ever sealed.
 */
/** `squads`: how many trucks it takes to carry it (foot; none given: it walks). */
export interface PairGroup { id: number; armour: boolean; at: V2; mps: number; standM: number; squads?: number }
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
  /** Worth of the body, each man for the share of the closing time he is between the arms. */
  caught: number;
  /** When all of the ring that lies behind this place stands (s from now). */
  shutS: (at: V2) => number;
  /** The ring's groups: whom, which arm, when. */
  ring: RingPart[];
  /** The foot groups that ride to their entry. */
  riders: number[];
}
export interface RingPart { id: number; arm: 0 | 1; at: number; /** The part of the arm's way it stands on begins here, metres from the entry; it ends `standM` nearer to the entry. */ fromM: number }

/** How much of the time the ring needs a man spends between the arms (0..1): both counted from the moment he can know. */
export const insideShare = (outS: number, shutS: number): number => (shutS <= 0 ? 1 : Math.max(0, Math.min(1, outS / shutS)));

/** What a pair is worth: what it catches, per force it needs and per hour that force is bound (from now: the march to the entries counts). */
export const pairRate = (t: Pick<PairTime, 'caught' | 'ringS'>, need: number): number => (Number.isFinite(t.ringS) ? (t.caught / Math.max(1, need)) * (3600 / Math.max(1, t.ringS)) : 0);

/**
 * THE RING IS DEALT metre by metre from the junction back, on both arms at once: always the group that would stand
 * soonest on what is still open, whoever is there first goes furthest. `comeS`: when it is at the entry of arm k;
 * nobody goes in before `goS`. The rating and the plan deal by this one function.
 */
export function dealRing(runM: readonly number[], goS: number, groups: readonly PairGroup[], comeS: (g: PairGroup, k: 0 | 1) => number): { parts: RingPart[]; open: [number, number] } {
  const open: [number, number] = [runM[0], runM[1]];
  const free = [...groups];
  const parts: RingPart[] = [];
  while (open[0] > 0 || open[1] > 0) {
    let best: { g: PairGroup; k: 0 | 1; t: number } | null = null;
    for (const g of free) for (const k of [0, 1] as const) {
      if (open[k] <= 0) continue;
      const t = Math.max(goS, comeS(g, k)) + marchS(open[k], g.mps);
      if (!best || t < best.t - 1e-9) best = { g, k, t };
    }
    if (!best) break;
    free.splice(free.indexOf(best.g), 1);
    parts.push({ id: best.g.id, arm: best.k, at: best.t, fromM: open[best.k] });
    open[best.k] -= Math.max(1, best.g.standM);
  }
  return { parts, open };
}

export function pairTime(p: PairGround, groups: readonly PairGroup[], body: readonly PairEnemy[], lift?: Ride & { trucks: number }): PairTime {
  const never: PairTime = { goS: Infinity, knowS: Infinity, meetS: Infinity, ringS: Infinity, shortM: Infinity, caught: 0, shutS: () => Infinity, ring: [], riders: [] };
  const leg1 = [0, 1].map((k) => dist(p.tails[k], p.breaks[k]));
  const run = [0, 1].map((k) => leg1[k] + dist(p.breaks[k], p.junction));
  const riders = lift ? whoRides(groups.map((g) => ({ id: g.id, squads: g.squads ?? 0, m: Math.min(dist(g.at, p.tails[0]), dist(g.at, p.tails[1])) })), lift.trucks, lift.minTripM) : [];
  const come = (g: PairGroup, k: number): number => arriveS({ at: g.at, mps: g.mps, ride: riders.includes(g.id) ? lift : null }, [p.tails[k]]);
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

  const { parts: ring, open } = dealRing(run, goS, groups.filter((g) => g !== a && g !== b), come);
  let ringS = ring.reduce((t, x) => Math.max(t, x.at), meetS);
  // (how deep a point of arm k's way lies, `m` metres from its entry: along the line from between the entries to the junction)
  const o = { x: (p.tails[0].x + p.tails[1].x) / 2, z: (p.tails[0].z + p.tails[1].z) / 2 };
  const L = Math.max(1, dist(o, p.junction));
  const depth = (q: V2): number => ((q.x - o.x) * (p.junction.x - o.x) + (q.z - o.z) * (p.junction.z - o.z)) / L;
  const deepAt = (k: number, m: number): number => {
    const [a, b, s, l] = m <= leg1[k] ? [p.tails[k], p.breaks[k], m, leg1[k]] : [p.breaks[k], p.junction, m - leg1[k], run[k] - leg1[k]];
    const f = Math.min(1, s / Math.max(1, l));
    return depth({ x: a.x + (b.x - a.x) * f, z: a.z + (b.z - a.z) * f });
  };
  const parts: { deep: number; at: number }[] = ring.map((x) => ({ deep: deepAt(x.arm, x.fromM), at: x.at }));
  const shortM = Math.max(0, open[0]) + Math.max(0, open[1]);
  if (shortM > 0) ringS = Infinity;
  for (const k of [0, 1]) if (open[k] > 0) parts.push({ deep: deepAt(k, open[k]), at: Infinity });
  const shutS = (at: V2): number => { const d = depth(at); return parts.reduce((t, x) => (x.deep > d ? Math.max(t, x.at) : t), meetS); };
  const caught = body.reduce((n, e) => n + e.worth * insideShare(dist(e.at, p.junction) / (Math.max(0.5, e.mps) * (e.held ? 0.5 : 1)), shutS(e.at) - knowS), 0);
  return { goS, knowS, meetS, ringS, shortM, caught, shutS, ring, riders };
}
