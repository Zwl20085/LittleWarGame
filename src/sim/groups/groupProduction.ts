import { populationCap } from '../production';
import { trucksAsked } from '../convoy';
import type { UnitDef } from '../../data/types';
import type { Faction } from '../types';
import type { World } from '../world';
import { isSupplyTruck } from '../formulas';
import { coreFull, GROUPS, slotOfType } from './battleGroups';
import { raidersBuilt, raidersOf } from './raiders';
import { railGunsWanted } from '../railGuns';
import { RAIL_GUN_IDS } from '../railGunTable';
import { ARM_KINDS, ARMS, salvosBuilt } from './salvoPlan';

/**
 * 6.0 THE ARMY A SIDE BUILDS TOWARD (docs/ARCHITECTURE_6.md 3.1, 5). The automatic production, the player's and the HQs'
 * alike, plans an ARMY and not a flow of money: how many of each type are to STAND, in population, so that all of them
 * together fill the side's population cap.
 *
 *   room      the cap, less the commanders and the supply trucks (as many as the convoys ask for: convoy.trucksAsked, the mean of the last minute: Faction.truckNeed)
 *   an army   n infantry groups with all that belongs to them, an armour group for every `infantryPerArmour` of them,
 *             a battery for every `popPerBattery` of foot and tanks that STAND (the guns follow the army there is), whole batteries
 *   target    the n that fills the room; a type at its cap leaves its room to the others
 *   raiders   beside the army and before it: a whole group of light tanks for the side's raiding group, while it has one or is about to (raiders.raidersBuilt)
 *   missing   target - what stands - what is on order
 *
 * production.ts builds the type furthest below its target; a type that has its number is not built, so "enough
 * infantry" follows by itself.
 *
 * THE WEIGHTS shape the army: weight / default weight (rules.json production_unit_weights) multiplies the number of the type
 * for each group, so raising a weight never lowers the number and the default changes nothing. The HQs' weights (their
 * template, the enemy's tanks) and the presets stay within `bounds`, so that a group stays a group; the player's own are his. Trucks:
 * never below what the convoys need. Anti-aircraft guns belong to the army from the first enemy aircraft the side has seen (Faction.airMet). His caps and pauses hold as limits, for trucks too.
 */
export const PRODUCTION6 = {
  /** Infantry groups for each armour group. */
  infantryPerArmour: 2.5,
  /** Population of standing foot and tanks for each battery. (By the tanks alone an army that lost them had no guns to shoot its way with.) */
  popPerBattery: 80,
  /** The share of a slot of the establishment that is built up (not listed: all of it). Mortars: at two a group they alone would do most of the killing. */
  fill: { mortar: 0.6 } as Record<string, number>,
  /** A type not unlocked yet is part of the army from this long before its unlock (s). */
  aheadS: 240,
  /** Weight / default weight of the HQs and the presets, least and most (cityai.ts). */
  bounds: { infantry: [0.75, 1.25], mg: [0.5, 1.5], mortar: [0.5, 2], howitzer: [0.5, 1.5], at_gun: [0.5, 2], aa_gun: [0.5, 2], engineer: [0.5, 2], tank: [0.5, 1.7], supply_truck: [1, 1] } as Readonly<Record<string, readonly [number, number]>>,
  /** The convoys' need of trucks is taken as its mean over this time (s): one fight does not buy a park. */
  truckMeanS: 60,
};

export interface ArmyType {
  readonly id: string;
  /** Slot of the establishment. */
  readonly slot: string;
  readonly pop: number;
  /** Default weight: its share among the types of its slot. */
  readonly base: number;
  /** Its weight / its default weight: multiplies its number for each group. */
  readonly mul: number;
  readonly cap: number;
  /** So many fewer than its number, by his cancellations. */
  readonly less?: number;
}

/** Units of a slot for one infantry group of the army (undefined: none; the guns are a number for the side: `gunsFor`). Read at each call: the lab sets these numbers. */
const perGroup = (slot: string): number | undefined =>
  slot === 'tank' ? GROUPS.establishment.armour.tank / PRODUCTION6.infantryPerArmour
    : slot in GROUPS.establishment.infantry ? (GROUPS.establishment.infantry as Readonly<Record<string, number>>)[slot] * (PRODUCTION6.fill[slot] ?? 1) : undefined;

/** Guns that go with `stand` population of standing foot and tanks: whole batteries, to the nearest (single guns made batteries of one gun for minutes). `mul`: the weight of the guns. */
export function gunsFor(stand: number, mul = 1): number {
  return Math.round((stand * mul) / PRODUCTION6.popPerBattery + 1e-9) * GROUPS.establishment.artillery.howitzer;
}

/** The multiplier of a type's weight (0 for a type the default army does not have). */
export function weightMul(world: World, id: string, weight: number): number {
  const base = world.data.rules.proposed_defaults.production_unit_weights[id] ?? 0;
  return base > 0 ? weight / base : 0;
}

/** Weights held within `PRODUCTION6.bounds` of the defaults (the HQs' own and the presets). */
export function withinBounds(world: World, weights: Readonly<Record<string, number>>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [id, w] of Object.entries(weights)) {
    const base = world.data.rules.proposed_defaults.production_unit_weights[id] ?? 0;
    const [lo, hi] = PRODUCTION6.bounds[world.data.units.get(id)?.arm ?? ''] ?? [1, 1];
    out[id] = Math.round(Math.max(base * lo, Math.min(base * hi, w)) * 100) / 100;
  }
  return out;
}

/** How many units of each type are to stand in `room` population (fractions; `types`: those that may be built). Pure. */
export function armyTarget(room: number, types: readonly ArmyType[], stand: number): Map<string, number> {
  const all = sized(room, types, stand);
  if (!types.some((t) => t.less)) return all;
  // (what he has cancelled is a limit as his cap is: the others share the room)
  return sized(room, types.map((t) => (t.less ? { ...t, cap: Math.max(0, all.get(t.id)! - t.less) } : t)), stand);
}

function sized(room: number, types: readonly ArmyType[], stand: number): Map<string, number> {
  const out = new Map<string, number>();
  let left = Math.max(0, room);
  const inSlot = new Map<string, number>();
  for (const t of types) inSlot.set(t.slot, (inSlot.get(t.slot) ?? 0) + t.base);
  const share = (t: ArmyType): number => t.base / inSlot.get(t.slot)!;
  for (const t of types) {
    if (t.slot !== 'howitzer') continue;
    const n = Math.min(t.cap, gunsFor(stand, share(t) * t.mul), left / t.pop);
    out.set(t.id, n);
    left -= n * t.pop;
  }
  // the army that fills what is left: a type at its cap is out, and the others are sized again
  const each = (t: ArmyType): number => perGroup(t.slot)! * share(t) * t.mul;
  let open = types.filter((t) => perGroup(t.slot) !== undefined);
  for (;;) {
    const group = open.reduce((n, t) => n + each(t) * t.pop, 0);
    const groups = group > 0 ? Math.max(0, left) / group : 0;
    const full = open.filter((t) => each(t) * groups > t.cap);
    if (full.length === 0) {
      for (const t of open) out.set(t.id, each(t) * groups);
      return out;
    }
    for (const t of full) { out.set(t.id, t.cap); left -= t.cap * t.pop; }
    open = open.filter((t) => !full.includes(t));
  }
}

/** What an infantry group is made of and may be built beyond its number (its weight is in the number: the mix of the plan is kept): not what is held low on purpose (mortars), nor what he has cancelled. */
const mayExceed = (f: Faction, d: UnitDef): boolean => d.arm in GROUPS.establishment.infantry && PRODUCTION6.fill[d.arm] === undefined && f.declined?.[d.id] === undefined;

/**
 * Is the type built beyond its number when there is room that nobody below his will need? Only in the proportion of a group: the
 * types that may exceed, can be ordered now and share the works (`facility`) grow together, none more than one unit ahead of the one
 * furthest behind. (A free slot of the barracks does not wait for the guns of the workshop.)
 */
export function surplus(world: World, f: Faction, id: string, army: ReadonlyMap<string, number>, have: ReadonlyMap<string, number>): boolean {
  if (!mayExceed(f, world.data.units.get(id)!)) return false;
  const full = (x: string): number => (have.get(x) ?? 0) / Math.max(1, army.get(x)!);
  let least = Infinity;
  for (const x of army.keys()) {
    const d = world.data.units.get(x)!;
    if (!mayExceed(f, d) || d.facility !== world.data.units.get(id)!.facility || world.time < d.unlockSeconds || (have.get(x) ?? 0) >= (f.caps[x] ?? Infinity)) continue;
    least = Math.min(least, full(x));
  }
  return full(id) <= least + 1 / Math.max(1, army.get(id)!) + 1e-9;
}

/** What stands and what is on order, by type. */
export function standing(world: World, f: Faction): Map<string, number> {
  const have = new Map<string, number>();
  for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed) have.set(u.def.id, (have.get(u.def.id) ?? 0) + 1);
  for (const o of f.orders) have.set(o.unitId, (have.get(o.unitId) ?? 0) + 1);
  return have;
}

/**
 * The army `f` builds toward now: units of each type that are to stand. In it: the engineers the waiting jobs ask for
 * (engineerJobs.sendEngineers), within his cap; one less of a type for each order of the automatic he has cancelled (production.declineOrder).
 */
export function targetArmy(world: World, f: Faction, have: ReadonlyMap<string, number> = standing(world, f)): Map<string, number> {
  const data = world.data;
  const may = (d: UnitDef): boolean => d.producible && !f.paused[d.id] && world.time >= d.unlockSeconds - PRODUCTION6.aheadS && (d.arm !== 'aa_gun' || !!f.airMet);
  const cap = (id: string): number => f.caps[id] ?? Infinity;
  const mul = (id: string): number => weightMul(world, id, f.weights[id] ?? 0);
  let room = populationCap(world, f);
  const boss = data.units.get(data.rules.command.commander_unit);
  if (boss) room -= data.rules.command.fronts_initial * boss.population;
  const truck = [...data.units.values()].find(isSupplyTruck);
  const trucks = truck && may(truck) ? Math.min(cap(truck.id), trucksNeeded(world, f) * Math.max(1, mul(truck.id))) : 0;
  // (the trucks there are over that number stand all the same)
  if (truck) room -= Math.max(trucks, have.get(truck.id) ?? 0) * truck.population;
  // (the ships, and those on the slips: a part of its own as well, naval/fleetPlan.ts)
  for (const u of world.ships) if (u.owner === f.id && u.hp > 0) room -= u.def.population;
  for (const o of f.navy?.orders ?? []) room -= data.units.get(o.unitId)!.population;
  // (THE RAIDERS, a small fixed part: their room comes off first, they are in no proportion to the infantry, and they call for no guns)
  const n = raidersBuilt(world, f);
  const raid = new Set(raidersOf(world, f.id).slice(0, n).flatMap((g) => g.members));
  const fast = n > 0 ? data.units.get(GROUPS.raiderTypes[0]) : undefined;
  const raiders = fast && may(fast) && mul(fast.id) > 0 ? Math.min(cap(fast.id), n * coreFull('raiders')) : 0;
  if (fast) room -= raiders * fast.population;
  // (THE ROCKET BATTERIES and the missile truck the same way: a number of their own, salvoPlan.salvosBuilt)
  const tubes = ARM_KINDS.map((arm) => {
    const d = data.units.get(ARMS[arm].type)!;
    const n = may(d) && mul(d.id) > 0 ? Math.min(cap(d.id), Math.max(0, salvosBuilt(world, f, arm) * coreFull(arm) - (f.declined?.[d.id] ?? 0))) : 0;
    room -= Math.max(n, have.get(d.id) ?? 0) * d.population;
    return [d.id, n] as const;
  });
  // (THE RAILWAY GUNS too: railGuns.railGunsWanted)
  const gunMay = (id: string): boolean => { const d = data.units.get(id); return !!d && may(d) && mul(id) > 0 && cap(id) > 0 && !(f.declined?.[id] ?? 0); };
  const rails = RAIL_GUN_IDS.map((id) => {
    const d = data.units.get(id);
    const has = have.get(id) ?? 0;
    const n = d && may(d) && mul(id) > 0 ? Math.min(cap(id), Math.max(0, railGunsWanted(world, f, id, (x) => have.get(x) ?? 0, gunMay) - (f.declined?.[id] ?? 0))) : 0;
    if (d) room -= Math.max(n, has) * d.population;
    return [id, n] as const;
  });
  const types: ArmyType[] = [];
  let stand = 0;
  for (const id of data.unitOrder) {
    const d = data.units.get(id)!;
    const slot = slotOfType(d);
    if (perGroup(slot) !== undefined) for (const u of world.unitsOf(f.id)) if (u.hp > 0 && !u.fixed && u.def === d && !raid.has(u.id)) stand += d.population;
    if (isSupplyTruck(d) || d.role === 'rail' || !may(d) || !(mul(id) > 0) || (perGroup(slot) === undefined && slot !== 'howitzer')) continue;
    types.push({ id, slot, pop: d.population, base: data.rules.proposed_defaults.production_unit_weights[id], mul: mul(id), cap: cap(id) - (d === fast ? raiders : 0), less: f.declined?.[id] });
  }
  const out = armyTarget(room, types, stand);
  if (raiders > 0) {
    // (what he has cancelled comes off the army's share, and what is over off the raiders')
    const no = f.declined?.[fast!.id] ?? 0;
    const share = no > 0 ? armyTarget(room, types.map((t) => (t.id === fast!.id ? { ...t, less: 0 } : t)), stand).get(fast!.id) ?? 0 : 0;
    out.set(fast!.id, (out.get(fast!.id) ?? 0) + Math.max(0, raiders - Math.max(0, no - share)));
  }
  for (const [id, n] of [...tubes, ...rails]) if (n > 0) out.set(id, n);
  if (truck && trucks > 0) out.set(truck.id, trucks);
  const eng = out.get('engineer');
  if (eng !== undefined && f.engineersAsked) out.set('engineer', Math.min(cap('engineer'), Math.max(eng, f.engineersAsked)));
  return out;
}

/** Trucks the convoys need: the mean of the last minute. */
export const trucksNeeded = (world: World, f: Faction): number => f.truckNeed ?? trucksAsked(world, f);
