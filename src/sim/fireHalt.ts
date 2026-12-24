import { canEngage } from './combat';
import { crossingState } from './column';
import { freshMind } from './squadMind';
import { LADDER_AB } from './squadTable';
import { isCommander } from './formulas';
import { unitFront } from './frontref';
import { byBounds, hurries } from './unitIntent';
import type { Front, Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 5.1 engagement round, halt to fire (owner: "once infantry are in contact they should stand and shoot at
 * range, not walk and shoot at the same time"). A foot squad with a target it can hit stops and fires from
 * where it is (or from cover close by: tacticsCover); on the move it does not fire. Its order and route are
 * kept, so it walks on without a new route. A squad that has to go forward does it by bounds: every squad has
 * its own turn in a cycle of fireS + moveS, one group in `groups` moves while the others fire. That needs no
 * agreement between squads and cannot freeze: the turn always comes round again.
 */
export const HALT_FIRE_AB = { on: true };

export const FIRE_HALT = {
  /** A walking squad closes to this share of its weapon's range before it halts to fire. */
  effectiveK: 0.8,
  /** Bounds: seconds of fire and of movement in one cycle; groups taking turns (by unit id). */
  fireS: 8,
  moveS: 4,
  groups: 3,
  /** A squad fires at least this long after contact before its first bound (s). */
  firstFireS: 3,
  /** Any order: after this long in one firefight a squad that still has somewhere to go bounds on (s). */
  stallS: 25,
  /** Without a hittable target for this long the firefight is over (s). */
  lapseS: 6,
  /** On a bound a squad fires on the move only at a target this close (m): the last rush. */
  rushM: 20,
  /** A bound to cover is finished, turn or no turn, when it is this near (m). */
  finishM: 15,
  /** A finished bay / the shelter it was sent to within this (m) is walked to first, then fired from. */
  coverRunM: 60,
} as const;

/** fire: stand and shoot; bound: its turn to go forward; free: nobody to shoot at (or not a rifle squad). */
export type Stance = 'free' | 'fire' | 'bound';

interface Memo { since: number; lastAt: number; tick: number; target: number; stance: Stance }
const memos = new WeakMap<Unit, Memo>();

/** Squads under the rule: every foot squad with a weapon but the commander's staff (crews never fire on the move). */
export const haltsToFire = (u: Unit): boolean => u.def.kind === 'infantry' && !isCommander(u.def) && u.primary !== null && !u.fixed && !u.mounted && u.ridingTankId == null;

/** `u`'s turn to move in the bound cycle. */
export function boundTurn(world: World, u: Unit): boolean {
  const cycle = FIRE_HALT.fireS + FIRE_HALT.moveS;
  return (world.time + (u.id % FIRE_HALT.groups) * FIRE_HALT.moveS) % cycle < FIRE_HALT.moveS;
}

/** Orders carried out by bounds from the first contact on: an assault, or an errand of its own (not a place in a line). */
export const forwardOrder = (u: Unit, s: Front | undefined): boolean => !u.manual && (u.opRole !== 'line' || !!u.spearhead || s?.posture === 'assault' || byBounds(u));

const holding = (s: Front | undefined): boolean => !!s && (s.posture === 'hold' || s.posture === 'fortify' || s.posture === 'withdraw');

function presses(world: World, u: Unit, t: Unit, since: number): boolean {
  const s = unitFront(world.factions[u.owner], u);
  if (forwardOrder(u, s) || hurries(u)) return true;
  if (!u.manual && !holding(s) && (t.moraleState !== 'normal' || t.routing)) return true;
  return world.time - since >= FIRE_HALT.stallS;
}

function read(world: World, u: Unit, m: Memo): Stance {
  const t = world.unitAlive(u.targetId);
  const w = u.primary;
  if (!t || !w) return 'free';
  const d = dist(u.pos, t.pos);
  if (d > w.range * (u.fireHalt || !u.moving ? 1 : FIRE_HALT.effectiveK) || canEngage(world, u, w, t) !== null) return 'free';
  if (world.time - m.lastAt > FIRE_HALT.lapseS) m.since = world.time;
  m.lastAt = world.time;
  if (world.time - m.since < FIRE_HALT.firstFireS || !boundTurn(world, u)) return 'fire';
  return presses(world, u, t, m.since) ? 'bound' : 'fire';
}

/** What `u` does about its target now (worked out once per think and target). */
export function fireStance(world: World, u: Unit): Stance {
  if (!HALT_FIRE_AB.on || !haltsToFire(u)) return 'free';
  let m = memos.get(u);
  if (!m) memos.set(u, (m = { since: world.time, lastAt: -1e9, tick: -1, target: -1, stance: 'free' }));
  if (m.tick === world.tick && m.target === (u.targetId ?? -1)) return m.stance;
  m.stance = read(world, u, m);
  m.tick = world.tick;
  m.target = u.targetId ?? -1;
  return m.stance;
}

/** On a forward order and its turn to move, with or without a target: fire that does not pin it does not stop it. */
export const boundsNow = (world: World, u: Unit): boolean =>
  HALT_FIRE_AB.on && haltsToFire(u) && u.moraleState !== 'pinned' && boundTurn(world, u) && forwardOrder(u, unitFront(world.factions[u.owner], u)) && fireStance(world, u) !== 'fire';

/** Movements a squad finishes before it fires: away from the enemy, out of shellfire, to cover close by, ordered by hand. */
const RUNS: ReadonlySet<string> = new Set(['status.fallingBack', 'status.fallingBackBound', 'status.regrouping', 'status.dispersing', 'status.takingCover', 'status.toCover',
  'status.withdraw', 'status.manualMove', 'status.manualRetreat', 'status.manualHold', 'status.tankAlert', 'status.rearming', 'status.mustering']);

function runs(u: Unit): boolean {
  if (u.behavior === 'retreat' || u.behavior === 'recover' || u.behavior === 'routing' || u.behavior === 'evacuate' || RUNS.has(u.status)) return true;
  const left = u.dest ? dist(u.pos, u.dest) : Infinity;
  return (u.status === 'status.bounding' && left <= FIRE_HALT.finishM) || (u.status === 'status.enteringStructure' && left <= FIRE_HALT.coverRunM);
}

/** Orders whose status gives way to "engaging" while the squad stands and fires. */
const MARCHING: ReadonlySet<string> = new Set(['status.advancing', 'status.assaultCity', 'status.orderAttack', 'status.orderMove', 'status.bounding', 'status.maneuver', 'status.spearhead', 'status.occupy']);

/**
 * End of the unit executor: hold `u` where it is while it fires (`Unit.fireHalt`; movement.ts keeps the route),
 * and say whether it may fire on the move (`Unit.fireMove`: the last rush of a bound, or a bridge or ford, where
 * it neither stops nor leaves the enemy's fire unanswered).
 */
export function applyFireHalt(world: World, u: Unit): void {
  if (u.def.kind !== 'infantry') return;
  u.fireHalt = false;
  u.fireMove = false;
  if (!HALT_FIRE_AB.on || !haltsToFire(u)) return;
  // 5.2: the ladder has decided (squadLadder.ts); below: a squad on a duty or a manual order.
  const mind = LADDER_AB.on ? freshMind(world, u) : null;
  if (mind) {
    u.fireHalt = mind.stand;
    u.fireMove = mind.fireMove;
    return;
  }
  const st = fireStance(world, u);
  if (st === 'free' || runs(u)) return;
  if (crossingState(world, u) > 0) {
    u.fireMove = true;
    return;
  }
  if (st === 'fire') {
    u.fireHalt = true;
    if (MARCHING.has(u.status)) u.status = 'status.engaging';
    return;
  }
  const t = world.unitAlive(u.targetId);
  u.fireMove = t !== null && dist(u.pos, t.pos) <= FIRE_HALT.rushM;
}

/** Weapons: a foot squad on the move holds its fire unless `fireMove` allows it. */
export const holdsFireMoving = (u: Unit): boolean => u.moving && HALT_FIRE_AB.on && u.fireMove !== true && haltsToFire(u);
