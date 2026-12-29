import { supplyDefers, supplyReserveM, supplySpendPerMin } from './supplyBudget';
import type { UnitDef } from '../data/types';
import { economyRates, refund, splitMul, trySpend } from './economy';
import type { Faction, Place, ProductionOrder, Unit } from './types';
import { placeById, placeContested, placeOwner, placeUsable } from './settlements';
import type { World } from './world';
import { dist, headingTo, type V2 } from './vec';
import { spreadPoint } from './formation';
import { recordBuilt } from './stats';
import { gateRollOut, musterRules, registerMuster } from './muster';
import { isSupplyTruck } from './formulas';
import { isThreat } from './threat';
import { backToStock, freeM, freeP, setAside } from './purse';
import { fillRounds } from './rounds';
import { PRODUCTION6, standing, surplus, targetArmy, trucksNeeded, weightMul } from './groups/groupProduction';
import { trucksAsked } from './convoy';
import { railYard } from './railGuns';
import { RAIL_GUN, RAIL_GUN_IDS, RAIL_GUNS, railGunRow } from './railGunTable';

export type OrderBlock =
  | 'LOCKED'
  | 'CAP'
  | 'POP_FULL'
  | 'INSUFFICIENT_P'
  | 'INSUFFICIENT_M'
  | 'SAVED'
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

/** Its usable places with slots of `facility`. */
export function productionPlaces(world: World, f: Faction, facility: string): Place[] {
  return world.places.filter((p) => placeUsable(world, p, f.id) && placeSlots(world, p, facility) > 0);
}

/** First free slot index of `facility` at place `p` (-1 = none). */
export function freePlaceSlot(world: World, f: Faction, p: Place, facility: string): number {
  const n = placeSlots(world, p, facility);
  const busy = new Set<number>();
  for (const o of f.orders) if (o.placeId === p.id && o.facility === facility) busy.add(o.slot);
  for (let s = 0; s < n; s++) if (!busy.has(s)) return s;
  return -1;
}

const SC_THREAT: Unit[] = [];
function threatened(world: World, f: number, p: V2): boolean {
  for (const u of world.spatial.query(p.x, p.z, 250, SC_THREAT)) if (isThreat(world, f, u) && world.knows(f, u)) return true;
  return false;
}

/**
 * Auto scheduler's place for an order: a usable, unthreatened place with a free slot, nearest the
 * front that needs the unit (5.1 muster rule on: nearest the capital instead) (a place with an empty stock is a little less attractive: the new unit
 * has to rearm elsewhere). Null = no free slot anywhere. `foes`: what one pass has found of the enemy near each place.
 */
export function pickPlace(world: World, f: Faction, facility: string, foes?: Map<string, boolean>): { place: Place; slot: number } | null {
  const front = world.cityOf(f.id).exit;
  // 5.1 muster rule: every unit rolls out of the capital, so a place buys no proximity and a forward
  // queue is the one lost when its town falls: the capital first, then the towns nearest it.
  const rear = musterRules(world) !== null;
  const hq = world.hqPos(f.id);
  let best: { place: Place; slot: number } | null = null;
  let bd = Infinity;
  for (const p of world.places) {
    if (!placeUsable(world, p, f.id) || placeSlots(world, p, facility) <= 0) continue;
    const slot = freePlaceSlot(world, f, p, facility);
    if (slot < 0) continue;
    // (a town with an enemy near may fall with its queue; the capital keeps its own, and only a siege holds back what it has built)
    const near = p.capitalOf !== f.id && (foes?.get(p.id) ?? threatened(world, f.id, p.pos));
    foes?.set(p.id, near);
    if (near) continue;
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
  for (const u of world.ships) if (u.owner === f.id && u.hp > 0) present += u.def.population;
  let reserved = 0;
  for (const o of f.navy?.orders ?? []) reserved += world.data.units.get(o.unitId)!.population;
  for (const o of f.orders) reserved += world.data.units.get(o.unitId)!.population;
  return { present, reserved };
}

const populationSum = (world: World, f: Faction): number => { const p = populationOf(world, f); return p.present + p.reserved; };

function unlocked(world: World, def: UnitDef): boolean {
  return world.time >= def.unlockSeconds;
}

/** Why `unitId` cannot start right now (null = can start). `kept`: population kept free for others; `now`: what the caller has counted already; `paid`: the price lies in a fund. */
export function canStart(world: World, f: Faction, def: UnitDef, manual: boolean, reserve = { p: 0, m: 0 }, kept = 0, now?: { readonly pop: number; readonly cap: number; readonly count: number }, paid = false): OrderBlock | null {
  if (!unlocked(world, def)) return 'LOCKED';
  // (railway guns: so many at most, the player's too, and none without a railway at the capital)
  const rail = railGunRow(def);
  if (rail && ((now?.count ?? unitCount(world, f, def.id)) >= rail.most || !railYard(world, f))) return 'CAP';
  if (!manual && (now?.count ?? unitCount(world, f, def.id)) >= (f.caps[def.id] ?? Infinity)) return 'CAP';
  if ((now?.pop ?? populationSum(world, f)) + kept + def.population > (now?.cap ?? populationCap(world, f))) return 'POP_FULL';
  if (paid) return null;
  if (f.p - reserve.p + 1e-9 < def.costP) return reserve.p > 0 && f.p >= def.costP ? 'SAVED' : 'INSUFFICIENT_P';
  if (f.m - reserve.m + 1e-9 < def.costM) return reserve.m > 0 && f.m >= def.costM ? 'SAVED' : 'INSUFFICIENT_M';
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

function startOrder(world: World, f: Faction, def: UnitDef, at: { place: Place; slot: number }, manual: boolean): ProductionOrder | null {
  const res = trySpend(f, def.costP, def.costM);
  if (!res.ok) return null;
  const mul = economyRates(f.alloc, world.data.rules).buildTimeMul;
  const total = def.buildSeconds * mul;
  const order: ProductionOrder = {
    id: world.newId(), unitId: def.id, facility: def.facility, slot: at.slot, manual,
    remaining: total, total, costP: def.costP, costM: def.costM, blocked: false,
    spawn: { ...at.place.pos }, placeId: at.place.id,
  };
  f.orders.push(order);
  return order;
}

/** Scheduler: the player's own orders first, then toward the army the side is to have. Once a second. */
export function scheduleProduction(world: World, f: Faction): void {
  if (!f.alive) return;
  saveSecond(world, f);
  countLosses(f);
  keepPace(world, f);
  automatic(world, f, ownOrders(world, f));
}

// ---------------------------------------------------------------- savings

/**
 * SAVINGS (BALANCE_SPEC 2.4): what is furthest below its number and cannot be paid is saved for: `economy.saving_income_share`
 * of the income goes into ONE account of the side until the price is there. Everybody else (cheaper units, supply, repair,
 * works) spends what is not in it (purse.ts), so nothing stands still for a tank and the tank still comes. The account is
 * the side's, not the type's: it is not lost when another type falls behind.
 */
function saveSecond(world: World, f: Faction): void {
  const s = (f.saving ??= { p: 0, m: 0, for: null });
  const def = s.for === null ? undefined : world.data.units.get(s.for);
  const put = setAside(world, f, 'unit');
  if (def) {
    s.p = Math.max(s.p, Math.min(def.costP, s.p + put.p));
    s.m = Math.max(s.m, Math.min(def.costM, s.m + put.m));
  }
  s.p = Math.min(s.p, f.p);
  s.m = Math.min(s.m, f.m);
}

/** The mean loss of the last minutes, population a minute: what will come free under the cap. */
const LOSS_MEAN_S = 180;
function countLosses(f: Faction): void {
  const l = (f.losses ??= { pop: 0, seen: 0, perMin: 0 });
  l.perMin += ((l.pop - l.seen) * 60 - l.perMin) / LOSS_MEAN_S;
  l.seen = l.pop;
}

/** The pace of the last minutes, a minute: how the cap grows, and what is spent on other things than units (works, buildings, research). */
function keepPace(world: World, f: Faction): void {
  const cap = populationCap(world, f);
  const y = (f.pace ??= { cap: 0, otherP: 0, otherM: 0, secs: 0, lastCap: cap, lastP: f.spentTotalP, lastM: f.spentTotalM });
  // (at the start the mean of a minute, later of three)
  const n = Math.min(LOSS_MEAN_S, 60 + y.secs++);
  y.cap += ((cap - y.lastCap) * 60 - y.cap) / n;
  y.otherP += ((f.spentTotalP - y.lastP) * 60 - y.otherP) / n;
  y.otherM += ((f.spentTotalM - y.lastM) * 60 - y.otherM) / n;
  y.lastCap = cap;
  y.lastP = f.spentTotalP;
  y.lastM = f.spentTotalM;
}

/** Pay for `def` and take the slot. What was saved for it is used up. */
function buy(world: World, f: Faction, def: UnitDef, at: { place: Place; slot: number }, manual: boolean): boolean {
  if (!startOrder(world, f, def, at, manual)) return false;
  if (f.pace) { f.pace.lastP += def.costP; f.pace.lastM += def.costM; }
  const s = f.saving!;
  if (s.for === def.id) { s.p = Math.max(0, s.p - def.costP); s.m = Math.max(0, s.m - def.costM); }
  s.p = Math.min(s.p, f.p);
  s.m = Math.min(s.m, f.m);
  return true;
}

// ---------------------------------------------------------------- the player's own orders

/** What the first of his orders that waits for money or room keeps from everybody behind it. */
interface Claim { readonly unitId: string; readonly p: number; readonly m: number; readonly pop: number }

/**
 * HIS OWN ORDERS COME FIRST (they pass his caps and pauses, not the population cap). The first that is unlocked and has a
 * slot but not the money or the room has first claim on both: what follows it, his other orders and the automatic, leaves
 * its whole price and its population alone. One that is locked or has no slot claims nothing. Each that waits is told why
 * (`why`).
 */
export function ownOrders(world: World, f: Faction): Claim | null {
  let claim: Claim | null = null;
  f.manualQueue = f.manualQueue.filter((q) => {
    const def = world.data.units.get(q.unitId)!;
    const wait = (k: Why, who?: string): boolean => { q.why = who && who !== def.id ? { k, for: who } : { k }; return true; };
    let at: { place: Place; slot: number } | null = null;
    let contested = false;
    if (q.placeId) {
      // Queued at a chosen place (town panel): waits for that place's slot; dropped if the place is lost.
      const p = placeById(world, q.placeId);
      if (!p || placeOwner(world, p) !== f.id) {
        world.note(f.id, 'log.queueDropped', { unit: q.unitId, point: q.placeId }, 'warn');
        return false;
      }
      contested = placeContested(world, p);
      const slot = contested ? -1 : freePlaceSlot(world, f, p, def.facility);
      if (slot >= 0) at = { place: p, slot };
    } else at = pickPlace(world, f, def.facility);
    if (!unlocked(world, def)) return wait('locked');
    if (contested) return wait('contested');
    const rail = railGunRow(def);
    if (rail && !railYard(world, f)) return wait('noRail');
    if (rail && unitCount(world, f, def.id) >= rail.most) return wait('most');
    if (!at) return wait(q.placeId ? 'slot' : noPlace(world, f, def));
    const block = canStart(world, f, def, true, claim ?? undefined, claim?.pop ?? 0);
    if (block === null) return buy(world, f, def, at, true) ? false : wait('start');
    if (block === 'SAVED') wait('savingFor', claim!.unitId);
    else if (block === 'POP_FULL') wait(populationSum(world, f) + def.population > populationCap(world, f) ? 'popFull' : 'room', claim?.unitId);
    else wait(block === 'INSUFFICIENT_P' ? 'noP' : 'noM');
    claim ??= { unitId: def.id, p: def.costP, m: def.costM, pop: def.population };
    return true;
  });
  return claim;
}

/** Why an unlocked unit finds no place: all slots are taken, or the enemy is too near where one is free. */
const noPlace = (world: World, f: Faction, def: UnitDef): Why => (productionPlaces(world, f, def.facility).some((p) => freePlaceSlot(world, f, p, def.facility) >= 0) ? 'threat' : 'slot');

/** Take back an own order that has not started: nothing was paid for it yet. */
export function cancelQueued(f: Faction, id: number): boolean {
  const n = f.manualQueue.length;
  f.manualQueue = f.manualQueue.filter((q) => q.id !== id);
  return f.manualQueue.length < n;
}

// ---------------------------------------------------------------- the automatic

/** Population that comes free under the cap within `secs`, by losses and by the growing cap. (Not in the first `ROOM_SOON_S`: one lost fight is no lasting loss.) */
export function roomFreed(f: Faction, secs: number): number {
  return (((f.losses?.perMin ?? 0) + Math.max(0, f.pace?.cap ?? 0)) / 60) * Math.max(0, secs - ROOM_SOON_S);
}
const ROOM_SOON_S = 60;

/**
 * ROOM KEPT for the units that are missing (`waits`, in the order they come: income, slots, unlock): what will not have come free by
 * itself by then (`freed`: losses and the growing cap). A type below its number keeps it for those further below theirs, one that
 * goes beyond its number for all that are missing: else the cap is full of infantry when the tanks come.
 */
export function roomKept(waits: readonly { readonly atS: number; readonly pop: number }[], freed: (secs: number) => number): number {
  let sum = 0;
  let most = 0;
  for (const w of waits) {
    sum += w.pop;
    most = Math.max(most, sum - freed(w.atS));
  }
  return most;
}

/** The type for which most of the room is kept. */
function keepsMost(waits: readonly Missing[]): string | undefined {
  const pop = new Map<string, number>();
  for (const w of waits) pop.set(w.id, (pop.get(w.id) ?? 0) + w.pop);
  return [...pop].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
}

interface Missing { readonly id: string; readonly row: number; readonly atS: number; readonly pop: number }
/** The missing units of `rows` (furthest below its number first), in the order in which they can come. */
function missingUnits(world: World, f: Faction, rows: readonly { readonly id: string; readonly missing: number }[]): Missing[] {
  const out: Missing[] = [];
  let m = -f.m;
  const slotS = new Map<string, number>();
  for (const [row, r] of rows.entries()) {
    if (r.missing <= 0 || supplyDefers(f, world.data.units.get(r.id)!)) continue;
    const def = world.data.units.get(r.id)!;
    const each = def.buildSeconds / slotsFor(world, f, def.facility);
    for (let i = 0; i < r.missing; i++) {
      m += def.costM;
      const s = slotS.get(def.facility) ?? 0;
      slotS.set(def.facility, s + each);
      out.push({ id: r.id, row, atS: Math.max(def.unlockSeconds - world.time, s, (m * 60) / Math.max(1, f.incomeM)), pop: def.population });
    }
  }
  return out.sort((a, b) => a.atS - b.atS);
}

/** Why the automatic does not build a type now, as the scheduler found it (Faction.why; the cards and the lab show it). `for`: the unit that has the room or the money. */
export type Why =
  | 'start' | 'enough' | 'cap' | 'off' | 'declined' | 'guns' | 'truckCap' | 'locked' | 'supply' | 'slot' | 'threat'
  | 'contested' | 'most' | 'noRail' | 'room' | 'popFull' | 'saving' | 'savingFor' | 'shells' | 'noP' | 'noM';

/**
 * THE NEXT RAILWAY GUN has a fund of its own, as the ships and the aircraft: a share of the income (purse.RAIL_SHARE), and it is ordered when its price is there. In the row of the
 * types it was always the furthest below its number (none of one), so the whole side saved for it, 2,400 M for the largest, while the army it was to support went down to a third.
 */
function railSecond(world: World, f: Faction, army: ReadonlyMap<string, number>, have: Map<string, number>, claim: Claim | null, tell: (id: string, k: Why, who?: string | null) => void): void {
  const fund = f.railFund;
  const missing = RAIL_GUN_IDS.filter((id) => Math.round((army.get(id) ?? 0) - (have.get(id) ?? 0)) > 0);
  const open = missing.filter((id) => unlocked(world, world.data.units.get(id)!));
  for (const id of missing) if (!open.includes(id)) tell(id, 'locked');
  // (the one it has begun with, else the smallest)
  const id = fund.want !== null && open.includes(fund.want) ? fund.want : open[0];
  fund.want = id ?? null;
  if (id === undefined) { if (fund.p > 0 || fund.m > 0) Object.assign(fund, backToStock(f, fund.p, fund.m, world.data.rules)); return; }
  for (const o of open) if (o !== id) tell(o, 'savingFor', id);
  const def = world.data.units.get(id)!;
  const a = setAside(world, f, 'rail');
  const p = Math.min(a.p, freeP(f), Math.max(0, def.costP - fund.p));
  const m = Math.min(a.m, freeM(f), Math.max(0, def.costM - fund.m));
  f.p -= p; f.m -= m;
  fund.p += p; fund.m += m;
  if (fund.p + 1e-6 < def.costP || fund.m + 1e-6 < def.costM) { tell(id, 'saving'); return; }
  const at = pickPlace(world, f, def.facility);
  if (!at) { tell(id, noPlace(world, f, def)); return; }
  const block = canStart(world, f, def, false, undefined, claim?.pop ?? 0, undefined, true);
  if (block !== null) { tell(id, block === 'CAP' ? 'cap' : 'room', claim?.unitId); return; }
  f.p += fund.p; f.m += fund.m;
  fund.p = fund.m = 0;
  buy(world, f, def, at, false);
  have.set(id, (have.get(id) ?? 0) + 1);
  tell(id, 'start');
}

/** One look of the automatic: orders for what is furthest below its number, and why the rest waits. */
function automatic(world: World, f: Faction, claim: Claim | null): void {
  const rules = world.data.rules;
  const asked = trucksAsked(world, f);
  f.truckNeed = f.truckNeed === undefined ? asked : f.truckNeed + (asked - f.truckNeed) / PRODUCTION6.truckMeanS;
  const have = standing(world, f);
  const army = targetArmy(world, f, have);
  f.army = Object.fromEntries(army);
  const why: NonNullable<Faction['why']> = {};
  const saving = (f.saving ??= { p: 0, m: 0, for: null });
  // the one that is saved for: his own claim, else the first in the row that lacks the money
  let saver = claim?.unitId ?? null;
  const maxPerFac = Math.max(1, Math.ceil((rules.proposed_defaults.army_scale ?? 10) / 10));
  const facCount = new Map<string, number>();
  railSecond(world, f, army, have, claim, (id, k, who) => { why[id] = who && who !== id ? { k, for: who } : { k }; });
  // (counted once: only what is bought here changes it)
  const cap = populationCap(world, f);
  let pop = populationSum(world, f);
  const foes = new Map<string, boolean>();
  const isLocked = (id: string): boolean => !unlocked(world, world.data.units.get(id)!);
  const isGun = (id: string): boolean => world.data.units.get(id)!.arm === 'howitzer';
  let spare = spareP(world, f);
  for (let pass = 0; pass < maxPerFac; pass++) {
    // (the type furthest below its number first; one that has it is not built)
    const ranked = [...army.entries()]
      .filter(([id]) => !RAIL_GUN_IDS.includes(id))
      .map(([id, n]) => ({ id, missing: Math.round(n - (have.get(id) ?? 0)), short: n > 0 ? 1 - (have.get(id) ?? 0) / n : 0 }))
      // (room that nobody below his number will need is used now, by more of what an infantry group is made of)
      .filter((c) => c.missing > 0 || surplus(world, f, c.id, army, have))
      // (the slot he has just freed by a cancellation goes to another type first; of equal need the one that can be ordered now, and the guns after the army they go with)
      .sort((a, b) => Number(a.id === f.passOver) - Number(b.id === f.passOver) || b.short - a.short || Number(isLocked(a.id)) - Number(isLocked(b.id)) || Number(isGun(a.id)) - Number(isGun(b.id)) || (a.id < b.id ? -1 : 1));
    let startedAny = false;
    let waits = missingUnits(world, f, ranked);
    for (const [i, cand] of ranked.entries()) {
      const def = world.data.units.get(cand.id)!;
      // (a type that has its number lacks nothing)
      const tell = (k: Why, who?: string | null): void => { if (cand.missing > 0 || k === 'start') if (why[cand.id]?.k !== 'start') why[cand.id] = who && who !== cand.id ? { k, for: who } : { k }; };
      const curN = facCount.get(def.facility) ?? 0;
      if (supplyDefers(f, def)) { tell('supply'); continue; } // 6.0 stage D: no more heavy consumers than can be fed (supplyBudget.ts)
      const at = curN >= maxPerFac || !unlocked(world, def) ? null : pickPlace(world, f, def.facility, foes);
      if (!at) {
        tell(!unlocked(world, def) ? 'locked' : curN < maxPerFac ? noPlace(world, f, def) : 'slot');
        continue;
      }
      // room for his own order, and for those before this one in the row (roomKept)
      const others = waits.filter((x) => cand.missing <= 0 || x.row < i);
      const kept = (claim?.pop ?? 0) + roomKept(others, (secs) => roomFreed(f, secs));
      // the savings are for the first in the row that is below its number; the others leave them, and all leave the shells of the next minute (6.0 stage D) and his claim
      const first = !claim && cand.missing > 0 && (saver === null || saver === def.id);
      const shells = supplyReserveM(f);
      const reserve = claim ? { p: claim.p, m: claim.m + shells } : first ? { p: 0, m: Math.min(shells, f.m - saving.m) } : { p: saving.p, m: saving.m + shells };
      // (labour that munitions can still use is no surplus)
      if (cand.missing <= 0 && spare < def.costP) continue;
      const block = canStart(world, f, def, false, reserve, kept, { pop, cap, count: have.get(def.id) ?? 0 });
      if (block === null) {
        buy(world, f, def, at, false);
        pop += def.population;
        if (cand.missing <= 0) spare -= def.costP;
        facCount.set(def.facility, curN + 1);
        have.set(def.id, (have.get(def.id) ?? 0) + 1);
        tell('start');
        // (it stands on order now: its room is taken)
        const mine = waits.findIndex((x) => x.id === def.id);
        waits = waits.filter((_, k) => k !== mine);
        startedAny = true;
        continue;
      }
      const money = block === 'INSUFFICIENT_M' || block === 'INSUFFICIENT_P' || block === 'SAVED';
      if (first && money) saver = def.id;
      if (block === 'CAP') tell('cap');
      else if (block === 'POP_FULL') tell(pop + def.population > cap ? 'popFull' : 'room', pop + (claim?.pop ?? 0) + def.population > cap ? claim?.unitId : keepsMost(others));
      else if (saver === def.id) tell('saving');
      else if (block === 'SAVED') tell(claim || saving.p + saving.m > 0 ? 'savingFor' : 'shells', saver);
      else tell(block === 'INSUFFICIENT_P' ? 'noP' : 'noM');
    }
    if (!startedAny) break;
  }
  for (const id of world.data.unitOrder) {
    const def = world.data.units.get(id)!;
    if (why[id] || !def.producible || f.paused[id]) continue;
    why[id] = { k: !unlocked(world, def) ? 'locked' : !isSupplyTruck(def) && !(weightMul(world, id, f.weights[id] ?? 0) > 0) ? 'off' : f.declined?.[id] !== undefined ? 'declined'
      : (have.get(id) ?? 0) >= (f.caps[id] ?? Infinity) ? 'cap' : isGun(id) && Math.round(army.get(id) ?? 0) <= 0 ? 'guns' : 'enough' };
  }
  if ((f.caps.supply_truck ?? Infinity) < Math.floor(trucksNeeded(world, f)) && why.supply_truck?.k === 'cap') why.supply_truck = { k: 'truckCap' };
  f.why = why;
  f.passOver = undefined;
  saving.for = saver;
  // (nobody waits for money, and none that is missing for a slot only: what was saved is free for the others)
  if (saver === null && !Object.entries(f.army).some(([id, n]) => why[id]?.k === 'slot' && Math.round(n - (have.get(id) ?? 0)) > 0)) saving.p = saving.m = 0;
}

/**
 * What the next `secs` seconds will ask for, P and M: the units below their number that can be built or unlock by then, as many as
 * are lost and as the growing cap makes room for, no more than the slots can build and the room can take; his own orders that wait;
 * what supply costs; and what goes into works, buildings and research at the rate of the last minutes. The steward shifts by it.
 */
export function forecastNeeds(world: World, f: Faction, secs: number): { p: number; m: number } {
  const have = standing(world, f);
  const army = targetArmy(world, f, have);
  const pop = populationOf(world, f);
  const min = secs / 60;
  const freed = roomFreed(f, secs);
  // (his own orders that wait: they come first)
  const own = f.manualQueue.map((q) => world.data.units.get(q.unitId)!).filter((d) => d.unlockSeconds < world.time + secs);
  const room = Math.max(0, populationCap(world, f) - pop.present - pop.reserved + freed - own.reduce((n, d) => n + d.population, 0));
  let all = 0;
  for (const [id, n] of army) all += n * world.data.units.get(id)!.population;
  const want: { def: UnitDef; n: number }[] = [];
  const time = new Map<string, number>();
  for (const [id, n] of army) {
    const def = world.data.units.get(id)!;
    if (def.unlockSeconds >= world.time + secs || RAIL_GUN_IDS.includes(id)) continue; // (a railway gun has its fund)
    // (one that stands beyond its number asks for less: its losses are covered already)
    const k = Math.max(0, n - (have.get(id) ?? 0) + (all > 0 ? (freed * n) / all : 0));
    want.push({ def, n: k });
    time.set(def.facility, (time.get(def.facility) ?? 0) + k * def.buildSeconds);
  }
  let asked = 0;
  for (const w of want) {
    w.n *= Math.min(1, (slotsFor(world, f, w.def.facility) * secs) / Math.max(1e-9, time.get(w.def.facility)!));
    asked += w.n * w.def.population;
  }
  const fit = asked > room ? room / asked : 1;
  let p = (f.pace?.otherP ?? 0) * min;
  let m = ((f.pace?.otherM ?? 0) + supplySpendPerMin(f)) * min;
  for (const w of want) { p += w.n * fit * w.def.costP; m += w.n * fit * w.def.costM; }
  for (const d of own) { p += d.costP; m += d.costM; }
  return { p, m };
}

/**
 * SPARE MANPOWER: what units beyond the plan may cost. Labour goes to munitions first, as far as the split allows; spare is what the
 * stock and the income of the steward's horizon then still leave over the units of the plan that those munitions can pay for.
 */
export function spareP(world: World, f: Faction): number {
  const e = world.data.rules.economy;
  const min = e.steward_horizon_s / 60;
  const need = forecastNeeds(world, f, e.steward_horizon_s);
  const moved = f.autoEconomy && !f.locks[0] && !f.locks[1] ? Math.max(0, f.alloc[0] - e.auto_min_allocation) : 0;
  const at = (i: 0 | 1, by: number): number => splitMul(f.alloc[i] + by, e.allocation_default[i]) / splitMul(f.alloc[i], e.allocation_default[i]);
  const p = f.p + f.incomeP * at(0, -moved) * min;
  const m = f.m + f.incomeM * at(1, moved) * min;
  return p - need.p * Math.min(1, m / Math.max(1, need.m));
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
  const gates = muster ? gatesAsked(f, muster.gate_interval_s) : 0;
  const done: ProductionOrder[] = [];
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
    done.push(o);
  }
  for (const o of byNeed(world, f, done)) {
    // (a railway gun leaves the works on the track of the capital's station)
    if (o.unitId in RAIL_GUNS) {
      const yard = railYard(world, f);
      o.blocked = !yard;
      if (!yard) {
        o.noYardSince ??= world.time;
        if (world.time - o.noYardSince >= RAIL_GUN.noYardS) { world.note(f.id, 'log.queueLost', { unit: o.unitId, point: o.placeId }, 'warn'); cancelOrder(world, f, o.id); }
        continue;
      }
      o.noYardSince = undefined;
      if (siegeBlocked(world, f, o, yard)) continue;
      spawnOrder(world, f, o, yard).ammo = 1;
      f.orders.splice(f.orders.indexOf(o), 1);
      continue;
    }
    if (muster) {
      // 5.1: every unit comes out of the capital (the besieged rule reads the capital exit).
      if (siegeBlocked(world, f, o, world.cityOf(f.id).exit)) continue;
      const out = gateRollOut(world, f, o, queued, muster, gates);
      if (!out) continue;
      registerMuster(world, spawnOrder(world, f, o, out.pos), out.gate);
    } else {
      const at = placeRollOut(world, f, o);
      if (!at) continue;
      spawnOrder(world, f, o, at);
    }
    f.orders.splice(f.orders.indexOf(o), 1);
  }
}

/** Finished units that wait to come out, in the order they are needed: his own orders, then the type of which the smallest share of its number STANDS (each one counts as standing once it has its place in the line). */
export function byNeed(world: World, f: Faction, done: readonly ProductionOrder[]): ProductionOrder[] {
  if (done.length < 2) return [...done];
  const stands = new Map<string, number>();
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) stands.set(u.def.id, (stands.get(u.def.id) ?? 0) + 1);
  const share = (o: ProductionOrder): number => (o.manual ? -1 : (stands.get(o.unitId) ?? 0) / Math.max(1, f.army?.[o.unitId] ?? 0));
  const left = [...done];
  const out: ProductionOrder[] = [];
  while (left.length > 0) {
    let k = 0;
    for (let i = 1; i < left.length; i++) if (share(left[i]) < share(left[k]) - 1e-9) k = i;
    const [o] = left.splice(k, 1);
    out.push(o);
    stands.set(o.unitId, (stands.get(o.unitId) ?? 0) + 1);
  }
  return out;
}

/** Gates the side needs open: for what the slots at work turn out in one gate interval (a finished unit still in its slot counts: the slot would build the next), and half as many again, for units come in bunches. */
const GATE_SPARE = 1.5;
export function gatesAsked(f: Faction, intervalS: number): number {
  return Math.max(1, Math.ceil(f.orders.reduce((n, o) => n + intervalS / Math.max(1, o.total), 0) * GATE_SPARE - 1e-9));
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

/** Spawn a completed order's unit at `at` (rally, no ammunition, built stats). */
function spawnOrder(world: World, f: Faction, o: ProductionOrder, at: V2): Unit {
  const u = world.spawnUnit(f.id, o.unitId, at);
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

/** An order that has started is given up (part of the price comes back): its place is lost, or he cancels it (`declineOrder`). */
export function cancelOrder(world: World, f: Faction, orderId: number): boolean {
  const idx = f.orders.findIndex((o) => o.id === orderId);
  if (idx < 0) return false;
  const o = f.orders[idx];
  const r = world.data.rules.economy.cancel_started_refund_ratio;
  refund(f, o.costP * r, o.costM * r, world.data.rules);
  f.orders.splice(idx, 1);
  return true;
}

/**
 * The army and the reasons he sees are those of his new settings at once, also in a pause: what the scheduler will do in its next
 * second is tried out and all put back, so slots, money and room are counted down the row, his own orders first.
 */
export function replan(world: World, f: Faction): void {
  const was = { ...f };
  // (an order for a place he has lost is dropped, with its notice, by the scheduler)
  f.manualQueue = f.manualQueue.filter((q) => { const p = q.placeId ? placeById(world, q.placeId) : null; return !q.placeId || (p && placeOwner(world, p) === f.id); }).map((q) => ({ ...q }));
  f.orders = [...f.orders];
  f.saving = { ...(f.saving ?? { p: 0, m: 0, for: null }) };
  if (f.pace) f.pace = { ...f.pace };
  automatic(world, f, ownOrders(world, f));
  const waits = new Map(f.manualQueue.map((q) => [q.id, q.why]));
  const { army, why } = f;
  Object.assign(f, was, { army, why });
  for (const q of f.manualQueue) q.why = waits.has(q.id) ? waits.get(q.id) : { k: 'start' };
}

/**
 * HE cancels an order that has started. If the automatic had given it, the side wants ONE less of the type from now on
 * (`Faction.declined`, a limit in armyTarget as his cap is one: the others share its room), until he touches the settings of the
 * type. The slot goes to another type first.
 */
export function declineOrder(world: World, f: Faction, orderId: number): boolean {
  const o = f.orders.find((x) => x.id === orderId);
  if (!o || !cancelOrder(world, f, orderId)) return false;
  if (!o.manual) f.passOver = o.unitId;
  if (!o.manual) f.declined = { ...f.declined, [o.unitId]: (f.declined?.[o.unitId] ?? 0) + 1 };
  replan(world, f);
  return true;
}
