import { townStrip, type Strip } from './airstrip';
import { capitalField } from './econ';
import { loseHeavy } from './heavyAmmo';
import { isSalvo } from './indirectTable';
import { homeGrowM } from './capitalSize';
import { sameGround } from './supplyState';
import { capitalRefill } from './capitalState';
import { econLots } from './econLots';
import type { LogisticsRules } from '../data/types';
import { allocateSupply } from './supply';
import type { Faction, Place, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import { spreadPoint } from './formation';
import type { World } from './world';
import { refitAtTown } from './upgradestats';
import { fetchRockets, issueLauncher, launcherSecond } from './rocketTeam';
import { giveRounds, wantsRounds } from './rounds';
import { dumpNear } from './supplyDumps';
import { SUPPLY_AB, SUPPLY_ECON, SUPPLY_FEED } from './supplyTable';
import { supplySpendPerMin } from './supplyBudget';
import { freeM } from './purse';
import { weaponOf } from './structures';
import { isSupplyTruck } from './formulas';

/**
 * 2.2 settlement logistics (V22_SPEC §3): every owned capital / city / town holds a supply stock
 * with a cap. Logistics L fill the stocks (capital first-hand, towns lose part with distance);
 * convoys load from them (convoy.ts); units near a stock draw from it at a gradual rate, less
 * each in a crowd; a captured place loses its stock. Places are also the production sites (§4).
 */

/** Fallback when a rule set has no `logistics` section (old test rule sets). */
const DEFAULTS: LogisticsRules = {
  ammo_cost_multiplier: 1,
  stock_cap_k: { capital: 60, city: 30, town: 16 },
  initial_stock_ratio: 0.6,
  draw_radius_m: { capital: 260, city: 170, town: 130 },
  rearm_per_second: 0.025,
  crowd_free: 6,
  crowd_penalty: 0.15,
  place_handover_per_second_k: 0.6,
  convoy_area_cell_m: 200,
  convoy_area_cap_per_second_k: 1.2,
  rearm_below: 0.12,
  rearm_until: 0.6,
  truck_seek_radius_m: 450,
  stock_seek_radius_m: 2200,
  contested_refund_seconds: 20,
};

export const logisticsRules = (world: World): LogisticsRules => world.data.rules.logistics ?? DEFAULTS;
export const armyScale = (world: World): number => world.data.rules.proposed_defaults.army_scale ?? 1;

/** 3.0.2: share of a full load `u` may take per second (tanks rearm at tank_rearm_multiplier × the rate). */
export function rearmRate(l: LogisticsRules, u: Unit): number {
  const tank = u.def.id.endsWith('_tank') ? (l.tank_rearm_multiplier ?? 1) : 1;
  return l.rearm_per_second * tank;
}

/** Crowding: share of the full rate each of `n` units drawing at one point receives. */
export function crowdEfficiency(l: LogisticsRules, n: number): number {
  return 1 / (1 + l.crowd_penalty * Math.max(0, n - l.crowd_free));
}

/** Build the place list: one per capital (at its exit) and per town / city objective. */
export function initPlaces(world: World): void {
  world.places.length = 0;
  for (const f of world.factions) {
    if (!world.econ.some((b) => b.placeId === `cap:${f.id}`)) world.econ.push(capitalField(world, f.id));
    world.places.push({ id: `cap:${f.id}`, kind: 'capital', pos: { ...world.cityOf(f.id).exit }, objIdx: -1, capitalOf: f.id, slotPos: [], strip: world.cityOf(f.id).strip ?? { ...world.cityOf(f.id).exit, heading: 0 }, stock: 0, lastOwner: f.id, contestedSince: -1 });
  }
  const slots = world.data.rules.econ?.slots ?? {};
  const nav = world.nav(false, 35);
  const ways = [...world.map.roads, ...(world.map.rails ?? []).map((l) => l.pts)];
  const strips: Strip[] = world.map.cities.flatMap((c) => (c.strip ? [c.strip] : []));
  world.objectives.forEach((o, i) => {
    if (o.kind !== 'town' && o.kind !== 'city') return;
    const n = slots[o.kind] ?? 0;
    // Deterministic lots on free ground at the settlement edge (econLots.ts); the old ring point
    // (nudged onto passable ground) is the fallback when no clear lot is found.
    const a0 = ((i * 2654435761) >>> 0) % 628 / 100;
    const ring = (k: number): V2 => {
      const a = a0 + (k * 2 * Math.PI) / Math.max(1, n);
      const r = Math.max(24, o.radius * 0.8);
      const p = { x: o.pos.x + Math.cos(a) * r, z: o.pos.z + Math.sin(a) * r };
      return nav.nearestPassable(p, 30) ?? p;
    };
    const town = world.terrain.def.towns.reduce<{ r: number; d: number }>((best, tw) => {
      const d = Math.hypot(tw.x - o.pos.x, tw.z - o.pos.z);
      return d < best.d ? { r: tw.r, d } : best;
    }, { r: o.radius, d: Infinity });
    const townR = town.d < 60 ? town.r : o.radius;
    const passable = (p: V2): boolean => {
      const q = nav.nearestPassable(p, 4);
      return q !== null && Math.hypot(q.x - p.x, q.z - p.z) < 4.5;
    };
    const slotPos = econLots(world.terrain, o.pos, townR, n, a0, passable, ring);
    const strip = townStrip(world.terrain, o.pos, townR, slotPos, strips, ways);
    if (strip) strips.push(strip);
    world.places.push({ id: o.id, kind: o.kind, pos: { ...o.pos }, objIdx: i, capitalOf: -1, slotPos, strip, stock: 0, lastOwner: o.owner, contestedSince: -1 });
  });
}

/** Starting stocks once the starting territory is assigned. */
export function seedStocks(world: World): void {
  const l = logisticsRules(world);
  for (const p of world.places) {
    p.lastOwner = placeOwner(world, p);
    if (p.lastOwner >= 0) p.stock = stockCap(world, p) * l.initial_stock_ratio;
  }
  for (const f of world.factions) f.depot = totalStock(world, f.id);
}

export function placeById(world: World, id: string): Place | undefined {
  for (const p of world.places) if (p.id === id) return p;
  return undefined;
}

export function placeOwner(world: World, p: Place): number {
  if (p.capitalOf >= 0) return world.factions[p.capitalOf]?.alive ? p.capitalOf : -1;
  return world.objectives[p.objIdx]?.owner ?? -1;
}

export function placeContested(world: World, p: Place): boolean {
  return p.objIdx >= 0 && !!world.objectives[p.objIdx]?.contested;
}

/** Owned by `f` and not contested (production and stock work). */
export function placeUsable(world: World, p: Place, f: number): boolean {
  return placeOwner(world, p) === f && !placeContested(world, p);
}

/** What the stock of a port holds more than that of another town (for each 1 of army scale): a ship is loaded from it. */
const PORT_STOCK_K = 8;

/** Stock cap: by kind × army scale, plus every working depot building on the place (econ.ts). */
export function stockCap(world: World, p: Place): number {
  const k = armyScale(world);
  let cap = logisticsRules(world).stock_cap_k[p.kind] * k;
  if (p.battery) cap += PORT_STOCK_K * k; // (a port has its warehouses at the quay)
  const depot = world.data.rules.econ?.buildings.depot;
  if (depot?.stock_cap_k) {
    for (const b of world.econ) if (b.placeId === p.id && b.kind === 'depot' && !b.ruined && b.progress >= 1) cap += depot.stock_cap_k * k * (b.hp / b.maxHp);
  }
  return cap;
}

export function drawRadius(world: World, p: Place): number {
  // (a capital hands out to the edge of its suburbs and beyond, where its units muster)
  return yardRadius(world, p) + (p.capitalOf >= 0 ? homeGrowM(world, p.capitalOf) : 0);
}

/** The place's own yard: where trucks load and park. A capital's lies in the city, however far its suburbs reach. */
export const yardRadius = (world: World, p: Place): number => logisticsRules(world).draw_radius_m[p.kind];

export function totalStock(world: World, f: number): number {
  let s = 0;
  for (const p of world.places) if (placeOwner(world, p) === f) s += p.stock;
  return s;
}

/** Fraction of logistics that reaches a place (falls with distance from the capital). */
export function placeEfficiency(world: World, p: Place, f: number): number {
  if (p.capitalOf >= 0) return 1;
  const terr = world.data.rules.territory;
  const falloff = terr?.depot_efficiency_falloff_m ?? 2600;
  const minEff = terr?.depot_min_efficiency ?? 0.35;
  return Math.max(minEff, 1 - dist(p.pos, world.hqPos(f)) / falloff);
}

/**
 * Once per second: ownership changes (stock lost), contest timers, filling the stocks from
 * logistics L (proportional to room × efficiency, only places connected to our ground), and the
 * flat fill of depot buildings. `connected(f, pos)` = the sim's inSupply test.
 */
export function stockSecond(world: World, connected: (f: number, p: V2) => boolean): void {
  for (const p of world.places) {
    const owner = placeOwner(world, p);
    if (owner !== p.lastOwner) {
      p.stock = 0; // a captured town's stock is lost (burned or carried off)
      loseHeavy(p);
      p.lastOwner = owner;
    }
    if (placeContested(world, p)) {
      if (p.contestedSince < 0) p.contestedSince = world.time;
    } else p.contestedSince = -1;
  }
  const depot = world.data.rules.econ?.buildings.depot;
  const k = armyScale(world);
  for (const f of world.factions) {
    if (!f.alive) continue;
    const mine: Place[] = [];
    for (const p of world.places) if (placeOwner(world, p) === f.id && !placeContested(world, p) && (p.capitalOf >= 0 || connected(f.id, p.pos))) mine.push(p);
    const caps = mine.map((p) => stockCap(world, p));
    const room = mine.map((p, i) => Math.max(0, caps[i] - p.stock));
    const eff = mine.map((p) => placeEfficiency(world, p, f.id));
    // Capital weighted ×2: the faction's own depot is fed first-hand.
    const pri = mine.map((p, i) => eff[i] * (p.capitalOf >= 0 ? 2 : 1));
    // Wave 2: each place refills at most burst × its share of the flow (a pipeline, not a tap that
    // pours everything into the one drained town); what it cannot take is not delivered elsewhere.
    const burst = logisticsRules(world).place_fill_burst;
    const capSum = caps.reduce((a, c) => a + c, 0) || 1;
    const need = room.map((r, i) => (burst ? Math.min(r, (burst * f.logistics * caps[i]) / (60 * capSum)) : r) / eff[i]);
    // 6.0 stage D step 4 (docs/SUPPLY_DESIGN.md 2.2): half the base comes free; the rest of the intake is BOUGHT with M
    // as it enters a stock (0.5 M per SP), with at most 30 % of the M income and never what is saved for a unit (purse.ts).
    const paying = SUPPLY_AB.economy;
    const base = Math.min(f.logistics, world.data.rules.economy.logistics_base);
    const freeFlow = paying ? (base * SUPPLY_ECON.freeBaseMul) / 60 : f.logistics / 60;
    let budgetM = paying ? Math.max(0, Math.min(freeM(f), (SUPPLY_ECON.paidShareOfIncome * f.incomeM) / 60)) : 0;
    const paidFlow = paying ? Math.min(Math.max(0, f.logistics - base) / 60, budgetM / SUPPLY_ECON.mPerSp) : 0;
    const alloc = allocateSupply(need, pri, freeFlow + paidFlow);
    let entered = 0;
    // 5.1 tempo (capitalState.ts): an encircled capital refills at a share only.
    const capShare = capitalRefill(world, f);
    mine.forEach((p, i) => {
      const share = p.capitalOf >= 0 ? capShare : 1;
      const was = p.stock;
      p.stock = Math.min(caps[i], p.stock + alloc[i] * eff[i] * share);
      entered += p.stock - was;
    });
    const pay = (m: number): void => { if (m > 0) { f.m -= m; budgetM -= m; f.supplyPaid = (f.supplyPaid ?? 0) + m; } };
    if (paying) pay(Math.min(budgetM, Math.max(0, Math.min(paidFlow, entered - freeFlow)) * SUPPLY_ECON.mPerSp));
    if (depot?.fill_per_min_k) {
      mine.forEach((p, i) => {
        const share = p.capitalOf >= 0 ? capShare : 1;
        for (const b of world.econ) {
          if (b.placeId !== p.id || b.kind !== 'depot' || b.ruined || b.progress < 1) continue;
          let fill = Math.max(0, Math.min(caps[i] - p.stock, ((depot.fill_per_min_k ?? 0) * k * (b.hp / b.maxHp) * share) / 60));
          // (a depot's fill is bought too, after the stocks' own intake)
          if (paying) { fill = Math.min(fill * SUPPLY_ECON.depotFillMul, Math.max(0, budgetM) / SUPPLY_ECON.mPerSp); pay(fill * SUPPLY_ECON.mPerSp); }
          p.stock += fill;
        }
      });
    }
    f.depot = totalStock(world, f.id);
  }
}

/**
 * SP a minute the side should be able to move, for the steward (economy.stewardStep sets it against L): what fills the stocks to
 * `steward_stock_target` within the steward's horizon or, if that is more, what is being bought now; never more than its M can
 * pay for (`stockSecond` spends no more on it). Beyond that more labour in logistics moves nothing: the side is short of M, not of L.
 */
export function logisticsDemand(world: World, f: Faction): number {
  const e = world.data.rules.economy;
  const target = logisticsRules(world).steward_stock_target ?? 0;
  let short = 0;
  for (const p of world.places) if (placeOwner(world, p) === f.id) short += Math.max(0, stockCap(world, p) * target - p.stock);
  const fill = (short * 60) / e.steward_horizon_s;
  if (!SUPPLY_AB.economy) return fill;
  const bought = Math.max(fill - e.logistics_base * SUPPLY_ECON.freeBaseMul, supplySpendPerMin(f) / SUPPLY_ECON.mPerSp);
  return e.logistics_base + Math.min(Math.max(0, bought), (SUPPLY_ECON.paidShareOfIncome * f.incomeM) / SUPPLY_ECON.mPerSp);
}

/** Can this unit take ammunition from stocks / trucks (armed, mobile, not a truck; not a rocket launcher: heavyAmmo.ts)? */
export function drawsAmmo(u: Unit): boolean {
  return u.hp > 0 && !u.fixed && u.primary !== null && !isSupplyTruck(u.def) && !isSalvo(u) && !u.railGun;
}

const SC_DRAW: Unit[] = [];
const SC_NEEDY: Unit[] = [];
const SC_ROUNDS: Unit[] = [];

/**
 * Once per second: units near an own stock draw from it — a gradual rate (rearm_per_second of a
 * full load), cut by crowding, and capped per place per second. Units in range are marked
 * supplied (lastSuppliedAt) even when full.
 */
export function drawSecond(world: World): void {
  launcherSecond(world);
  const l = logisticsRules(world);
  const k = armyScale(world);
  for (const p of world.places) {
    const owner = placeOwner(world, p);
    if (owner < 0) continue;
    const r = drawRadius(world, p);
    const near = world.spatial.query(p.pos.x, p.pos.z, r, SC_DRAW);
    SC_NEEDY.length = 0;
    SC_ROUNDS.length = 0;
    const open = !placeContested(world, p);
    const core = coreRadius(world, p);
    for (const u of near) {
      if (u.owner === owner && isSalvo(u) && p.stock > 0.5) u.lastSuppliedAt = world.time; // (fed here like any other; its rockets are heavyAmmo.ts's)
      if (u.owner !== owner || !drawsAmmo(u) || dist(u.pos, p.pos) > r) continue;
      // 3.0: units at an own stock take the upgrades they are missing (armour, guns, trucks).
      refitAtTown(world, u);
      // In contact: only the defenders inside the settlement draw (no rearming while fighting at its edge).
      if (inContact(world, u) && dist(u.pos, p.pos) > core) continue;
      if (p.stock > 0.5) u.lastSuppliedAt = world.time;
      if (u.ammo < 0.999) SC_NEEDY.push(u);
      // 6.0 stage E: a rocket launcher for one rifle squad in three (rocketTeam.ts), then grenades and rockets (rounds.ts).
      if (open) {
        issueLauncher(world, u);
        if (wantsRounds(u, 'town')) SC_ROUNDS.push(u);
      }
    }
    if ((SC_NEEDY.length === 0 && SC_ROUNDS.length === 0) || p.stock <= 0) continue;
    SC_NEEDY.sort((a, b) => a.ammo - b.ammo || a.id - b.id);
    const eff = crowdEfficiency(l, SC_NEEDY.length);
    let budget = Math.min(p.stock, l.place_handover_per_second_k * k);
    for (const u of SC_NEEDY) {
      if (budget <= 1e-9) break;
      const give = Math.min((1 - u.ammo) * u.def.supplyDemand, rearmRate(l, u) * eff * u.def.supplyDemand, budget);
      u.ammo = Math.min(1, u.ammo + give / u.def.supplyDemand);
      budget -= give;
      p.stock -= give;
    }
    for (const u of SC_ROUNDS) {
      const took = giveRounds(world, u, 'town', budget);
      budget -= took;
      p.stock -= took;
    }
  }
}

/** Fired within logistics.draw_contact_seconds (false when the rule is off). */
export function inContact(world: World, u: Unit): boolean {
  const s = logisticsRules(world).draw_contact_seconds;
  return s !== undefined && world.time - u.lastFiredAt < s;
}

/** Core of a place: its settlement radius × draw_core_ratio; the capital's defenders draw in its whole radius. */
function coreRadius(world: World, p: Place): number {
  const ratio = logisticsRules(world).draw_core_ratio ?? 1;
  const o = p.objIdx >= 0 ? world.objectives[p.objIdx] : undefined;
  return o ? o.radius * ratio : drawRadius(world, p);
}

/** Nearest own place with stock (≥ need) within `maxD` of `from`, else null. */
export function nearestStock(world: World, f: number, from: V2, need: number, maxD: number, ok?: (p: Place) => boolean): Place | null {
  let best: Place | null = null;
  let bd = maxD;
  for (const p of world.places) {
    if (p.stock < need || placeOwner(world, p) !== f || placeContested(world, p)) continue;
    const d = dist(p.pos, from);
    if (d < bd && (!ok || ok(p))) {
      bd = d;
      best = p;
    }
  }
  return best;
}

const truckLists = new WeakMap<World, { tick: number; byFaction: Unit[][] }>();
function factionTrucks(world: World, f: number): Unit[] {
  let c = truckLists.get(world);
  if (!c || world.tick - c.tick >= world.tickHz) {
    const byFaction: Unit[][] = world.factions.map(() => []);
    for (const t of world.aliveUnits) if (isSupplyTruck(t.def) && t.hp > 0 && (t.truckState === 'out' || t.truckState === 'unload')) byFaction[t.owner]?.push(t);
    c = { tick: world.tick, byFaction };
    truckLists.set(world, c);
  }
  return c.byFaction[f] ?? [];
}

/** Nearest own loaded truck out to the front or handing over within r (per-second truck list: no wide spatial query). */
function convoyToward(world: World, u: Unit, r: number): Unit | null {
  if (!(r > 0)) return null;
  let best: Unit | null = null;
  let bd = r;
  for (const t of factionTrucks(world, u.owner)) {
    if (t.hp <= 0 || t.cargo < 2 || (t.truckState !== 'out' && t.truckState !== 'unload')) continue;
    if (Math.abs(t.pos.x - u.pos.x) >= bd || Math.abs(t.pos.z - u.pos.z) >= bd) continue;
    const d = dist(t.pos, u.pos);
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  return best;
}

/** Nearest own truck carrying cargo within r (handing over or able to), else null. */
function truckNear(world: World, u: Unit, r: number, unloading = false): Unit | null {
  let best: Unit | null = null;
  let bd = r;
  for (const t of factionTrucks(world, u.owner)) {
    if (t.hp <= 0 || t.cargo < 2) continue;
    if (t.truckState !== 'unload' && (unloading || t.truckState !== 'out')) continue;
    if (Math.abs(t.pos.x - u.pos.x) >= bd || Math.abs(t.pos.z - u.pos.z) >= bd) continue;
    const d = dist(t.pos, u.pos);
    if (d < bd) {
      bd = d;
      best = t;
    }
  }
  return best;
}

/**
 * 3.0 top-up (docs/DEBUG_LAB.md): a unit out of the fight below truck_meet_below walks to a truck
 * that is handing over within truck_seek_radius_m — trucks parked behind the line used to drive
 * home full because only near-empty units ever came to them. Checked at most every TOPUP_RECHECK_S.
 */
const TOPUP_RECHECK_S = 5;
/** Units rearming for a top-up (truck only). */
const TOPPING = new WeakSet<Unit>();
function topUp(world: World, u: Unit, l: LogisticsRules): boolean {
  const below = l.truck_meet_below ?? 0;
  if (u.ammo >= below || u.targetId !== null || inContact(world, u)) return false;
  if (truckNear(world, u, l.truck_seek_radius_m, true)) return true;
  if (dumpNear(world, u.owner, u.pos, l.truck_seek_radius_m)) return true; // 6.0 stage D: a forward dump serves as a truck does
  u.rearmAt = world.time + TOPUP_RECHECK_S;
  return false;
}

/**
 * Behaviour hook (V22_SPEC §3.4): a unit (fresh from production with no ammunition, or run dry)
 * goes to the nearest truck or stock and waits there until rearmed. Returns true while it does.
 * Units in works, garrisons and commanders draw where they stand.
 */
/** A member of a battle group in a work, out of contact, that cannot fire one round, with no truck unloading, dump or stock within the carriers' reach, and no other squad of its group near already gone to rearm. */
function stranded(world: World, u: Unit): boolean {
  if (!u.order6 || u.primary === null || u.ammo + 1e-9 >= weaponOf(u)!.ammoCost || inContact(world, u)) return false;
  const r = SUPPLY_FEED.carryM;
  if (dumpNear(world, u.owner, u.pos, r) !== null || nearestStock(world, u.owner, u.pos, 1, r) !== null) return false;
  // (a truck unloading near hands over; and one squad of a group at a time: a line is never emptied at once)
  const g = u.order6.groupId;
  return world.spatial.findOwner(u.pos.x, u.pos.z, r, 1 << u.owner, (t) => t.hp > 0 && ((isSupplyTruck(t.def) && t.cargo >= 2 && t.truckState === 'unload') || (t !== u && t.rearming && t.order6?.groupId === g))) === null;
}

export function rearmDuty(world: World, u: Unit, moveTo: (w: World, u: Unit, d: V2) => void, stop: (u: Unit) => void, commander: boolean): boolean {
  // (units in works draw where they stand. 6.0, a member of a battle group (order6): unless it cannot fire one round
  // and nothing hands over where it stands: then it goes to rearm like any other and its place sends it back. A squad
  // in a work at the far edge of an objective stood at 0 % for good, the nearest truck 289 m off: lab supply-arm-advance.)
  if (!drawsAmmo(u) || commander || (u.fortId !== null && !stranded(world, u))) {
    u.rearming = false;
    return false;
  }
  const l = logisticsRules(world);
  if (!u.rearming) {
    if (fetchRockets(world, u, moveTo, stop)) return true; // 6.0 stage E: a launcher squad out of rockets, in reserve, a town near (rocketTeam.ts)
    if (world.time < u.rearmAt) return false;
    // 3.0: a unit that cannot fire one round of its main weapon is empty, whatever rearm_below says
    // (a heavy tank's shell costs more than rearm_below: it sat at 0.09 forever, unable to fire).
    const empty = u.ammo < l.rearm_below || (u.primary !== null && u.ammo + 1e-9 < u.primary.ammoCost);
    if (!empty && !topUp(world, u, l)) return false;
    // In a fight with a few rounds left: keep shooting until nearly dry.
    if (empty && u.targetId !== null && u.ammo > 0.03 && u.primary !== null && u.ammo + 1e-9 >= u.primary.ammoCost) return false;
    u.rearming = true;
    if (empty) TOPPING.delete(u);
    else TOPPING.add(u);
  }
  if (u.ammo >= l.rearm_until) {
    u.rearming = false;
    TOPPING.delete(u);
    return false;
  }
  const need = (l.rearm_until - u.ammo) * u.def.supplyDemand;
  let place = nearestStock(world, u.owner, u.pos, need, l.stock_seek_radius_m, (p) => sameGround(world, u.owner, u.pos, p.pos)); // 6.0 stage D (B2): not a stock beyond the ring
  const atStock = place !== null && dist(u.pos, place.pos) <= drawRadius(world, place) * 1.3;
  const realTruck = atStock ? null : truckNear(world, u, l.truck_seek_radius_m, place !== null);
  // 6.0 stage D: a forward dump (supplyDumps.ts) is a standing hand-over point; the nearer of it and a truck is taken.
  const dump = atStock ? null : dumpNear(world, u.owner, u.pos, l.truck_seek_radius_m, Math.min(need, 1));
  const truck: { readonly pos: V2 } | null = dump && (!realTruck || dist(u.pos, dump.pos) < dist(u.pos, realTruck.pos)) ? dump : realTruck;
  // A top-up (started above empty) is only worth a short walk to a truck, never a trip to a far stock.
  if (!truck && TOPPING.has(u)) {
    TOPPING.delete(u);
    u.rearming = false;
    u.rearmAt = world.time + TOPUP_RECHECK_S;
    return false;
  }
  if (truck && (!place || dist(u.pos, truck.pos) < dist(u.pos, place.pos))) place = null;
  // 3.0: a loaded convoy on its way (closer than the stock) beats a long walk back to a stock — the
  // truck heads for the front's units that are short (convoy.supplyPoint) and stops where it meets them.
  const meet = truck || atStock ? null : convoyToward(world, u, Math.min(l.truck_meet_seek_m ?? 0, place ? dist(u.pos, place.pos) * 0.7 : Infinity));
  if (meet) place = null;
  const via = (place ? null : truck) ?? meet;
  if (!via && !place) {
    // Nothing to draw from: fight with what is left, look again later.
    u.rearming = false;
    u.rearmAt = world.time + 15;
    return false;
  }
  if (via) {
    // A truck / convoy is a moving meeting point: walk straight to it (tests/convoyfix.test.ts).
    if (dist(u.pos, via.pos) > Math.min(90, (l.truck_handover_radius_m ?? 190) * 0.7)) moveTo(world, u, via.pos);
    else stop(u);
  } else rearmAtStock(world, u, place!, moveTo, stop);
  u.status = 'status.rearming';
  return true;
}

/**
 * 5.1 crowding round 4: where a unit draws at a stock. It stands in the outer band of the draw radius
 * (REARM_STAND) on the side of its front, spread from the others (spreadPoint), instead of within
 * 120 m of the centre: fresh units and returning squads no longer fill the capital's central blocks.
 */
export const REARM_STAND = { innerShare: 0.72, outerShare: 0.96, standShare: 0.84 } as const;

function rearmAtStock(world: World, u: Unit, place: Place, moveTo: (w: World, u: Unit, d: V2) => void, stop: (u: Unit) => void): void {
  const r = drawRadius(world, place);
  const inBand = (p: V2): boolean => {
    const d = dist(p, place.pos);
    return d >= r * REARM_STAND.innerShare && d <= r * REARM_STAND.outerShare;
  };
  if (inBand(u.pos) && (u.path.length === 0 || !u.dest || inBand(u.dest))) {
    if (u.path.length === 0 || !u.dest) stop(u);
    return;
  }
  // Re-route only when idle or heading elsewhere (spreadPoint is a ~300 m query).
  if (u.path.length > 0 && u.dest && inBand(u.dest)) return;
  // (toward the ground its group stands on: it goes back that way)
  const g = u.order6?.area;
  const toward = g ? { x: (g.a.x + g.b.x) / 2, z: (g.a.z + g.b.z) / 2 } : u.pos;
  const a = dist(toward, place.pos) > 1 ? headingTo(place.pos, toward) : 0;
  const stand = { x: place.pos.x + Math.cos(a) * r * REARM_STAND.standShare, z: place.pos.z + Math.sin(a) * r * REARM_STAND.standShare };
  moveTo(world, u, spreadPoint(world, u, stand, a));
}

/** Stock summary per faction for tools / soak lines: total stock and share of total cap. */
export function stockSummary(world: World, f: Faction): { stock: number; cap: number; places: number } {
  let stock = 0;
  let cap = 0;
  let places = 0;
  for (const p of world.places) {
    if (placeOwner(world, p) !== f.id) continue;
    stock += p.stock;
    cap += stockCap(world, p);
    places++;
  }
  return { stock, cap, places };
}
