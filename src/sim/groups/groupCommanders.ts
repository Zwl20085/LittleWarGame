import { trySpend } from '../economy';
import { freeP } from '../purse';
import { isCommander } from '../formulas';
import { safeRear } from '../frontai';
import { gateToward } from '../muster';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { staffThresholdMul } from '../upgradestats';
import { groupById, groupsOf, registerOf } from './battleGroups';
import { HOLDING, type BattleGroup } from './contracts';
import { GROUP_EXEC, inArea, worldView, type ExecView } from './groupExec';

/**
 * 6.0 THE COMMANDERS UNDER THE COMMAND STRUCTURE (docs/CUTOVER_6.md section 6). A side has as many as it had at the start
 * (rules.command.fronts_initial). Each leads one battle group, `BattleGroup.commanderId`. They are few, so they go where it
 * counts: the first echelon of the main effort, then the stretch under attack (`counts`), then the strongest groups. He stays
 * with his group until it is gone, or until a group that counts has nobody while his own does not count.
 *
 * His place is an AREA behind his group, on ground the enemy does not hold, given as a UnitTask like a member's: the unit
 * layer walks him there, puts him in cover and takes him out of fire by the rules of every other unit. It is given anew
 * when the group has a new task, or has moved so far that the area no longer lies behind it.
 *
 * What he gives: the members of his group within `nearM` of him shoot straighter and lose less morale by `bonus`
 * (`commanderBonus`, read per shot and per hit), a quarter more of it with the `staff` upgrade (its
 * staff_threshold_mul, which lowered the tiers of the old fronts). When he falls it is gone until his successor stands there.
 *
 * One who falls is replaced after rules.command.commander_respawn_seconds, for his price.
 */
export const COMMANDERS6 = {
  /** Behind the group's centre, away from the enemy (m); at least this far from ground the enemy holds. */
  behindM: 200,
  safeM: 200,
  /** Members this near him have his bonus (m): his distance behind the group and half the ground a group holds. */
  nearM: 500,
  /**
   * Accuracy, and morale spared. The size of what the old front tiers gave a unit on average (rules fronts.tiers less the
   * stretched penalty, over all combat units of both sides: 0.11; measured from minute 1 to 14 of a generated map).
   */
  bonus: 0.11,
} as const;

/** The place the log names a group by: the nearest objective. */
const placeOf = (world: World, p: V2): string => world.objectives.reduce<{ id: string; d: number }>((b, o) => (dist(o.pos, p) < b.d ? { id: o.id, d: dist(o.pos, p) } : b), { id: '', d: Infinity }).id;
/** (Nobody leads a group over the sea: he does not go aboard.) */
const mayLead = (g: BattleGroup): boolean => !(g.sea && g.sea.stage !== 'port') && (g.kind === 'infantry' || g.kind === 'armour') && g.members.length > 0;
/** 2: first echelon of an effort, or a blow of the plan's own (counter-attack, clearing); 1: it holds ground under attack; 0: neither. By the plan's own words (kind, echelon, level). */
const counts = (g: BattleGroup): 0 | 1 | 2 => (!g.task || g.task.level < 2 ? 0 : g.task.kind === 'attack' && ((g.task.echelon ?? 0) === 0 || !g.task.byPlayer) ? 2 : HOLDING.has(g.task.kind) ? 1 : 0);

/** Once a second (command6.ts, after the groups have their tasks). */
export function thinkCommanders(world: World, f: Faction): void {
  if (!f.alive) return;
  const reg = registerOf(f);
  const staff = (reg.staff ??= { seen: 0, due: [] });
  const men = [...world.unitsOf(f.id)].filter((u) => u.hp > 0 && u.owner === f.id && isCommander(u.def)).sort((a, b) => a.id - b.id);
  const rules = world.data.rules.command;
  for (let k = men.length; k < staff.seen; k++) staff.due.push(world.time + rules.commander_respawn_seconds);
  while (men.length + staff.due.length < rules.fronts_initial) staff.due.push(world.time);

  // who leads what: a pair stands until one of the two is gone, or he is wanted where it counts
  const living = new Set(men.map((u) => u.id));
  const led = new Map<number, BattleGroup>();
  for (const g of groupsOf(world, f.id)) {
    if (g.commanderId === undefined) continue;
    if (!living.has(g.commanderId)) world.note(f.id, 'log.commanderLost', { point: placeOf(world, g.centre) }, 'alert');
    if (!living.has(g.commanderId) || !mayLead(g) || led.has(g.commanderId)) delete g.commanderId;
    else led.set(g.commanderId, g);
  }
  const open = groupsOf(world, f.id).filter((g) => mayLead(g) && g.commanderId === undefined).sort((a, b) => counts(b) - counts(a) || (b.task?.level ?? 0) - (a.task?.level ?? 0) || b.strength - a.strength || a.id - b.id);
  // (one without a group that counts goes to the nearest of those that do and have nobody; nobody leaves one that counts)
  while (open.length > 0 && counts(open[0]) > 0 && men.every((u) => led.has(u.id))) {
    const from = men.filter((u) => counts(led.get(u.id)!) === 0).sort((a, b) => dist(a.pos, open[0].centre) - dist(b.pos, open[0].centre) || a.id - b.id)[0];
    if (!from) break;
    delete led.get(from.id)!.commanderId;
    open[0].commanderId = from.id;
    led.set(from.id, open.shift()!);
  }
  for (const u of men) if (!led.has(u.id)) { const g = open.shift(); if (g) { g.commanderId = u.id; led.set(u.id, g); } }

  if (staff.due.length > 0 && staff.due[0] <= world.time && open.length > 0) {
    const def = world.data.units.get(rules.commander_unit);
    if (def && freeP(f) >= def.costP && trySpend(f, def.costP, 0).ok) {
      staff.due.shift();
      const g = open.shift()!;
      const gate = gateToward(world, f, g.centre);
      const u = world.spawnUnit(f.id, def.id, world.nav(false, 35).nearestPassable(gate, 40) ?? gate);
      u.behavior = 'advance';
      g.commanderId = u.id;
      led.set(u.id, g);
      men.push(u);
      world.note(f.id, 'log.commanderAppointed', { point: placeOf(world, g.centre) }, 'info');
    }
  }
  staff.seen = men.length;
  const view = worldView(world); // (the one writer of order6)
  for (const u of men) { const g = led.get(u.id); if (g) station(world, f, u, g, view); else if (u.order6) view.setOrder(u.id, undefined); }
}

/** The bonus `u` has now from its group's commander (0: no group, nobody leads it, or he is not near). */
export function commanderBonus(world: World, u: Unit): number {
  const id = u.order6?.groupId;
  if (id === undefined || u.fixed) return 0;
  for (const g of groupsOf(world, u.owner)) {
    if (g.id !== id) continue;
    const c = g.commanderId === undefined ? undefined : world.unitAlive(g.commanderId);
    return c && dist(c.pos, u.pos) <= COMMANDERS6.nearM ? COMMANDERS6.bonus / staffThresholdMul(world, u.owner) : 0;
  }
  return 0;
}

/** The group a commander leads. */
export const ledBy = (world: World, u: Unit): BattleGroup | undefined => {
  const g = u.order6 ? groupById(world, u.order6.groupId) : undefined;
  return g?.commanderId === u.id ? g : undefined;
};

function station(world: World, f: Faction, u: Unit, g: BattleGroup, view: ExecView): void {
  const facing = g.task?.facing ?? 0;
  const r = GROUP_EXEC.areaMaxM;
  const home = world.hqPos(f.id);
  const back: V2 = { x: g.centre.x - Math.cos(facing) * COMMANDERS6.behindM, z: g.centre.z - Math.sin(facing) * COMMANDERS6.behindM };
  const at = safeRear(world, f.id, back, home, COMMANDERS6.safeM);
  const old = u.order6;
  // (the same group on the same task, and the area still where he belongs: he keeps his place)
  if (old && old.groupId === g.id && old.facing === facing && inArea(at, old.area) && dist(old.area.a, g.centre) <= COMMANDERS6.behindM + r) return;
  view.setOrder(u.id, { groupId: g.id, role: 'support', purpose: 'standBy', area: { a: { ...at }, b: { ...at }, depthM: r }, facing, revision: (old?.revision ?? 0) + 1 });
}

/** What the group's commander gives his men: shots that hit, and nerve kept under fire. */
export const accuracyMul = (world: World, u: Unit): number => 1 + commanderBonus(world, u);
export const moraleLossMul = (world: World, u: Unit): number => 1 - commanderBonus(world, u);
