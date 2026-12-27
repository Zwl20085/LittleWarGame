import { acrossOf, alongOf, crossingOf, DECK_LANE, spanOf, type AnyDeck, type Crossing } from './deckGeom';
import { FORD_DECKS, fordDecks } from './fordDecks';
import { COLUMN } from './formationTable';
import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.2 traffic both ways over a deck (docs/COMBAT_MOVEMENT.md, "one crossing model"). Before, vehicles of both directions were
 * laid on the deck's axis and foot took a lane by its march file, whichever way it went; the column rule ignores oncoming
 * units, so two columns met nose to nose in the middle. Now, while a side has units of a class (foot / vehicle) bound over
 * a deck both ways, each keeps to its right-hand lane; one way only, the deck is used as before (foot in both its lanes: twice the flow).
 */
export const DECK_TRAFFIC = {
  /** Right-hand lane of each direction (m from the axis): bridges (8 m deck), engineer pontoons, fords. */
  laneM: { bridge: { foot: COLUMN.footLaneM, vehicle: 2 }, pontoon: { foot: COLUMN.footLaneM, vehicle: 1.5 }, ford: { foot: 5, vehicle: 5 } },
  /** A vehicle's centre stays within its lane + this of the axis over the river (m). */
  slackM: 0.2,
  /** Units on a route over the deck count from this far before its end (m). */
  approachM: 120,
  /** Once two-way, a deck stays so this long after the last oncoming unit (s). */
  latchS: 6,
  /** Ticks between looks at a deck, and between a unit's own checks. */
  checkTicks: 10,
  /** A unit short of the water by less than this waits there for an oncoming one still in its lane (m). */
  yieldM: 16,
  /** An oncoming unit is out of the way once this far on its own side of the axis (m). */
  clearM: 1,
  /** A unit already on the deck moves over to its lane within this way (m). */
  shiftM: 6,
} as const;

/** A/B switch (scripts and tests): off = the 5.1 deck (vehicles on the axis, foot in both lanes, oncoming traffic ignored). */
export const DECK_TRAFFIC_AB = { on: true };

const isVeh = (u: Unit): boolean => u.def.kind === 'vehicle';
const isFordDeck = (world: World, b: AnyDeck): boolean => fordDecks(world).includes(b);

/** The right-hand lane of `u`'s class on deck `b` (m from the axis; the side is the direction's sign). */
export function laneOf(world: World, b: AnyDeck, u: Unit): number {
  const row = DECK_TRAFFIC.laneM[isFordDeck(world, b) ? 'ford' : b.kind === 'pontoon' ? 'pontoon' : 'bridge'];
  return isVeh(u) ? row.vehicle : row.foot;
}

/** Farthest `u` may be from the axis of deck `b` over the river (m). */
export const deckLimit = (b: AnyDeck, u: Unit): number =>
  !isVeh(u) ? DECK_LANE.footM : DECK_TRAFFIC_AB.on ? DECK_TRAFFIC.laneM[b.kind === 'pontoon' ? 'pontoon' : 'bridge'].vehicle + DECK_TRAFFIC.slackM : DECK_LANE.vehicleM;

/** How far along the axis from the middle the crossing of deck `b` begins and ends. */
export const mouthOf = (b: AnyDeck): number => spanOf(b) + DECK_LANE.mouthM;

/** `u`'s crossing of deck `b` on the rest of its route, or null. */
export function crossingAhead(world: World, u: Unit, b: AnyDeck): Crossing | null {
  if (u.path.length <= u.pathIdx) return null;
  return crossingOf(b, u.pos, u.path.slice(u.pathIdx), mouthOf(b), isFordDeck(world, b) ? FORD_DECKS.legHitM : DECK_LANE.reachM);
}

interface Look { tick: number; readonly until: [number, number]; oncoming: Map<number, readonly Unit[]> }
const looks = new WeakMap<World, Map<AnyDeck, Map<number, Look>>>();
const scratch: Unit[] = [];
/** Key of a class and direction. */
const flow = (veh: boolean, dir: number): number => (veh ? 2 : 0) + (dir > 0 ? 1 : 0);

/** The owner's traffic over deck `b`, looked at every checkTicks at most. */
function lookAt(world: World, owner: number, b: AnyDeck): Look {
  let decks = looks.get(world);
  if (!decks) looks.set(world, (decks = new Map()));
  let owners = decks.get(b);
  if (!owners) decks.set(b, (owners = new Map()));
  const was = owners.get(owner);
  if (was && world.tick - was.tick < DECK_TRAFFIC.checkTicks && world.tick >= was.tick) return was;
  const oncoming = new Map<number, Unit[]>();
  for (const o of world.spatial.queryOwners(b.x, b.z, b.length / 2 + DECK_TRAFFIC.approachM, 1 << owner, scratch)) {
    if (o.owner !== owner || o.hp <= 0 || o.fixed) continue;
    const c = crossingAhead(world, o, b);
    if (!c) continue;
    const k = flow(isVeh(o), c.dir);
    const list = oncoming.get(k);
    if (list) list.push(o);
    else oncoming.set(k, [o]);
  }
  const until = [0, 1].map((v) => (oncoming.has(flow(v === 1, 1)) && oncoming.has(flow(v === 1, -1)) ? world.time + DECK_TRAFFIC.latchS : was?.until[v] ?? 0)) as [number, number];
  const now: Look = { tick: world.tick, until, oncoming };
  owners.set(owner, now);
  return now;
}

/** Does `u`'s class cross deck `b` both ways now (each direction keeps to its lane)? */
export const twoWay = (world: World, u: Unit, b: AnyDeck): boolean => DECK_TRAFFIC_AB.on && world.time < lookAt(world, u.owner, b).until[isVeh(u) ? 1 : 0];

/** The crossings within reach of `u`: `bridges` = those near it (column.bridgesNear), and the fords. */
export function decksBy(world: World, u: Unit, bridges: readonly AnyDeck[]): readonly AnyDeck[] {
  let out: AnyDeck[] | null = null;
  for (const b of bridges) if (dist(u.pos, b) <= b.length / 2 + DECK_TRAFFIC.approachM) (out ??= []).push(b);
  for (const b of fordsNear(world, u.pos.x, u.pos.z)) if (dist(u.pos, b) <= b.length / 2 + DECK_TRAFFIC.approachM) (out ??= []).push(b);
  return out ?? NONE;
}
const NONE: readonly AnyDeck[] = [];

/** The fords by coarse cell, as column.bridgesNear has the bridges: in the order of fordDecks, each in every cell its approach touches. */
const FORD_CELL_M = 128;
const fordCells = new WeakMap<readonly AnyDeck[], Map<number, AnyDeck[]>>();
const cellAt = (x: number, z: number): number => Math.floor(x / FORD_CELL_M) * 65536 + Math.floor(z / FORD_CELL_M);
function fordsNear(world: World, x: number, z: number): readonly AnyDeck[] {
  const fords = fordDecks(world);
  let cells = fordCells.get(fords);
  if (!cells) {
    fordCells.set(fords, (cells = new Map()));
    for (const b of fords) {
      const r = b.length / 2 + DECK_TRAFFIC.approachM + 1;
      for (let i = Math.floor((b.x - r) / FORD_CELL_M); i <= Math.floor((b.x + r) / FORD_CELL_M); i++) {
        for (let j = Math.floor((b.z - r) / FORD_CELL_M); j <= Math.floor((b.z + r) / FORD_CELL_M); j++) {
          const k = i * 65536 + j;
          const at = cells.get(k);
          if (at) at.push(b);
          else cells.set(k, [b]);
        }
      }
    }
  }
  return cells.get(cellAt(x, z)) ?? NONE;
}

/**
 * Must `u`, short of the water, wait for an oncoming unit of its class that is over the river and still in its lane?
 * Only a unit off the deck waits, only for one on it: never mutual.
 */
export function yieldsAtDeck(world: World, u: Unit, bridges: readonly AnyDeck[]): boolean {
  if (!DECK_TRAFFIC_AB.on) return false;
  for (const b of bridges) if (yieldsAt(world, u, b)) return true;
  for (const b of fordsNear(world, u.pos.x, u.pos.z)) if (yieldsAt(world, u, b)) return true;
  return false;
}

function yieldsAt(world: World, u: Unit, b: AnyDeck): boolean {
  if (dist(u.pos, b) > b.length / 2 + DECK_TRAFFIC.approachM) return false;
  const short = Math.abs(alongOf(b, u.pos.x, u.pos.z)) - spanOf(b);
  if (short <= 0 || short > DECK_TRAFFIC.yieldM || !twoWay(world, u, b)) return false;
  const c = crossingAhead(world, u, b);
  if (!c || alongOf(b, u.pos.x, u.pos.z) * c.dir > 0) return false;
  return (lookAt(world, u.owner, b).oncoming.get(flow(isVeh(u), -c.dir)) ?? []).some(
    (o) => o.hp > 0 && Math.abs(alongOf(b, o.pos.x, o.pos.z)) <= spanOf(b) && acrossOf(b, o.pos.x, o.pos.z) * c.dir > -DECK_TRAFFIC.clearM,
  );
}
