import { CROSSING_GATE_AB, GATE } from './crossingGate';
import { CROSSING } from './crossingTable';
import { frontById } from './frontref';
import type { Front, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.1 the crossing gate (crossingGate.ts) for storms on a capital only (.probe/5.1/crowd). The waves of up to
 * fourteen fronts meet at the one deck before an enemy capital: seed 11, 2640-3000 s, bridge (2575, 2460): 45-74 squads
 * within 40 m on the bank under shell fire, half of them standing, for six minutes. With the gate they wait spread over its
 * staging slots, off the road, and go over at the deck's flow.
 *
 * More squads are let onto the way at once than by the gate of every front (GATE.approachCap 9): a storm wave is larger. The
 * last of 36 squads is across in 119 s (ungated 115 s), of 60 in 162 s (ungated 175 s). A larger slot table (11 rows,
 * 6 a side) thinned the crowd at the deck further but took 140 s for the 36; at a cap of 34 the crowd at the deck was
 * as large as with no gate (28 squads, 26 without). Fords count as decks (fordDecks.ts).
 */
export const STORM_GATE = {
  /** Squads on their way over the deck at once (GATE.approachCap for the gate of every front). */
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

/** Any gate in use at all (cheap test before the per-unit one)? */
export const gatesOn = (): boolean => CROSSING_GATE_AB.on || STORM_GATE_AB.on;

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

/** Does the crossing gate apply to `u`? */
export const gated = (world: World, u: Unit): boolean =>
  CROSSING_GATE_AB.on || (STORM_GATE_AB.on && (stormsCapital(frontById(world.factions[u.owner], u.frontId)) || sallies(world, u)));

/** How many squads may be on their way over a gated deck. */
export const gateCap = (): number => (CROSSING_GATE_AB.on ? GATE.approachCap : STORM_GATE.approachCap);
