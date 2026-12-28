import type { Faction, Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { openingBody } from '../openingBodies';
import type { BattleGroup, GroupKind, GroupTask } from './contracts';
import { batteryKind } from './contracts';

/**
 * 6.0 THE REGISTER OF BATTLE GROUPS (docs/ARCHITECTURE_6.md 3.1, section 5).
 *
 * Every living field unit of a side is in exactly ONE battle group from its arrival to its end: there is no
 * "unassigned". A group is a standing body (about nine rifle squads with their own MGs, AT guns, mortars and
 * engineers; tanks, guns and fixed garrisons in groups of their own kind). Units change group rarely, and only here:
 * a new unit goes to the group that needs it most, the remnant of a group merges into a neighbour. Groups change TASK
 * (setTask); they do not trade units.
 *
 * The register is plain data on the faction (`Faction.groups`): it travels in the snapshot, which is the save game.
 * `members` is the truth; the unit -> group index is derived from it. It keeps no
 * time constants: a unit moves group on an EVENT (it arrived, its group fell under `mergeBelow`), never because time
 * has passed.
 *
 * FIELD UNIT: a living unit of role `combat` (squads, crews, tanks, engineers, scouts). Supply trucks, commanders and
 * trains are not in groups (supply is proposed per group, not built: see the hand-back).
 */
export interface GroupRegister {
  /** Next group id, next task id, the count of names given per kind. */
  seq: number;
  taskSeq: number;
  named: Record<GroupKind, number>;
  /** Counts up with every change of membership (the index is rebuilt from it). */
  rev: number;
  /** The guard group of each place (place id -> group id). */
  guardOf?: Record<string, number>;
  /** The player's drawn command each group is bound to (group id -> arrow or line): groups/playerOrders.ts. */
  bound?: Record<number, { kind: 'arrow' | 'line'; id: number; level: 0 | 1 | 2 | 3 }>;
  /** The commanders (groupCommanders.ts): how many were alive at the last look, and when the replacements are due. */
  staff?: { seen: number; due: number[] };
  list: BattleGroup[];
}

export const GROUPS = {
  /** Full establishment by unit type. A type not listed for the kind counts under `other`. */
  establishment: {
    infantry: { infantry: 9, mg: 2, at_gun: 2, mortar: 2, engineer: 1, aa_gun: 1 },
    armour: { tank: 6 },
    raiders: { tank: 6 },
    artillery: { howitzer: 4 },
    salvo: { salvo_launcher: 3 },
    tactical: { tactical_launcher: 1 },
    missile: { missile_launcher: 1 },
    guard: { fixed: 12 },
  } as Record<GroupKind, Record<string, number>>,
  /** Unit types that count as another in the establishment. */
  countsAs: { motor_inf: 'infantry', recon: 'infantry', light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank' } as Record<string, string>,
  /** The types a group of the kind is FORMED of: one of them with no group to go to founds a new group; the others are attached to the nearest group. */
  core: { infantry: ['infantry'], armour: ['tank'], raiders: ['tank'], artillery: ['howitzer'], salvo: ['salvo_launcher'], tactical: ['tactical_launcher'], missile: ['missile_launcher'], guard: ['fixed'] } as Record<GroupKind, string[]>,
  /** Who may be in the raiding group: the fast types only. */
  raiderTypes: ['light_tank'] as readonly string[],
  /** Two remnants farther apart than this do not merge (m). */
  reachM: 1500,
  /** Distance that weighs as much as one whole establishment gap in the choice of the group (m). */
  gapM: 1200,
  /** A group with fewer core units than this share of its core establishment is a remnant: it merges into the nearest of its kind that has room, within `reachM`. */
  mergeBelow: 0.34,
  /** Room: the core units of the two together are at most this share of the core establishment. */
  mergeRoom: 1.25,
};

const KINDS: readonly GroupKind[] = ['infantry', 'armour', 'raiders', 'artillery', 'salvo', 'tactical', 'missile', 'guard'];
const NO_GROUPS: readonly BattleGroup[] = [];

/** A battery of rockets or a missile truck (salvoPlan.ts): in none of the plan's counts. */
export const isBattery = (g: BattleGroup): boolean => batteryKind(g.kind);

/** Is `u` a field unit (in a group)? */
export const fieldUnit = (u: Unit): boolean => u.hp > 0 && u.def.role === 'combat';

/** The establishment slot of a unit: `fixed` for a fixed weapon or a fort's garrison, else its type. */
export function slotOf(u: Unit): string {
  if (u.fixed) return 'fixed';
  return slotOfType(u.def.id);
}
/** The slot a unit type fills. */
export const slotOfType = (id: string): string => GROUPS.countsAs[id] ?? id;
/** Whose establishment a slot belongs to (the raiders are made of tanks, and are asked for by name). A type nobody has a slot for is an error, not a rifle squad. */
export function kindOfSlot(slot: string): GroupKind {
  for (const k of KINDS) if (k !== 'raiders' && slot in GROUPS.establishment[k]) return k;
  throw new Error(`battleGroups: no establishment has a slot for '${slot}'`);
}
export const kindOf = (u: Unit): GroupKind => kindOfSlot(slotOf(u));
/** Is `u` of the sort a group of `kind` is made of? */
export const belongs = (u: Unit, kind: GroupKind): boolean => (kind === 'raiders' ? !u.fixed && GROUPS.raiderTypes.includes(u.def.id) : kindOf(u) === kind);
/** The full establishment of a group of `kind` (units). */
export const establishmentOf = (kind: GroupKind): number => full(kind);
const full = (kind: GroupKind): number => Object.values(GROUPS.establishment[kind]).reduce((a, b) => a + b, 0);

export function registerOf(f: Faction): GroupRegister {
  return (f.groups ??= { seq: 1, taskSeq: 1, named: { infantry: 0, armour: 0, raiders: 0, artillery: 0, salvo: 0, tactical: 0, missile: 0, guard: 0 }, rev: 0, list: [] });
}

// ---------------------------------------------------------------- the index (derived, not saved)

interface Index { key: string; lists: (BattleGroup[] | undefined)[]; byUnit: Map<number, BattleGroup>; byId: Map<number, BattleGroup> }
const indexes = new WeakMap<World, Index>();
/**
 * (The index holds the group OBJECTS: it is good for the lists it was built from, with their revision. A snapshot
 * (snapshot.ts: Object.assign on the faction) or a loaded game puts a new register with the same revision and length
 * in their place; an index keyed by revision and length alone then gave the UI the groups of the old one, with their
 * old task and state: tests/battleGroups60 "a register put in place by a snapshot".)
 */
function indexOf(world: World): Index {
  let key = '';
  for (const f of world.factions) key += `${f.groups?.rev ?? -1}:${f.groups?.list.length ?? 0},`;
  let ix = indexes.get(world);
  if (ix && ix.key === key && world.factions.every((f, i) => ix!.lists[i] === f.groups?.list && (f.groups?.list.length ? ix!.byId.get(f.groups.list[0].id) === f.groups.list[0] : true))) return ix;
  ix = { key, lists: world.factions.map((f) => f.groups?.list), byUnit: new Map(), byId: new Map() };
  for (const f of world.factions) for (const g of f.groups?.list ?? []) {
    ix.byId.set(g.id, g);
    for (const id of g.members) ix.byUnit.set(id, g);
  }
  indexes.set(world, ix);
  return ix;
}

/** The battle groups of `owner` (empty before the first think). */
export function groupsOf(world: World, owner: number): readonly BattleGroup[] {
  return world.factions[owner]?.groups?.list ?? NO_GROUPS;
}
/** The group `unit` is in (undefined: not a field unit, or not yet thought of this second). */
export function groupOf(world: World, unit: Unit | number): BattleGroup | undefined {
  return indexOf(world).byUnit.get(typeof unit === 'number' ? unit : unit.id);
}
/** Group ids are unique over all sides. */
export function groupById(world: World, id: number): BattleGroup | undefined {
  return indexOf(world).byId.get(id);
}

/**
 * Give `group` a task (null: none). The task gets an id when it has none; the same task given again with changes
 * counts its `revision` up (units and executors compare the revision, not coordinates). The state goes to
 * `gathering` with the reason `group.newTask`: the executor takes it from there.
 */
export function setTask(world: World, group: BattleGroup, task: (Omit<GroupTask, 'id' | 'revision'> & { id?: number; revision?: number }) | null): void {
  const reg = registerOf(world.factions[group.owner]);
  if (!task) { group.task = null; group.state = 'gathering'; group.reason = 'group.noTask'; group.stateAt = world.time; return; }
  const same = task.id !== undefined && group.task?.id === task.id;
  // (ids are unique over all sides: the owner is in the low digits)
  const id = task.id ?? reg.taskSeq++ * 16 + group.owner;
  group.task = { ...task, id, revision: same ? group.task!.revision + 1 : 0, area: { a: { ...task.area.a }, b: { ...task.area.b }, depthM: task.area.depthM }, ...(task.at ? { at: { ...task.at } } : {}), axis: task.axis?.map((p) => ({ ...p })) };
  if (!same) { group.state = 'gathering'; group.reason = 'group.newTask'; group.stateAt = world.time; }
}

/** What the player ordered `g` to do: its task and the drawn command it is bound to; null: nothing of his. */
const hisOrder = (reg: GroupRegister, g: BattleGroup): { task: GroupTask; bound: NonNullable<GroupRegister['bound']>[number] | undefined } | null => (g.task?.byPlayer ? { task: g.task, bound: reg.bound?.[g.id] } : null);
/** May the two become one? Not when the player gave them different tasks (two groups on the same arrow or line have the same). */
function mayMerge(reg: GroupRegister, a: BattleGroup, b: BattleGroup): boolean {
  const p = hisOrder(reg, a);
  const q = hisOrder(reg, b);
  return !p || !q || (!!p.bound && !!q.bound && p.bound.kind === q.bound.kind && p.bound.id === q.bound.id);
}

// ---------------------------------------------------------------- the register's own work

const d2 = (a: V2, b: V2): number => Math.hypot(a.x - b.x, a.z - b.z);

function found(world: World, f: Faction, reg: GroupRegister, kind: GroupKind, at: V2): BattleGroup {
  const n = (reg.named[kind] = (reg.named[kind] ?? 0) + 1); // (a register from before the raiders has no count of them)
  // (the name is a token, unique on its side for the whole game; the UI writes it in the player's language: groupName)
  const g: BattleGroup = {
    id: reg.seq++ * 16 + f.id, owner: f.id, kind, name: `${kind}:${n}`, members: [], task: null, state: 'gathering', reason: 'group.formed', stateAt: world.time,
    centre: { ...at }, strength: 0, have: {}, refill: 1, merged: [],
  };
  reg.list.push(g);
  return g;
}

/** Core units a group has, and its core establishment. */
const coreHave = (g: BattleGroup): number => GROUPS.core[g.kind].reduce((a, s) => a + (g.have[s] ?? 0), 0);
export const coreFull = (kind: GroupKind): number => GROUPS.core[kind].reduce((a, s) => a + (GROUPS.establishment[kind][s] ?? 0), 0);
/** Bodies `n` core units are dealt into: as many as establishments they fill, and none above establishment x mergeRoom. */
export const bodiesOf = (kind: GroupKind, n: number): number => Math.max(1, Math.round(n / coreFull(kind)), Math.ceil(n / (coreFull(kind) * GROUPS.mergeRoom)));

function join(reg: GroupRegister, g: BattleGroup, u: Unit): void {
  if (g.members.length === 0) g.centre = { ...u.pos };
  g.members.push(u.id);
  const s = slotOf(u);
  g.have[s] = (g.have[s] ?? 0) + 1;
  reg.rev++;
}

/** The place a fixed weapon guards: the nearest place of the map (its id). */
function guardPlace(world: World, u: Unit): string {
  let best = '';
  let near = Infinity;
  for (const p of world.places) { const dist = d2(p.pos, u.pos); if (dist < near || (dist === near && p.id < best)) { near = dist; best = p.id; } }
  return best;
}

/**
 * THE FIRST DEAL (the register is empty: the start of a game, or the switch-over): the core units of each kind are
 * dealt into bodies of NEIGHBOURS of equal size, not in the order they were made. A gathering (units linked by steps
 * of `gapM`) is cut into equal bodies; the seed of a body is the unit farthest from the capital that has none yet, and
 * its nearest neighbours join it. The attached weapons then go each to the nearest body that lacks one of its sort
 * (the nearest pair first, every body its first before any its second); what is over after that goes by the usual rule.
 */
function firstDeal(world: World, f: Faction, reg: GroupRegister, fresh: readonly Unit[]): Set<number> {
  const dealt = new Set<number>();
  const hq = world.hqPos(f.id);
  for (const kind of KINDS) {
    if (kind === 'guard') continue;
    const left = new Set(fresh.filter((u) => kindOf(u) === kind && GROUPS.core[kind].includes(slotOf(u))));
    const made: BattleGroup[] = [];
    // (the bodies the opening stood on ground of their own are the groups: cut anew, two of them shared ground)
    const stood = new Map<string, Unit[]>();
    for (const u of left) { const b = openingBody(u); if (b) stood.set(b, [...(stood.get(b) ?? []), u]); }
    const byBody = new Map<string, BattleGroup>();
    for (const [body, us] of stood) {
      const g = found(world, f, reg, kind, { x: us.reduce((n, u) => n + u.pos.x, 0) / us.length, z: us.reduce((n, u) => n + u.pos.z, 0) / us.length });
      for (const u of us.sort((p, q) => p.id - q.id)) { join(reg, g, u); dealt.add(u.id); left.delete(u); }
      made.push(g);
      byBody.set(body, g);
    }
    while (left.size > 0) {
      // a gathering: everybody linked to the first one left by steps of no more than `gapM`
      let first: Unit | null = null;
      for (const u of left) if (!first || u.id < first.id) first = u;
      let pool: Unit[] = [first!];
      left.delete(first!);
      for (let i = 0; i < pool.length; i++) for (const u of left) if (d2(u.pos, pool[i].pos) <= GROUPS.gapM) { pool.push(u); left.delete(u); }
      // (as many bodies as establishments it fills, and none above establishment x mergeRoom: the merging rule would not make one)
      let bodies = bodiesOf(kind, pool.length);
      while (pool.length > 0) {
        const want = Math.ceil(pool.length / bodies);
        let seed = pool[0];
        for (const u of pool) { const a = d2(u.pos, hq); const b = d2(seed.pos, hq); if (a > b || (a === b && u.id < seed.id)) seed = u; }
        const near = pool.filter((u) => u !== seed).sort((a, b) => d2(a.pos, seed.pos) - d2(b.pos, seed.pos) || a.id - b.id).slice(0, want - 1);
        const g = found(world, f, reg, kind, seed.pos);
        for (const u of [seed, ...near].sort((a, b) => a.id - b.id)) { join(reg, g, u); dealt.add(u.id); }
        pool = pool.filter((u) => !dealt.has(u.id));
        bodies = Math.max(1, bodies - 1);
        made.push(g);
      }
    }
    // The attached weapons: each to the body NEAREST to it that still lacks one of its sort, the nearest pair first.
    // (By the usual rule, the largest gap first and unit by unit, the last machine gun of a long line went to the one
    // body still without, 510 m away at the other end: a group's supply and its executor both take the group for a body
    // that stands together. Lab supply-sustained-mixed.)
    const est = GROUPS.establishment[kind];
    for (const g of made) { let x = 0; let z = 0; for (const id of g.members) { const m = world.units.get(id)!; x += m.pos.x; z += m.pos.z; } g.centre = { x: x / g.members.length, z: z / g.members.length }; }
    const pairs: { u: Unit; g: BattleGroup; d: number }[] = [];
    for (const u of fresh) if (kindOf(u) === kind && !dealt.has(u.id) && (est[slotOf(u)] ?? 0) > 0) for (const g of made) pairs.push({ u, g, d: d2(u.pos, g.centre) });
    pairs.sort((p, q) => p.d - q.d || p.u.id - q.u.id || p.g.id - q.g.id);
    // (in rounds: every body its first of a sort before any gets its second, so that each has its share)
    const got = new Map<string, number>();
    // (who was stood with a body is that body's)
    for (const u of fresh) {
      const g = dealt.has(u.id) || kindOf(u) !== kind ? undefined : byBody.get(openingBody(u));
      if (!g) continue;
      got.set(`${g.id}:${slotOf(u)}`, (got.get(`${g.id}:${slotOf(u)}`) ?? 0) + 1);
      join(reg, g, u);
      dealt.add(u.id);
    }
    const rounds = Math.max(0, ...Object.values(est));
    for (let r = 1; r <= rounds; r++) for (const { u, g } of pairs) {
      if (dealt.has(u.id)) continue;
      const k = `${g.id}:${slotOf(u)}`;
      const n = got.get(k) ?? 0;
      if (n >= Math.min(r, est[slotOf(u)])) continue;
      got.set(k, n + 1);
      join(reg, g, u);
      dealt.add(u.id);
    }
  }
  return dealt;
}

/**
 * THE GROUP A NEW UNIT GOES TO: the neediest of its kind WHEREVER IT STANDS (far ones are reached by truck, liftRide.ts); the way counts
 * against the gap, but no distance shuts a group out. (Beyond 1,500 m from the gate a thinned group got nobody while the new squads founded
 * new groups at the capital.) Null: nobody has room for a core unit, or there is no group of the kind.
 */
export function neediest(list: readonly BattleGroup[], kind: GroupKind, slot: string, at: V2): BattleGroup | null {
  const est = GROUPS.establishment[kind][slot] ?? 0;
  let best: BattleGroup | null = null;
  let top = -Infinity;
  for (const g of list) {
    if (g.kind !== kind || g.state === 'cut' || (g.sea && g.sea.stage !== 'port' && g.sea.stage !== 'gather')) continue; // (who is cut off, or over the sea, cannot be reached)
    const gap = (est - (g.have[slot] ?? 0)) / Math.max(1, est);
    // (a core unit goes only where its slot is short; an attached weapon goes over an establishment only when every group has its own)
    if (gap <= 0 && GROUPS.core[kind].includes(slot)) continue;
    // (the force plan's weight: the group it wants filled first counts its gap for more; 0: nobody while another can take them.)
    const score = gap * g.refill - (g.members.length === 0 ? 0 : d2(g.centre, at)) / GROUPS.gapM - (gap <= 0 ? 1e3 : 0) - (g.refill <= 0 ? 1e6 : 0);
    if (score > top || (score === top && best !== null && g.id < best.id)) { top = score; best = g; }
  }
  return best;
}

/** The group a new unit of type `id` goes to. THE RAIDERS AT HOME are filled first with what they are made of; while they are out nobody is sent after them. */
export function groupFor(list: readonly BattleGroup[], id: string, kind: GroupKind, slot: string, at: V2): BattleGroup | null {
  const r = kind === 'armour' && GROUPS.raiderTypes.includes(id) ? neediest(list.filter((g) => g.kind === 'raiders' && g.task?.kind !== 'raid'), 'raiders', slot, at) : null;
  return r ?? neediest(list, kind, slot, at);
}

/** Take `units` of side `f` out of their groups into `to`, or into a new group of `kind` (raiders.ts, and seaLift.ts for those a ship leaves behind: nobody else moves units between groups that live). */
export function regroup(world: World, f: Faction, units: readonly Unit[], kind: GroupKind, to?: BattleGroup): BattleGroup {
  const reg = registerOf(f);
  const ids = new Set(units.map((u) => u.id));
  const from = reg.list.filter((g) => g.members.some((id) => ids.has(id)));
  for (const g of from) {
    for (const u of units) if (g.members.includes(u.id)) g.have[slotOf(u)] = Math.max(0, (g.have[slotOf(u)] ?? 0) - 1);
    g.members = g.members.filter((id) => !ids.has(id));
  }
  const g = to ?? found(world, f, reg, kind, units[0].pos);
  for (const u of units) join(reg, g, u);
  const alive = new Map(world.unitsOf(f.id).filter(fieldUnit).map((u) => [u.id, u]));
  for (const x of [...from, g]) refresh(x, alive);
  reg.list = reg.list.filter((x) => x.members.length > 0);
  return g;
}

/**
 * One look at the side's register: the dead and the lost leave, every field unit without a group gets one, remnants
 * merge, centres and strengths are brought up to date. Deterministic (units by id, groups by id). Call it once a
 * second or at every HQ think; twice in a row changes nothing.
 */
export function thinkGroups(world: World, f: Faction): void {
  if (!f.alive) return;
  const reg = registerOf(f);
  const mine = world.unitsOf(f.id);
  const alive = new Map<number, Unit>();
  // (the world's roll of the side, and the unit's own word: one that changed sides is no longer ours even while the roll still has it; nor is one taken off the map)
  for (const u of mine) if (fieldUnit(u) && u.owner === f.id && world.units.get(u.id) === u) alive.set(u.id, u);
  // 1. who is still there (dead, surrendered, evacuated, captured: gone from the roll), and who has no group
  const grouped = new Set<number>();
  for (const g of reg.list) {
    const keep: number[] = [];
    const have: Record<string, number> = {};
    for (const id of g.members) {
      const u = alive.get(id);
      // (a unit whose kind no longer fits, a gun that was made a fixed weapon: it leaves and is placed anew below)
      if (!u || grouped.has(id) || !belongs(u, g.kind)) continue;
      keep.push(id);
      grouped.add(id);
      const s = slotOf(u);
      have[s] = (have[s] ?? 0) + 1;
    }
    if (keep.length !== g.members.length) { g.members = keep; reg.rev++; }
    g.have = have;
  }
  // 2. the new: to the group of their kind that needs them most
  let fresh: Unit[] = [];
  for (const u of alive.values()) if (!grouped.has(u.id)) fresh.push(u);
  fresh.sort((a, b) => a.id - b.id);
  if (reg.list.length === 0 && fresh.length > 0) { const dealt = firstDeal(world, f, reg, fresh); fresh = fresh.filter((u) => !dealt.has(u.id)); for (const g of reg.list) refresh(g, alive); }
  for (const u of fresh) {
    const kind = kindOf(u);
    const slot = slotOf(u);
    if (kind === 'guard') {
      // a fixed weapon belongs to the guard of the place it stands nearest to
      const place = guardPlace(world, u);
      const guards = (reg.guardOf ??= {});
      let g = reg.list.find((x) => x.id === guards[place]);
      if (!g) { g = found(world, f, reg, 'guard', u.pos); guards[place] = g.id; }
      join(reg, g, u);
      continue;
    }
    // (nobody has room: it founds a group; an attached weapon with no group of its kind too, so that it is never without one)
    join(reg, groupFor(reg.list, u.def.id, kind, slot, u.pos) ?? found(world, f, reg, kind, u.pos), u);
  }
  // 3. centres and strengths
  for (const g of reg.list) refresh(g, alive);
  // 4. remnants merge into the nearest of their kind that has room; a group with nobody left ends
  for (const t of [...reg.list].sort((a, b) => a.id - b.id)) {
    // (… and TWO THAT BOTH REFIT become one: neither is planned with, together they may be)
    const refits = f.forcePlan?.refit ?? {};
    const remnant = coreHave(t) < coreFull(t.kind) * GROUPS.mergeBelow;
    if (t.kind === 'guard' || t.kind === 'raiders' || t.sea || t.members.length === 0 || (!remnant && !refits[t.id])) continue;
    let into: BattleGroup | null = null;
    let near = GROUPS.reachM;
    for (const o of reg.list) {
      if (o === t || o.sea || o.members.length === 0 || o.kind !== t.kind || (!remnant && !refits[o.id]) || !mayMerge(reg, o, t) || coreHave(o) + coreHave(t) > coreFull(t.kind) * GROUPS.mergeRoom) continue;
      const dist = d2(o.centre, t.centre);
      if (dist < near || (dist === near && into !== null && o.id < into.id)) { near = dist; into = o; }
    }
    if (!into) continue;
    // (the larger keeps its name and its task; the remnant's task ends with it, and the plan is told: `merged`. But THE
    // PLAYER'S TASK OUTRANKS the HQ's: when only the smaller has one, the merged body goes on with it and stays under his
    // arrow or line)
    const [from, to] = into.members.length >= t.members.length ? [t, into] : [into, t];
    to.members = [...to.members, ...from.members].sort((a, b) => a - b);
    for (const k of Object.keys(from.have)) to.have[k] = (to.have[k] ?? 0) + from.have[k];
    to.merged = [...to.merged, from.id, ...from.merged];
    const his = hisOrder(reg, from);
    if (his && !to.task?.byPlayer) {
      setTask(world, to, his.task);
      if (his.bound) (reg.bound ??= {})[to.id] = his.bound;
    }
    if (reg.bound) delete reg.bound[from.id];
    from.task = null; // (handed on, or the same command's: not an order that ended)
    from.members = [];
    from.have = {};
    reg.rev++;
    refresh(to, alive);
  }
  // (a group that is gone takes an order of the player's with it: he is told. An arrow tells its own end: playerOrders.ts)
  for (const g of reg.list) if (g.members.length === 0 && g.task?.byPlayer && reg.bound?.[g.id]?.kind !== 'arrow') world.note(f.id, 'log.groupOrderLost', { group: g.name, x: Math.round(g.centre.x), z: Math.round(g.centre.z) }, 'warn');
  if (reg.list.some((g) => g.members.length === 0)) { reg.list = reg.list.filter((g) => g.members.length > 0); reg.rev++; }
}

function refresh(g: BattleGroup, alive: ReadonlyMap<number, Unit>): void {
  let x = 0;
  let z = 0;
  let hp = 0;
  let n = 0;
  for (const id of g.members) {
    const u = alive.get(id);
    if (!u) continue;
    x += u.pos.x; z += u.pos.z; n++;
    hp += u.hp / Math.max(1, u.def.maxHp);
  }
  if (n > 0) g.centre = { x: x / n, z: z / n };
  g.strength = hp / full(g.kind);
}

/** The whole register of every side (tests, the lab): every field unit in exactly one group? Returns the faults. */
export function auditGroups(world: World): string[] {
  const out: string[] = [];
  for (const f of world.factions) {
    if (!f.alive || !f.groups) continue;
    const seen = new Map<number, number>();
    for (const g of f.groups.list) for (const id of g.members) {
      if (seen.has(id)) out.push(`unit ${id} in groups ${seen.get(id)} and ${g.id}`);
      seen.set(id, g.id);
      const u = world.units.get(id);
      if (!u || !fieldUnit(u) || u.owner !== f.id) out.push(`group ${g.id} holds ${id}, not a field unit of its side`);
    }
    for (const u of world.unitsOf(f.id)) if (fieldUnit(u) && !seen.has(u.id)) out.push(`unit ${u.id} has no group`);
  }
  return out;
}

/** The register as numbers, for state hashes (simhash, the recorder): ids, kinds' sizes, members, tasks. */
export function groupsHash(world: World, mix: (v: number) => void): void {
  const str = (t: string | undefined): void => { if (t === undefined) { mix(-1); return; } mix(t.length); for (let i = 0; i < t.length; i++) mix(t.charCodeAt(i)); };
  const pt = (p: { x: number; z: number } | undefined): void => { mix(p ? Math.round(p.x * 100) : -1); mix(p ? Math.round(p.z * 100) : -1); };
  for (const f of world.factions) {
    const reg = f.groups;
    if (!reg) continue;
    mix(reg.seq); mix(reg.taskSeq); mix(reg.rev);
    for (const g of reg.list) {
      mix(g.id); mix(g.members.length); for (const id of g.members) mix(id);
      const t = g.task;
      mix(t ? t.id * 64 + t.revision : -1); mix(g.refill);
      if (t) { str(t.kind); mix(t.level); mix(t.byPlayer ? 1 : 0); mix(t.opId ?? -1); pt(t.area.a); pt(t.area.b); }
      // the layers above and below the register: what the group reports, where its executor is, who leads it, whose command it is under
      str(g.sea?.stage); str(g.state); str(g.reason); mix(Math.round(g.stateAt * 100)); pt(g.centre); mix(Math.round(g.strength * 1000)); mix(g.commanderId ?? -1);
      str(g.exec?.phase); mix(g.exec ? g.exec.taskId * 64 + g.exec.revision : -1); mix(g.exec?.leg ?? -1);
      const b = reg.bound?.[g.id];
      mix(b ? b.id * 8 + b.level * 2 + (b.kind === 'arrow' ? 1 : 0) : -1);
    }
    // the force plan's commitment (forcePlan.ts PlanMemory)
    const op = f.forcePlan?.op;
    mix(f.forcePlan?.seq ?? -1); mix(op ? op.option.id : -1); str(op?.phase); str(op?.option.kind); pt(op?.option.entry);
  }
  // what each member was given (Unit.order6)
  for (const u of world.aliveUnits) {
    const o = u.order6;
    if (!o) continue;
    mix(u.id); mix(o.groupId); mix(o.revision); str(o.purpose); str(o.role); pt(o.area.a); pt(o.area.b);
  }
}

/** The parts of a group's name for the UI (`group.name.<kind>` with {n}). */
export function nameParts(g: BattleGroup): { kind: GroupKind; n: number } {
  const [kind, n] = g.name.split(':');
  return { kind: (KINDS as readonly string[]).includes(kind) ? (kind as GroupKind) : g.kind, n: Number(n) || 0 };
}
