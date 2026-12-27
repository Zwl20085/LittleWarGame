import { fullValue, isCommander } from './formulas';
import { unitValue } from './strength';
import type { Faction, Unit } from './types';
import type { World } from './world';

/**
 * 6.0 HOW STRONG EACH SIDE'S ARMY IS, for who does not see all of it: the one answer for pacts, the doctrine, the directive, the investment and the
 * weaker side of a duel. What is known (knownFoes.ts) counts as it is known, the rest is guessed from what everybody can see: who holds what.
 * (The doctrine and the investment counted only who was in sight at that moment. In fog that was 2 to 28 % of the army that was there: the odds of an
 * attack were always good, and nobody ever defended or drew in.)
 */

/** What the judgement of the others' armies rests on, kept from the first second (World.tally). */
export interface ArmyTally {
  /** Per side: worth of its army at the start, every man whole. */
  start: number[];
  /** Per side: means its capital and places could have brought in so far (public: who held what), the stock at the start included. */
  means: number[];
  /** dead[side][mask]: worth it has lost of which exactly the sides in `mask` know (bit = side). */
  dead: number[][];
}

/** What a side, or the members of a pact together, know and are themselves: the measure for the others. */
export interface OwnFigures { sides: readonly number[]; /** Their armies now, every man whole. */ standing: number; /** ... and as they are. */ worth: number }

/** Of side `e`'s losses, what at least one of `sides` knows of. */
export function deadKnown(t: ArmyTally, e: number, sides: readonly number[]): number {
  const bits = sides.reduce((n, s) => n | (1 << s), 0);
  return t.dead[e].reduce((n, v, mask) => n + (mask & bits ? v : 0), 0);
}

/**
 * The army side `e` can have: what it began with, and what its means allow at the share of them that WE turned into men, less what we know it
 * has lost. Those we know of count as we know them (`seen`; `cost`: the same men whole), the others as whole as our own army is on the average:
 * who is known stands at the front and is battered, and the whole army was taken for as battered as he. Hiding does not make it smaller.
 */
export function armyGuess(t: ArmyTally, us: OwnFigures, e: number, seen: number, cost: number): number {
  const n = us.sides.length;
  const own = (k: readonly number[]): number => us.sides.reduce((a, s) => a + k[s], 0);
  const raised = us.standing + us.sides.reduce((a, s) => a + deadKnown(t, s, [s]), 0) - own(t.start);
  const share = Math.max(0, raised) / Math.max(1, own(t.means));
  const unseen = own(t.start) / n + share * t.means[e] - deadKnown(t, e, us.sides) - cost;
  return seen + Math.max(0, unseen) * (us.standing > 0 ? us.worth / us.standing : 1);
}

/** Does he count in an army's worth? */
const fights = (u: Unit): boolean => !u.fixed && u.primary !== null && !isCommander(u.def);
const whole = (u: Unit): number => fullValue(u.def);
const standing = (w: World, f: number, v: (u: Unit) => number): number => w.unitsOf(f).reduce((n, u) => n + (u.hp > 0 && fights(u) ? v(u) : 0), 0);

/** Means a minute from the capital and the places a side holds, by the public tables; what it makes of them is its own affair. */
function meansPerMin(w: World, f: number): number {
  const r = w.data.rules;
  const e = r.economy;
  const terr = r.territory;
  const k = (r.proposed_defaults.army_scale ?? 1) * (r.proposed_defaults.army_scale_income_factor ?? 1);
  let n = (e.base_income_p_per_min + e.base_income_m_per_min + e.allocated_income_per_min * (e.allocation_default[0] + e.allocation_default[1])) * (terr?.capital_income_share ?? 1);
  for (const o of w.objectives) if (o.owner === f) n += terr && o.kind ? ((terr.income_p_per_min[o.kind] ?? 0) + (terr.income_m_per_min[o.kind] ?? 0)) * k : e.node_p_per_min;
  return n;
}

/** Once a second (sim.step). Where there is no fog nobody has to guess. */
export function tallySecond(w: World): void {
  if (w.config.infoMode === 'open') return;
  const e = w.data.rules.economy;
  const t = (w.tally ??= { start: w.factions.map((f) => standing(w, f.id, whole)), means: w.factions.map(() => e.starting_p + e.starting_m), dead: w.factions.map(() => new Array<number>(1 << w.factions.length).fill(0)) });
  for (const f of w.factions) if (f.alive) t.means[f.id] += meansPerMin(w, f.id) / 60;
}

/** Before the dead leave the lists (sim.step): who has fallen, and which sides know it. */
export function tallyDead(w: World): void {
  const t = w.tally;
  if (!t) return;
  for (const u of w.aliveUnits) {
    if (u.hp > 0 || !fights(u)) continue;
    let mask = 1 << u.owner;
    for (const f of w.factions) if (w.knows(f.id, u)) mask |= 1 << f.id;
    t.dead[u.owner][mask] += whole(u);
  }
}

/**
 * What each army is worth by what `us` know together: their own as they are (they tell); the others' by armyGuess, or simply what
 * is known where there is no fog. The same reckoning makes and ends a pact: before it the sides that would join, in it the members.
 */
export function worthBy(w: World, us: readonly number[]): number[] {
  const t = w.config.infoMode === 'open' ? undefined : w.tally;
  const known: Record<string, number> = {};
  for (const s of us) { const k = w.factions[s].command.defence?.known ?? {}; for (const id in k) known[id] = Math.max(known[id] ?? 0, k[id].v); }
  const seen = w.factions.map(() => 0);
  const cost = w.factions.map(() => 0);
  for (const id in known) { const u = w.unitAlive(Number(id)); if (u && fights(u)) { seen[u.owner] += known[id]; cost[u.owner] += whole(u); } }
  const all = (v: (u: Unit) => number): number => (t ? us.reduce((n, s) => n + standing(w, s, v), 0) : 0);
  const own = { sides: us, standing: all(whole), worth: all(unitValue) };
  return w.factions.map((e) => (!e.alive ? 0 : us.includes(e.id) ? standing(w, e.id, unitValue) : t ? armyGuess(t, own, e.id, seen[e.id], cost[e.id]) : seen[e.id]));
}

/** The balance as `f` alone sees it: its own army, every hostile one, and the strongest of those. */
export interface Armies { mine: number; theirs: Map<number, number>; top: number }

export function armies(w: World, f: Faction): Armies {
  const worth = worthBy(w, [f.id]);
  const theirs = new Map<number, number>();
  for (const e of w.factions) if (e.alive && w.isHostile(f.id, e.id)) theirs.set(e.id, worth[e.id]);
  return { mine: worth[f.id], theirs, top: Math.max(0, ...theirs.values()) };
}

/** Our army against the strongest hostile one (no end of it when none is known). */
export function armyRatio(w: World, f: Faction): number {
  const a = armies(w, f);
  return a.top > 0 ? a.mine / a.top : Infinity;
}
