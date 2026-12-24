import type { Faction, Unit } from '../types';
import type { V2 } from '../vec';
import type { World } from '../world';
import { COMMAND6_AB, type BattleGroup, type GroupKind, type GroupTask } from './contracts';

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
 * `members` is the truth; the unit -> group index is derived from it. It reads nothing of the old Front. It keeps no
 * time constants: a unit moves group on an EVENT (it arrived, its group fell under `mergeBelow`), never because time
 * has passed. Runs only when COMMAND6_AB.on.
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
  list: BattleGroup[];
}

export const GROUPS = {
  /** Full establishment by unit type. A type not listed for the kind counts under `other`. */
  establishment: {
    infantry: { infantry: 9, mg: 2, at_gun: 2, mortar: 2, engineer: 1 },
    armour: { tank: 6 },
    artillery: { howitzer: 4 },
    guard: { fixed: 12 },
  } as Record<GroupKind, Record<string, number>>,
  /** Unit types that count as another in the establishment. */
  countsAs: { motor_inf: 'infantry', recon: 'infantry', light_tank: 'tank', medium_tank: 'tank', heavy_tank: 'tank' } as Record<string, string>,
  /** The types a group of the kind is FORMED of: one of them with no group to go to founds a new group; the others are attached to the nearest group. */
  core: { infantry: ['infantry'], armour: ['tank'], artillery: ['howitzer'], guard: ['fixed'] } as Record<GroupKind, string[]>,
  /** A new unit joins a group only within this of its centre (m); a core unit beyond it founds a group. */
  reachM: 1500,
  /** Distance that weighs as much as one whole establishment gap in the choice of the group (m). */
  gapM: 1200,
  /** A group under this share of its establishment is a remnant: it merges into the nearest of its kind that has room, within `reachM`. */
  mergeBelow: 0.34,
  /** Room: the two together are at most this share of one establishment. */
  mergeRoom: 1.0,
};

const KINDS: readonly GroupKind[] = ['infantry', 'armour', 'artillery', 'guard'];
const NO_GROUPS: readonly BattleGroup[] = [];

/** Is `u` a field unit (in a group)? */
export const fieldUnit = (u: Unit): boolean => u.hp > 0 && u.def.role === 'combat';

/** The establishment slot of a unit: `fixed` for a fixed weapon or a fort's garrison, else its type. */
export function slotOf(u: Unit): string {
  if (u.fixed) return 'fixed';
  return GROUPS.countsAs[u.def.id] ?? u.def.id;
}
export function kindOf(u: Unit): GroupKind {
  const s = slotOf(u);
  return s === 'fixed' ? 'guard' : s === 'tank' ? 'armour' : s === 'howitzer' ? 'artillery' : 'infantry';
}
const full = (kind: GroupKind): number => Object.values(GROUPS.establishment[kind]).reduce((a, b) => a + b, 0);

function registerOf(f: Faction): GroupRegister {
  return (f.groups ??= { seq: 1, taskSeq: 1, named: { infantry: 0, armour: 0, artillery: 0, guard: 0 }, rev: 0, list: [] });
}

// ---------------------------------------------------------------- the index (derived, not saved)

interface Index { key: string; byUnit: Map<number, BattleGroup>; byId: Map<number, BattleGroup> }
const indexes = new WeakMap<World, Index>();
function indexOf(world: World): Index {
  let key = '';
  for (const f of world.factions) key += `${f.groups?.rev ?? -1}:${f.groups?.list.length ?? 0},`;
  let ix = indexes.get(world);
  if (ix && ix.key === key) return ix;
  ix = { key, byUnit: new Map(), byId: new Map() };
  for (const f of world.factions) for (const g of f.groups?.list ?? []) {
    ix.byId.set(g.id, g);
    for (const id of g.members) ix.byUnit.set(id, g);
  }
  indexes.set(world, ix);
  return ix;
}

/** The battle groups of `owner` (empty while COMMAND6_AB is off or before the first think). */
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
  group.task = { ...task, id, revision: same ? group.task!.revision + 1 : 0, area: { a: { ...task.area.a }, b: { ...task.area.b }, depthM: task.area.depthM }, axis: task.axis?.map((p) => ({ ...p })) };
  if (!same) { group.state = 'gathering'; group.reason = 'group.newTask'; group.stateAt = world.time; }
}

// ---------------------------------------------------------------- the register's own work

const d2 = (a: V2, b: V2): number => Math.hypot(a.x - b.x, a.z - b.z);

function found(world: World, f: Faction, reg: GroupRegister, kind: GroupKind, at: V2): BattleGroup {
  const n = ++reg.named[kind];
  // (the name is a token, unique on its side for the whole game; the UI writes it in the player's language: groupName)
  const g: BattleGroup = { id: reg.seq++ * 16 + f.id, owner: f.id, kind, name: `${kind}:${n}`, members: [], task: null, state: 'gathering', reason: 'group.formed', stateAt: world.time, centre: { ...at }, strength: 0 };
  reg.list.push(g);
  return g;
}

interface Tally { g: BattleGroup; have: Record<string, number>; n: number }

/**
 * One look at the side's register: the dead and the lost leave, every field unit without a group gets one, remnants
 * merge, centres and strengths are brought up to date. Deterministic (units by id, groups by id). Call it once a
 * second or at every HQ think; twice in a row changes nothing.
 */
export function thinkGroups(world: World, f: Faction): void {
  if (!COMMAND6_AB.on || !f.alive) return;
  const reg = registerOf(f);
  const mine = world.unitsOf(f.id);
  const alive = new Map<number, Unit>();
  for (const u of mine) if (fieldUnit(u)) alive.set(u.id, u);
  // 1. who is still there (dead, surrendered, evacuated, captured: gone from the roll), and who has no group
  const grouped = new Set<number>();
  const tallies: Tally[] = [];
  for (const g of reg.list) {
    const keep: number[] = [];
    const have: Record<string, number> = {};
    for (const id of g.members) {
      const u = alive.get(id);
      // (a unit whose kind no longer fits, a gun that was made a fixed weapon: it leaves and is placed anew below)
      if (!u || grouped.has(id) || kindOf(u) !== g.kind) continue;
      keep.push(id);
      grouped.add(id);
      const s = slotOf(u);
      have[s] = (have[s] ?? 0) + 1;
    }
    if (keep.length !== g.members.length) { g.members = keep; reg.rev++; }
    tallies.push({ g, have, n: keep.length });
  }
  // 2. the new: to the group of their kind that needs them most
  const fresh: Unit[] = [];
  for (const u of alive.values()) if (!grouped.has(u.id)) fresh.push(u);
  fresh.sort((a, b) => a.id - b.id);
  for (const u of fresh) {
    const kind = kindOf(u);
    const slot = slotOf(u);
    const est = GROUPS.establishment[kind];
    let best: Tally | null = null;
    let bestScore = -Infinity;
    for (const t of tallies) {
      if (t.g.kind !== kind) continue;
      const dist = t.n === 0 ? 0 : d2(t.g.centre, u.pos);
      if (dist > GROUPS.reachM) continue;
      const gap = ((est[slot] ?? 0) - (t.have[slot] ?? 0)) / Math.max(1, est[slot] ?? 1);
      // (a core unit goes only where its slot is short; an attached weapon may go over the establishment of the nearest group)
      if (gap <= 0 && GROUPS.core[kind].includes(slot)) continue;
      const score = gap - dist / GROUPS.gapM;
      if (score > bestScore) { bestScore = score; best = t; }
    }
    if (!best) {
      // (nobody in reach has room: it founds a group; an attached weapon far from every group of its kind too, so that it is never without one)
      const g = found(world, f, reg, kind, u.pos);
      best = { g, have: {}, n: 0 };
      tallies.push(best);
    }
    if (best.n === 0) best.g.centre = { ...u.pos };
    best.g.members.push(u.id);
    best.have[slot] = (best.have[slot] ?? 0) + 1;
    best.n++;
    reg.rev++;
  }
  // 3. centres and strengths
  for (const t of tallies) refresh(t.g, alive);
  // 4. remnants merge into the nearest of their kind that has room; a group with nobody left ends
  for (const t of [...tallies].sort((a, b) => a.g.id - b.g.id)) {
    if (t.n === 0 || t.n >= full(t.g.kind) * GROUPS.mergeBelow) continue;
    let into: Tally | null = null;
    let near = GROUPS.reachM;
    for (const o of tallies) {
      if (o === t || o.n === 0 || o.g.kind !== t.g.kind || o.n + t.n > full(t.g.kind) * GROUPS.mergeRoom) continue;
      const dist = d2(o.g.centre, t.g.centre);
      if (dist < near || (dist === near && into && o.g.id < into.g.id)) { near = dist; into = o; }
    }
    if (!into) continue;
    // (the larger keeps its name and its task; the remnant's task ends with it)
    const [from, to] = into.n >= t.n ? [t, into] : [into, t];
    to.g.members = [...to.g.members, ...from.g.members].sort((a, b) => a - b);
    for (const k of Object.keys(from.have)) to.have[k] = (to.have[k] ?? 0) + from.have[k];
    to.n += from.n;
    from.g.members = [];
    from.n = 0;
    reg.rev++;
    refresh(to.g, alive);
  }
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

/** The parts of a group's name for the UI (`group.name.<kind>` with {n}). */
export function nameParts(g: BattleGroup): { kind: GroupKind; n: number } {
  const [kind, n] = g.name.split(':');
  return { kind: (KINDS as readonly string[]).includes(kind) ? (kind as GroupKind) : g.kind, n: Number(n) || 0 };
}
