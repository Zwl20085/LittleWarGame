import type { Faction } from '../types';
import type { World } from '../world';
import { groupsOf, GROUPS } from './battleGroups';
import { COMMAND6_AB, type BattleGroup, type GroupKind } from './contracts';

/**
 * 6.0 WHAT AN AI SIDE BUILDS (docs/ARCHITECTURE_6.md 3.1, 5): the demand of its battle groups, not a fixed mix.
 *
 *   demand of a slot = what its groups miss (establishment x FILL - `have`, each group weighted by `refill`, which the
 *                      force plan sets) + the new groups (the force plan's wish, and the balance between the kinds)
 *                      - what is on order
 *   share of the spending = demand x price
 *
 * BALANCE BETWEEN THE KINDS. Armour follows the infantry (`infantryPerArmour`), the guns follow the ARMOUR
 * (`armourPerBattery`), not the infantry: a side has about 21 infantry groups from the first minute to the last, while
 * its armour grows from none to eight groups, and with it the kills of all other arms (war after-30min). A battery per
 * so many infantry groups is a constant; half of all kills in minutes 5 to 15 were the guns'. No clock, no cap: the
 * guns come when there is armour to go with them, and what they leave unspent buys that armour.
 *
 * It says only HOW MUCH of each slot is wanted. Which type fills a slot (light, medium, heavy tank) stays with the
 * side's weights (doctrine, personality, the enemy's mix), and unlock times, caps, pauses, places, prices and the
 * spending scheduler stay in production.ts. THE PLAYER's side is never touched: his shares, caps and queue are his.
 * Runs only when COMMAND6_AB.on. Reads no Front.
 */
export const PRODUCTION6 = {
  /** Infantry groups for each armour group, armour groups for each battery. */
  infantryPerArmour: 2.5,
  armourPerBattery: 4,
  /** The share of a slot of the establishment that is built up (not listed: all of it). Mortars: at two a group they alone would make over 40 % of all kills. */
  fill: { mortar: 0.25 } as Record<string, number>,
  /** Beyond its groups a side works on one more infantry group, at this weight (a missing unit of a usual group: 1). */
  growth: 0.5,
};

export interface ProductionInput {
  groups: readonly Pick<BattleGroup, 'kind' | 'have' | 'refill'>[];
  /** On order, by slot. */
  ordered: Readonly<Record<string, number>>;
  /** New groups the force plan wants besides. */
  wish?: Readonly<Partial<Record<GroupKind, number>>>;
}

/** Units wanted per slot of the establishment, weighted; a slot nobody wants is absent. Pure. */
export function groupDemand(inp: ProductionInput): Map<string, number> {
  const est = GROUPS.establishment;
  const fillOf = (slot: string): number => PRODUCTION6.fill[slot] ?? 1;
  const total = (kind: GroupKind, slot: string): number => inp.groups.reduce((n, g) => n + (g.kind === kind ? g.have[slot] ?? 0 : 0), 0);
  const wish = (kind: GroupKind): number => Math.max(0, inp.wish?.[kind] ?? 0);
  const out = new Map<string, number>();

  // The infantry groups and all that belongs to them.
  const infantry = inp.groups.filter((g) => g.kind === 'infantry');
  for (const [slot, n] of Object.entries(est.infantry)) {
    // `missing`: heads; `weighted`: the same by the groups' refill
    let missing = 0;
    let weighted = 0;
    for (const g of infantry) {
      const m = Math.max(0, n * fillOf(slot) - (g.have[slot] ?? 0));
      missing += m;
      weighted += m * g.refill;
    }
    // (a part-filled slot is a number for the side, not half a mortar for each group: some groups have one, some none)
    if (fillOf(slot) < 1 && missing > 0) {
      const short = Math.max(0, n * fillOf(slot) * infantry.length - total('infantry', slot));
      weighted *= short / missing;
      missing = short;
    }
    // (what the side has over its groups' establishment is there for the next group already: like an order)
    const fresh = n * fillOf(slot);
    const over = missing > 0 ? 0 : Math.max(0, total('infantry', slot) - fresh * infantry.length);
    add(out, slot, less(missing, weighted, fresh * wish('infantry'), fresh * PRODUCTION6.growth, (inp.ordered[slot] ?? 0) + over));
  }

  // The armour and the guns: a number for the side; the groups' refill says how urgent it is.
  const tanks = total('armour', 'tank');
  const size = est.armour.tank;
  const armourWant = Math.ceil(total('infantry', 'infantry') / est.infantry.infantry / PRODUCTION6.infantryPerArmour);
  add(out, 'tank', side('armour', 'tank', armourWant));
  add(out, 'howitzer', side('artillery', 'howitzer', Math.round(tanks / size / PRODUCTION6.armourPerBattery)));
  return out;

  function side(kind: GroupKind, slot: string, groups: number): number {
    const missing = Math.max(0, groups * est[kind][slot] - total(kind, slot));
    const own = inp.groups.filter((g) => g.kind === kind);
    const gap = own.reduce((n, g) => n + Math.max(0, est[kind][slot] - (g.have[slot] ?? 0)), 0);
    const urgent = gap > 0 ? own.reduce((n, g) => n + Math.max(0, est[kind][slot] - (g.have[slot] ?? 0)) * g.refill, 0) / gap : 1;
    // (what stands in the gaps of its groups has their weight, the rest founds new ones at the usual weight)
    const inGaps = Math.min(missing, gap);
    return less(missing, inGaps * urgent + missing - inGaps, est[kind][slot] * wish(kind), 0, inp.ordered[slot] ?? 0);
  }
}

/** Orders under way answer the replacements first, then the new groups, last the growth. */
function less(missing: number, weighted: number, fresh: number, growth: number, ordered: number): number {
  const a = Math.min(missing, ordered);
  const b = Math.min(fresh, ordered - a);
  return (missing > 0 ? weighted * (1 - a / missing) : 0) + (fresh - b) + Math.max(0, growth - (ordered - a - b));
}
function add(m: Map<string, number>, slot: string, n: number): void { if (n > 1e-6) m.set(slot, n); }

/**
 * New groups the force plan is short of: the groups it needs in all (`forcePlan.wish`, a total per kind) less those there are.
 * Only the infantry: how many armour groups and batteries go with it is the balance of the kinds above, which the plan does
 * not know.
 */
export function newGroups(f: Faction, groups: readonly Pick<BattleGroup, 'kind'>[]): Partial<Record<GroupKind, number>> {
  const w = f.forcePlan?.wish;
  return w?.infantry === undefined ? {} : { infantry: Math.max(0, w.infantry - groups.filter((g) => g.kind === 'infantry').length) };
}

/** The slot a unit type fills when it is built. */
const slotOfType = (id: string): string => GROUPS.countsAs[id] ?? id;
const SLOTS: ReadonlySet<string> = new Set((['infantry', 'armour', 'artillery'] as const).flatMap((k) => Object.keys(GROUPS.establishment[k])));

/**
 * The hook of production.normalizedWeights: `weights` are the side's own weights of the types that can be built now
 * (unlocked, under their cap, not paused). Returns the shares of the spending by the groups' demand, or null: the player's
 * side, the switch off, or no groups yet. Types in no group (supply trucks) keep the share they had. Within a slot the
 * types share as their own weights do.
 */
export function groupShares(world: World, f: Faction, weights: ReadonlyMap<string, number>): Map<string, number> | null {
  if (!COMMAND6_AB.on || f.isPlayer) return null;
  const groups = groupsOf(world, f.id);
  if (groups.length === 0) return null;
  const ordered: Record<string, number> = {};
  for (const o of f.orders) { const s = slotOfType(o.unitId); ordered[s] = (ordered[s] ?? 0) + 1; }
  const demand = groupDemand({ groups, ordered, wish: newGroups(f, groups) });
  let all = 0;
  let outside = 0;
  const inSlot = new Map<string, number>();
  for (const [id, w] of weights) {
    all += w;
    const s = slotOfType(id);
    if (SLOTS.has(s)) inSlot.set(s, (inSlot.get(s) ?? 0) + w);
    else outside += w;
  }
  const value = new Map<string, number>();
  let sum = 0;
  for (const [id, w] of weights) {
    const s = slotOfType(id);
    const n = demand.get(s);
    if (n === undefined) continue;
    const def = world.data.units.get(id)!;
    const v = n * (w / inSlot.get(s)!) * (def.costP + def.costM);
    value.set(id, v);
    sum += v;
  }
  const out = new Map<string, number>();
  const rest = all > 0 ? outside / all : 0;
  for (const [id, w] of weights) {
    if (!SLOTS.has(slotOfType(id))) out.set(id, w / all);
    else if (value.has(id) && sum > 0) out.set(id, (value.get(id)! / sum) * (1 - rest));
  }
  return out;
}
