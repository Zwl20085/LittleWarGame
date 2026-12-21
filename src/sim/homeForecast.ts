import type { Faction } from './types';

/**
 * 5.1 timely recall (homeguard.ts is at its size limit). Diagnosis (.probe/5.1/eng3, seeds 3 / 7, first
 * 300 s): 10 and 3 front recalls, every one with no enemy within 1 km of the HQ and a forecast ETA of
 * 860-1120 s. The forecast counted distant armies aimed at the capital at up to full value, and the march
 * window (`HOME.reachSlackS` past the ETA) only bounded the recall from above: a front 300 m from home
 * (back in ~3 min) was pulled off its offensive 15 min before anything could arrive.
 *
 * Rule: front S is recalled only for the enemy value that reaches the capital before S could come back
 * if it left later, i.e. units whose ETA is within S's march-home time + `returnMarginS`; and only
 * while the home strength (garrison, guards, fronts already recalled) is below overmatch x that value.
 * A recalled front is released as soon as the home strength without it covers the value arriving
 * within its march-home time at the recall + `returnMarginS` + `releaseHystS` (the threat lapsed,
 * turned away or was beaten).
 */
export const HOME_RECALL = {
  /** Slack (s) between a threat's ETA and the front's march-home time: time to break contact and turn round. */
  returnMarginS: 120,
  /** Release hysteresis (s) on top of returnMarginS (no recall / release flicker as the ETA wobbles). */
  releaseHystS: 120,
} as const;

/** A/B switch for headless comparisons (scripts and tests only): off = the pre-fix recall (whole forecast, march window only). */
export const HOME_RECALL_AB = { on: true };

/**
 * 5.1 endgame (.probe/5.1/endgame): the hopeless-defence test (homeguard.recall, HOME.hopelessArmyRatio)
 * weighed only the main attacker's army. A capital besieged by two sides at once (seed 11 f0 by f3 + f2:
 * 541 + 450 units against its 320; seed 3 f2 by f3 + f1) was never hopeless, kept 2-4 fronts recalled at
 * home for 10+ min and outlasted both. Now the attackers' strength is the main attacker's whole known army
 * plus, for every other faction whose aimed forecast value is at least `minAimed`, that aimed value (the
 * part of its army actually coming at us, not its whole army).
 */
export const HOME_ATTACKERS = { minAimed: 150 } as const;
/** A/B switch (scripts and tests only): off = the main attacker alone (pre-5.1). */
export const HOME_ATTACKERS_AB = { all: true };
const aimedBy = new WeakMap<Faction, ReadonlyMap<number, number>>();

/** Record this forecast pass's aimed value per enemy faction (homeguard.forecast). */
export function noteAttackers(f: Faction, aimedByOwner: ReadonlyMap<number, number>): void {
  aimedBy.set(f, new Map(aimedByOwner));
}

/**
 * Strength the hopeless test weighs: `topArmy` (the main attacker `top`'s known army, -1 = no attacker)
 * plus the aimed value of every other attacker at ≥ minAimed (A/B off: `topArmy` alone).
 */
export function attackersStrength(f: Faction, top: number, topArmy: number): number {
  if (top < 0) return -1;
  if (!HOME_ATTACKERS_AB.all) return topArmy;
  let v = topArmy;
  for (const [o, a] of aimedBy.get(f) ?? []) if (o !== top && a >= HOME_ATTACKERS.minAimed) v += a;
  return v;
}

/** Per faction: forecast weight-value and ETA of every counted enemy unit, rebuilt every HQ think. */
interface ThreatList { eta: number[]; v: number[] }
const threats = new WeakMap<Faction, ThreatList>();
/** Per faction: march-home time (s) of each recalled front when it was recalled (by front id). */
const recallReturn = new WeakMap<Faction, Map<number, number>>();

/** Start a forecast pass for `f` (drops the previous pass's list). */
export function beginThreats(f: Faction): void {
  threats.set(f, { eta: [], v: [] });
}

/** One counted enemy unit of the forecast: weighted value `v`, ETA to the capital `eta` (s). */
export function noteThreat(f: Faction, v: number, eta: number): void {
  const t = threats.get(f);
  if (!t) return;
  t.eta.push(eta);
  t.v.push(v);
}

/** Forecast value that reaches `f`'s capital within `s` seconds. */
export function threatBy(f: Faction, s: number): number {
  const t = threats.get(f);
  if (!t) return 0;
  let sum = 0;
  for (let i = 0; i < t.eta.length; i++) if (t.eta[i] <= s) sum += t.v[i];
  return sum;
}

/**
 * Front with march-home time `returnS` is worth recalling: the home strength `have` is below
 * `overmatch` x the value arriving before the front could come back later. Off (A/B): always.
 */
export function recallTimely(f: Faction, have: number, overmatch: number, returnS: number): boolean {
  return !HOME_RECALL_AB.on || have < overmatch * threatBy(f, returnS + HOME_RECALL.returnMarginS);
}

/** Remember the march-home time of front `id` at its recall. */
export function noteRecall(f: Faction, id: number, returnS: number): void {
  let m = recallReturn.get(f);
  if (!m) {
    m = new Map();
    recallReturn.set(f, m);
  }
  m.set(id, returnS);
}

/**
 * Recalled fronts (latest first) whose threat has lapsed: the home strength without them still covers
 * overmatch x the value arriving within their march-home time at the recall (`returnNow` if unknown,
 * e.g. after a load) + returnMarginS + releaseHystS. Returns the recall list to keep. Off (A/B): unchanged.
 */
export function keepTimely(f: Faction, recall: readonly number[], have: number, overmatch: number, valueOf: (id: number) => number, returnNow: (id: number) => number): number[] {
  if (!HOME_RECALL_AB.on) return [...recall];
  const m = recallReturn.get(f);
  let h = have;
  const keep: number[] = [];
  for (let i = recall.length - 1; i >= 0; i--) {
    const id = recall[i];
    const v = valueOf(id);
    const r = m?.get(id) ?? returnNow(id);
    if (h - v >= overmatch * threatBy(f, r + HOME_RECALL.returnMarginS + HOME_RECALL.releaseHystS)) h -= v;
    else keep.unshift(id);
  }
  if (m) for (const id of [...m.keys()]) if (!keep.includes(id)) m.delete(id);
  return keep;
}
