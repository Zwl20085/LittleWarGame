import { unitValue } from './strength';
import type { WeaponDef } from '../data/types';
import { letsRun, letsRunOn, ROUT } from './routTactics';
import { COMMAND6_AB } from './groups/contracts';
import { naming } from './groups/fireOrder';
import { namedOf } from './groups/groupExec';
import { hostileMask } from './spatial';
import { GROUP, LADDER_AB } from './squadTable';
import type { Unit } from './types';
import { dist, dist2, type V2 } from './vec';
import type { World } from './world';

/**
 * 5.2 fire groups: squads of one front (6.0 command structure: of one battle group) in contact with the same enemy, 3-4 with an MG when one is near. The base of
 * fire stays and suppresses; the assault element moves while, and only while, the target is held down. A group that
 * cannot get its target down reports `blocked` (blockedGroups: a call for guns or tanks), then goes back.
 * Squads report themselves each think (reportContact); groups are looked over once a second.
 */
export type GroupRole = 'base' | 'assault';

interface Member { readonly u: Unit; seenAt: number; foe: number; presses: boolean; group: Group | null; role: GroupRole; roleAt: number }
interface Group {
  readonly id: number;
  readonly owner: number;
  /** The front or battle group its squads belong to (bodyOf). */
  readonly body: number;
  readonly members: Member[];
  target: number;
  go: boolean;
  /** Since when a pressing group waits for suppression (null: it does not). */
  waitSince: number | null;
  coolUntil: number;
}

/** What a squad's group asks of it now. */
export interface GroupOrder { readonly role: GroupRole; readonly go: boolean; readonly blocked: boolean; readonly cooling: boolean; readonly target: Unit | null; readonly rank: number }
/** A group that cannot get on: where, against whom, since when (for artillery, tanks and the command layer). */
export interface BlockedGroup { readonly owner: number; readonly body: number; readonly pos: V2; readonly target: Unit; readonly since: number }

interface State { at: number; nextId: number; readonly members: Map<number, Member>; groups: Group[]; blocked: readonly BlockedGroup[] }
const states = new WeakMap<World, State>();
const SC: Unit[] = [];

function stateOf(world: World): State {
  let s = states.get(world);
  if (!s) states.set(world, (s = { at: -1e9, nextId: 1, members: new Map(), groups: [], blocked: [] }));
  return s;
}

/** What a fire group is formed within: the battle group, before 6.0's command structure the front. */
const bodyOf = (world: World, u: Unit): number => {
  if (!COMMAND6_AB.on) return u.frontId;
  // (the squads of an assault that hold down one named enemy are one fire group, whichever lane they are in: groups/fireOrder.ts)
  const named = naming() ? namedOf(world, u) : null;
  return named !== null ? NAMED - named : u.order6?.groupId ?? -1;
};
const NAMED = -10;
const isMg = (u: Unit): boolean => u.def.kind === 'crew';
const strength = (u: Unit): number => unitValue(u); // 6.0: the one strength estimate (strength.ts)

// ---------------------------------------------------------------- the go / hold decision

/** What enemy `e` still counts: its strength, less when it is held down, nothing when it runs or has no weapon. */
export function activeShare(e: Pick<Unit, 'routing' | 'moraleState' | 'primary'>): number {
  if (e.routing || !e.primary) return 0;
  return e.moraleState === 'pinned' ? GROUP.pinnedK : e.moraleState === 'suppressed' ? GROUP.suppressedK : 1;
}

/** May the assault element move? `down`: its target is held down; `active` of `total` enemy strength near it still fires; `own`: the group's. */
export function mayGo(going: boolean, down: boolean, active: number, total: number, own: number): boolean {
  if (!down) return false;
  if (active <= 0) return true;
  return active <= total * (going ? GROUP.stayActive : GROUP.goActive) && own >= active * GROUP.goRatio;
}

export const isDown = (e: Pick<Unit, 'routing' | 'moraleState' | 'primary'>): boolean => activeShare(e) < 1;

function decideGo(world: World, g: Group, t: Unit): boolean {
  let active = 0;
  let total = 0;
  for (const e of world.spatial.queryOwners(t.pos.x, t.pos.z, GROUP.threatM, hostileMask(world, g.owner), SC)) {
    if (e.hp <= 0 || !e.primary || dist(e.pos, t.pos) > GROUP.threatM || !world.knows(g.owner, e)) continue;
    const v = strength(e);
    total += v;
    active += v * activeShare(e);
  }
  let own = 0;
  for (const m of g.members) if (!m.u.routing) own += strength(m.u);
  return mayGo(g.go, isDown(t), active, total, own);
}

// ---------------------------------------------------------------- forming

function centre(g: Group): V2 {
  let x = 0;
  let z = 0;
  for (const m of g.members) { x += m.u.pos.x; z += m.u.pos.z; }
  return { x: x / g.members.length, z: z / g.members.length };
}

const inContact = (world: World, m: Member): boolean => m.u.hp > 0 && !m.u.routing && world.time - m.seenAt <= GROUP.contactS;

/** Members that left the fight, the front or the group's reach go; a lone squad is free to join another group. */
function prune(world: World, st: State): void {
  for (const [id, m] of st.members) if (!inContact(world, m)) { m.group?.members.splice(m.group.members.indexOf(m), 1); st.members.delete(id); }
  for (const g of st.groups) {
    // A lone squad moved to another front or battle group starts afresh there.
    if (g.members.length === 1 && bodyOf(world, g.members[0].u) !== g.body) g.members.pop()!.group = null;
    if (g.members.length < 2) continue;
    const c = centre(g);
    for (const m of [...g.members]) {
      if (g.members.length < 2 || (bodyOf(world, m.u) === g.body && dist(m.u.pos, c) <= GROUP.leaveM)) continue;
      g.members.splice(g.members.indexOf(m), 1);
      m.group = null;
    }
  }
  st.groups = st.groups.filter((g) => g.members.length > 0);
}

function fits(world: World, g: Group, m: Member): boolean {
  if (g === m.group || g.owner !== m.u.owner || g.body !== bodyOf(world, m.u) || g.members.length >= GROUP.size) return false;
  if (isMg(m.u) && g.members.filter((x) => isMg(x.u)).length >= GROUP.mgs) return false;
  const a = world.unitAlive(g.target);
  const b = world.unitAlive(m.foe);
  if (!a || !b || dist(a.pos, b.pos) > GROUP.sameEnemyM) return false;
  const reach = isMg(m.u) || g.members.every((x) => isMg(x.u)) ? GROUP.joinMgM : GROUP.joinM;
  return dist2(centre(g), m.u.pos) <= reach * reach;
}

/** Squads without a group, and lone ones, join the nearest that fits; the rest start their own. Order: unit id. */
function join(world: World, st: State): void {
  const free = [...st.members.values()].filter((m) => !m.group || m.group.members.length === 1).sort((a, b) => a.u.id - b.u.id);
  for (const m of free) {
    if (m.group && m.group.members.length > 1) continue; // somebody joined it meanwhile
    let best: Group | null = null;
    let bd = Infinity;
    for (const g of st.groups) {
      if (!fits(world, g, m)) continue;
      const d = dist2(centre(g), m.u.pos);
      if (d < bd) { bd = d; best = g; }
    }
    if (best) {
      if (m.group) st.groups.splice(st.groups.indexOf(m.group), 1);
      best.members.push(m);
      m.group = best;
      m.role = 'base';
      m.roleAt = -1e9;
    } else if (!m.group) {
      m.group = { id: st.nextId++, owner: m.u.owner, body: bodyOf(world, m.u), members: [m], target: m.foe, go: false, waitSince: null, coolUntil: -1e9 };
      st.groups.push(m.group);
    }
  }
}

/** Fitness for the assault: strong, not suppressed, near the target, and already in the role. -Infinity: it stays. */
function assaultScore(m: Member, t: Unit): number {
  const u = m.u;
  if (!m.presses || u.def.kind !== 'infantry' || u.hp < u.def.maxHp * GROUP.fitHp || u.moraleState === 'pinned') return -Infinity;
  return u.hp / u.def.maxHp - u.suppression / 200 - dist(u.pos, t.pos) / 300 + (m.role === 'assault' ? GROUP.sticky : 0);
}

function dealRoles(world: World, g: Group, t: Unit): void {
  const n = GROUP.assaultOf[Math.min(g.members.length, GROUP.assaultOf.length - 1)];
  const ranked = g.members.map((m) => ({ m, s: assaultScore(m, t) })).filter((x) => x.s > -Infinity).sort((a, b) => b.s - a.s || a.m.u.id - b.m.u.id);
  const fit = new Set(ranked.map((x) => x.m));
  // Roles stay for roleS: first those assault squads that are still fit and in their time.
  const keep = g.members.filter((m) => m.role === 'assault' && fit.has(m) && world.time - m.roleAt < GROUP.roleS);
  const chosen = new Set([...keep, ...ranked.map((x) => x.m).filter((m) => !keep.includes(m))].slice(0, n));
  for (const m of g.members) {
    const role: GroupRole = chosen.has(m) ? 'assault' : 'base';
    if (role !== m.role) { m.role = role; m.roleAt = world.time; }
  }
}

/** 6.0: a broken squad is a target of the group only while it can be caught (ROUT.pursueM); nobody runs after it across the map while others still fight. */
const worthIt = (g: Group, t: Unit | null): boolean => !t || !letsRun(t) || dist(t.pos, centre(g)) <= ROUT.pursueM;

/** The group's target: kept while it lives, is known and somebody still reports it or its neighbourhood; else the enemy most members report. */
function pickTarget(world: World, g: Group): Unit | null {
  if (g.body <= NAMED) return world.unitAlive(NAMED - g.body);
  const cur = world.unitAlive(g.target);
  const near = (id: number): boolean => { const e = world.unitAlive(id); return !!e && !!cur && dist(e.pos, cur.pos) <= GROUP.sameEnemyM; };
  if (cur && worthIt(g, cur) && world.knows(g.owner, cur) && g.members.some((m) => m.foe === cur.id || near(m.foe))) return cur;
  const votes = new Map<number, number>();
  for (const m of g.members) if (world.unitAlive(m.foe) && worthIt(g, world.unitAlive(m.foe))) votes.set(m.foe, (votes.get(m.foe) ?? 0) + 1);
  const best = [...votes].sort((a, b) => b[1] - a[1] || a[0] - b[0])[0];
  if (best) return world.unitAlive(best[0]);
  return letsRunOn() ? steadyNear(world, g) : null;
}

/** The nearest foot enemy that still fights, for a group whose own enemy has just been broken: the attack goes on without a pause. */
function steadyNear(world: World, g: Group): Unit | null {
  const c = centre(g);
  let best: Unit | null = null;
  let bd: number = ROUT.nextM;
  for (const e of world.spatial.queryOwners(c.x, c.z, ROUT.nextM, hostileMask(world, g.owner), SC)) {
    if (e.hp <= 0 || !e.primary || e.routing || e.def.kind === 'vehicle' || !world.knows(g.owner, e)) continue;
    const d = dist(e.pos, c);
    if (d < bd) { bd = d; best = e; }
  }
  return best;
}

function command(world: World, g: Group): void {
  const t = pickTarget(world, g);
  if (!t) { g.go = false; g.waitSince = null; if (letsRunOn()) g.target = -1; return; }
  if (t.id !== g.target) { g.target = t.id; g.waitSince = null; }
  dealRoles(world, g, t);
  const attacks = g.members.some((m) => m.role === 'assault');
  g.go = attacks && world.time >= g.coolUntil && decideGo(world, g, t);
  if (g.go || !attacks || world.time < g.coolUntil) { g.waitSince = null; return; }
  g.waitSince ??= world.time;
  if (world.time - g.waitSince >= GROUP.giveUpS) { g.coolUntil = world.time + GROUP.coolS; g.waitSince = null; }
}

const isBlocked = (world: World, g: Group): boolean => world.time < g.coolUntil || (g.waitSince !== null && world.time - g.waitSince >= GROUP.stallS);

function update(world: World, st: State): void {
  st.at = world.time;
  prune(world, st);
  join(world, st);
  for (const g of st.groups) command(world, g);
  st.blocked = st.groups.filter((g) => isBlocked(world, g)).flatMap((g) => {
    const target = world.unitAlive(g.target);
    return target ? [{ owner: g.owner, body: g.body, pos: centre(g), target, since: g.waitSince ?? g.coolUntil - GROUP.coolS - GROUP.giveUpS }] : [];
  });
}

// ---------------------------------------------------------------- interface

/** Squad or MG `u` fights `foe` this think; `presses`: its order takes it forward. */
export function reportContact(world: World, u: Unit, foe: Unit, presses: boolean): void {
  const st = stateOf(world);
  const m = st.members.get(u.id);
  if (m && m.u === u) { m.seenAt = world.time; m.foe = foe.id; m.presses = presses; }
  else st.members.set(u.id, { u, seenAt: world.time, foe: foe.id, presses, group: null, role: 'base', roleAt: -1e9 });
  if (world.time - st.at >= GROUP.updateS) update(world, st);
}

const LONE: GroupOrder = { role: 'base', go: false, blocked: false, cooling: false, target: null, rank: 0 };

/** What `u`'s group asks of it (a squad without a group yet waits as base of fire). */
export function groupOrder(world: World, u: Unit): GroupOrder {
  const m = states.get(world)?.members.get(u.id);
  const g = m?.group;
  if (!m || !g) return LONE;
  return { role: m.role, go: g.go, blocked: isBlocked(world, g), cooling: world.time < g.coolUntil, target: world.unitAlive(g.target), rank: g.members.filter((x) => x.role === m.role).indexOf(m) };
}

/** Ids of the squads in `u`'s group, itself included (tests, debug views). */
export const groupMates = (world: World, u: Unit): readonly number[] => states.get(world)?.members.get(u.id)?.group?.members.map((m) => m.u.id) ?? [];

/** Groups held up for want of suppression (command: send guns or tanks there). */
export const blockedGroups = (world: World, owner: number): readonly BlockedGroup[] => (states.get(world)?.blocked ?? []).filter((b) => b.owner === owner);

/** Target score (tacticsTarget.targetBias): a group's fire on its target; guns and tanks on what blocks a group. */
export function groupBias(world: World, u: Unit, w: WeaponDef, t: Unit): number {
  if (!LADDER_AB.on) return 0;
  const st = states.get(world);
  if (!st) return 0;
  if (st.members.get(u.id)?.group?.target === t.id) return GROUP.focusBonus;
  if (st.blocked.length === 0 || (w.fireMode !== 'ballistic' && u.def.kind !== 'vehicle')) return 0;
  return st.blocked.some((b) => b.owner === u.owner && dist(b.target.pos, t.pos) <= GROUP.supportM) ? GROUP.supportBonus : 0;
}
