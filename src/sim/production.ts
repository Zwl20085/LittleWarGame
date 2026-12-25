import { COMMAND6_AB } from './groups/contracts';
import { supplyDefers, supplyReserveM } from './supplyBudget';
import type { UnitDef } from '../data/types';
import { economyRates, refund, trySpend } from './economy';
import type { Faction, Place, ProductionOrder, Unit } from './types';
import { placeById, placeContested, placeOwner, placeUsable } from './settlements';
import type { World } from './world';
import { dist, headingTo, type V2 } from './vec';
import { spreadPoint } from './formation';
import { recordBuilt } from './stats';
import { hostileMask } from './spatial';
import { frontById } from './frontref';
import { armourFront, isTankId } from './armour';
import { gateRollOut, musterRules, registerMuster } from './muster';
import { isSupplyTruck } from './formulas';
import { fillRounds } from './rounds';
import { groupShares } from './groups/groupProduction';

export type OrderBlock =
  | 'LOCKED'
  | 'CAP'
  | 'POP_FULL'
  | 'INSUFFICIENT_P'
  | 'INSUFFICIENT_M'
  | 'PROTECTED'
  | 'NO_SLOT';

/** 2.2: slots of one facility at one place (capital: all facilities; city: all; town: barracks). */
export function placeSlots(world: World, p: Place, facility: string): number {
  const terr = world.data.rules.territory;
  if (!terr) return p.capitalOf >= 0 ? (world.data.rules.economy.facilities[facility] ?? 0) : 0;
  const k = world.data.rules.proposed_defaults.army_scale ?? 1;
  const v = p.capitalOf >= 0 ? terr.capital_slots[facility] ?? 0 : terr.place_slots[p.kind]?.[facility] ?? 0;
  if (v <= 0) return 0;
  return Math.max(1, Math.round(v * k));
}

/** Production slots of a faction for a facility: the sum over its usable places (UI / lab). */
export function slotsFor(world: World, f: Faction, facility: string): number {
  let n = 0;
  for (const p of world.places) if (placeUsable(world, p, f.id)) n += placeSlots(world, p, facility);
  return Math.max(1, n);
}

/** Production places of a faction that can build `facility` (capital always; towns barracks; cities all). */
export function productionSites(world: World, f: Faction, facility: string): V2[] {
  return productionPlaces(world, f, facility).map((p) => p.pos);
}

export function productionPlaces(world: World, f: Faction, facility: string): Place[] {
  return world.places.filter((p) => placeUsable(world, p, f.id) && placeSlots(world, p, facility) > 0);
}

/** First free slot index of `facility` at place `p` (-1 = none). */
export function freePlaceSlot(world: World, f: Faction, p: Place, facility: string): number {
  const n = placeSlots(world, p, facility);
  for (let s = 0; s < n; s++) if (!f.orders.some((o) => o.placeId === p.id && o.facility === facility && o.slot === s)) return s;
  return -1;
}

const SC_THREAT: Unit[] = [];
function threatened(world: World, f: number, p: V2): boolean {
  for (const u of world.spatial.query(p.x, p.z, 250, SC_THREAT)) if (u.hp > 0 && world.isHostile(f, u.owner) && world.knows(f, u)) return true;
  return false;
}

/**
 * Auto scheduler's place for an order: a usable, unthreatened place with a free slot, nearest the
 * front that needs the unit (5.1 muster rule on: nearest the capital instead) (a place with an empty stock is a little less attractive: the new unit
 * has to rearm elsewhere). Null = no free slot anywhere.
 */
export function pickPlace(world: World, f: Faction, facility: string, frontId: number): { place: Place; slot: number } | null {
  const front = (COMMAND6_AB.on ? null : frontById(f, frontId)?.front) ?? world.cityOf(f.id).exit;
  // 5.1 muster rule: every unit rolls out of the capital, so a place buys no proximity and a forward
  // queue is the one lost when its town falls: the capital first, then the towns nearest it.
  const rear = musterRules(world) !== null;
  const hq = world.hqPos(f.id);
  let best: { place: Place; slot: number } | null = null;
  let bd = Infinity;
  for (const p of world.places) {
    if (!placeUsable(world, p, f.id) || placeSlots(world, p, facility) <= 0) continue;
    const slot = freePlaceSlot(world, f, p, facility);
    if (slot < 0 || threatened(world, f.id, p.pos)) continue;
    const d = rear ? dist(p.pos, hq) : dist(p.pos, front) + (p.stock < 5 ? 250 : 0);
    if (d < bd) {
      bd = d;
      best = { place: p, slot };
    }
  }
  return best;
}

export function unitCount(world: World, f: Faction, unitId: string): number {
  let n = 0;
  for (const u of world.unitsOf(f.id)) if (u.def.id === unitId && u.hp > 0 && !u.fixed) n++;
  for (const o of f.orders) if (o.unitId === unitId) n++;
  return n;
}

export function populationOf(world: World, f: Faction): { present: number; reserved: number } {
  let present = 0;
  // Buildings cost no population; the squads manning them keep theirs (lead decision 2.0: taking
  // garrisons off the count let a heavily fortified side over-produce).
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) present += u.def.population;
  let reserved = 0;
  for (const o of f.orders) reserved += world.data.units.get(o.unitId)!.population;
  return { present, reserved };
}

function unlocked(world: World, def: UnitDef): boolean {
  return world.time >= def.unlockSeconds;
}

/**
 * 6.0: an AI side's production fills the cap of these units step by step: `share` of it until fromS, all of it at
 * fullS (match seconds). Howitzers stood at their full number after 10 minutes, before medium and heavy tanks and
 * counter-battery fire, and made half of all kills from minute 5 to 15; their number at 20 minutes is unchanged. The
 * player's caps are his own plan and hold as they stand (as doctrines.doctrineCaps leaves them alone).
 */
export const CAP_RAMP: Readonly<Record<string, { readonly fromS: number; readonly fullS: number; readonly share: number }>> = { howitzer: { fromS: 120, fullS: 1200, share: 0.3 } };

/** A/B switch. Off (as shipped): the whole cap from the first minute. Measured in BALANCE_SPEC 8.2. */
export const CAP_RAMP_AB = { on: false };

/** The number of `id` the side's automatic production builds up to now. */
export function autoCap(world: World, f: Faction, id: string): number {
  const cap = f.caps[id] ?? Infinity;
  const r = CAP_RAMP_AB.on ? CAP_RAMP[id] : undefined;
  if (!r || f.isPlayer || !Number.isFinite(cap) || cap <= 1 || world.time >= r.fullS) return cap;
  return Math.max(1, Math.ceil(cap * (r.share + ((1 - r.share) * Math.max(0, world.time - r.fromS)) / (r.fullS - r.fromS))));
}

/** Normalised spending weights over unlocked, enabled, under-cap units (§2.4). */
export function normalizedWeights(world: World, f: Faction): Map<string, number> {
  const counts = new Map<string, number>();
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) counts.set(u.def.id, (counts.get(u.def.id) ?? 0) + 1);
  for (const o of f.orders) counts.set(o.unitId, (counts.get(o.unitId) ?? 0) + 1);
  const out = new Map<string, number>();
  let sum = 0;
  for (const id of world.data.unitOrder) {
    const def = world.data.units.get(id)!;
    const w = f.weights[id] ?? 0;
    // Review HIGH 3: a weight on a non-producible def (train, commander) never takes a share.
    if (w <= 0 || !def.producible || f.paused[id] || !unlocked(world, def)) continue;
    if ((counts.get(id) ?? 0) >= autoCap(world, f, id)) continue;
    out.set(id, w);
    sum += w;
  }
  const byGroups = groupShares(world, f, out); // 6.0 battle groups: an AI side builds what its groups miss (groups/groupProduction.ts)
  if (byGroups) return byGroups;
  if (sum > 0) for (const [k, v] of out) out.set(k, v / sum);
  return out;
}

function windowSpend(world: World, f: Faction): { total: number; per: Map<string, number> } {
  const windowTicks = world.data.rules.economy.spending_window_seconds * world.tickHz;
  const since = world.tick - windowTicks;
  while (f.spent.length > 0 && f.spent[0].tick < since) f.spent.shift();
  const per = new Map<string, number>();
  let total = 0;
  for (const s of f.spent) {
    per.set(s.unitId, (per.get(s.unitId) ?? 0) + s.value);
    total += s.value;
  }
  return { total, per };
}

/** Why `unitId` cannot start right now (null = can start). Used by both scheduler and UI. */
export function canStart(world: World, f: Faction, def: UnitDef, manual: boolean, reserve = { p: 0, m: 0 }): OrderBlock | null {
  if (!unlocked(world, def)) return 'LOCKED';
  if (!manual && unitCount(world, f, def.id) >= autoCap(world, f, def.id)) return 'CAP';
  const pop = populationOf(world, f);
  if (pop.present + pop.reserved + def.population > populationCap(world, f)) return 'POP_FULL';
  if (f.p - reserve.p + 1e-9 < def.costP) return reserve.p > 0 && f.p >= def.costP ? 'PROTECTED' : 'INSUFFICIENT_P';
  if (f.m - reserve.m + 1e-9 < def.costM) return reserve.m > 0 && f.m >= def.costM ? 'PROTECTED' : 'INSUFFICIENT_M';
  return null;
}

/** Population cap: the capital supports a share; every held settlement adds to it (territory rules). */
export function populationCap(world: World, f: Faction): number {
  const cap = world.data.rules.economy.population_cap;
  const terr = world.data.rules.territory;
  if (!terr?.pop_per_place || terr.capital_pop_share === undefined) return cap;
  const k = world.data.rules.proposed_defaults.army_scale ?? 1;
  let n = cap * terr.capital_pop_share;
  for (const o of world.objectives) if (o.owner === f.id) n += (terr.pop_per_place[o.kind] ?? 0) * k;
  // Territory-driven ceiling (1.1): the side that holds the map may field a larger army than the
  // base cap, so the last fortified capital can be overmatched instead of stalling the war.
  return Math.min(Math.round(cap * (terr.pop_cap_max_multiplier ?? 1)), Math.round(n));
}

function startOrder(world: World, f: Faction, def: UnitDef, at: { place: Place; slot: number }, manual: boolean, frontId: number): ProductionOrder | null {
  const res = trySpend(f, def.costP, def.costM);
  if (!res.ok) return null;
  const mul = economyRates(f.alloc, world.data.rules).buildTimeMul;
  const total = def.buildSeconds * mul;
  const order: ProductionOrder = {
    id: world.newId(), unitId: def.id, facility: def.facility, slot: at.slot, manual, frontId,
    remaining: total, total, costP: def.costP, costM: def.costM, blocked: false,
    spawn: { ...at.place.pos }, placeId: at.place.id,
  };
  f.orders.push(order);
  f.spent.push({ tick: world.tick, unitId: def.id, value: def.costP + def.costM });
  return order;
}

/**
 * Choose the front (id) for a new unit by reinforcement-share deficit (the supreme HQ's allocation,
 * theatre.ts). 2.2 (V22_SPEC §7): a tank goes to the main effort the directive names (armour.armourFront).
 */
export function pickFront(world: World, f: Faction, unitId?: string): number {
  // (6.0 battle groups: no front is chosen, the register gives the unit a group: groups/arrivals.ts. The number is only the unit's old label until the cut-over.)
  if (COMMAND6_AB.on) return f.mainFront;
  if (unitId && isTankId(unitId)) {
    const main = armourFront(world, f);
    if (main >= 0) return main;
  }
  // By front id: ids are stable but not indices (fronts are created and dissolved).
  const counts = new Map<number, number>();
  const add = (id: number, n: number): void => { counts.set(id, (counts.get(id) ?? 0) + n); };
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) add(u.frontId, u.def.population);
  for (const o of f.orders) add(o.frontId, world.data.units.get(o.unitId)!.population);
  let total = 1;
  for (const s of f.fronts) total += counts.get(s.id) ?? 0;
  let best = f.fronts[0]?.id ?? 0;
  let bestD = -Infinity;
  for (const s of f.fronts) {
    const d = s.share - (counts.get(s.id) ?? 0) / total;
    if (d > bestD) {
      bestD = d;
      best = s.id;
    }
  }
  return best;
}

/** Scheduler: fill free slots from the manual queue first, then by spending deficit. */
export function scheduleProduction(world: World, f: Faction): void {
  if (!f.alive) return;
  scheduleOrders(world, f);
  // 5.1 starvation guard: M after this second's spending (saveForProtected counts only new income).
  if (f.protectedOrder) f.protectedOrder.lastM = f.m;
}

function scheduleOrders(world: World, f: Faction): void {
  const rules = world.data.rules;
  // Manual one-off orders first (they bypass caps but not population).
  for (let i = 0; i < f.manualQueue.length; i++) {
    const q = f.manualQueue[i];
    const def = world.data.units.get(q.unitId)!;
    const frontId = !COMMAND6_AB.on && q.frontId >= 0 && f.fronts.some((x) => x.id === q.frontId) ? q.frontId : pickFront(world, f, q.unitId);
    let at: { place: Place; slot: number } | null = null;
    if (q.placeId) {
      // Queued at a chosen place (town panel): waits for that place's slot; dropped if the place is lost.
      const p = placeById(world, q.placeId);
      if (!p || placeOwner(world, p) !== f.id) {
        world.note(f.id, 'log.queueDropped', { unit: q.unitId, point: q.placeId }, 'warn');
        f.manualQueue.splice(i, 1);
        i--;
        continue;
      }
      const slot = placeContested(world, p) ? -1 : freePlaceSlot(world, f, p, def.facility);
      if (slot >= 0) at = { place: p, slot };
    } else at = pickPlace(world, f, def.facility, frontId);
    if (!at || canStart(world, f, def, true) !== null) continue;
    if (startOrder(world, f, def, at, true, frontId)) {
      f.manualQueue.splice(i, 1);
      i--;
    }
  }
  saveForProtected(world, f);
  if (f.protectedOrder && world.time > f.protectedOrder.until && !extendProtection(world, f.protectedOrder)) {
    world.note(f.id, 'log.protectExpired', { unit: f.protectedOrder.unitId }, 'info');
    f.protectedOrder = null;
    f.protectRetryAt = world.time + world.data.rules.economy.protected_order_seconds;
  }
  const weights = normalizedWeights(world, f);
  if (weights.size === 0) return;
  const { total: initTotal, per } = windowSpend(world, f);
  let total = initTotal;
  const ref = rules.economy.spending_reference_value;
  const maxPerFac = Math.max(1, Math.ceil((rules.proposed_defaults.army_scale ?? 10) / 10));
  const facCount = new Map<string, number>();
  for (let pass = 0; pass < maxPerFac; pass++) {
    const ranked = [...weights.entries()]
      .map(([id, w]) => ({ id, deficit: w * (total + ref) - (per.get(id) ?? 0) }))
      .sort((a, b) => b.deficit - a.deficit || (a.id < b.id ? -1 : 1));
    let startedAny = false;
    for (const cand of ranked) {
      const def = world.data.units.get(cand.id)!;
      const curN = facCount.get(def.facility) ?? 0;
      if (curN >= maxPerFac) continue;
      if (supplyDefers(f, def.id)) continue; // 6.0 stage D: no more heavy consumers than can be fed (supplyBudget.ts)
      const front = pickFront(world, f, def.id);
      const at = pickPlace(world, f, def.facility, front);
      if (!at) continue;
      const prot = f.protectedOrder;
      const reserve0 = prot && prot.unitId !== def.id ? cheapReserve(world, f, prot, def, reserveFor(world, prot.unitId)) : { p: 0, m: 0 };
      const reserve = { p: reserve0.p, m: reserve0.m + supplyReserveM(f) }; // 6.0 stage D: the shells of the next minute are not spent on units
      const block = canStart(world, f, def, false, reserve);
      if (block === null) {
        startOrder(world, f, def, at, false, front);
        if (prot?.unitId === def.id) f.protectedOrder = null;
        facCount.set(def.facility, curN + 1);
        const val = def.costP + def.costM;
        per.set(def.id, (per.get(def.id) ?? 0) + val);
        total += val;
        startedAny = true;
        continue;
      }
      if (pass === 0 && (block === 'INSUFFICIENT_M' || block === 'INSUFFICIENT_P') && !f.protectedOrder && def.costM >= 100 && world.time >= f.protectRetryAt) {
        // Protect the most-deficient expensive order so cheap units don't starve it.
        f.protectedOrder = { unitId: def.id, until: world.time + rules.economy.protected_order_seconds, since: world.time, saved: 0, lastM: f.m };
        world.note(f.id, 'log.protect', { unit: def.id }, 'info');
      }
      if (block === 'POP_FULL') return;
    }
    if (!startedAny) break;
  }
}

/** 5.1 starvation guard on (protected_income_share set and a bypass facility listed). */
function cheapGuard(world: World): boolean {
  const eco = world.data.rules.economy;
  return eco.protected_income_share !== undefined && (eco.protected_cheap_bypass_facilities?.length ?? 0) > 0;
}

/**
 * 5.1 starvation guard: a cheaper order of a bypass facility (support weapons) has to leave only what
 * the protected order has saved so far (saveForProtected), not its whole cost: mortars no longer wait
 * for the whole howitzer's 170 M, and the howitzer still fills up behind them. Others: full reserve.
 */
function cheapReserve(world: World, f: Faction, prot: NonNullable<Faction['protectedOrder']>, def: UnitDef, held: { p: number; m: number }): { p: number; m: number } {
  const eco = world.data.rules.economy;
  if (!cheapGuard(world) || !eco.protected_cheap_bypass_facilities!.includes(def.facility)) return held;
  if (def.costM >= held.m && def.costP >= held.p) return held;
  // Two-sided: while the protected kind is short of protected_bypass_count_share of its cap (weak
  // artillery), the full 2.4 reserve holds and the expensive order comes first.
  const cap = autoCap(world, f, prot.unitId);
  if (Number.isFinite(cap) && unitCount(world, f, prot.unitId) < (eco.protected_bypass_count_share ?? 0) * cap) return held;
  return { p: held.p, m: Math.min(held.m, prot.saved ?? 0) };
}

/** Once per scheduling second: the protected order puts protected_income_share of the M gained by. */
function saveForProtected(world: World, f: Faction): void {
  const prot = f.protectedOrder;
  if (!prot || !cheapGuard(world)) return;
  const gained = Math.max(0, f.m - (prot.lastM ?? f.m));
  const cost = reserveFor(world, prot.unitId).m;
  prot.saved = Math.min(cost, f.m, (prot.saved ?? 0) + gained * world.data.rules.economy.protected_income_share!);
  prot.lastM = f.m;
}

/** A protection whose savings are still short of the cost runs on, up to protected_extend_max × its time. */
function extendProtection(world: World, prot: NonNullable<Faction['protectedOrder']>): boolean {
  const eco = world.data.rules.economy;
  if (!cheapGuard(world) || prot.since === undefined) return false;
  const short = (prot.saved ?? 0) < reserveFor(world, prot.unitId).m;
  return short && world.time - prot.since < eco.protected_order_seconds * (eco.protected_extend_max ?? 1);
}

/** Munitions spendable by automatic (non-manual) consumers: stock minus the protected reserve (par. 2.4). */
export function availableM(world: World, f: Faction): number {
  return f.m - (f.protectedOrder ? reserveFor(world, f.protectedOrder.unitId).m : 0);
}

function reserveFor(world: World, unitId: string): { p: number; m: number } {
  const d = world.data.units.get(unitId)!;
  return { p: d.costP, m: d.costM };
}

/** A unit that counts in a siege, on either side: living, armed, able to move, not routed; no truck. */
const fights = (u: Unit): boolean => u.hp > 0 && u.primary !== null && !isSupplyTruck(u.def) && !u.fixed && !u.routing;

/** What the fighting units of the sides in `mask` within r of p are worth (P + M, by their hit points). */
function fightingValue(world: World, p: V2, r: number, mask: number): number {
  let sum = 0;
  for (const u of world.spatial.queryOwners(p.x, p.z, r, mask)) if (fights(u)) sum += (u.def.costP + u.def.costM) * (u.hp / u.def.maxHp);
  return sum;
}

/**
 * IS THE CAPITAL BESIEGED? Then nothing rolls out of it: a capital that cannot be refilled can be taken. Once a second.
 *  - any hostile combat unit within `siege_blocks_production_radius_m` (it stands in the town), or
 *  - a SUPERIOR army around it: hostile fighting units within `siege_blocks_production_outer_radius_m` worth at least
 *    `siege_blocks_production_outer_value` and more than the side's own (and its allies') there. An enemy in sight is no
 *    siege: on a small map the front itself runs within that radius of both capitals.
 * Level forces do not switch it to and fro: once on, it ends only when the enemy is worth less than
 * `siege_blocks_production_outer_ends_ratio` of the defenders (or of that least value). Roll-outs add to the defenders,
 * so they can only keep a siege from beginning; while it lasts, relief has to come from outside or the enemy has to lose.
 */
function capitalBesieged(world: World, f: Faction): boolean {
  const v = world.data.rules.victory;
  const inner = v.siege_blocks_production_radius_m ?? 0;
  if (inner <= 0) return false;
  const hq = world.hqPos(f.id);
  const foes = hostileMask(world, f.id);
  const armed = (u: Unit): boolean => u.hp > 0 && u.primary !== null && !isSupplyTruck(u.def) && world.isHostile(f.id, u.owner);
  if (world.spatial.findOwner(hq.x, hq.z, inner, foes, armed) !== null) return true;
  const r = v.siege_blocks_production_outer_radius_m ?? 0;
  const least = v.siege_blocks_production_outer_value ?? 0;
  if (r <= 0 || least <= 0) return false;
  const k = f.outerSiege ? v.siege_blocks_production_outer_ends_ratio ?? 1 : 1;
  const enemy = fightingValue(world, hq, r, foes);
  f.outerSiege = enemy >= least * k && enemy > fightingValue(world, hq, r, ~foes) * k;
  return f.outerSiege;
}

/**
 * Advance orders. A completed unit rolls out at its place (5.0), or, under the 5.1 muster rule
 * (muster.ts), at a capital gate whatever place built it; it waits while its roll-out is blocked.
 */
export function advanceProduction(world: World, f: Faction, seconds: number): void {
  const refundAfter = world.data.rules.logistics?.contested_refund_seconds ?? 20;
  const muster = musterRules(world);
  // 5.1 muster: orders already waiting at each gate this pass (max_queue_per_gate spill).
  const queued: number[] = [];
  const besieged = capitalBesieged(world, f);
  if (besieged && !f.besieged) world.note(f.id, 'log.capitalBesieged', {}, 'warn');
  f.besieged = besieged;
  for (let i = 0; i < f.orders.length; i++) {
    const o = f.orders[i];
    // 2.2: a lost place drops its queue (refunded at the cancel ratio); a contested one pauses,
    // and is refunded too once contested for long.
    const place = placeById(world, o.placeId);
    if (place && place.capitalOf < 0) {
      const lost = placeOwner(world, place) !== f.id;
      const contested = placeContested(world, place);
      if (lost || (contested && place.contestedSince >= 0 && world.time - place.contestedSince >= refundAfter)) {
        world.note(f.id, 'log.queueLost', { unit: o.unitId, point: place.id }, 'warn');
        cancelOrder(world, f, o.id);
        i--;
        continue;
      }
      if (contested) continue;
    }
    if (o.remaining > 0) {
      o.remaining -= seconds;
      continue;
    }
    if (muster) {
      // 5.1: every unit comes out of the capital (the besieged rule reads the capital exit).
      if (siegeBlocked(world, f, o, world.cityOf(f.id).exit)) continue;
      const frontId = !COMMAND6_AB.on && frontById(f, o.frontId) ? o.frontId : pickFront(world, f, o.unitId);
      const out = gateRollOut(world, f, o, frontId, queued, muster);
      if (!out) continue;
      registerMuster(world, spawnOrder(world, f, o, out.pos, frontId), out.gate);
    } else {
      const at = placeRollOut(world, f, o);
      if (!at) continue;
      // The order's front may have been dissolved while it was in production (theatre.ts).
      spawnOrder(world, f, o, at, !COMMAND6_AB.on && frontById(f, o.frontId) ? o.frontId : pickFront(world, f, o.unitId));
    }
    f.orders.splice(i, 1);
    i--;
  }
}

/** A finished unit that would come out at a besieged capital waits; its card says so. */
function siegeBlocked(world: World, f: Faction, o: ProductionOrder, at: V2): boolean {
  const siegeR = world.data.rules.victory.siege_blocks_production_radius_m ?? 0;
  const was = o.besieged;
  o.besieged = f.besieged === true && dist(at, world.hqPos(f.id)) < siegeR * 1.5;
  if (o.besieged) o.blocked = true;
  else if (was) o.blocked = false; // (from here on it may wait for its gate, as every order does)
  return o.besieged;
}

/** 5.0 roll-out point at the order's place (all_from_capital off), or null while blocked. */
function placeRollOut(world: World, f: Faction, o: ProductionOrder): V2 | null {
  const at = o.spawn ?? world.cityOf(f.id).exit;
  if (siegeBlocked(world, f, o, at)) return null;
  const scale40 = Math.max(1, (world.data.rules.proposed_defaults.army_scale ?? 10) / 10);
  const near = world.spatial.query(at.x, at.z, 10);
  if (near.length > Math.round(6 * scale40)) {
    if (!o.blocked) world.note(f.id, 'log.exitBlocked', {}, 'warn');
    o.blocked = true;
    return null;
  }
  const spread = 12 * Math.sqrt(scale40);
  const nav = world.navFor({ def: world.data.units.get(o.unitId)! } as Unit);
  let jitter = nav.nearestPassable({ x: at.x + world.rngAi.range(-spread, spread), z: at.z + world.rngAi.range(-spread, spread) }, 40 + spread) ?? at;
  // A jittered point can land in a cut-off pocket next to the exit: roll out at the exit instead.
  // A forward place can be foot-only ground (a valley town behind steep slopes): a vehicle that
  // could never drive out rolls out of the capital instead.
  const exit = world.cityOf(f.id).exit;
  if (!nav.connected(jitter, exit)) {
    const atOk = nav.nearestPassable(at, 40);
    jitter = atOk && nav.connected(atOk, exit) ? atOk : (nav.nearestPassable({ x: exit.x + world.rngAi.range(-spread, spread), z: exit.z + world.rngAi.range(-spread, spread) }, 40 + spread) ?? exit);
  }
  // 5.1: roll out clear of the units already standing at the exit (spacing table, formation.ts).
  return spreadPoint(world, { id: -1, owner: f.id, def: world.data.units.get(o.unitId)! }, jitter, headingTo(world.hqPos(f.id), at));
}

/** Spawn a completed order's unit at `at` for front `frontId` (rally, no ammunition, built stats). */
function spawnOrder(world: World, f: Faction, o: ProductionOrder, at: V2, frontId: number): Unit {
  const u = world.spawnUnit(f.id, o.unitId, at, frontId);
  u.behavior = 'rally';
  // 2.2: new units roll out with no ammunition and rearm at the stock / a truck first (par. 3.4).
  if (world.data.rules.logistics && u.primary !== null && !isSupplyTruck(u.def)) {
    u.ammo = 0;
    fillRounds(u, false); // grenades too (rounds.ts)
  }
  recordBuilt(world.stats, u);
  f.producedUnits++;
  return u;
}

export function cancelOrder(world: World, f: Faction, orderId: number): boolean {
  const idx = f.orders.findIndex((o) => o.id === orderId);
  if (idx < 0) return false;
  const o = f.orders[idx];
  const r = world.data.rules.economy.cancel_started_refund_ratio;
  refund(f, o.costP * r, o.costM * r, world.data.rules);
  f.spent.push({ tick: world.tick, unitId: o.unitId, value: -(o.costP + o.costM) * r });
  f.orders.splice(idx, 1);
  return true;
}
