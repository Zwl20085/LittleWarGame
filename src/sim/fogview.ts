import { observerOf } from './terrainrules';
import type { Train } from './transportstate';
import { dist, type V2 } from './vec';
import { visionBoundFor } from './vision';
import { settlementWatches } from './visionSettlements';
import { mannedObservationM } from './structures';
import type { World } from './world';

/**
 * Fog of war for things that are not units (review HIGH 2): trains. The worker filters what the
 * snapshot sends to the observer with the same observers the unit visibility pass uses
 * (sim.updateVisibility: every own unit's observerOf radius, the capital observation ring, own
 * observation points), so the rail field only ever sees what the player could: a train only while
 * it is seen. Spectators and open mode see everything.
 */

/** Radius of an owned observation point (sim.updateVisibility). */
const OBSERVATION_POINT_M = 180;

/** Filtering applies: fog mode, a real player (not a spectator) observing. */
export const fogFiltered = (w: World, observer: number): boolean =>
  w.config.infoMode === 'fog' && !w.config.spectate && !!w.factions[observer];

/** One who looks on, or who is out of the war: everything is shown. */
export const looksOn = (w: World, observer: number): boolean => w.config.spectate || !w.factions[observer]?.alive;

/** Can faction `f` see the ground at `p` now? */
export function pointSeen(w: World, f: number, p: V2): boolean {
  // 5.1: the capital watch ring and every held settlement's watch (visionSettlements.ts).
  if (settlementWatches(w, f, p)) return true;
  for (const o of w.objectives) if (o.owner === f && o.type === 'observation' && dist(o.pos, p) <= OBSERVATION_POINT_M) return true;
  const works = mannedObservationM(w);
  for (const u of w.unitsOf(f)) {
    if (u.hp <= 0) continue;
    const d = dist(u.pos, p);
    // Cheap bound first: height factor / optics cap, perch and manned-work allowance (vision.ts).
    if (d > visionBoundFor(w, u.def) + works) continue;
    if (d <= observerOf(w, u).r) return true;
  }
  return false;
}

/** Trains the observer sees (its own always), and whether it may know their load. */
export function trainSeen(w: World, observer: number, t: Train): boolean {
  return t.owner === observer || w.sharesSight(observer, t.owner) || pointSeen(w, observer, t.pos);
}
