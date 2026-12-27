import { LEVELS, ORDER_PRIORITY } from './orderPriority';
import { moveTo, stop } from './movement';
import { safeRear } from './frontai';
import { hostileMask } from './spatial';
import type { Faction, Place, Unit } from './types';
import { crowdEfficiency, drawRadius, drawsAmmo, inContact, logisticsRules, armyScale, nearestStock, placeById, placeContested, placeOwner, rearmRate, yardRadius } from './settlements';
import { dist, headingTo, type V2 } from './vec';
import { spreadPoint } from './formation';
import type { World } from './world';
import { truckCapacityMul } from './upgradestats';
import { mayDispatch, mouthNear, trafficHeld, trafficLeave, truckWait } from './crossingTraffic';
import { enemyDistance } from './frontai';
import { roadFile } from './roadFile';
import { FORMATION } from './formationTable';
import { consumptionAhead, missionOf, missionOfUnit, missionsOf, roundTripS, type Mission, isBatteryGun, laysDump } from './supplyMission';
import { giveRounds, wantsRounds } from './rounds';
import { dropDumps, dumpAt, dumpsOf, noteGiven, tallyOf } from './supplyDumps';
import { linkedAt, readCell, supplyField } from './supplyField';
import { SEA_SUPPLY, calledAboard } from './naval/seaSupply';
import { SUPPLY_AB, SUPPLY_FEED, SUPPLY_NET } from './supplyTable';
import { stateRatio, supplyRefillMul, SUPPLY_STATE, supplyLevel, statesOn } from './supplyState';
import { isSupplyTruck } from './formulas';

/**
 * Physical supply convoys (user decision 2026-10-02, replaces the abstract relay network):
 * trucks load ammunition at the city depot (rate = logistics L), drive the road network to a
 * supply point behind a battle group, hand ammunition to units around them, then drive back.
 * The resulting truck chains can be protected, raided and cut.
 */
export const CONVOY = {
  loadPerSecond: 12,
  handoverRadius: 190,
  depotRadius: 140,
  fleeRadius: 130,
  suppliedMemorySeconds: 90,
  /** 5.1: a truck stops to unload within this of its spread supply spot (m). */
  unloadReachM: 10,
  /**
   * 5.1 crowding round 4: truck parks. Loading / waiting trucks stand on rings at these shares of the
   * place's draw radius (capital 210 / 236 / 262 m: outside its 190 m streets), spread over
   * parkSpreadRad on the side of the truck's front (was a ring 52-84 m round the stock: 26-32 trucks in
   * the capital's blocks, seed 7, 605 s). A truck loads within loadReachShare x the draw radius.
   */
  parkShares: [1.05, 1.18, 1.31] as readonly number[],
  parkSpreadRad: Math.PI,
  loadReachShare: 1.45,
  /** A truck within this of its park spot stays put (m). */
  parkStopM: 12,
  /** Supply points never lie closer to the own HQ than this share of the capital's draw radius (outside its streets). */
  supplyMinHomeShare: 1.18,
} as const;

/**
 * 6.0 stage A: the convoy planner by real need (the screenshot: ~150 trucks on one bridgehead). Before, a front's score
 * (need + 1.5) / ((1 + 1.5 x trucks there) x distance) stayed above the 0.25 threshold for 100+ trucks once a front had a
 * few hundred units (need includes 0.05 x supply_demand per unit), so every truck of the side was sent to it; the supply
 * point, a straight line 110 m behind the front toward home, landed on the bridgehead when the front stood just over a
 * river; and a truck with cargo held its place there for good, spread 30 m apart across the fields.
 */
export const SUPPLY_PLAN = {
  /** A front is sent trucks while the cargo of those out for it is below its outstanding need + this many truck loads. */
  reserveLoads: 4,
  /** 6.0 missions of battle groups: and never more than this many complete refills of the mission's units (Mission.capacity). */
  reserveFills: 2,
  /** Backstop: at most one truck out for a front per this many of its units, and at least minTrucks. */
  unitsPerTruck: 10,
  minTrucks: 2,
  /** No supply point within this of a crossing's mouth (m): it moves this far out along the deck's axis. */
  keepClearM: 200,
  /** The moved point is put on a road passing within this of it (m). */
  clearRoadSnapM: 80,
  /** No truck's own place (roadside file) and no hand-over on the way within this of a crossing's mouth (m). */
  parkClearM: 150,
  /** It moves out on the front's bank when the place there is this far from the enemy (m; as safeRear), else on the home bank. */
  clearSafeM: 170,
  /** A supply point within this of a road is served from the roadside in single file (m). */
  roadSnapM: 40,
  /** Places of that file: this far apart, this far off the road's middle, at most this many (the rest spread as before). */
  fileGapM: FORMATION.truck.columnGapM,
  fileSideM: 9,
  fileMax: 12,
  /** A place of the file is taken when another truck stands on or heads for a point within this of it (m). */
  fileTakenM: 8,
  /** A truck at its own place (within this, m) is at its supply point however far the file put it from the point itself. */
  atPlaceM: 15,
  /** Stage D: trucks stand in 5 lanes across a mission's supply point, this far apart at least and at most (m; as wide as the body they feed). */
  laneMinM: 55,
  laneMaxM: 150,
  /** Stage D, forward dumps (party missions): a truck within dumpReachM of its mission's supply point unloads into the dump there at dumpUnloadMul x the hand-over rate, up to dumpCapLoads truck loads (the first dumpFileTrucks of the roadside file behind it unload too); a dump hands over at dumpHandMul x a truck's rate; an enemy within dumpLostM takes it. */
  dumpReachM: 30,
  dumpFileTrucks: 6,
  dumpUnloadMul: 4,
  dumpCapLoads: 4,
  dumpHandMul: 2,
  dumpLostM: 50,
} as const;

/**
 * A/B switches (scripts and tests), off = 5.2: `needCap` dispatch by outstanding need; `clearCrossing` supply points
 * keep clear of crossing mouths; `rearPark` a loaded truck its front no longer wants drives back to its stock instead
 * of standing at the front; `roadFile` trucks hand over from the roadside in single file.
 */
export const SUPPLY_PLAN_AB = { needCap: true, clearCrossing: true, rearPark: true, roadFile: true };

/** Loading reach round a place (m). */
const loadReach = (world: World, p: Place): number => Math.max(CONVOY.depotRadius, yardRadius(world, p) * CONVOY.loadReachShare);

/** 2.2 supply round: truck cargo and hand-over rate from rules.json logistics (defaults: CONVOY). */
/** 3.0: the truck-capacity upgrade enlarges a faction's loads (upgradestats.ts). */
const truckCap = (world: World, f = -1): number => (logisticsRules(world).truck_capacity ?? 40) * (f >= 0 ? truckCapacityMul(world, f) : 1);
const truckUnload = (world: World): number => logisticsRules(world).truck_unload_per_second ?? 8;
const truckReach = (world: World): number => logisticsRules(world).truck_handover_radius_m ?? CONVOY.handoverRadius;

/** Cargo needed to top a unit up to full ammunition. */
export const ammoNeed = (u: Unit): number => (1 - u.ammo) * u.def.supplyDemand;

/**
 * 2.2: trucks load from the settlement stocks (settlements.ts). The best stock for a truck is a
 * short drive from its group, with enough in it to fill the truck; the capital is the fallback.
 */
function bestStock(world: World, u: Unit, target: V2): Place {
  const f = u.owner;
  // Stay at the current depot while loading if it still has stock to give.
  if (u.truckState === 'load') {
    const cur = loadingPlace(world, f, u.pos);
    if (cur && cur.stock >= 1) return cur;
  }
  const need = Math.max(2, truckCap(world, f) - u.cargo);
  let best: Place | null = null;
  let bs = Infinity;
  for (const p of world.places) {
    if (placeOwner(world, p) !== f || placeContested(world, p)) continue;
    // (a stock beyond denied ground is none: a truck landed from a ship loads at that port, not at a capital it cannot drive to)
    const score = (sameGround(world, u, p.pos) ? 0 : 20000) + dist(p.pos, u.pos) * 0.7 + dist(p.pos, target) * 0.5 + (p.stock < need ? 900 : 0) + (p.stock < 2 ? 3000 : 0);
    if (score < bs) {
      bs = score;
      best = p;
    }
  }
  return best ?? placeById(world, `cap:${f}`)!;
}

/** Group most in need of ammunition, discounted by trucks already heading there or unloading there, and weighted by distance. */
function pickDestination(world: World, f: Faction, trucks: Unit[], u: Unit): { key: string; pos: V2 } | null {
  return pickMission(world, f, trucks, u);
}

/** orderPriority.ts: the share of a party's mission by the level of its command (1 for every other mission). */
function partyShare(m: Mission): number {
  const key = m.key;
  // (6.0: a mission of battle groups: the level of the most urgent task among its groups)
  if (key[0] === 'g') return m.level !== undefined ? ORDER_PRIORITY.supplyShare[LEVELS[m.level]] : 1;
  return 1;
}

/** The mission each truck is out for (not in the snapshot: a loaded game's trucks are out for their front until they turn round). */
const TRUCK_KEY = new WeakMap<Unit, string>();
/** The key of the mission truck `t` is out for. */
// (6.0 battle groups: no front to fall back on; such a truck has no mission until it is next sent)
export const truckMission = (t: Unit): string => TRUCK_KEY.get(t) ?? '';

/** How many trucks of `f` are out for mission `key` now (the overlay's flow). */
export const trucksOutFor = (world: World, f: number, key: string): number => trucksOf(world, f).filter((t) => t.hp > 0 && (t.truckState === 'out' || t.truckState === 'unload') && truckMission(t) === key).length;

/** Trucks out for mission `key` (driving to it or standing at it with cargo), without `but`. */
const outFor = (trucks: readonly Unit[], key: string, but: Unit): Unit[] =>
  trucks.filter((t) => t.hp > 0 && t.id !== but.id && (t.truckState === 'out' || (t.truckState === 'unload' && t.cargo > 2)) && truckMission(t) === key);

/** Are truck `u` and the point `p` on the same ground (no wall of denied ground between them)? With the field off: yes. */
function sameGround(world: World, u: Unit, p: V2): boolean {
  if (!SUPPLY_AB.interdiction) return true;
  const fd = supplyField(world, u.owner);
  if (!fd) return true;
  const a = readCell(fd, u.pos);
  const b = readCell(fd, p);
  return a >= 0 && b >= 0 && fd.comp[a] === fd.comp[b];
}

/**
 * Stage D (docs/SUPPLY_DESIGN.md 5.4): the destination by MISSION. As the 6.0 need cap, with three changes: the
 * bodies are missions (supplyMission.ts), not fronts; the cargo that may be out for one is its outstanding need + the
 * reserve + what it will USE until a truck sent now is there (the consumption term: before, the cap followed the
 * deficit only, so a fight that went on was fed at three quarters of what it used); and a mission no truck route
 * reaches, or that lies beyond denied ground from this truck, is sent nothing, one whose route is under fire half.
 */
/** A truck that found no mission it can reach (it stands on cut ground) does not ask again for this long (s): the search is tries x missions. */
const NO_PICK_S = 4;
const noPickUntil = new WeakMap<Unit, number>();

function pickMission(world: World, f: Faction, trucks: Unit[], u: Unit): { key: string; pos: V2 } | null {
  if (world.time < (noPickUntil.get(u) ?? -1)) return null;
  const ms = missionsOf(world, f.id);
  const closed = new Set<string>();
  const outs = new Map<string, Unit[]>();
  for (let tries = 0; tries <= ms.size; tries++) {
    let best: { key: string; pos: V2 } | null = null;
    let bestScore = 0;
    for (const m of ms.values()) {
      if (closed.has(m.key) || m.count <= 0) continue;
      if (SUPPLY_AB.interdiction && !m.fed) continue;
      let out = outs.get(m.key);
      if (!out) outs.set(m.key, (out = outFor(trucks, m.key, u)));
      const dFactor = 1 + dist(u.pos, m.point) / 1400;
      const under = SUPPLY_AB.interdiction && m.fireM > SUPPLY_NET.fireOkM ? SUPPLY_NET.interdictedCapacity : 1;
      const room = cargoWanted(world, f, m) - out.reduce((a, t) => a + t.cargo, 0);
      // (orderPriority.ts: of two parties the one on the command of the higher level is filled first)
      const score = room > 0 && out.length < missionTruckLimit(world, f, m) * under ? (0.25 + room / dFactor) * partyShare(m) : 0;
      if (score > bestScore) {
        bestScore = score;
        const safe = missionPoint(world, f, m, u, true);
        best = { key: m.key, pos: world.nav(true, 22).nearestPassable(safe, 60) ?? safe };
      }
    }
    if (!best || bestScore <= 0.25) return null;
    if (sameGround(world, u, best.pos) && mayDispatch(world, u, best.pos)) return best;
    closed.add(best.key);
  }
  if (closed.size > 0) noPickUntil.set(u, world.time + NO_PICK_S);
  return null;
}

/** Trucks the missions of `f` would have out now if there were enough of them: for each what it is short of, its reserve and what it uses meanwhile, by loads, within its limit. */
export function trucksAsked(world: World, f: Faction): number {
  const load = Math.max(1, truckCap(world, f.id));
  let n = 0;
  for (const m of missionsOf(world, f.id).values()) {
    if (m.count <= 0 || (SUPPLY_AB.interdiction && !m.fed)) continue;
    n += Math.min(missionTruckLimit(world, f, m), Math.ceil(cargoWanted(world, f, m) / load));
  }
  return n;
}

/** Cargo that may be out for mission `m`. */
function cargoWanted(world: World, f: Faction, m: Mission): number {
  const under = SUPPLY_AB.interdiction && m.fireM > SUPPLY_NET.fireOkM ? SUPPLY_NET.interdictedCapacity : 1;
  // (6.0 a mission of battle groups: the reserve standing at it is never more than reserveFills refills of its
  // units. A front had one reserve of reserveLoads; its ground is now several missions, and each, even one of 9
  // squads, drew the whole reserve: 3 full trucks stood by 9 squads that needed nothing, lab supply-two-fronts.
  // One refill only was too little for a body in contact: 79 % against 93 % at 80 %+, lab supply-in-contact.)
  const reserve = Math.min(SUPPLY_PLAN.reserveLoads * truckCap(world, f.id), (m.capacity ?? Infinity) * SUPPLY_PLAN.reserveFills);
  return (m.need + reserve + consumptionAhead(world, m)) * under;
}

/** Backstop by mission: one truck per SUPPLY_PLAN.unitsPerTruck of its units, and the trucks its consumption keeps turning round. */
export function missionTruckLimit(world: World, f: Faction, m: Mission): number {
  const base = Math.max(SUPPLY_PLAN.minTrucks, Math.ceil(m.count / SUPPLY_PLAN.unitsPerTruck));
  if (!SUPPLY_AB.consumption) return base;
  return base + Math.ceil((m.useRate * roundTripS(world, m)) / Math.max(1, truckCap(world, f.id)));
}

/**
 * Where truck `u` of mission `m` hands over: the mission's supply point (walked back along its feed route:
 * supplyMission.ts), in one of five lanes across the route as wide as the body it feeds, then the rules that were
 * there before: away from the known enemy, outside the capital's streets, clear of crossing mouths.
 */
/**
 * Which of the five lanes truck `u` of mission `m` stands in. A front's trucks: by the truck's number, as before.
 * 6.0 a mission of battle groups: the lane with the fewest of the mission's trucks out (chosen when the truck takes
 * the mission, kept while it has it). By number four of six trucks of one body had the same lane and stood on one
 * spot at its end, 80 to 130 m from the units in its middle that were short: lab supply-sustained-mixed.
 */
const LANE = new WeakMap<Unit, { key: string; lane: number }>();
function laneOf(world: World, m: Mission, u: Unit, choose: boolean): number {
  const own = u.id % 5;
  if (m.key[0] !== 'g') return own;
  const kept = LANE.get(u);
  // (a truck that is out for this mission keeps its lane when it asks again: an idle truck asks every few seconds)
  if (kept && kept.key === m.key && (!choose || ((u.truckState === 'out' || u.truckState === 'unload') && truckMission(u) === m.key))) return kept.lane;
  const n = [0, 0, 0, 0, 0];
  for (const t of trucksOf(world, u.owner)) {
    if (t === u || t.hp <= 0 || (t.truckState !== 'out' && t.truckState !== 'unload') || truckMission(t) !== m.key) continue;
    const l = LANE.get(t);
    if (l && l.key === m.key) n[l.lane]++;
  }
  let best = own;
  for (let k = 0; k < 5; k++) if (n[k] < n[best] || (n[k] === n[best] && Math.abs(k - own) < Math.abs(best - own))) best = k;
  LANE.set(u, { key: m.key, lane: best });
  return best;
}

function missionPoint(world: World, f: Faction, m: Mission, u?: Unit, choose = false): V2 {
  // (rearward is toward the capital; for a body fed from a place it cannot be reached from, a port with a sea lane, toward that place)
  const src = linkedAt(world, f.id, m.mid) ? undefined : placeById(world, m.railhead);
  const home = src?.pos ?? world.hqPos(f.id);
  let p: V2 = m.point;
  // (a party's trucks all drive to its dump: no lanes)
  if (u && !laysDump(m)) {
    const lane = Math.min(SUPPLY_PLAN.laneMaxM, Math.max(SUPPLY_PLAN.laneMinM, (m.halfWidthM * 2) / 5));
    const lat = (laneOf(world, m, u, choose) - 2) * lane;
    // (6.0 battle groups: the lanes lie across the line capital - middle, the line the body's width (halfWidthM) is
    // measured on. Across the feed route's last leg, as for a front, the trucks of a body the route reaches from its
    // side stood in a row leading away from it: 30 % of the units fed against 99 %, lab supply-sustained-mixed.)
    const hd = dist(m.mid, home);
    const dir = m.key[0] === 'g' && hd > 1 ? { x: (m.mid.x - home.x) / hd, z: (m.mid.z - home.z) / hd } : m.dir;
    p = { x: p.x - dir.z * lat, z: p.z + dir.x * lat };
  }
  return clearOfCrossing(world, f.id, m.key, outsideHome(world, f.id, safeRear(world, f.id, p, home, SUPPLY_FEED.safeM), m.mid), home);
}

/** The supply point of truck `u`'s mission for it now (null: the mission is gone). */
function pointOfTruck(world: World, f: Faction, u: Unit): V2 | null {
  const m = missionOf(world, f.id, truckMission(u));
  return m ? missionPoint(world, f, m, u) : null;
}


/** Where a front's supply point was moved off a crossing (clearOfCrossing): which deck, to which bank, from where to where. */
export interface SupplyMove { readonly deck: number; readonly bank: 'front' | 'home'; readonly from: V2; readonly to: V2 }
const supplyMoves = new WeakMap<World, Map<string, SupplyMove>>();
/** The last such move of front `id` of faction `f`, or null when its supply point stands clear (HUD, probes, tests). */
export const supplyMoved = (world: World, f: number, id: number | string): SupplyMove | null => supplyMoves.get(world)?.get(`${f}:${id}`) ?? null;

/**
 * 6.0: a supply point within SUPPLY_PLAN.keepClearM of a crossing's mouth moves out along the deck's axis (the road over
 * it) to keepClearM from that mouth: on its own bank when that is the home bank, or the place there is clearSafeM from
 * the enemy; else back over the river to the home bank. Which is kept in supplyMoved.
 */
function clearOfCrossing(world: World, f: number, front: string, p: V2, home: V2): V2 {
  let m = supplyMoves.get(world);
  if (!m) supplyMoves.set(world, (m = new Map()));
  const key = `${f}:${front}`;
  const c = SUPPLY_PLAN_AB.clearCrossing ? mouthNear(world, p, SUPPLY_PLAN.keepClearM) : null;
  if (!c) {
    m.delete(key);
    return p;
  }
  const { b } = c;
  const alongOf = (q: V2): number => (q.x - b.x) * Math.cos(b.angle) + (q.z - b.z) * Math.sin(b.angle);
  const homeSide = alongOf(home) >= 0 ? 1 : -1;
  const out = (side: number): V2 => {
    const a = side * (b.length / 2 + SUPPLY_PLAN.keepClearM);
    return { x: b.x + Math.cos(b.angle) * a, z: b.z + Math.sin(b.angle) * a };
  };
  const own = out(c.side);
  const bank: 'front' | 'home' = c.side === homeSide || enemyDistance(world, f, own) < SUPPLY_PLAN.clearSafeM ? 'home' : 'front';
  let to = bank === 'home' ? out(homeSide) : own;
  // Onto the road there, when one passes near and that is still clear of the mouth.
  const onRoad = roadFile(world.terrain.def.roads, to, home, SUPPLY_PLAN.fileGapM, 0, 1, SUPPLY_PLAN.clearRoadSnapM)[0];
  if (onRoad && !mouthNear(world, onRoad, SUPPLY_PLAN.parkClearM)) to = onRoad;
  m.set(key, { deck: c.deck, bank, from: { x: p.x, z: p.z }, to });
  return to;
}

/**
 * 5.1 crowding round 4: the truck's park spot at a place: one of CONVOY.parkShares rings of the draw
 * radius, at a per-truck bearing within CONVOY.parkSpreadRad round the side of `toward` (its front;
 * bearing in 30 degree steps so a moving front does not shuffle the park).
 */
function depotSpot(world: World, u: Unit, place: Place, toward: V2): V2 {
  const step = Math.PI / 6;
  const side = Math.round(headingTo(place.pos, toward) / step) * step;
  const a = side + ((((u.id * 137.5) % 360) / 360) - 0.5) * CONVOY.parkSpreadRad;
  const r = yardRadius(world, place) * CONVOY.parkShares[u.id % CONVOY.parkShares.length];
  const p = { x: place.pos.x + Math.cos(a) * r, z: place.pos.z + Math.sin(a) * r };
  return world.navFor(u).nearestPassable(p, 45) ?? place.pos;
}

/** A supply point inside the own capital's streets moves out to CONVOY.supplyMinHomeShare of its draw radius, toward the front. */
function outsideHome(world: World, f: number, p: V2, front: V2): V2 {
  const cap = placeById(world, `cap:${f}`);
  if (!cap) return p;
  const minR = drawRadius(world, cap) * CONVOY.supplyMinHomeShare;
  const d = dist(cap.pos, p);
  if (d >= minR) return p;
  const a = d > 1 ? headingTo(cap.pos, p) : headingTo(cap.pos, front);
  return { x: cap.pos.x + Math.cos(a) * minR, z: cap.pos.z + Math.sin(a) * minR };
}

function knownThreatNear(world: World, u: Unit, r: number): boolean {
  return world.spatial.findOwner(u.pos.x, u.pos.z, r, hostileMask(world, u.owner), (o) => o.hp > 0 && o.primary !== null && world.knows(u.owner, o)) !== null;
}

/** Truck behaviour (called from the unit executor). */
export function thinkConvoyTruck(world: World, u: Unit): void {
  const f = world.factions[u.owner];
  // A ship has called it to the quay (naval/seaSupply.ts): it drives there and waits to be taken aboard.
  const quay = world.ships.length > 0 ? calledAboard(world, u) : null;
  if (quay) {
    if (dist(u.pos, quay.at) > SEA_SUPPLY.boardM * 0.6) moveTo(world, u, quay.at);
    else stop(u);
    u.status = 'status.truckBoarding';
    return;
  }
  // (the stock best placed for the mission it was last out for)
  const fedAt = missionOf(world, f.id, truckMission(u))?.point ?? null;
  const stockAt = bestStock(world, u, fedAt ?? world.hqPos(u.owner));
  const depot = stockAt.pos;
  const trucks = trucksOf(world, u.owner);
  const fallingBack = (FALLBACK_UNTIL.get(u) ?? -1) > world.time;
  // Threatened away from home: abort and run back (the enemy is hunting the supply line).
  // 3.0: with cargo, only fall back out of reach and hand over there (fallBack).
  if ((u.truckState === 'out' || u.truckState === 'unload') && knownThreatNear(world, u, CONVOY.fleeRadius)) {
    if (!fallingBack) {
      if (!fallBack(world, u)) u.truckState = 'return';
      if (world.time - (THREAT_NOTED.get(u) ?? -1e9) > 15) {
        THREAT_NOTED.set(u, world.time);
        world.note(u.owner, 'log.convoyThreat', {}, 'warn');
      }
    }
    if (u.truckState === 'out' && u.truckDest) {
      moveTo(world, u, u.truckDest);
      u.status = 'status.convoyOut';
      return;
    }
  }
  switch (u.truckState) {
    case 'load': {
      const park = depotSpot(world, u, stockAt, world.hqPos(u.owner));
      if (dist(u.pos, depot) > loadReach(world, stockAt)) {
        moveTo(world, u, park);
        u.status = 'status.toDepot';
        return;
      }
      if (dist(u.pos, park) > CONVOY.parkStopM) moveTo(world, u, park);
      else stop(u);
      u.status = 'status.loading';
      if (u.cargo >= truckCap(world, u.owner) * 0.95 || (u.cargo > truckCap(world, u.owner) * 0.4 && stockAt.stock < 1)) {
        const dest = pickDestination(world, f, trucks, u);
        if (dest) {
          u.truckState = 'out';
          u.truckDest = spreadDest(world, u, dest.pos);
          TRUCK_KEY.set(u, dest.key);
        }
      }
      return;
    }
    case 'out': {
      if (!u.truckDest) {
        u.truckState = 'return';
        return;
      }
      // Stage D: a truck does not drive into ground that has been cut off from it (it turns back to its stock).
      if (!fallingBack && !sameGround(world, u, u.truckDest)) {
        u.truckState = 'return';
        trafficLeave(world, u);
        return;
      }
      // 3.0: units that ran short meet the truck on its way — it stops and hands over there (never while retreating from threat).
      if (!fallingBack && !knownThreatNear(world, u, CONVOY.fleeRadius + 30) && meetsNeedy(world, u)) {
        u.truckState = 'unload';
        u.truckIdleSince = world.time;
        stop(u);
        return;
      }
      // 6.0 crossing traffic (crossingTraffic.ts): without a pass for the crossing ahead it waits in the holding area
      // behind it; when the crossing is contested it hands its cargo over there.
      const wait = fallingBack ? null : truckWait(world, u);
      if (wait) {
        const there = dist(u.pos, wait.at) <= CONVOY.parkStopM || (u.path.length === 0 && !u.pathPartial && dist(u.pos, wait.at) < 35);
        if (there) stop(u);
        else moveTo(world, u, wait.at);
        u.status = 'status.convoyWait';
        if (there && wait.contested && u.cargo >= 2) {
          u.truckState = 'unload';
          u.truckIdleSince = world.time;
        }
        return;
      }
      // Keep following the group's line as it moves.
      const safe = (HELD_BACK.get(u) ?? -1) < world.time ? pointOfTruck(world, f, u) : null;
      if (safe && dist(safe, (SUPPLY_PLAN_AB.roadFile ? ANCHOR.get(u) : undefined) ?? u.truckDest) > 180) u.truckDest = spreadDest(world, u, world.navFor(u).nearestPassable(safe, 60) ?? safe);
      moveTo(world, u, u.truckDest);
      u.status = 'status.convoyOut';
      // 5.1 crowding round: unload at the spread spot itself (it stopped up to 35 m short, so trucks arriving
      // the same way piled on one spot), or where the route ends close to it.
      const dd = dist(u.pos, u.truckDest);
      if (dd < CONVOY.unloadReachM || (u.path.length === 0 && !u.pathPartial && dd < 35) || (u.pathFailed && dd < 120)) {
        u.truckState = 'unload';
        u.truckIdleSince = world.time;
        FALLBACK_UNTIL.delete(u);
      }
      if (u.pathFailed && dist(u.pos, u.truckDest) >= 120) u.truckState = 'return';
      return;
    }
    case 'unload': {
      stop(u);
      u.status = 'status.unloading';
      if (u.cargo < 0.5) {
        u.truckState = 'return';
        return;
      }
      // 6.0 crossing traffic: parked behind a contested crossing it stays and hands over until it gets its pass.
      if (trafficHeld(u)) {
        if (!truckWait(world, u)) u.truckState = 'out';
        return;
      }
      const idle = world.time - u.truckIdleSince;
      const hasCargo = u.cargo >= truckCap(world, u.owner) * 0.35;
      // Stopped mid-route for a passer-by or the front pushed ahead: resume advancing once nobody draws for 5 s.
      if (hasCargo && idle > 5 && (HELD_BACK.get(u) ?? -1) < world.time) {
        const safe = pointOfTruck(world, f, u);
        if (safe && dist(u.pos, safe) > 95 && !atOwnPlace(u, safe, 95)) {
          u.truckDest = spreadDest(world, u, world.navFor(u).nearestPassable(safe, 60) ?? safe);
          u.truckState = 'out';
          return;
        }
      }
      if (idle > (logisticsRules(world).truck_unload_wait_s ?? 12)) {
        if (hasCargo) {
          // 6.0 a mission of battle groups: nobody draws here, and a unit of the mission that is short stands out of
          // reach of every loaded truck: the truck goes to it (needyBeyond below).
          const go = needyBeyond(world, f, u, trucks);
          if (go) {
            u.truckDest = go;
            u.truckState = 'out';
            return;
          }
          const dest = pickDestination(world, f, trucks, u);
          if (dest && dist(u.pos, dest.pos) > 95 && !(dest.key === truckMission(u) && atOwnPlace(u, dest.pos, 95))) {
            u.truckState = 'out';
            u.truckDest = spreadDest(world, u, dest.pos);
            TRUCK_KEY.set(u, dest.key);
          } else if (!dest && SUPPLY_PLAN_AB.needCap && SUPPLY_PLAN_AB.rearPark) {
            // 6.0: no front wants its cargo now (the others out for its front cover the need): back to its stock's park, not standing at the front.
            u.truckState = 'return';
          } else {
            // Already stationed at the best front supply point with cargo: hold position here rather than driving back full.
            u.truckIdleSince = world.time;
          }
        } else {
          u.truckState = 'return';
        }
      }
      return;
    }
    case 'return':
    default:
      moveTo(world, u, depotSpot(world, u, stockAt, world.hqPos(u.owner)));
      u.status = 'status.convoyBack';
      if (dist(u.pos, depot) < loadReach(world, stockAt) * 0.85) u.truckState = 'load';
  }
}

/**
 * 3.0 fix for the ammo-starved tank herd (docs/DEBUG_LAB.md): the supply point sits SUPPLY_FEED.standoffM
 * (110 m) behind the line but a truck flees from any enemy within fleeRadius (130 m), so trucks
 * near a moving front turned back fully loaded, reloaded nothing and drove out again — and the tank
 * block (the group furthest forward) chased them and never drew. A threatened truck with cargo now
 * pulls back `truck_fallback_m` toward home and hands over there (held for HOLD_S, not re-aimed at
 * the line); units walking to it can reach it.
 */
const HELD_BACK = new WeakMap<Unit, number>();
const FALLBACK_UNTIL = new WeakMap<Unit, number>();
const THREAT_NOTED = new WeakMap<Unit, number>();
const HOLD_S = 60;

/**
 * 5.1: a truck's destination at a supply point spread from the trucks already parked or heading there
 * (soak: 9 trucks unloading inside 40 m). Facing away from the own capital: the spill goes rearward.
 */
function spreadDest(world: World, u: Unit, p: V2): V2 {
  ANCHOR.set(u, { x: p.x, z: p.z });
  const q = filePlace(world, u, p) ?? spreadPoint(world, u, p, headingTo(world.hqPos(u.owner), p));
  // 6.0: the spread spills rearward, which may be onto a crossing's approach: then it spills away from that mouth, or the point itself is taken.
  const m = SUPPLY_PLAN_AB.clearCrossing ? mouthNear(world, q, SUPPLY_PLAN.parkClearM) : null;
  if (!m) return q;
  const away = spreadPoint(world, u, p, headingTo(p, m.mouth));
  return mouthNear(world, away, SUPPLY_PLAN.parkClearM) ? p : away;
}

/** The supply point each truck's own place was chosen for. */
const ANCHOR = new WeakMap<Unit, V2>();

/** Is truck `u` standing at its own place for a supply point within `r` of `p`? */
const atOwnPlace = (u: Unit, p: V2, r: number): boolean => {
  const a = ANCHOR.get(u);
  return SUPPLY_PLAN_AB.roadFile && !!a && !!u.truckDest && dist(u.pos, u.truckDest) <= SUPPLY_PLAN.atPlaceM && dist(a, p) <= r;
};

/**
 * 6.0: supply point `p` on a road: the first free place of the single file beside it, back toward home (roadFile.ts);
 * null with no road there or the file full. A place is free when a truck can stand there, it is clear of crossing
 * mouths, and no other truck of the side stands on it or heads for it.
 */
function filePlace(world: World, u: Unit, p: V2): V2 | null {
  if (!SUPPLY_PLAN_AB.roadFile) return null;
  const places = roadFile(world.terrain.def.roads, p, world.hqPos(u.owner), SUPPLY_PLAN.fileGapM, SUPPLY_PLAN.fileSideM, SUPPLY_PLAN.fileMax, SUPPLY_PLAN.roadSnapM);
  if (places.length === 0) return null;
  const nav = world.navFor(u);
  const others = trucksOf(world, u.owner).filter((t) => t.id !== u.id && t.hp > 0 && (t.truckState === 'out' || t.truckState === 'unload'));
  for (const q of places) {
    if (!world.terrain.inBounds(q.x, q.z) || !nav.walkableXZ(q.x, q.z) || world.terrain.buildingH(q.x, q.z) > 0) continue;
    if (SUPPLY_PLAN_AB.clearCrossing && mouthNear(world, q, SUPPLY_PLAN.parkClearM)) continue;
    if (others.some((t) => dist(t.pos, q) < SUPPLY_PLAN.fileTakenM || (t.truckState === 'out' && !!t.truckDest && dist(t.truckDest, q) < SUPPLY_PLAN.fileTakenM))) continue;
    return q;
  }
  return null;
}

function fallBack(world: World, u: Unit): boolean {
  const back = logisticsRules(world).truck_fallback_m ?? 0;
  if (back <= 0 || u.cargo < 2) return false;
  const home = world.hqPos(u.owner);
  const d = dist(u.pos, home);
  if (d < back) return false;
  const t = back / d;
  const p = { x: u.pos.x + (home.x - u.pos.x) * t, z: u.pos.z + (home.z - u.pos.z) * t };
  u.truckDest = world.navFor(u).nearestPassable(p, 60) ?? p;
  u.truckState = 'out';
  trafficLeave(world, u);
  HELD_BACK.set(u, world.time + HOLD_S);
  FALLBACK_UNTIL.set(u, world.time + 12);
  return true;
}

/**
 * 6.0 (missions of battle groups): where an idle loaded truck goes inside its own mission: beside the nearest unit of
 * the mission that is short, out of contact, and out of hand-over reach of every loaded truck standing or bound there.
 * Before, such a truck stood full for good 80 to 130 m from squads at 70 %: a unit takes from a truck beyond reach only
 * under carryBelow (the carriers), it walks back to rearm only under rearm_below, and the truck kept its lane. Who stood
 * within 80 m of a lane was full and who did not was not (labs supply-two-fronts, supply-sustained-mixed, 75 to 90 % at
 * 80 %+ by the luck of the lanes). The place is kept safeM from the known enemy as every supply point is; a unit the
 * truck cannot reach from such a place is left to the carriers. Never a place on a crossing's approach.
 */
/** Cost probe of needyBeyond for the labs (off in the game): calls and milliseconds on the clock given. */
export const NEEDY_PROF: { on: boolean; calls: number; ms: number; clock: () => number } = { on: false, calls: 0, ms: 0, clock: () => 0 };
function needyBeyond(world: World, f: Faction, u: Unit, trucks: readonly Unit[]): V2 | null {
  if (!NEEDY_PROF.on) return needyBeyond0(world, f, u, trucks);
  const t0 = NEEDY_PROF.clock();
  const r = needyBeyond0(world, f, u, trucks);
  NEEDY_PROF.ms += NEEDY_PROF.clock() - t0;
  NEEDY_PROF.calls++;
  return r;
}
function needyBeyond0(world: World, f: Faction, u: Unit, trucks: readonly Unit[]): V2 | null {
  const key = truckMission(u);
  if (key[0] !== 'g') return null;
  const reach = truckReach(world);
  const home = world.hqPos(f.id);
  const loaded = trucks.filter((t) => t.hp > 0 && t.cargo >= 2 && (t.truckState === 'unload' || (t.truckState === 'out' && !!t.truckDest)));
  let best: V2 | null = null;
  let near = Infinity;
  for (const x of world.unitsOf(f.id)) {
    if (x.hp <= 0 || x.ammo >= 0.999 || !drawsAmmo(x) || inContact(world, x) || missionOfUnit(world, x)?.key !== key) continue;
    const d = dist(x.pos, u.pos);
    if (d >= near || d <= reach) continue;
    if (loaded.some((t) => dist(t.truckState === 'unload' ? t.pos : t.truckDest!, x.pos) <= reach)) continue;
    const safe = safeRear(world, f.id, x.pos, home, SUPPLY_FEED.safeM);
    const p = world.navFor(u).nearestPassable(safe, 60) ?? safe;
    if (dist(p, x.pos) > reach * 0.8) continue;
    // (never onto a crossing's approach: tests/supplyPlan60, 4 trucks stood at the bridge's mouth beside the squads there)
    if (SUPPLY_PLAN_AB.clearCrossing && mouthNear(world, p, SUPPLY_PLAN.parkClearM)) continue;
    near = d;
    best = p;
  }
  return best;
}

/** Cargo a forward dump of side `f` can hold. */
export const dumpCap = (world: World, f: number): number => SUPPLY_PLAN.dumpCapLoads * truckCap(world, f);

/** Units this close to an own stock draw from it; a truck does not stop for them there. */
const MEET_STOCK_CLEAR_M = 300;

/** An own unit below truck_meet_below (out of contact) within hand-over reach of this loaded truck, away from any stock. */
function meetsNeedy(world: World, u: Unit): boolean {
  const below = logisticsRules(world).truck_meet_below ?? 0;
  if (below <= 0 || u.cargo < 2) return false;
  if (nearestStock(world, u.owner, u.pos, 1, MEET_STOCK_CLEAR_M) !== null) return false;
  // 6.0: not on a crossing or its approach (it would stand in the way of everything bound over it).
  if (SUPPLY_PLAN_AB.clearCrossing && mouthNear(world, u.pos, SUPPLY_PLAN.parkClearM)) return false;
  const r = truckReach(world);
  return world.spatial.findOwner(u.pos.x, u.pos.z, r, 1 << u.owner, (o) => (o.rearming || o.ammo < below) && drawsAmmo(o) && !inContact(world, o)) !== null;
}

const truckCache = new WeakMap<World, { tick: number; byFaction: Unit[][] }>();
/** Living trucks per faction, rebuilt at most once per second. */
function trucksOf(world: World, f: number): Unit[] {
  let c = truckCache.get(world);
  if (!c || world.tick - c.tick >= world.tickHz) {
    const byFaction: Unit[][] = world.factions.map(() => []);
    for (const t of world.aliveUnits) if (isSupplyTruck(t.def) && t.hp > 0) byFaction[t.owner].push(t);
    c = { tick: world.tick, byFaction };
    truckCache.set(world, c);
  }
  // The list is rebuilt every second; callers skip dead trucks themselves.
  return c.byFaction[f];
}

/** Area-cap cell key for a position (per-second convoy hand-over budget per cell). */
const cellKey = (p: V2, cell: number): number => Math.floor(p.x / cell) * 4096 + Math.floor(p.z / cell);
const SC_HAND: Unit[] = [];

/**
 * Once per second: loading at settlement stocks and gradual hand-over of ammunition. Hand-over is
 * the same rate as at a stock (rearm_per_second × crowding) and all trucks in one area share a
 * per-second cap, so a crowd of trucks in one spot does not stack (V22_SPEC §3.2, §3.5).
 */
/**
 * 6.0 stage D (owner's request): every hand-over of this second, for the eye only (render/supplyFlows.ts): five
 * numbers each (from x, from z, unit id, SP given, owner). Observational: nothing in the sim reads it. Kept per world
 * for the current second; `supplyFlowsOf` gives the `FLOW_MAX` strongest in a fixed order.
 */
const FLOW_MAX = 64;
const flowLog = new WeakMap<World, { tick: number; list: number[] }>();
function noteFlow(world: World, at: V2, u: Unit, give: number): void {
  let fl = flowLog.get(world);
  if (!fl) flowLog.set(world, (fl = { tick: world.tick, list: [] }));
  if (fl.tick !== world.tick) { fl.tick = world.tick; fl.list = []; }
  fl.list.push(at.x, at.z, u.id, give, u.owner);
}
export function supplyFlowsOf(world: World): number[] {
  const fl = flowLog.get(world);
  if (!fl || fl.tick !== world.tick) return [];
  const n = fl.list.length / 5;
  if (n <= FLOW_MAX) return fl.list;
  const idx = Array.from({ length: n }, (_, i) => i).sort((a, b) => fl.list[b * 5 + 3] - fl.list[a * 5 + 3] || fl.list[a * 5 + 2] - fl.list[b * 5 + 2]).slice(0, FLOW_MAX);
  return idx.flatMap((i) => fl.list.slice(i * 5, i * 5 + 5));
}

export function convoySecond(world: World, f: Faction): void {
  const l = logisticsRules(world);
  const areaCap = l.convoy_area_cap_per_second_k * armyScale(world);
  const areaUsed = new Map<number, number>();
  const got = new Map<number, number>();
  const tally = tallyOf(world, f.id);
  for (const t of trucksOf(world, f.id)) {
    if (t.hp <= 0) continue;
    if (t.truckState === 'load') {
      const at = loadingPlace(world, f.id, t.pos);
      if (!at) continue;
      const cap = truckCap(world, f.id);
      const loadRate = Math.max(CONVOY.loadPerSecond, cap * 0.45);
      const take = Math.min(loadRate, cap - t.cargo, at.stock);
      if (take > 0) {
        t.cargo += take;
        at.stock -= take;
      }
    } else if (t.truckState === 'unload' && t.cargo > 0) {
      // Stage D: at a party's supply point the truck unloads onto the ground (a forward dump) and turns round.
      const m = SUPPLY_AB.dumps ? missionOf(world, f.id, truckMission(t)) : undefined;
      const anchor = m && laysDump(m) && !trafficHeld(t) ? ANCHOR.get(t) : undefined;
      if (m && anchor && dist(t.pos, anchor) <= SUPPLY_PLAN.dumpReachM + SUPPLY_PLAN.fileGapM * SUPPLY_PLAN.dumpFileTrucks) {
        const d = dumpAt(world, f.id, m.key, anchor, SUPPLY_PLAN.dumpReachM);
        const put = Math.min(truckUnload(world) * SUPPLY_PLAN.dumpUnloadMul, t.cargo, Math.max(0, dumpCap(world, f.id) - d.stock));
        if (put > 0) {
          d.stock += put;
          t.cargo -= put;
          d.usedAt = world.time;
          tally.dumped += put;
          t.truckIdleSince = world.time;
        }
      }
      if (t.cargo <= 0) continue;
      const gave = handOver(world, f, l, t.pos, Math.min(truckUnload(world), t.cargo), areaCap, areaUsed, got);
      t.cargo -= gave;
      tally.delivered += gave;
      if (gave > 0) t.truckIdleSince = world.time;
    }
  }
  // The forward dumps: they hand over as a truck does; one the enemy stands on is lost; an empty one nobody uses goes.
  if (dumpsOf(world).length > 0) {
    for (const d of dumpsOf(world)) {
      if (d.owner !== f.id) continue;
      if (d.stock > 0 && world.spatial.findOwner(d.pos.x, d.pos.z, SUPPLY_PLAN.dumpLostM, hostileMask(world, f.id), (o) => o.hp > 0 && o.primary !== null && !o.routing) !== null) {
        tally.lost += d.stock;
        d.stock = 0;
        d.usedAt = -1e9;
        world.note(f.id, 'log.dumpLost', {}, 'warn');
        continue;
      }
      if (d.stock <= 0) continue;
      const gave = handOver(world, f, l, d.pos, Math.min(truckUnload(world) * SUPPLY_PLAN.dumpHandMul, d.stock), areaCap, areaUsed, got);
      d.stock -= gave;
      tally.delivered += gave;
      if (gave > 0) d.usedAt = world.time;
    }
    dropDumps(world, (d) => d.owner === f.id && d.stock < 0.5 && world.time - d.usedAt > SUPPLY_FEED.dumpKeepS);
  }
  // Supply status, THE ONE WRITER of `supplied` / `supplyRatio` (the 2.x relay network's writer, supply.rebuildSupply,
  // is deleted): reached by a stock (settlements.drawSecond) or a convoy recently.
  let demand = 0;
  for (const u of world.unitsOf(f.id)) {
    if (u.hp <= 0) continue;
    u.supplied = u.fixed || isSupplyTruck(u.def) || world.time - u.lastSuppliedAt < CONVOY.suppliedMemorySeconds;
    // B4: ONE definition of "cut off": supplyRatio is the supply STATE of the unit's ground (FULL 1, STRETCHED 0.5, CUT 0),
    // whatever trucks did lately; `supplied` (a truck or stock reached it within the memory) is kept for the ammunition
    // text and the DRY mark. With the states off it is the old flag.
    u.supplyRatio = statesOn() ? stateRatio(u) : u.supplied ? 1 : 0;
    const lv = supplyLevel(u);
    u.supplyMark = lv | (drawsAmmo(u) && u.ammo < SUPPLY_STATE.dryAmmo && (!u.supplied || lv === 2) ? 4 : 0);
    if (!u.fixed) demand += u.def.supplyDemand;
  }
  f.supplyDemand = demand;
  const rep = world.stats.report.f[f.id];
  if (rep) { rep.supplyDelivered = tally.delivered; rep.supplyLost = tally.lost; }
}

/**
 * Hand over up to `budget` cargo from a point (a truck, a forward dump) to the side's units within hand-over reach,
 * the emptiest first, each at its own rate, all points in one area sharing the per-second cap. Returns what was given.
 *
 * Stage D (`SUPPLY_AB.handover`): the takers' rate is no longer divided by their number. The crowd factor
 * (logistics.crowd_penalty: each of n takers gets 1 / (1 + 0.15 (n - 8)) of its rate) made a truck's whole hand-over
 * level off at rearm_per_second / crowd_penalty = 0.08 loads a second however many squads stood round it, a fiftieth
 * of what the truck can unload: a front in a fight could not be fed however many trucks came. The limits that remain
 * are real ones: each unit's own rate (once a second from all trucks and dumps together), the truck's unload rate, the area cap. (At a stock the crowd factor stays.)
 */
/** Share of a load a second `u`'s weapon uses in continuous fire. */
const burnOf = (u: Unit): number => (u.primary && u.primary.interval > 0 ? u.primary.ammoCost / u.primary.interval : 0);
/** Seconds of fire `u` has left (SUPPLY_AB.byBurn: who is served first; off: all equal, the emptiest first as before). */
const fireLeft = (u: Unit): number => (SUPPLY_AB.byBurn && burnOf(u) > 0 ? u.ammo / burnOf(u) : 0);
/** Share of a load a second `u` is handed: the flat rate, or burnMul x its weapon's use when that is more (SUPPLY_AB.byBurn). */
const handRate = (l: ReturnType<typeof logisticsRules>, u: Unit): number => Math.max(rearmRate(l, u), SUPPLY_AB.byBurn ? SUPPLY_FEED.burnMul * burnOf(u) : 0);

const SC_ROUNDS: Unit[] = [];
function handOver(world: World, f: Faction, l: ReturnType<typeof logisticsRules>, at: V2, budget0: number, areaCap: number, areaUsed: Map<number, number>, got: Map<number, number>): number {
  const key = cellKey(at, l.convoy_area_cell_m);
  const used = areaUsed.get(key) ?? 0;
  const reach = truckReach(world);
  // Stage D (`SUPPLY_AB.carriers`), feeding a body IN CONTACT. Before: a unit that had fired lately took nothing, and
  // nothing went beyond 80 m, so a fighting line 110 m ahead of its trucks ran down to the rearm band. Now: carriers
  // go forward to squads within carryM that are not held down (at carryShare of the rate: one fire team at a time);
  // and a unit in contact that nobody has hit for quietHitS draws as one out of contact.
  const carry = SUPPLY_AB.carriers ? SUPPLY_FEED.carryM : 0;
  const near = world.spatial.query(at.x, at.z, Math.max(reach, carry), SC_HAND)
    .filter((u) => u.owner === f.id && drawsAmmo(u) && dist(u.pos, at) <= Math.max(reach, carry))
    .sort((a, b) => fireLeft(a) - fireLeft(b) || a.ammo - b.ammo || a.id - b.id);
  const eff = SUPPLY_AB.handover ? 1 : crowdEfficiency(l, near.filter((u) => u.ammo < 0.999 && !inContact(world, u) && dist(u.pos, at) <= reach).length);
  let budget = Math.min(budget0, Math.max(0, areaCap - used));
  let given = 0;
  SC_ROUNDS.length = 0;
  for (const u of near) {
    const fighting = inContact(world, u);
    const here = dist(u.pos, at) <= reach;
    let share = 1;
    if (carry > 0) {
      const heldDown = u.moraleState !== 'normal' || u.routing;
      if (fighting && world.time - u.lastDamagedAt < SUPPLY_FEED.quietHitS) { if (heldDown) continue; share = SUPPLY_FEED.carryShare; }
      if (!here) { if (heldDown || u.ammo >= SUPPLY_FEED.carryBelow) continue; share = SUPPLY_FEED.carryShare; }
      if (share < 1 && SUPPLY_AB.batteries && isBatteryGun(u) && !heldDown) share = 1; // a battery's crews draw from the dump beside them
    } else if (fighting || !here) continue; // 2.2 supply round: a unit in a firefight takes nothing from the truck (it must pull back to rearm)
    u.lastSuppliedAt = world.time;
    if (here && wantsRounds(u, 'truck')) SC_ROUNDS.push(u);
    const need = ammoNeed(u);
    if (need <= 0 || budget <= 1e-9) continue;
    // (its own rate once a second, however many trucks and dumps stand round it)
    const had = got.get(u.id) ?? 0;
    const give = Math.min(need, handRate(l, u) * eff * share * supplyRefillMul(u) * u.def.supplyDemand - had, budget);
    if (give <= 0) continue;
    got.set(u.id, had + give);
    u.ammo = Math.min(1, u.ammo + give / u.def.supplyDemand);
    noteGiven(u, give);
    noteFlow(world, at, u, give);
    budget -= give;
    given += give;
  }
  // 6.0 stage E: grenades out of what is left of the second's budget, when everybody has had his ammunition (rounds.ts). It is
  // cargo handed over (flow, tally); `noteGiven` is not told: a mission's use is counted from the magazine alone.
  for (const u of SC_ROUNDS) {
    const took = giveRounds(world, u, 'truck', budget);
    if (took <= 0) continue;
    noteFlow(world, at, u, took);
    budget -= took;
    given += took;
  }
  if (given > 0) areaUsed.set(key, used + given);
  return given;
}

/** Own, uncontested place within r of p (truck loading), else null. */
/** Nearest own uncontested place whose loading reach (loadReach) covers p. */
function loadingPlace(world: World, f: number, p: V2): Place | null {
  let best: Place | null = null;
  let bd = Infinity;
  for (const q of world.places) {
    if (placeOwner(world, q) !== f || placeContested(world, q)) continue;
    const d = dist(q.pos, p);
    if (d <= loadReach(world, q) && d < bd) {
      bd = d;
      best = q;
    }
  }
  return best;
}
