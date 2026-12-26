import { dist, type V2 } from '../vec';
import type { Area } from './contracts';

/**
 * 6.0 THE GOAL OF THE WAR: what every operation is for (docs/ARCHITECTURE_6.md 3.2b). Operations end and are chosen anew within minutes; the
 * goal stays until an EVENT ends it: it is reached, that side is gone or spared, the dearest leg outweighs all we have, or the player
 * names another. It is his capital when the whole way there can be paid, else a place that cuts others of his off from it.
 *
 * THE WAY IS FOUGHT LEG BY LEG, so its price is not the sum: a goal can be paid when its DEAREST leg can. A leg ends at a place of
 * his on the road there; whoever of his is known stands on one leg only, the first he is met on.
 * Pure: plain data in, plain data out. What it is made from is read by campaignInput.ts.
 */
export interface Leg {
  /** The option that goes for it (forcePlanInput: a place's number + 1, or his capital). */
  id: number;
  from: V2;
  to: V2;
  /** Known on it (worth). */
  enemy: number;
  /** Its ground has been looked at since the goal stands. */
  seen: boolean;
  /** A look was sent and did not come back: somebody unknown holds it. */
  lost?: boolean;
  /** Next to nothing is known there: a group walks in, it needs no operation. */
  walk?: boolean;
}

export interface GoalOffer {
  enemy: number;
  kind: 'capital' | 'cut';
  id: number;
  place: V2;
  legs: Leg[];
  /** What it cuts off: places of his, and what is known at them (worth). */
  cuts: { places: number; force: number };
  /** Places he has left. */
  has: number;
  /** The enemy our pacts are made against. */
  common?: boolean;
}

export interface CampaignGoal extends GoalOffer {
  /** Counts up: the row of its groups between two operations is named by it. */
  n: number;
  since: number;
  /** What it was chosen on: what we could bring, and the dearest leg. */
  chosenOn: { own: number; dearest: number };
  byPlayer?: boolean;
  /** Between two operations: where each of its groups stands. */
  stand?: Record<number, V2>;
  /** The ground of its legs, point by point, and which points have been seen. */
  sight?: Record<number, { p: V2; seen?: boolean }[]>;
  /** Legs from which a look did not come back. */
  lostAt?: number[];
  /** THE ONE LOOK UNDER WAY: the group that sends it, the ground of its task, where the unit goes, and which unit it is. */
  look?: { leg: number; group: number; area: Area; pos: V2; unit?: number };
}

/** A leg's price: somebody unknown holds it when a look was lost there, at least a group's worth. */
export const legPrice = (l: Leg, meanGroup: number): number => (l.lost ? Math.max(l.enemy, meanGroup) : l.enemy);
export const dearest = (legs: readonly Leg[], meanGroup: number): number => legs.reduce((v, l) => Math.max(v, legPrice(l, meanGroup)), 0);
/** The leg an operation goes for now: the first that is not walked into. */
export const legNow = (g: { legs: readonly Leg[] } | null | undefined): Leg | null => g?.legs.find((l) => !l.walk) ?? null;

/**
 * THE CHOICE, when there is no goal. `own`: what we can bring above the floors. A side our pacts are made against comes first; of the capitals
 * that can be paid the one with the cheapest dearest leg, then the side with the fewest places; no capital: the cut that takes most from him.
 */
export function chooseGoal(offers: readonly GoalOffer[], own: number, minRatio: number, meanGroup: number): GoalOffer | null {
  const paid = offers.filter((o) => o.legs.length > 0 && own > 0 && own >= dearest(o.legs, meanGroup) * minRatio);
  const cost = (o: GoalOffer): number => dearest(o.legs, meanGroup);
  const c = (o: GoalOffer): number => (o.common ? 0 : 1);
  const capitals = paid.filter((o) => o.kind === 'capital').sort((p, q) => c(p) - c(q) || cost(p) - cost(q) || p.has - q.has || p.id - q.id);
  if (capitals.length > 0) return capitals[0];
  const cuts = paid.filter((o) => o.kind === 'cut' && o.cuts.places > 0).sort((p, q) => c(p) - c(q) || q.cuts.places - p.cuts.places || q.cuts.force - p.cuts.force || cost(p) - cost(q) || p.id - q.id);
  return cuts[0] ?? null;
}

/** Why the goal is given up at this look; null: it stands. `own`: all we have in the field. (The player's own stands whatever it costs.) */
export function goalOver(g: CampaignGoal, now: 'stands' | 'done' | 'gone', own: number, loseRatio: number, meanGroup: number): 'done' | 'gone' | 'outweighed' | null {
  if (now !== 'stands') return now;
  return !g.byPlayer && own < dearest(g.legs, meanGroup) * loseRatio ? 'outweighed' : null;
}

/** The places of a way in the order they are met on it: those within `wide` of the path, the goal last. */
export function placesOn(path: readonly V2[], places: readonly { id: number; pos: V2 }[], goal: { id: number; pos: V2 }, wide: number): { id: number; pos: V2 }[] {
  const on: { id: number; pos: V2; i: number }[] = [];
  for (const o of places) {
    if (o.id === goal.id) continue;
    let bi = -1;
    let bd = wide;
    path.forEach((q, i) => { const d = dist(q, o.pos); if (d <= bd) { bd = d; bi = i; } });
    if (bi >= 0) on.push({ ...o, i: bi });
  }
  return [...on.sort((p, q) => p.i - q.i || p.id - q.id).map(({ id, pos }) => ({ id, pos })), { id: goal.id, pos: goal.pos }];
}

/** Is `x` cut from every way in `ways`: does each of them pass within `r` of it? (No way at all: it is not on the net, nothing is cut.) */
export const passesAll = (ways: readonly (readonly V2[])[], x: V2, r: number): boolean => ways.length > 0 && ways.every((w) => w.some((q) => dist(q, x) <= r));
