import { Ground } from './terrain';
import { hostileMask } from './spatial';
import type { Unit } from './types';
import { dist } from './vec';
import type { World } from './world';

/**
 * 6.0 stage E step 2: truck-towed guns (docs/STAGE_E_SPEC.md section 4).
 *
 * The tow truck is a STATE of the gun, not a unit (owner default 3): a towed gun that is *limbered* is the gun behind
 * its truck, one unit. It rides on the machinery of the motorised squad: `Unit.mounted` already means "in a truck"
 * (cannot fire: combat.ts; denies no ground: supplyField.ts; does not wade: riverProfile.ts; a vehicle in the column
 * and at a crossing: column.ts, crossingArbiter.ts; snapshot flag bit 64; drawn as trucks: render/units/convoy.ts).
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
    howitzer: { hitchS: 8, speedShare: 0.7, limberTripM: 180, unlimberEnemyM: 450 },
  } as Record<string, { readonly hitchS: number; readonly speedShare: number; readonly limberTripM: number; readonly unlimberEnemyM: number }>,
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
  /** Ticks between looks (as the motorised squad's). */
  lookTicks: 10,
} as const;

/** A/B switch (lab: `--ab TOW_AB=off` = every gun is moved by hand, as before stage E). */
export const TOW_AB = { on: true };

const rowOf = (u: Unit): (typeof TOW.rows)[string] | undefined => (TOW_AB.on && !u.fixed ? TOW.rows[u.def.id] : undefined);

/** Is `u` a gun with a tow truck? */
export const tows = (u: Unit): boolean => rowOf(u) !== undefined;

/** Is `u` a towed gun behind its truck now? */
export const limbered = (u: Unit): boolean => u.mounted && tows(u);

/** Share of the motor speed `u` rides at (1 for a squad in its trucks). */
export const rideSpeedShare = (u: Unit): number => rowOf(u)?.speedShare ?? 1;

/** Damage multiplier of `u` riding (for damage.ts; the squad's own is MOTOR.mountedDamageMul). */
export const towDamageMul = (u: Unit): number => (limbered(u) ? TOW.damageMul : 1);

const ctx: { world: World | null; f: number; tank: boolean } = { world: null, f: 0, tank: false };
const known = (o: Unit): boolean => o.hp > 0 && ctx.world!.isHostile(ctx.f, o.owner) && ctx.world!.knows(ctx.f, o) && (!ctx.tank || (o.def.kind === 'vehicle' && o.primary !== null));
function knownNear(world: World, u: Unit, r: number, tank: boolean): boolean {
  ctx.world = world;
  ctx.f = u.owner;
  ctx.tank = tank;
  const hit = world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), known) !== null;
  ctx.world = null;
  return hit;
}

const nearDeck = (world: World, u: Unit): boolean => world.terrain.bridges.some((b) => dist(u.pos, b) <= b.length / 2 + TOW.deckClearM);

/**
 * The towed gun's turn of movement.handleMount (after the mount / dismount clock): limber or unlimber. True when the
 * state changed (the unit does not step this tick). A changed state drops the route: the truck and the crew by hand
 * use different grids (world.navFor), and the movement step plans again at once.
 */
export function towStep(world: World, u: Unit, wantsMove: boolean): boolean {
  const row = rowOf(u);
  if (!row) return false;
  if ((world.tick + u.id) % TOW.lookTicks !== 0 && !(u.mounted && world.time - u.lastDamagedAt < 1)) return false;
  let want = wantsMove && !u.routing && !knownNear(world, u, row.unlimberEnemyM, false);
  if (u.mounted) {
    if (want && world.time - u.lastDamagedAt < TOW.hitS && knownNear(world, u, TOW.hitTankM, true)) want = false;
    // Not on a crossing or in its mouth: it drives clear first.
    if (!want && wantsMove && nearDeck(world, u)) want = true;
  } else if (want) {
    const trip = u.dest ? dist(u.pos, u.dest) : 0;
    const road = world.nav(true, TOW.slopeDeg, true);
    // Only packed, for a trip worth the hitching, not under fire, not in a ford, and where a truck can stand at both ends
    // (else the crew moves it by hand, as before).
    want = u.setup === 'packed' && trip > row.limberTripM && world.time - u.lastDamagedAt > TOW.calmS
      && world.terrain.groundAt(u.pos.x, u.pos.z) !== Ground.Ford && road.walkableXZ(u.pos.x, u.pos.z) && !!u.dest && road.walkableXZ(u.dest.x, u.dest.z);
  }
  if (want === u.mounted) return false;
  u.mounted = want;
  u.mountUntil = world.time + row.hitchS;
  if (u.dest && u.path.length > 0) {
    u.path = [];
    u.pathIdx = 0;
    u.pathPartial = true;
    u.pathFailed = false;
  }
  return true;
}
