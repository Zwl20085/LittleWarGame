import { groupOf, groupsOf } from './groups/battleGroups';
import { COMMAND6_AB, type BattleGroup } from './groups/contracts';
import { GROUP_EXEC } from './groups/groupExec';
import { cutAt } from './supplyState';
import { frontGoal, frontPresses, frontTrip } from './frontRides';
import { trySpend } from './economy';
import { isCommander } from './formulas';
import { armyScale } from './settlements';
import { moveClassOf, transportRules } from './transport';
import type { Faction, Unit } from './types';
import { isMotorized } from './upgradestats';
import { hostileMask } from './spatial';
import { MOTOR, motorSpeed, RIDE_ON } from './movement';
import { dist, type V2 } from './vec';
import type { World } from './world';
import { moveScale } from './moveScale';

/**
 * 5.1 reinforcement lift (lead / owner: "trucks carrying infantry forward from the capital are allowed").
 * Soak (.probe/5.1/endgame): reinforcements walked 1.5-2 km from their capital gates (~15 min at a net
 * 1.4 m/s) and a third of every army was always in transit. A fresh foot unit released from its muster
 * field (muster.ts) toward a front at least `minTripM` away takes one of its capital's trucks: it holds a
 * ride ticket (`Unit.liftRide`), which makes it motorized for the trip (upgradestats.isMotorized), so the
 * existing motorized-infantry machinery carries it: movement.handleMount mounts it on a long safe trip,
 * rides at MOTOR.speed (wheeled off road), takes MOTOR.mountedDamageMul while packed in the truck, cannot
 * fire (combat.ts), and dismounts near known enemies, when hit, or at the end of the trip; the renderer
 * draws the convoy from the `mounted` bit in the snapshot.
 *
 * Costs: the trucks are finite (`trucksPerArmyScale` × army_scale per faction, one squad each); a truck
 * is out from the ticket until the drop plus its empty return (ride length / `returnMps`); a squad killed
 * aboard loses its truck for `lossReplaceS`; an unused ticket lapses after `boardS`. Tickets and trucks
 * are sim-only scratch in a per-world registry in issue order (deterministic), like the muster registry;
 * snapshots carry the `mounted` bit as for motorized infantry.
 */
export const LIFT = {
  /** A fresh foot unit rides when its front line lies at least this far from it (m). */
  minTripM: 700,
  /** Trucks per faction per army_scale unit (48 at the default scale 36). */
  trucksPerArmyScale: 48 / 36,
  /** A ticket never used (never mounted) within this long lapses; its truck is free at once (s). */
  boardS: 45,
  /** An empty truck drives back to the capital at this speed (m/s): busy ride length / returnMps after the drop. */
  returnMps: 4,
  /** A truck lost with its squad aboard is replaced after this long (s). */
  lossReplaceS: 300,
  /**
   * A pressing side buys trucks beyond its fleet at the price of a supply truck while every truck is out: up to this
   * many more, out of a stock of at least this much (P, M). Its replacements walk 2-3 km from the capital at 1.6 m/s
   * where the defender's roll out on the spot.
   */
  extraTrucks: 96,
  truckStockP: 3000,
  truckStockM: 2000,
} as const;

/** A/B switch (scripts only): off = no lift (fresh units walk, pre-lift behaviour). */
export const LIFT_AB = { on: true };

interface Ticket {
  readonly owner: number;
  readonly truck: number;
  readonly grantedAt: number;
  /** Where the squad was when first seen aboard (null: not aboard yet). */
  from: V2 | null;
}

interface LiftState {
  readonly tickets: Map<number, Ticket>;
  /** Per faction: per truck, the time it is free again (Infinity while it carries a ticket). */
  readonly trucks: Map<number, number[]>;
}

const states = new WeakMap<World, LiftState>();

function stateOf(world: World): LiftState {
  let s = states.get(world);
  if (!s) {
    s = { tickets: new Map(), trucks: new Map() };
    states.set(world, s);
  }
  return s;
}

/** Trucks of each faction. */
export const liftCapacity = (world: World): number => Math.max(0, Math.round(LIFT.trucksPerArmyScale * armyScale(world)));

function trucksOf(world: World, owner: number): number[] {
  const s = stateOf(world);
  let t = s.trucks.get(owner);
  if (!t) {
    t = new Array<number>(liftCapacity(world)).fill(-Infinity);
    s.trucks.set(owner, t);
  }
  return t;
}

/** Trucks of faction `owner` free now (probes, tests). */
export function liftTrucksFree(world: World, owner: number): number {
  let n = 0;
  for (const at of trucksOf(world, owner)) if (at <= world.time) n++;
  return n;
}

/** Foot units ride (the infantry movement class: rifles, engineers, MG and mortar teams), not the commander. */
function liftable(world: World, u: Unit): boolean {
  return u.hp > 0 && !isCommander(u.def) && !isMotorized(u) && moveClassOf(transportRules(world.data.rules), u.def) === 'infantry';
}

/**
 * Muster release hook (muster.musterDuty): give `u` a ride to its front when the front is at least
 * minTripM away and a truck is free. Returns true when a ticket was issued.
 */
export function offerLift(world: World, u: Unit): boolean {
  if (!LIFT_AB.on || !liftable(world, u) || u.routing || u.manual) return false;
  // (6.0 battle groups: to the ground its group gives it. Not to the group's centre: a group founded at the gate has it there)
  const own = u.order6?.area;
  const front = COMMAND6_AB.on ? (own ? { x: (own.a.x + own.b.x) / 2, z: (own.a.z + own.b.z) / 2 } : groupOf(world, u)?.centre) : frontGoal(world, u);
  if (!front || dist(u.pos, front) < LIFT.minTripM) return false;
  if (cutAt(world, u.owner, front)) return false; // 6.0 stage D: no lift into ground that is cut off
  return issue(world, u);
}

/** Take a free truck of `u`'s faction for `u` (true) or none is free (false). */
function issue(world: World, u: Unit): boolean {
  const trucks = trucksOf(world, u.owner);
  const k = trucks.findIndex((at) => at <= world.time);
  if (k < 0) return false;
  trucks[k] = Infinity;
  stateOf(world).tickets.set(u.id, { owner: u.owner, truck: k, grantedAt: world.time, from: null });
  u.liftRide = true;
  return true;
}

/**
 * 5.1 closing round (.probe/5.1/close): line squads already in the field walked 1-2 km strategic moves on foot
 * (a front re-targeted, a siege ring 1.5 km on). A line foot unit of a front on a route whose goal lies at least
 * `minTripM` away, with no known enemy inside the dismount radius (movement.MOTOR.safeRadiusM), takes a truck from
 * the same pool. Scanned every `scanS` (liftSecond), in unit order (deterministic).
 */
export const MOVE_LIFT = {
  minTripM: 1000,
  scanS: 5,
} as const;

/** A/B switch (scripts and tests): off = only fresh units leaving muster ride. */
export const MOVE_LIFT_AB = { on: true };

/**
 * 6.0: do the plan's groups ride on their own marches? Off until it pays (docs/CUTOVER_6.md, the row of liftRide): over
 * whole wars their side held no more places with it. A group on the player's order rides either way, and so does one
 * the plan names (PlanMemory.riders: the foot of an envelopment's ring).
 */
export const GROUP_LIFT_AB = { on: false };

const foeNear = (world: World, u: Unit, r: number): boolean =>
  !!world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), (o) => o.hp > 0 && world.knows(u.owner, o));

/** Give line squad `u` a ride for its strategic move (true when a ticket was issued). */
export function offerMoveLift(world: World, u: Unit): boolean {
  if (!LIFT_AB.on || !MOVE_LIFT_AB.on || u.liftRide || !liftable(world, u) || u.routing || u.manual || u.mounted) return false;
  if (u.behavior !== 'advance' || !u.dest || u.path.length <= u.pathIdx) return false;
  const far = COMMAND6_AB.on ? dist(u.pos, u.dest) >= MOVE_LIFT.minTripM : frontTrip(world, u, MOVE_LIFT.minTripM);
  return far && !foeNear(world, u, MOTOR.safeRadiusM) && issue(world, u);
}

/** What is left of the march of group `g`, along its legs (m); 0: it is not marching. */
function marchLeft(g: BattleGroup | undefined): number {
  const x = g?.exec;
  if (!g || !x || x.phase !== 'march' || !x.legs[x.leg]) return 0;
  let m = dist(g.centre, x.legs[x.leg]);
  for (let i = x.leg; i < x.legs.length - 1; i++) m += dist(x.legs[i], x.legs[i + 1]);
  return m;
}

const rideLeft = (world: World, u: Unit): number => (COMMAND6_AB.on ? marchLeft(groupOf(world, u)) : 0);

/**
 * 6.0 battle groups: a group marches as one body, in legs far shorter than a trip worth a truck, and waits at each for
 * the last of it. So it rides as a body or not at all: its foot units take trucks together when the way left is
 * a trip (MOVE_LIFT.minTripM), nobody known is near any of them, and there are trucks for all but its stragglers.
 */
function offerGroupLift(world: World, g: BattleGroup): void {
  if ((!GROUP_LIFT_AB.on && !g.task?.byPlayer && !world.factions[g.owner].forcePlan?.riders?.includes(g.id)) || marchLeft(g) < MOVE_LIFT.minTripM) return;
  const body = g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && !!g.exec!.with?.[u.id]);
  if (body.some((u) => u.routing || foeNear(world, u, MOTOR.safeRadiusM))) return;
  const foot = body.filter((u) => !u.liftRide && !u.mounted && !u.manual && liftable(world, u) && u.order6?.purpose === 'move');
  if (foot.length === 0 || liftTrucksFree(world, g.owner) < foot.length - Math.floor(foot.length / GROUP_EXEC.stragglerIn)) return;
  for (const u of foot) if (!issue(world, u)) return;
}

/**
 * What a ride is worth to who weighs a march (the force plan: which side closes a ring first): trucks free now (one foot
 * squad each), their pace on the road (m/s, off it the ground slows them), what getting on and off costs together (s), the
 * least way worth a truck and how near a known enemy it still is taken (m).
 */
export const liftOffer = (world: World, owner: number): { trucks: number; mps: number; loadS: number; minTripM: number; clearM: number } =>
  ({ trucks: LIFT_AB.on && MOVE_LIFT_AB.on ? liftTrucksFree(world, owner) : 0, mps: motorSpeed(world), loadS: 2 * MOTOR.mountSeconds + MOVE_LIFT.scanS, minTripM: MOVE_LIFT.minTripM, clearM: MOTOR.safeRadiusM });

/** 5.1 press: a pressing side (6.0: one whose plan is to end the war) with every truck out and a full stock buys one more each second (LIFT.extraTrucks). */
export function buyTrucks(world: World, f: Faction): boolean {
  if (!f.alive || !(COMMAND6_AB.on ? f.command.finishTarget >= 0 : frontPresses(world, f))) return false;
  const trucks = trucksOf(world, f.id);
  if (trucks.length >= liftCapacity(world) + LIFT.extraTrucks || trucks.some((at) => at <= world.time)) return false;
  const def = world.data.units.get('supply_truck');
  if (!def || f.p < LIFT.truckStockP || f.m < LIFT.truckStockM || !trySpend(f, def.costP, def.costM).ok) return false;
  trucks.push(-Infinity);
  return true;
}

/** Every MOVE_LIFT.scanS: offer move lifts to every unit (liftSecond). */
function scanMoves(world: World): void {
  if (!LIFT_AB.on || !MOVE_LIFT_AB.on || world.tick % (world.tickHz * MOVE_LIFT.scanS) !== 0) return;
  if (COMMAND6_AB.on) for (const f of world.factions) {
    // (who the plan names goes first, in its order: the farthest groups of a ring)
    const named = f.forcePlan?.riders ?? [];
    const all = groupsOf(world, f.id);
    for (const id of named) { const g = all.find((x) => x.id === id); if (g) offerGroupLift(world, g); }
    for (const g of all) if (!named.includes(g.id)) offerGroupLift(world, g);
  }
  for (const u of world.aliveUnits) offerMoveLift(world, u);
}

/** End a ticket: the squad is on foot again and the truck is free at `freeAt`. */
function endTicket(world: World, id: number, t: Ticket, freeAt: number): void {
  stateOf(world).tickets.delete(id);
  trucksOf(world, t.owner)[t.truck] = freeAt;
  const u = world.units.get(id);
  if (u) u.liftRide = false;
}

/**
 * Once per second: a squad killed aboard loses its truck (lossReplaceS); an unused ticket lapses after
 * boardS; once a squad that rode is down again (movement.handleMount, dismount finished), the truck
 * drives back empty. A ticket never ends while the squad is aboard or getting off.
 */
export function liftSecond(world: World): void {
  RIDE_ON.left = rideLeft; // (here, not at load: the modules import each other)
  if (LIFT_AB.on) for (const f of world.factions) buyTrucks(world, f);
  scanMoves(world);
  const s = states.get(world);
  if (!s || s.tickets.size === 0) return;
  for (const [id, t] of s.tickets) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0) {
      endTicket(world, id, t, t.from && (!u || u.mounted) ? world.time + LIFT.lossReplaceS : world.time);
      continue;
    }
    if (u.mounted) {
      if (!t.from) t.from = { x: u.pos.x, z: u.pos.z };
      continue;
    }
    if (world.time < u.mountUntil) continue;
    // (6.0: down at the end of a leg, its group marches on: the truck waits with it)
    if (t.from && COMMAND6_AB.on && !u.routing && marchLeft(groupOf(world, u)) >= MOTOR.minTripM && !foeNear(world, u, MOTOR.safeRadiusM)) continue;
    if (t.from) endTicket(world, id, t, world.time + dist(t.from, u.pos) / (LIFT.returnMps * moveScale(world)));
    else if (world.time - t.grantedAt > LIFT.boardS) endTicket(world, id, t, world.time);
  }
}
