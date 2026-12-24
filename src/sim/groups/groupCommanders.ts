import { isCommander } from '../formulas';
import { safeRear } from '../frontai';
import { gateToward } from '../muster';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupById, groupsOf, registerOf } from './battleGroups';
import { COMMAND6_AB, type BattleGroup } from './contracts';
import { GROUP_EXEC, inArea } from './groupExec';

/**
 * 6.0 THE COMMANDERS UNDER THE COMMAND STRUCTURE (docs/CUTOVER_6.md section 6). A side has as many as it had at the start
 * (rules.command.fronts_initial). Each leads one battle group, `BattleGroup.commanderId`: the main effort first, then the
 * group under the greatest threat, then the strongest. He stays with it until it is gone or has ended.
 *
 * His place is an AREA behind his group, on ground the enemy does not hold, given as a UnitTask like a member's: the unit
 * layer walks him there, puts him in cover and takes him out of fire by the rules of every other unit. It is given anew
 * when the group has a new task, or has moved so far that the area no longer lies behind it.
 *
 * One who falls is replaced after rules.command.commander_respawn_seconds, for his price.
 */
export const COMMANDERS6 = {
  /** Behind the group's centre, away from the enemy (m); at least this far from ground the enemy holds. */
  behindM: 200,
  safeM: 200,
} as const;

/** The place the log names a group by: the nearest objective. */
const placeOf = (world: World, p: V2): string => world.objectives.reduce<{ id: string; d: number }>((b, o) => (dist(o.pos, p) < b.d ? { id: o.id, d: dist(o.pos, p) } : b), { id: '', d: Infinity }).id;
const mayLead = (g: BattleGroup): boolean => (g.kind === 'infantry' || g.kind === 'armour') && g.members.length > 0;
const rank = (g: BattleGroup): number => (g.task?.kind === 'attack' && (g.task.echelon ?? 0) === 0 && g.task.level >= 2 ? 10 : 0) + (g.task?.level ?? 0);

/** Once a second (command6.ts, after the groups have their tasks). */
export function thinkCommanders(world: World, f: Faction): void {
  if (!COMMAND6_AB.on || !f.alive) return;
  const reg = registerOf(f);
  const staff = (reg.staff ??= { seen: 0, due: [] });
  const men = [...world.unitsOf(f.id)].filter((u) => u.hp > 0 && u.owner === f.id && isCommander(u.def)).sort((a, b) => a.id - b.id);
  const rules = world.data.rules.command;
  for (let k = men.length; k < staff.seen; k++) staff.due.push(world.time + rules.commander_respawn_seconds);
  while (men.length + staff.due.length < rules.fronts_initial) staff.due.push(world.time);

  // who leads what: a pair stands until one of the two is gone
  const living = new Set(men.map((u) => u.id));
  const led = new Map<number, BattleGroup>();
  for (const g of groupsOf(world, f.id)) {
    if (g.commanderId === undefined) continue;
    if (!living.has(g.commanderId)) world.note(f.id, 'log.commanderLost', { point: placeOf(world, g.centre) }, 'alert');
    if (!living.has(g.commanderId) || !mayLead(g) || led.has(g.commanderId)) delete g.commanderId;
    else led.set(g.commanderId, g);
  }
  const open = groupsOf(world, f.id).filter((g) => mayLead(g) && g.commanderId === undefined).sort((a, b) => rank(b) - rank(a) || b.strength - a.strength || a.id - b.id);
  for (const u of men) if (!led.has(u.id)) { const g = open.shift(); if (g) { g.commanderId = u.id; led.set(u.id, g); } }

  if (staff.due.length > 0 && staff.due[0] <= world.time && open.length > 0) {
    const def = world.data.units.get(rules.commander_unit);
    if (def && f.p >= def.costP) {
      f.p -= def.costP;
      staff.due.shift();
      const g = open.shift()!;
      const gate = gateToward(world, f, g.centre);
      const u = world.spawnUnit(f.id, def.id, world.nav(false, 35).nearestPassable(gate, 40) ?? gate, f.mainFront);
      u.behavior = 'advance';
      g.commanderId = u.id;
      led.set(u.id, g);
      men.push(u);
      world.note(f.id, 'log.commanderAppointed', { point: placeOf(world, g.centre) }, 'info');
    }
  }
  staff.seen = men.length;
  for (const u of men) { const g = led.get(u.id); if (g) station(world, f, u, g); else delete u.order6; }
}

/** The group a commander leads. */
export const ledBy = (world: World, u: Unit): BattleGroup | undefined => {
  const g = u.order6 ? groupById(world, u.order6.groupId) : undefined;
  return g?.commanderId === u.id ? g : undefined;
};

function station(world: World, f: Faction, u: Unit, g: BattleGroup): void {
  const facing = g.task?.facing ?? 0;
  const r = GROUP_EXEC.areaMaxM;
  const home = world.hqPos(f.id);
  const back: V2 = { x: g.centre.x - Math.cos(facing) * COMMANDERS6.behindM, z: g.centre.z - Math.sin(facing) * COMMANDERS6.behindM };
  const at = safeRear(world, f.id, back, home, COMMANDERS6.safeM);
  const old = u.order6;
  // (the same group on the same task, and the area still where he belongs: he keeps his place)
  if (old && old.groupId === g.id && old.facing === facing && inArea(at, old.area) && dist(old.area.a, g.centre) <= COMMANDERS6.behindM + r) return;
  u.order6 = { groupId: g.id, role: 'support', purpose: 'standBy', area: { a: { ...at }, b: { ...at }, depthM: r }, facing, revision: (old?.revision ?? 0) + 1 };
}
