import { CROSSING } from './crossingTable';
import { frontById } from './frontref';
import type { Front, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.1 the storm on a capital at a crossing (.probe/5.1/crowd); 6.0 stage E: this file only says WHO is under the storm's
 * rule, the door itself is the one arbiter's (crossingArbiter.ts, row `cap.storm`). The waves of up to fourteen fronts
 * meet at the one deck before an enemy capital: seed 11, 2640-3000 s, bridge (2575, 2460): 45-74 squads within 40 m on
 * the bank under shell fire, half of them standing, for six minutes. Under the rule they wait spread over the staging
 * slots of the bank, off the road, and go over at the deck's flow.
 *
 * The last of 36 squads is across in 119 s (no door 115 s), of 60 in 162 s (175 s). A larger slot table (11 rows,
 * 6 a side) thinned the crowd at the deck further but took 140 s for the 36; at a cap of 34 the crowd at the deck was
 * as large as with no door (28 squads, 26 without). Fords count as decks (fordDecks.ts).
 */
export const STORM_GATE = {
  /** Squads on their way over the deck at once (crossingArbiter.ts ARBITER.cap.storm reads the same table row). */
  approachCap: CROSSING.squad.stormApproachCap,
  /**
   * The side under storm is gated too, this near its capital (m): seed 11, 2940 s, 72 squads of three fronts marching out
   * of the besieged capital (2540, 3001) on ordinary orders in and by the ford (2933, 2754).
   */
  sallyM: 900,
} as const;

/** A/B switch (scripts and tests). */
export const STORM_GATE_AB = { on: true, sally: true };

/** Is front `s` storming / besieging an enemy capital? */
export const stormsCapital = (s: Pick<Front, 'targetCity' | 'op'> | undefined): boolean => !!s && s.targetCity !== null && s.op === 'siege';

/** Per world: at which tick it was looked up which factions' capitals are under storm (bit mask). */
const stormed = new WeakMap<World, { readonly tick: number; readonly mask: number }>();

/** Is a front of another faction storming / besieging the capital of `owner`? (Looked up once a tick for all.) */
export function capitalStormed(world: World, owner: number): boolean {
  let s = stormed.get(world);
  if (!s || s.tick !== world.tick) {
    const mask = world.factions.reduce((m, f) => (f.alive ? f.fronts.reduce((n, x) => (stormsCapital(x) && x.targetCity !== f.id ? n | (1 << x.targetCity!) : n), m) : m), 0);
    s = { tick: world.tick, mask };
    stormed.set(world, s);
  }
  return (s.mask & (1 << owner)) !== 0;
}

/** `u` is of the side under storm and near its capital: the whole garrison army sallies over the same crossings. */
const sallies = (world: World, u: Unit): boolean =>
  STORM_GATE_AB.sally && capitalStormed(world, u.owner) && dist(u.pos, world.hqPos(u.owner)) <= STORM_GATE.sallyM;

/** Is `u` under the storm's rule at a crossing (a front storming a capital, or the garrison that sallies)? */
export const gated = (world: World, u: Unit): boolean =>
  STORM_GATE_AB.on && (stormsCapital(frontById(world.factions[u.owner], u.frontId)) || sallies(world, u));
