import { worksNear } from './worksNear';
import { supplyMoveMul, supplyMoveMulAs, noFuelStop } from './supplyState';
import { COMBAT } from './config';
import type { NavGrid } from './nav';
import { groundMul, moveClassOf, transportRules } from './transport';
import { aboard, railLeg } from './rail';
import { foeTooNear, roadUnderFire } from './rideSafe';
import type { Unit } from './types';
import { pivotRate } from './armourFacing';
import { clamp, DEG, dist, headingTo, turnToward, type V2, angleDiff } from './vec';
import type { World } from './world';
import { updateWorksCover } from './works';
import { isStructure, updateStructureGarrison } from './structures';
import { queuedRoute, queueRoute } from './routeQueue';
import { pocketExit } from './pocket';
import { zocMul } from './zoc';
import { mineSpeedMul } from './minefields';
import { isMotorized } from './upgradestats';
import { longRouteNav } from './march';
import { columnMul, crossingState, onRoute } from './column';
import { fileRoute } from './files';
import { deckDest, deckRoute, deckWalk, keepFooting, laneTick } from './deckLane';
import { COLUMN, SEPARATION, formationOf } from './formationTable';
import { Ground } from './terrain';
import { offTrench } from './navWorks';
import { contractFor } from './goalContract';
import { failGoal, goalBlocked, goalRests, goalTick, pauseGoal, settleShort } from './goalState';
import { GOAL, MOVE_CONTRACT_AB, type WaitCause } from './goalTable';
import { reachableDest } from './reachableDest';
import { completeTail, TAIL_SEARCH_M } from './routeTail';
import { standPoint, type StandOpts } from './standPoint';
import { BRIDGE_CHOICE, chooseBridge, heldBridgeVia, rechooseBridge } from './corridor';
import { arbiterHeld, arbiterAsks, arbiterTick, atCrossing, atDoor, noteRoute } from './crossingArbiter';
import { marchClock, moveScale } from './moveScale';
import { notePush, rideSpeedShare, TOW, tows, towStep } from './tow';
import { slopeSpeedMul } from './slopeTable';
import { noted } from './groups/ask';

export { reachableDest };

const rawDests = new WeakMap<Unit, V2>();
/** Since when the unit has been held by the column without a break (s; queue re-choice). */
const queuedSince = new WeakMap<Unit, number>();
/** Read by the Rust pilot's checks (pilot/). */
export const heldSince = (u: Unit): number | undefined => queuedSince.get(u);
/** Units walking to a lane via point (corridor.ts) instead of their goal. */
const laneVias = new WeakSet<Unit>();

/**
 * Set a movement destination; path is (re)computed lazily and rate-limited. What becomes of it: goalState(u) (goalState.ts).
 * `opts.withinM`: how far from `dest` still serves the order (e.g. a capture radius; standPoint.ts).
 */
export function moveTo(world: World, u: Unit, dest: V2, force = false, opts?: StandOpts): void {
  if (u.fixed || noted(u, dest)) return; // (groups/ask.ts: a proposer only says where it would go)
  if (u.ridingTankId != null) {
    u.dest = { x: dest.x, z: dest.z };
    return;
  }
  // The one crossing arbiter (crossingArbiter.ts): the same order keeps a unit in the hold area of a deck it may not go onto yet.
  if (arbiterHeld(world, u, dest)) return;
  if (!force && goalRests(world, u, dest)) return;
  const prevRaw = rawDests.get(u);
  // 5.1 crowding round 4 (corridor.ts): at its lane's via point the unit re-plans although the goal is unchanged.
  const atVia = laneVias.has(u) && !!u.dest && dist(u.pos, u.dest) < 10;
  if (!force && prevRaw && Math.abs(prevRaw.x - dest.x) < 4 && Math.abs(prevRaw.z - dest.z) < 4 && u.dest && !u.rail && !atVia) {
    if ((u.path.length > 0 && !u.pathPartial) || (!u.pathFailed && dist(u.pos, u.dest) < 10)) return;
  }
  rawDests.set(u, { x: dest.x, z: dest.z });
  // 3.0 railways (rail.ts): a far trip may go by train: walk to the station, or wait / ride.
  const leg = railLeg(world, u, dest);
  const contract = MOVE_CONTRACT_AB.stand ? orderPoint(world, u, dest, force, opts, !!leg) : null;
  if (leg?.hold) return;
  if (leg) dest = leg.to;
  // A held deck (corridor.chooseBridge, or a queue re-choice) comes before the front's lane via: the
  // river is crossed first, then the lane resumes (the hold ends on the goal's side of the deck).
  const via = leg ? null : heldBridgeVia(world, u, dest);
  if (via) {
    laneVias.add(u);
    dest = via;
  } else laneVias.delete(u);
  if (contract) {
    dest = via || leg ? standPoint(world, u, dest).point : contract;
    // Already at the best point of a goal out of reach: say so instead of planning the same way again.
    if (u.goal?.state === 'unreachable' && !via && !leg && dist(u.pos, u.goal.point) <= GOAL.arriveM) return settleShort(world, u, u.goal);
  } else dest = reachableDest(world, u, dest);
  if (!force && u.dest && dist(u.dest, dest) < 6 && (u.path.length > 0 || dist(u.pos, dest) < 10)) return;
  // A consumed horizon-limited path must continue at once; everything else is rate-limited.
  // A long route is kept longer when the goal only drifts (group slots shift a little every
  // think): the horizon stretch gets re-planned anyway before the drift matters.
  const continuing = u.pathPartial && u.path.length === 0;
  const holdUntil = u.path.length > 0 && dist(u.pos, dest) > FAR_ROUTE_M ? u.repathAt + FAR_ROUTE_HOLD_S : u.repathAt;
  if (!force && !continuing && world.time < holdUntil && u.dest && dist(u.dest, dest) < 25) return;
  if (!contract) dest = snaps51(world, u, dest);
  u.dest = { ...dest };
  u.repathAt = world.time + 2 + world.rngAi.next();
  // Long trips share a cached flow field; short hops use a small A*.
  const nav = world.navFor(u);
  // Long routes: vehicles share the most conservative vehicle grid (a route legal for a heavy
  // tank is legal for every vehicle) so all vehicle classes reuse the same cached flow fields;
  // 5.1: its road-keeping march version when marching (march.ts). 3.0: wheeled vehicles (trucks)
  // keep their own road-hugging grid (transport.ts wheeledNav).
  const longNav = longRouteNav(world, u, nav, dist(u.pos, dest));
  const long = dist(u.pos, dest) > 120;
  let res = long ? longNav.pathByField(u.pos, dest, PATH_HORIZON_CELLS, true) : nav.findPath(u.pos, dest, 4000);
  // 5.0: the shared field went stale (terrain changed) and is not searched this far yet: keep the
  // current route and wait for the route queue (routeQueue.ts), which plans this again.
  if (!res.ok && res.reason === 'STALE') {
    queueRoute(world, u, longNav);
    return;
  }
  // 5.1 round 5 (corridor.ts): the route's bridge is crowded and another usable one is near the way: cross there.
  const bridgeVia = long && !via && res.ok ? chooseBridge(world, u, res.points, dest) : null;
  if (bridgeVia) {
    const alt = longNav.pathByField(u.pos, bridgeVia, PATH_HORIZON_CELLS, true);
    if (alt.ok) {
      res = alt;
      dest = bridgeVia;
      u.dest = { ...bridgeVia };
      laneVias.add(u);
    }
  }
  // 5.2: the shared grid's last leg stops short: the unit's own grid may finish it.
  if (longNav !== nav && res.ok && res.tail) res = completeTail(nav, res, dest);
  // The shared conservative grid can call a slope-side start or goal unreachable that this
  // unit's own class can climb (a light tank on an 18° bank): fall back to its own grid.
  if (longNav !== nav && (!res.ok || res.bestEffort) && dist(u.pos, dest) > 120) {
    const own = nav.pathByField(u.pos, dest, PATH_HORIZON_CELLS, true);
    // Its own grid's field is stale: wait for the queue to search it (keep the current route).
    if (!own.ok && own.reason === 'STALE') {
      queueRoute(world, u, nav);
      return;
    }
    if (own.ok && (!own.bestEffort || !res.ok)) res = own;
  }
  // A short hop whose small search ran out although both ends are on the same connected ground
  // (across a river or a ravine from its post, the way round is a far bridge or ford): search
  // further instead of calling it unreachable (2.2 soak: a mortar 50 m from its post, across a
  // stream, 'unreachable' for ten minutes).
  if ((!res.ok || res.bestEffort) && dist(u.pos, dest) <= (res.ok && res.tail ? TAIL_SEARCH_M : 120) && nav.regionAt(dest) !== 0 && nav.regionFrom(u.pos) === nav.regionAt(dest)) {
    const far = nav.findPath(u.pos, dest, DETOUR_SEARCH_CELLS);
    if (far.ok && !far.bestEffort) res = far;
  }
  // Short direct routes: retry with corner squeezes allowed before giving up.
  if (!res.ok && dist(u.pos, dest) <= 120) res = nav.findPath(u.pos, dest, 4000, true);
  // Short hops inside towns: the 8 m graph may put start and goal in different street pockets
  // although the 2 m raster connects them; walk the raster directly.
  if (!res.ok && dist(u.pos, dest) <= SHORT_HOP_M) {
    const pts = world.terrain.detour(u.pos, dest, 40, nav.walkFn);
    if (pts && pts.length > 0) res = { ok: true, points: pts, partial: dist(pts[pts.length - 1], dest) > 3 };
  }
  u.legCheckIdx = -1;
  // A best-effort path that ends where we already stand means the goal is cut off: report it
  // as unreachable (rate-limited) rather than re-searching every think.
  const stalled = res.ok && res.partial && res.points.length > 0 && dist(res.points[res.points.length - 1], u.pos) < 8 && dist(u.pos, dest) > 12;
  if (res.ok && !stalled) {
    // 5.1: foot groups on a long route walk in march files and leave them for their own slot (files.ts).
    const files = long ? fileRoute(world, u, nav, res.points, dest, res.partial) : res.points;
    u.path = deckRoute(world, u, files, dest); // 5.1 deckLane.ts: over a river on the deck
    u.pathIdx = 0;
    u.pathFailed = false;
    u.pathPartial = res.partial;
    noteRoute(world, u);
  } else {
    u.path = [];
    u.pathFailed = true;
    u.pathPartial = false;
    u.status = 'status.unreachable';
    failGoal(world, u, 'route');
  }
}

/** 5.2 the stand point of moveTo's order `dest` (goalContract.ts); a re-plan of the route in hand (`dest` = u.dest) is no new order. */
function orderPoint(world: World, u: Unit, dest: V2, force: boolean, opts: StandOpts | undefined, byRail: boolean): V2 {
  if (force && u.goal && u.dest && u.dest.x === dest.x && u.dest.z === dest.z) return standPoint(world, u, dest).point;
  return contractFor(world, u, dest, opts, byRail).point;
}

/** The 5.1 snaps after reachableDest (MOVE_CONTRACT_AB.stand off): out of houses, a vehicle off trench bands, a goal over a river onto the deck. */
function snaps51(world: World, u: Unit, dest: V2): V2 {
  const free = world.terrain.freeNear(dest, 40);
  return deckDest(world, u, u.def.kind === 'vehicle' ? offTrench(world, world.navFor(u), free) : free);
}

/** What keeps `u` from getting on right now (goalState.ts: how long that may last). */
function holdCause(world: World, u: Unit): WaitCause {
  if (atCrossing(u)) return 'gate';
  if (u.fireHalt) return 'halt';
  if (u.setup === 'setting' || u.setup === 'packing' || world.time < u.mountUntil) return 'setup';
  if (u.path.length === 0 && queuedRoute(world, u)) return 'queue';
  return u.path.length > 0 && (u.columnMul ?? 1) < 1 ? 'column' : 'stall';
}

/** The watchdog gives the order up: the route is dropped and the goal is blocked. */
function dropStuck(world: World, u: Unit): void {
  stop(u);
  u.pathFailed = true;
  failGoal(world, u, 'stuck');
}

/**
 * 5.1 queue re-choice (corridor.rechooseBridge): a unit held by the column short of a deck (not on one:
 * crossing state < 2; within BRIDGE_CHOICE.requeueReachM) for BRIDGE_CHOICE.requeueS weighs the decks
 * again for its order's goal; when it switches it re-plans over the new deck at once. True when it
 * re-planned (this tick's step is skipped).
 */
function requeue(world: World, u: Unit): boolean {
  const since = queuedSince.get(u);
  if (since === undefined) {
    queuedSince.set(u, world.time);
    return false;
  }
  if (marchClock(world, world.time - since) < BRIDGE_CHOICE.requeueS) return false;
  queuedSince.set(u, world.time);
  const goal = rawDests.get(u);
  if (!goal || crossingState(world, u) === 2 || !rechooseBridge(world, u, goal)) return false;
  moveTo(world, u, goal, true);
  return true;
}

/** About to be staged at a busy deck: another deck may be quicker (corridor.chooseBridge with the arbiter's queues); true when it switched and re-planned. */
function rechooseAtGate(world: World, u: Unit): boolean {
  const goal = rawDests.get(u);
  if (!goal || !chooseBridge(world, u, u.path.slice(u.pathIdx), goal, BRIDGE_CHOICE.requeueMargin)) return false;
  moveTo(world, u, goal, true);
  return true;
}

/** Search budget (8 m cells) for a short hop that has to go the long way round. */
const DETOUR_SEARCH_CELLS = 150000;
/** Long routes are built in stretches of this many nav cells (8 m each): bounded cost per call. */
const PATH_HORIZON_CELLS = 80;
/** Beyond this distance a drifting goal (< 25 m) keeps the current path for extra seconds. */
const FAR_ROUTE_M = 200;
const FAR_ROUTE_HOLD_S = 6;

export function stop(u: Unit): void {
  if (noted(u, null)) return;
  u.path = [];
  u.pathIdx = 0;
  u.dest = null;
  u.pathPartial = false;
  u.pathFailed = false;
  rawDests.delete(u);
  pauseGoal(u);
}

/** Need to pack a crew weapon before moving (MG 2 s, AT 4 s …). Returns true while busy. */
function handleSetupBeforeMove(u: Unit, wantsMove: boolean, dt: number, now: number): boolean {
  if (u.def.setupSeconds <= 0) return false;
  if (u.setup === 'setting' || u.setup === 'packing') {
    u.setupTimer -= dt;
    if (u.setupTimer <= 0) u.setup = u.setup === 'setting' ? 'set' : 'packed';
    return true;
  }
  if (wantsMove && u.setup === 'set') {
    u.setup = 'packing';
    u.setupTimer = u.def.packSeconds;
    return true;
  }
  // 6.0 stage E (tow.ts): a towed gun unhitches before it sets up.
  if (!wantsMove && u.setup === 'packed' && !u.routing && !u.mounted && now >= u.mountUntil) {
    u.setup = 'setting';
    u.setupTimer = u.def.setupSeconds;
    return true;
  }
  return false;
}

/**
 * Motorized infantry (user request): rides its trucks on long, safe trips — vehicle-like
 * speed, cannot fight, extra damage while mounted — and dismounts (a few seconds) near the
 * enemy, when fired upon or at the end of the trip.
 */
export const MOTOR = {
  speed: 5.2,
  mountSeconds: 5,
  minTripM: 180,
  mountedDamageMul: 1.15,
} as const;

/** 6.0 battle groups: what is left of the march of the group whose trucks `u` rides (m; liftRide.ts sets it). A leg's end is no trip's end. */
export const RIDE_ON: { left: ((world: World, u: Unit) => number) | null } = { left: null };

/** Speed of a squad riding its trucks (m/s) at the movement-speed scale in force. */
export const motorSpeed = (world: World): number => MOTOR.speed * moveScale(world);

/** May squad `u` not ride here? Riding: what it covers while it gets down must be out of fire; to get on: a trip worth it. */
export const rideUnsafe = (world: World, u: Unit): boolean =>
  (!u.mounted && foeTooNear(world, u)) || roadUnderFire(world, u, u.mounted ? motorSpeed(world) * MOTOR.mountSeconds : MOTOR.minTripM, MOTOR.mountSeconds);

/** The truck's stop is the nearest cell to the goal, not the nearest point: this much over TOW.pushMaxM is still the last stretch (m). */
const PUSH_SLACK_M = 24;

/** Mount/dismount state machine; true while the squad is getting on or off its trucks. */
function handleMount(world: World, u: Unit, wantsMove: boolean): boolean {
  const towed = tows(u);
  if (!towed && !isMotorized(u)) return false;
  if (towed) {
    // 6.0 stage E: a towed gun limbers and unlimbers by its own rule (tow.ts).
    const was = u.mounted;
    const changed = towStep(world, u, wantsMove, atCrossing(u) || (wantsMove && atDoor(world, u, !u.mounted)));
    // The last stretch: the truck stopped at the nearest ground it stands on, short of the order's goal; the crew pushes the gun there.
    const goal = rawDests.get(u);
    if (changed && was && !u.mounted && !wantsMove && goal && dist(u.pos, goal) > GOAL.arriveM && dist(u.pos, goal) <= TOW.pushMaxM + PUSH_SLACK_M) {
      notePush(u, goal);
      moveTo(world, u, goal, true);
    }
    return changed;
  }
  if (world.time < u.mountUntil) return true;
  // Re-evaluated every ~0.5 s per unit (spatial query), not every tick.
  if ((world.tick + u.id) % 10 !== 0 && !(u.mounted && world.time - u.lastDamagedAt < 1)) return false;
  const on = u.liftRide && RIDE_ON.left ? RIDE_ON.left(world, u) > MOTOR.minTripM : false;
  const trip = u.dest ? dist(u.pos, u.dest) : 0;
  let want = (on || (wantsMove && trip > MOTOR.minTripM)) && world.time - u.lastDamagedAt > 8 && !u.routing;
  // (not where a known enemy can fire at the road: rideSafe.ts)
  if (want && rideUnsafe(world, u)) want = false;
  // 6.0: nobody gets on the trucks in the water of a ford (mounted squads do not wade: riverProfile.wadesFords).
  if (want && !u.mounted && world.terrain.groundAt(u.pos.x, u.pos.z) === Ground.Ford) want = false;
  if (want === u.mounted) return false;
  u.mounted = want;
  u.mountUntil = world.time + MOTOR.mountSeconds;
  return true;
}

export function speedOf(world: World, u: Unit, heading: number): number {
  if (u.mounted) {
    const g = world.terrain.groundAt(u.pos.x, u.pos.z);
    // 3.0: riding its trucks = wheeled off road (transport.ts); 2.2 vehicle table when transport is off.
    // Slowed as a unit on foot is: pinned or suppressed (the strongest only; routing is not held back), cut off from supply (supplyState.ts).
    const status = u.routing ? 1 : u.moraleState === 'pinned' ? 0.25 : u.moraleState === 'suppressed' ? 0.7 : 1;
    return motorSpeed(world) * rideSpeedShare(u) * groundMul(transportRules(world.data.rules), g, 'wheeled') * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1) * status * mineSpeedMul(world, u) * zocMul(world, u) * supplyMoveMulAs(world, u, tows(u));
  }
  const veh = u.def.kind === 'vehicle';
  // Ground type and grade change slowly along a path: sample them every few ticks (perf).
  if (world.tick - u.terrainMulAt >= TERRAIN_SAMPLE_TICKS) {
    const g = world.terrain.groundAt(u.pos.x, u.pos.z);
    const grade = world.terrain.gradeAlong(u.pos.x, u.pos.z, heading);
    const tr = transportRules(world.data.rules);
    u.terrainMul = groundMul(tr, g, moveClassOf(tr, u.def)) * slopeSpeedMul(veh, grade, u.def.maxSlopeDeg);
    u.terrainMulAt = world.tick;
  }
  let s = u.def.speed * u.terrainMul * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
  // Strongest slowdown of each source only (§7).
  let status = 1;
  if (u.moraleState === 'pinned') status = 0.25;
  else if (u.moraleState === 'suppressed') status = 0.7;
  if (u.routing) status = Math.max(status, 0.9);
  s *= status;
  if (veh && u.hp < u.def.maxHp * 0.25) s *= COMBAT.lowHpVehicleSpeedMul;
  if (veh && u.primary !== null && u.ammo <= 0) s *= world.data.rules.supply.empty_vehicle_speed_multiplier;
  // 3.0: minefields slow hostile vehicles; 5.2: a level-4 belt's wire slows foot too (minefields.ts, beltWorks.ts: rules belts).
  s *= mineSpeedMul(world, u);
  return s * zocMul(world, u) * supplyMoveMul(world, u); // 6.0 stage D: cut off = slower; a vehicle out of fuel stands (supplyState.ts)
}

/**
 * Longest move integrated in one go (m). At movement scale 1 the fastest mover (a truck-borne squad on a
 * road) does 0.47 m a tick; faster ones are sub-stepped so corner radii (0.6 m), arrival radii (2.5 m) and
 * wall tests are never skipped over.
 */
export const MAX_STEP_M = 0.6;

/** Advance along path with hull-turn limits and light separation, in sub-steps of at most MAX_STEP_M. */
export function updateMovement(world: World, u: Unit): void {
  // In place: avoids one allocation per unit per tick (prev is only copied out by snapshots).
  u.prev.x = u.pos.x;
  u.prev.z = u.pos.z;
  // Its road speed, not its last speed: a unit starts, or leaves a waypoint, at full speed within a tick.
  const top = (u.mounted ? motorSpeed(world) * rideSpeedShare(u) : u.def.speed) * (world.data.rules.proposed_defaults.tempo_move_multiplier ?? 1);
  const n = Math.max(1, Math.ceil((top * world.dt) / MAX_STEP_M));
  for (let i = 1; i <= n; i++) {
    const { x, z } = u.pos;
    moveStep(world, u, world.dt / n, i === n);
    if (!u.fixed && u.hp > 0 && !aboard(u) && u.ridingTankId == null) keepFooting(world, u, x, z);
  }
  if (u.goal && (world.tick + u.id) % GOAL.checkTicks === 0 && !u.rail && u.ridingTankId == null) goalTick(world, u, () => holdCause(world, u));
}

/** One sub-step of `dt` s; `endOfTick`: the tick's final one (separation runs once a tick). */
function moveStep(world: World, u: Unit, dt: number, endOfTick: boolean): void {
  u.moving = false;
  u.speedNow = 0;
  if (u.fixed || u.hp <= 0 || aboard(u) || u.ridingTankId != null) return;
  // A consumed horizon stretch continues at once (same tick): no pause, no crew weapon
  // deploying and no motorised squad dismounting between stretches of one long route.
  // The one crossing arbiter: held short of a deck it may not go onto yet, or let through (then re-planned on the next line).
  if (arbiterAsks(world, u)) arbiterTick(world, u, rawDests.get(u), () => rechooseAtGate(world, u));
  if (u.path.length === 0 && u.pathPartial && u.dest) moveTo(world, u, u.dest, true);
  const wantsMove = u.path.length > 0 && u.pathIdx < u.path.length;
  // 6.0 stage D (B3): out of fuel it stands and says so; the order is kept and the stuck watchdog does not count
  if (noFuelStop(world, u, wantsMove)) { u.movedAt = world.time; u.progressAt = world.time; return; }
  // Not trying to walk this tick (idle, packing a gun, mounting): the displacement watchdog only
  // counts time spent trying.
  if (handleSetupBeforeMove(u, wantsMove, dt, world.time) || handleMount(world, u, wantsMove)) {
    u.movedAt = world.time;
    return;
  }
  // 5.1 halt to fire (fireHalt.ts): a squad with a target stands, its route kept; standing is not being stuck.
  // (nor is having stood without an order: the clock of a gun that held its post for a minute ran on, and its next order was dropped at the
  // first step, 6.1 soak. With an order in hand and no route, planned again and again to the same place, the clock runs on.)
  if (!wantsMove || u.fireHalt) {
    u.movedAt = world.time;
    if (wantsMove || !u.dest) u.progressAt = world.time;
    faceStopped(u, dt);
    if (endOfTick && (world.tick + u.id) % (world.aliveUnits.length > 1000 ? 14 : 6) === 0) separate(world, u, 1.8);
    return;
  }
  u.faceHeading = undefined;
  if (endOfTick) laneTick(world, u); // 5.2 deckTraffic.ts: oncoming traffic, own lane
  const wp = u.path[u.pathIdx];
  const d = dist(u.pos, wp);
  const last = u.pathIdx === u.path.length - 1;
  // Early arrival only when the next leg is clear of walls (detour corners must be rounded).
  // The wall test is evaluated once per waypoint approach, not every tick (perf).
  let near = d < (last ? 2.5 : 5);
  if (near && !last && d >= 0.6) {
    if (u.legCheckIdx !== u.pathIdx) {
      u.legCheckIdx = u.pathIdx;
      // With the unit's own walkability, not just houses, and in steps fine enough to see a leg
      // clip a house corner by a few decimetres: a detour is only finished at its corner (cutting
      // it early sent the unit back into the bank / wall it was going round, looping for minutes).
      u.legClear = world.terrain.wallFree(u.pos, u.path[u.pathIdx + 1], world.navFor(u).walkFn, LEG_CHECK_STEP_M);
    }
    near = u.legClear;
  }
  if (near) {
    u.pathIdx++;
    u.boxedUntil = 0;
    u.detours = 0;
    if (u.pathIdx >= u.path.length) {
      u.path = [];
      u.pathIdx = 0;
    }
    return;
  }
  // Stuck watchdog: no progress for a while → fresh plan; still none → drop the order (the AI
  // picks another goal) instead of standing there for the rest of the war.
  // Progress = the waypoint advanced, or the distance to it shrank by 2 m (separation jostling
  // moves a unit about without getting it anywhere).
  // Last resort on real displacement: a path that keeps advancing (detours inserted and reached,
  // waypoints skipped) while the unit stays on the same few metres is stuck all the same.
  if (Math.abs(u.pos.x - u.movedX) > STUCK_MOVE_M || Math.abs(u.pos.z - u.movedZ) > STUCK_MOVE_M) {
    u.movedX = u.pos.x;
    u.movedZ = u.pos.z;
    u.movedAt = world.time;
    // Real headway is progress too: a long route re-planned in horizon stretches keeps moving
    // its next waypoint ahead, so "distance to the waypoint" alone never shrinks (an AT gun
    // walking steadily home had its order dropped after 45 s and stood 'unreachable').
    u.progressAt = world.time;
  } else if (world.time - u.movedAt > STUCK_DROP_S + STUCK_REPLAN_S) {
    u.movedAt = world.time;
    u.progressAt = world.time;
    if (!unstick(world, u, wp)) dropStuck(world, u);
    return;
  }
  if (u.pathIdx !== u.progressIdx || d < u.progressD - 2) {
    u.progressIdx = u.pathIdx;
    u.progressD = d;
    u.progressAt = world.time;
  } else if (world.time - u.progressAt > STUCK_DROP_S) {
    u.progressAt = world.time;
    if (!unstick(world, u, wp)) dropStuck(world, u);
    return;
  } else if (world.time - u.progressAt > STUCK_REPLAN_S && u.dest && world.time >= u.repathAt) {
    moveTo(world, u, u.dest, true);
    u.repathAt = world.time + STUCK_REPLAN_S;
  }
  // Off its own ground (a cell above the slope limit): head for the nearest passable cell first.
  const ter0 = world.terrain;
  const nav0 = world.navFor(u);
  // Boxed into a closed yard between houses: walk out to the nearest open cell centre.
  let esc = !nav0.walkableXZ(u.pos.x, u.pos.z) && ter0.buildingH(u.pos.x, u.pos.z) === 0 ? nav0.nearestPassable(u.pos, 24) : null;
  if (!esc && world.time < u.boxedUntil) esc = wp;
  const want = headingTo(u.pos, esc ?? wp);
  const veh = u.def.kind === 'vehicle';
  // The turning circle stays that of scale 1: a driving hull (or a marching squad) turns faster in proportion.
  const turnRate = (veh ? u.def.hullTurnDegps : 360) * DEG * dt * moveScale(world);
  u.heading = turnToward(u.heading, want, turnRate);
  // Vehicles must roughly face the waypoint before driving (no instant pivot exposing armour).
  const misalign = Math.abs(angleDiff(u.heading, want));
  // Foot units turn fast but not instantly: an about-turn at full pace walked a half-circle of a
  // few metres, off a clear leg and into the wall it had just gone round (a detour loop in a town
  // street, 2.2 soak); they slow down for sharp turns instead.
  const footTurn = misalign > FOOT_TURN_FREE ? clamp(1 - (misalign - FOOT_TURN_FREE) / (Math.PI - FOOT_TURN_FREE), FOOT_TURN_MIN, 1) : 1;
  // 5.1 column following (column.ts): keep the column interval behind a friendly mover ahead. Held
  // back by the column counts as progress (a long queue at a bridge must not trip the watchdog).
  const col = columnMul(world, u);
  if (col < 1) {
    // 5.2: a hold that has lasted GOAL.waitS without headway is a blocked goal: the watchdog's clocks run on.
    if (!goalBlocked(u)) {
      u.movedAt = world.time;
      u.progressAt = world.time;
    }
    if (requeue(world, u)) return;
  } else queuedSince.delete(u);
  let s = speedOf(world, u, u.heading) * (veh ? clamp(1 - misalign / (70 * DEG), 0, 1) : footTurn) * col;
  // Nobody drives a circle round his waypoint: a squad on its trucks (20 m/s, a circle of 1.1 m) went round a corner it had to come within 0.6 m
  // of until the watchdog took its order (6.2 play-test). Whoever would pass it by at this speed slows down until he can turn onto it.
  const side = misalign < Math.PI / 2 ? Math.sin(misalign) : 1;
  if (side > 0.05) s = Math.min(s, (turnRate / dt) * d / (2 * side));
  const step = Math.min(s * dt, d);
  const nx = u.pos.x + Math.cos(u.heading) * step;
  const nz = u.pos.z + Math.sin(u.heading) * step;
  const nav = world.navFor(u);
  const ter = world.terrain;
  let moved = false;
  // Escape hatch: a unit already inside a wall/blocked cell may always move out (only checked
  // when the step ahead is blocked, which is rare).
  const stepFree = nav.walkableXZ(nx, nz) && ter.buildingH(nx, nz) === 0;
  if (stepFree || esc !== null || escapeStep(world, u, nav, nx, nz)) {
    u.pos.x = clamp(nx, 1, world.terrain.width - 1);
    u.pos.z = clamp(nz, 1, world.terrain.depth - 1);
    moved = true;
  } else if (ter.buildingH(nx, nz) > 0 && ter.buildingH(wp.x, wp.z) > 0 && d < 12) {
    // The waypoint itself lies in a house: close enough, take the next one.
    u.pathIdx = Math.min(u.pathIdx + 1, u.path.length);
    if (u.pathIdx >= u.path.length) u.path = [];
  } else if (world.time >= u.detourAt && !ter.wallFree(u.pos, wp, nav.walkFn)) {
    // A house, cliff or bank is in the way: plan a short detour on the fine 2 m raster.
    u.detourAt = world.time + 1.5;
    // Most blockers are single houses: search a small window first, widen only when that finds
    // nothing that gets closer to the waypoint.
    const progressOf = (p: V2[] | null): boolean => { const tail = p?.[p.length - 1]; return !!tail && dist(tail, u.pos) > 3 && dist(tail, wp) < d - 2; };
    const walk = deckWalk(world, u, nav.walkFn);
    let pts = ter.detour(u.pos, wp, DETOUR_NEAR_M, walk);
    if (!progressOf(pts)) pts = ter.detour(u.pos, wp, DETOUR_FAR_M, walk);
    // A yard whose only way out is a gap too narrow for that clearance: neither a detour nor a closed yard (pocketExit), so squads
    // stood in it for minutes (6.0 soak, seed 11). The waypoint is not close (those are skipped below): go out through the gap.
    if (d >= WAYPOINT_SKIP_M && !progressOf(pts)) pts = ter.detour(u.pos, wp, DETOUR_FAR_M, walk, true);
    const progress = progressOf(pts);
    u.detours++;
    const exit = progress ? null : pocketExit(ter, u.pos, nav.walkFn);
    if (exit) {
      // Boxed into a closed yard: the way out (straight through the corner it slipped in by)
      // becomes the next waypoint, walked without the wall test.
      u.path.splice(u.pathIdx, 0, exit);
      u.legCheckIdx = -1;
      u.boxedUntil = world.time + BOXED_ESCAPE_S;
      u.detours = 0;
      return;
    }
    if (pts && progress) {
      u.path.splice(u.pathIdx, 0, ...pts);
      // The waypoint at pathIdx is now the detour's first point: the cached "next leg is clear"
      // answer belonged to the old waypoint. Reusing it let a unit "arrive" early at a detour
      // corner and turn straight back into the slope it was detouring round, inserting the same
      // detour again every 1.5 s forever (2.2 soak: infantry on 30°+ slopes, paths of 150 points).
      u.legCheckIdx = -1;
    }
    else if (d < WAYPOINT_SKIP_M || ter.buildingH(wp.x, wp.z) > 0) {
      // A close waypoint hugging a wall corner (or inside a house) can never be approached
      // directly, and the detour search keeps a cell of clearance from walls, so it never counts
      // as progress either: take the next waypoint instead of re-planning forever.
      u.detours = 0;
      u.pathIdx = Math.min(u.pathIdx + 1, u.path.length);
      if (u.pathIdx >= u.path.length) u.path = [];
    } else if (u.detours > 3) {
      // Repeated detours on one leg: the coarse path is wrong here. Give up on this waypoint
      // (a fresh plan from the same spot would start with the same leg) and re-plan from the next.
      u.detours = 0;
      if (!last) u.pathIdx++;
      else if (u.dest) moveTo(world, u, u.dest, true);
    } else u.slideSide = -u.slideSide;
  } else {
    // Wall-slide around the obstacle, measured from the direction we want to go (the hull
    // may still be turning); keep to the same side until a dead end.
    for (const a of SLIDE_ANGLES) {
      const h = want + a * u.slideSide;
      const sx = u.pos.x + Math.cos(h) * step;
      const sz = u.pos.z + Math.sin(h) * step;
      if (nav.walkableXZ(sx, sz) && ter.buildingH(sx, sz) === 0) {
        u.pos.x = clamp(sx, 1, world.terrain.width - 1);
        u.pos.z = clamp(sz, 1, world.terrain.depth - 1);
        moved = true;
        break;
      }
    }
    // Boxed in: try the other side next tick and ask for a fresh path.
    if (!moved) {
      u.slideSide = -u.slideSide;
      u.repathAt = 0;
    }
  }
  u.moving = moved && step > 0.001;
  u.speedNow = step / dt;
  if (!veh && u.def.kind === 'infantry') u.turret = u.heading;
  if (veh && u.targetId === null) u.turret = turnToward(u.turret, u.heading, u.def.turretTurnDegps * DEG * dt);
  if (endOfTick && (world.tick + u.id) % (world.aliveUnits.length > 1000 ? 6 : 3) === 0) separate(world, u, world.aliveUnits.length > 1000 ? 3.5 : 3);
}

/**
 * 5.1: a stopped vehicle with `faceHeading` set (TACTICS: hull toward the threat) turns toward it at its
 * hull rate every tick (smooth, instead of heading steps in the 0.4 s think); cleared once it faces it.
 */
function faceStopped(u: Unit, dt: number): void {
  const h = u.faceHeading;
  if (h === undefined || u.def.kind !== 'vehicle') return;
  u.heading = turnToward(u.heading, h, pivotRate(u.def) * dt); // stage E: a halted hull pivots slower by class (armourFacing.ts)
  if (Math.abs(angleDiff(u.heading, h)) < 1e-6) u.faceHeading = undefined;
}

/**
 * Escape hatch for a unit already inside a wall or a cell its class cannot walk: it may step
 * out of a wall freely, and off bad ground only toward the nearest passable cell (so it cannot
 * wander deeper into a mountain or across a ridge one blocked cell at a time).
 */
function escapeStep(world: World, u: Unit, nav: NavGrid, nx: number, nz: number): boolean {
  const ter = world.terrain;
  if (ter.buildingH(u.pos.x, u.pos.z) > 0) return true;
  if (nav.walkableXZ(u.pos.x, u.pos.z)) return false;
  const esc = nav.nearestPassable(u.pos, 24);
  if (!esc) return true;
  const dx = esc.x - u.pos.x;
  const dz = esc.z - u.pos.z;
  return (nx - u.pos.x) * dx + (nz - u.pos.z) * dz > 0;
}

/**
 * Watchdog's first answer to a unit that got nowhere: step out to an open cell next to it,
 * through whatever holds it (a closed yard, a crowd, a bank it keeps sliding along), heading for
 * its waypoint. False when it was walked out recently (or has no open cell near): drop the order.
 */
function unstick(world: World, u: Unit, wp: V2): boolean {
  if (world.time - u.unstuckAt < UNSTICK_AGAIN_S) return false;
  const nav = world.navFor(u);
  const out = nav.unstickPoint(u.pos, nav.regionFrom(u.pos), wp);
  if (!out) return false;
  u.unstuckAt = world.time;
  u.path.splice(u.pathIdx, 0, out);
  u.legCheckIdx = -1;
  u.detours = 0;
  u.boxedUntil = world.time + BOXED_ESCAPE_S;
  return true;
}

const scratch: Unit[] = [];
/** Seconds a boxed-in unit walks straight for open ground (through the corner it slipped in by). */
const BOXED_ESCAPE_S = 4;
/** A unit walked out of a stuck spot is not walked out again before this (s): then the order is dropped. */
const UNSTICK_AGAIN_S = 150;
const SLIDE_ANGLES = [0, 0.52, 1.05, 1.57];
/** Ticks between terrain speed samples per unit (0.25 s). */
const TERRAIN_SAMPLE_TICKS = 5;
/** Ticks between garrison (field-work occupancy) checks per unit. */
const GARRISON_CHECK_TICKS = 5;
/** Ticks between terrain-cover samples for a moving unit. */
const COVER_CHECK_TICKS = 4;
/** Stuck watchdog: seconds without 1 m of progress before a forced re-plan / dropping the order. */
const STUCK_REPLAN_S = 20;
const STUCK_DROP_S = 45;
/** Displacement watchdog: getting this far (m, per axis) from the anchor counts as moving. */
const STUCK_MOVE_M = 4;
/** Share of a head-on push turned into a sidestep to the right (separation). */
const HEAD_ON_SIDESTEP = 0.5;
/** Sample step (m) of the next-leg wall test: finer than per-tick movement can slip past. */
const LEG_CHECK_STEP_M = 0.2;
/** Foot units: no slowdown for turns up to this (rad); at most down to FOOT_TURN_MIN for an about-turn. */
const FOOT_TURN_FREE = 45 * DEG;
const FOOT_TURN_MIN = 0.15;
/** A wall-blocked waypoint closer than this is skipped rather than detoured to. */
const WAYPOINT_SKIP_M = 12;
/** Routes up to this length fall back to the 2 m building raster when the coarse search fails. */
const SHORT_HOP_M = 60;
/** Building-detour search windows (m): small first, wide fallback. */
const DETOUR_NEAR_M = 22;
const DETOUR_FAR_M = 40;
/** Local avoidance so squads don't stack; never teleports more than a fraction of a metre. */
function separate(world: World, u: Unit, strength: number): void {
  const S = SEPARATION;
  const uVeh = u.def.kind === 'vehicle';
  const scale40 = (world.data.rules.proposed_defaults.army_scale ?? 10) > 20;
  const uRad = uVeh ? S.vehicleR : scale40 ? S.footR40 : S.footR;
  const oFoot = scale40 ? S.otherFootR40 : S.otherFootR;
  // 5.1: a moving foot unit off town ground keeps SEPARATION.marchFootM from other foot units. Round 5: so
  // does one held on its route on a bridge approach (crossing state 1: the waiting queue packed at the
  // collision radii by the bridgehead), but not on a deck / ford (state 2: two staggered lanes, column.ts).
  // Held elsewhere (by its slot in a line) it keeps the radii: pushed off there it stood off its line.
  const cs = !uVeh && world.terrain.groundAt(u.pos.x, u.pos.z) !== Ground.Town ? crossingState(world, u) : -1;
  const march = cs >= 0 && cs !== 2 && (u.moving || (cs === 1 && onRoute(u)));
  const footPair = march ? Math.max(S.marchFootM, uRad + oFoot) : uRad + oFoot;
  const r = Math.max(uRad + S.otherVehicleR, footPair);
  const near = world.spatial.query(u.pos.x, u.pos.z, r, scratch);
  const fx = Math.cos(u.heading);
  const fz = Math.sin(u.heading);
  let px = 0;
  let pz = 0;
  let checked = 0;
  for (let i = 0; i < near.length; i++) {
    const o = near[i];
    if (o.id === u.id || o.hp <= 0) continue;
    const dx = u.pos.x - o.pos.x;
    const dz = u.pos.z - o.pos.z;
    const oVeh = o.def.kind === 'vehicle';
    const minD = oVeh ? uRad + S.otherVehicleR : uVeh ? uRad + oFoot : footPair;
    const d2 = dx * dx + dz * dz;
    if (d2 >= minD * minD) continue;
    // A mover of the same class just ahead, going the same way, is the column rule's (column.ts):
    // pushing off it only sidestepped followers out of their file.
    if (u.moving && oVeh === uVeh && aheadInColumn(u, o, -dx, -dz, fx, fz)) continue;
    const d = Math.sqrt(d2) || 0.01;
    // 5.1: a small overlap is left alone (no endless sub-metre nudging back and forth = no jitter).
    const overlap = (minD - d) / minD;
    if (overlap < S.deadband) continue;
    const push = overlap * 0.25 * strength;
    px += (dx / d) * push;
    pz += (dz / d) * push;
    if (++checked >= 12) break;
  }
  if (px === 0 && pz === 0) return;
  if (u.moving) {
    // Never push a moving unit backwards against its heading: columns keep flowing through
    // bridges and fords instead of gridlocking (sideways nudges still separate them).
    const back = px * fx + pz * fz;
    if (back < 0) {
      px -= back * fx;
      pz -= back * fz;
      // Head-on (two units walking into each other): what was a push back becomes a step to
      // the walker's right, so both sidestep the same way and pass instead of standing nose to
      // nose for minutes (2.2 soak: three commanders deadlocked in a town square).
      const side = -back * HEAD_ON_SIDESTEP;
      px += -fz * side;
      pz += fx * side;
    }
  }
  const to = { x: u.pos.x + clamp(px, -0.4, 0.4), z: u.pos.z + clamp(pz, -0.4, 0.4) };
  if (world.navFor(u).walkableXZ(to.x, to.z) && world.terrain.buildingH(to.x, to.z) === 0) {
    u.pos.x = clamp(to.x, 1, world.terrain.width - 1);
    u.pos.z = clamp(to.z, 1, world.terrain.depth - 1);
  }
}

/**
 * `o` (at offset ox, oz from u) is ahead of moving `u` in its column (column.ts: inside the cone and the
 * lane), heading the same way on a route.
 */
function aheadInColumn(u: Unit, o: Unit, ox: number, oz: number, fx: number, fz: number): boolean {
  const along = ox * fx + oz * fz;
  const lateral = Math.abs(ox * fz - oz * fx);
  if (along <= 0 || lateral > along * COLUMN_CONE_TAN || lateral > formationOf(u).columnGapM * COLUMN.laneShare) return false;
  return onRoute(o) && Math.abs(angleDiff(o.heading, u.heading)) <= COLUMN.headingRad;
}
const COLUMN_CONE_TAN = Math.tan(COLUMN.coneRad);

export function updateHeight(world: World, u: Unit): void {
  // Height and terrain cover only change when the unit moved this tick (prev is the tick-start
  // position; separation nudges happen after it is taken, so this comparison is exact).
  const moved = u.pos.x !== u.prev.x || u.pos.z !== u.prev.z || u.terrainMulAt < 0;
  if (moved) u.y = world.terrain.heightAt(u.pos.x, u.pos.z);
  if (world.forts.length > 0) {
    const dense = world.aliveUnits.length > 1000;
    if (!dense || moved || (world.tick + u.id) % 4 === 0) updateWorksCover(world, u);
    // Pillboxes / bunkers: enter / leave (structures.ts, staggered every 10th tick per unit).
    updateStructureGarrison(world, u);
    // Scanning every work for every squad each tick is O(units × works): stagger it.
    if ((world.tick + u.id) % (dense ? 8 : GARRISON_CHECK_TICKS) === 0) updateGarrison(world, u);
  }
  // Terrain/building cover samples nine raster cells: refresh it a few times a second when moving
  // (a squad crosses a 2 m cell in ~0.7 s), or once a second when stopped.
  if (u.def.kind !== 'vehicle' && u.fortId === null && !u.fixed && (u.terrainMulAt < 0 || ((moved ? (world.tick + u.id) % (world.aliveUnits.length > 1000 ? 8 : COVER_CHECK_TICKS) === 0 : (world.tick + u.id) % 20 === 0)))) {
    u.cover = world.terrain.coverAt(u.pos.x, u.pos.z);
  }
}

/** Infantry/crew standing in a finished friendly work occupy it (one squad); leaving frees it. */
function updateGarrison(world: World, u: Unit): void {
  if (u.def.kind === 'vehicle' || u.fixed) return;
  if (u.fortId !== null) {
    const f = world.fortById(u.fortId);
    if (f && isStructure(f.kind)) return; // pillbox / bunker occupancy: structures.ts
    if (!f || f.hp <= 0 || dist(f.pos, u.pos) > 7) {
      if (f && f.occupant === u.id) f.occupant = null;
      u.fortId = null;
    }
    return;
  }
  if (u.moving) return;
  for (const f of worksNear(world, u.pos.x, u.pos.z)) {
    if (f.hp <= 0 || f.progress < 1 || f.occupant !== null || isStructure(f.kind) || world.isHostile(u.owner, f.owner)) continue;
    if (Math.abs(f.pos.x - u.pos.x) > 5 || Math.abs(f.pos.z - u.pos.z) > 5) continue;
    if (dist(f.pos, u.pos) <= 5) {
      f.occupant = u.id;
      u.fortId = f.id;
      return;
    }
  }
}
