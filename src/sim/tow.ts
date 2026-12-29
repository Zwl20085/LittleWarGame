import { groupOf } from './groups/battleGroups';
import { namedFor } from './groups/tankDeal';
import { isIndirect } from './combat';
import { motorSpeed } from './movement';
import { Ground } from './terrain';
import { isCombatant } from './formulas';
import { hostileMask } from './spatial';
import { supplyMoveMulAs } from './supplyState';
import type { Unit } from './types';
import { dist, type V2 } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E step 2: truck-towed guns (docs/STAGE_E_SPEC.md section 4).
 *
 * The tow truck is a STATE of the gun, not a unit (owner default 3): a towed gun that is *limbered* is the gun behind
 * its truck, one unit. It rides on the machinery of the motorised squad: `Unit.mounted` already means "in a truck"
 * (cannot fire: combat.ts; denies no ground: supplyField.ts; does not wade: riverProfile.ts; a vehicle in the column
 * and at a crossing: column.ts, crossingArbiter.ts; snapshot flag bit 64). Drawn as its truck with the gun on the tow bar: render/unitViews.drawTow.
 * `movement.handleMount` asks `towStep` for a towed gun instead of the squad's rule.
 *
 * States: set -> packing -> packed -> hitching -> limbered -> unhitching -> packed -> setting -> set. Packing and
 * setting up are the crew weapon's own (units.csv pack_seconds, setup_seconds; movement.handleSetupBeforeMove);
 * hitching and unhitching are `mountUntil` with `hitchS` of the gun's row.
 *
 * Not `isMotorized` (upgradestats.ts): lifts, upgrades and unit cards read that; `ridesTruck` is the wider question.
 */
export const TOW = {
  rows: {
    /** hitchS: hitch / unhitch (s). speedShare: of the motor speed (movement.MOTOR.speed). limberTripM: limbers for a trip longer than this. unlimberEnemyM: unlimbers (and does not limber) with a known enemy this near. */
    at_gun: { hitchS: 4, speedShare: 0.85, limberTripM: 120, unlimberEnemyM: 300 },
    aa_gun: { hitchS: 5, speedShare: 0.8, limberTripM: 140, unlimberEnemyM: 300 },
    howitzer: { hitchS: 8, speedShare: 0.7, limberTripM: 180, unlimberEnemyM: 450 },
    /** (no truck before it: it is one. Hitching is the raising and lowering of its jacks) */
    tactical_launcher: { hitchS: 3, speedShare: 0.9, limberTripM: 40, unlimberEnemyM: 60, selfMoved: true },
    missile_launcher: { hitchS: 3, speedShare: 0.8, limberTripM: 40, unlimberEnemyM: 60, selfMoved: true },
    /** (it hitches up while the enemy its salvo fell on is still about) */
    salvo_launcher: { hitchS: 5, speedShare: 0.85, limberTripM: 100, unlimberEnemyM: 170 },
  } as Record<string, { readonly hitchS: number; readonly speedShare: number; readonly limberTripM: number; readonly unlimberEnemyM: number; readonly selfMoved?: true }>,
  /** The longest reach of a direct weapon (m): who can fire at a gun is looked for this far. */
  unlimberMaxM: 250,
  /** Damage while limbered (x; the squad in its trucks: movement.MOTOR.mountedDamageMul). */
  damageMul: 1.4,
  /** Hit within hitS (s) with a known tank within hitTankM (m): it unhitches where it stands; else it drives on. */
  hitS: 3,
  hitTankM: 150,
  /** It does not limber within calmS (s) of its last hit. */
  calmS: 8,
  /** The truck's grid: wheeled, this slope (deg; the supply truck's, units.csv). */
  slopeDeg: 22,
  /** It never unhitches within this of a deck (m): it drives clear of the crossing first. */
  deckClearM: 25,
  /** A goal no truck reaches: the truck stops at the nearest point it can stand on within this of the goal (m), and the crew pushes the gun the rest. */
  pushMaxM: 80,
  /** The same goal while it pushes: within this (m). */
  pushGoalM: 12,
  /** A gun of an artillery group on its way to its battery's post (groups/groupFires.ts) stays behind its truck until an enemy is this near (m): by hand it walks at a quarter of the speed. */
  fireGroupEnemyM: 170,
  /** Ticks between looks (as the motorised squad's). */
  lookTicks: 10,
} as const;

/** A/B switch (lab: `--ab TOW_AB=off` = every gun is moved by hand, as before stage E). */
/** `door`: no hitching or unhitching while held at a crossing or let through and not over yet (off: as before the 6.0 review). */
export const TOW_AB = { on: true, door: true };

/** Status keys of a towed gun, and of one that drives itself (src/ui/i18n.ts). */
export const TOW_STATUS = { hitching: 'status.hitching', towed: 'status.towed', unhitching: 'status.unhitching' } as const;
const OWN_STATUS = { hitching: 'status.stowing', towed: 'status.driving', unhitching: 'status.halting' } as const;

/** The goal a gun is being pushed to by hand after its truck stopped short of it (it does not limber again for that goal). */
const pushedTo = new WeakMap<Unit, V2>();

/**
 * The truck stopped short of goal `goal` (no truck stands there) and the gun unhitched: the crew pushes it the rest.
 * Remembered so the gun does not limber again for the same goal.
 */
export function notePush(u: Unit, goal: V2): void {
  pushedTo.set(u, { x: goal.x, z: goal.z });
}

const rowOf = (u: Unit): (typeof TOW.rows)[string] | undefined => (TOW_AB.on && !u.fixed ? TOW.rows[u.def.arm] : undefined);

/** Falling back: it stays behind its truck whatever is near, and limbers to get away. */
const fallsBack = (u: Unit): boolean => u.routing || u.behavior === 'retreat' || u.behavior === 'routing' || u.behavior === 'evacuate';

/** Is `u` a gun with a tow truck? */
export const tows = (u: Unit): boolean => rowOf(u) !== undefined;

/** Is `u` a towed gun behind its truck now? */
export const limbered = (u: Unit): boolean => u.mounted && tows(u);

/** Share of the motor speed `u` rides at (1 for a squad in its trucks). */
export const rideSpeedShare = (u: Unit): number => rowOf(u)?.speedShare ?? 1;

/** Damage multiplier of `u` riding (for damage.ts; the squad's own is MOTOR.mountedDamageMul). */
export const towDamageMul = (u: Unit): number => (limbered(u) ? TOW.damageMul : 1);

const ctx: { world: World | null; f: number; tank: boolean } = { world: null, f: 0, tank: false };
// An armed fighting unit: a lone supply truck or a commander's car is no reason to unhitch.
const known = (o: Unit): boolean => o.hp > 0 && o.primary !== null && isCombatant(o.def) && ctx.world!.isHostile(ctx.f, o.owner) && ctx.world!.knows(ctx.f, o) && (!ctx.tank || o.def.kind === 'vehicle');
function knownNear(world: World, u: Unit, r: number, tank: boolean): boolean {
  ctx.world = world;
  ctx.f = u.owner;
  ctx.tank = tank;
  const hit = world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), known) !== null;
  ctx.world = null;
  return hit;
}

/** The shortest trip that takes less time behind the truck than by hand, hitching and unhitching counted (m). */
const quickerM = (world: World, u: Unit, row: { readonly hitchS: number; readonly speedShare: number }): number => (2 * row.hitchS) / Math.max(1e-6, 1 / u.def.speed - 1 / (motorSpeed(world) * row.speedShare));

/** A known enemy has it within reach and in sight of a weapon that fires direct. */
export function inSights(world: World, u: Unit, p: V2 = u.pos): boolean {
  const y = world.terrain.heightAt(p.x, p.z) + 1.3;
  return world.spatial.findOwner(p.x, p.z, TOW.unlimberMaxM, hostileMask(world, u.owner), (e) => e.hp > 0 && e.primary !== null && !isIndirect(e.primary) && !e.routing && !e.mounted
    && dist(e.pos, p) <= e.primary.range && world.knows(u.owner, e) && world.terrain.los(e.pos.x, e.y + 1.5, e.pos.z, p.x, y, p.z)) !== null;
}

const nearDeck = (world: World, u: Unit): boolean => world.terrain.bridges.some((b) => dist(u.pos, b) <= b.length / 2 + TOW.deckClearM);

/**
 * The towed gun's turn of movement.handleMount (after the mount / dismount clock): limber or unlimber. True when the
 * state changed (the unit does not step this tick). A changed state drops the route: the truck and the crew by hand
 * use different grids (world.navFor), and the movement step plans again at once.
 */
export function towStep(world: World, u: Unit, wantsMove: boolean, atDoor = false): boolean {
  const row = rowOf(u);
  if (!row) return false;
  // What the unit's card reads (set every step: the think's own status is older than this state).
  const says = row.selfMoved ? OWN_STATUS : TOW_STATUS;
  if (world.time < u.mountUntil) u.status = u.mounted ? says.hitching : says.unhitching;
  else if (u.mounted) u.status = says.towed;
  if (world.time < u.mountUntil) return true;
  if ((world.tick + u.id) % TOW.lookTicks !== 0 && !(u.mounted && world.time - u.lastDamagedAt < 1)) return false;
  if (!TOW_AB.door) atDoor = false;
  const back = fallsBack(u);
  // (named for a tank that nobody has under fire yet: the foot waits for it. By hand it took minutes; it rides until somebody can fire at it)
  const called = !back && u.def.arm === 'at_gun' && namedFor(world, u) !== null;
  const threat = !back && (called ? inSights(world, u) : knownNear(world, u, u.def.arm === 'howitzer' && groupOf(world, u)?.kind === 'artillery' ? TOW.fireGroupEnemyM : row.unlimberEnemyM, false));
  // noTow: the player's standing choice (command holdTow); a gun under tow then unhitches once clear of a deck.
  let want = wantsMove && !threat && !u.noTow;
  // Cut off and the truck's fuel gone (supplyState: the vehicle's rule): it unhitches where it is and goes by hand.
  if (supplyMoveMulAs(world, u, true) === 0) want = false;
  else if (u.mounted) {
    if (want && !back && world.time - u.lastDamagedAt < TOW.hitS && knownNear(world, u, TOW.hitTankM, true)) want = false;
    // Not on a crossing or in its mouth: it drives clear first.
    if (!want && wantsMove && nearDeck(world, u)) want = true;
    // At a crossing's door (waiting in its hold area with no route, or let through and not over yet: crossingArbiter.ts)
    // it stays behind its truck, unless an enemy is near.
    if (!want && atDoor && !threat && !u.noTow) want = true;
  } else if (want && atDoor) want = false; // nor does it hitch in the queue or on its way onto the deck
  else if (want) {
    const road = world.nav(true, TOW.slopeDeg, true);
    // Where the truck would stop: the goal, or the nearest ground a truck stands on (the last stretch is by hand).
    const stop = !u.dest ? null : road.walkableXZ(u.dest.x, u.dest.z) ? u.dest : road.nearestPassable(u.dest, TOW.pushMaxM);
    const trip = stop ? dist(u.pos, stop) : 0;
    const pushing = pushedTo.get(u);
    if (pushing && u.dest && dist(pushing, u.dest) > TOW.pushGoalM) pushedTo.delete(u);
    // Only packed, for a trip worth the hitching, not under fire, not in a ford, where a truck can stand here and at (or
    // within pushMaxM of) the goal, and not on the last stretch it is already pushing (else by hand, as before).
    want = u.setup === 'packed' && trip > (called ? quickerM(world, u, row) : row.limberTripM) && (back || world.time - u.lastDamagedAt > TOW.calmS)
      && world.terrain.groundAt(u.pos.x, u.pos.z) !== Ground.Ford && road.walkableXZ(u.pos.x, u.pos.z) && !!stop && !pushedTo.has(u);
  }
  if (want === u.mounted) return false;
  u.mounted = want;
  u.mountUntil = world.time + row.hitchS;
  u.status = want ? says.hitching : says.unhitching;
  if (u.dest && u.path.length > 0) {
    u.path = [];
    u.pathIdx = 0;
    u.pathPartial = true;
    u.pathFailed = false;
  }
  return true;
}
