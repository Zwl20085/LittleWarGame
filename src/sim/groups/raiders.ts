import type { Faction, Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { coreFull, GROUPS, groupsOf, regroup } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { FORCE } from './forcePlan';
import { canRaid, fittest, RAID } from './raidInput';

/**
 * 6.0 THE RAIDING GROUPS (docs/ARCHITECTURE_6.md 6.12): every side that can afford it keeps a group of light tanks whose only duty is to
 * raid (raidInput.ts chooses what), and more while the plan has fast groups over and he has roads for them (raidInput.howMany), or as many as the
 * player sets (Faction.groupsSaid). It is no part of the army the force plan deals: not in its holds, attacks, counter-attacks or reserve.
 * It is called home for one reason only, a fact: the capital is besieged (Faction.besieged). It goes back to the army when there are more
 * than the side is to have, when it cannot be made fit, or when it has nothing to raid and the army wants for men.
 *
 * This file FOUNDS it and FILLS it: when the side has its first line, a second fast group and a raid for one (raidInput.howMany), the light tanks of one fast group, enough
 * of them to set out with, become the raiders. The production builds a whole group of light tanks beside the army (groupProduction.targetArmy), and the register gives new ones to
 * the raiders while they are at home (battleGroups.groupFor); what was built while they were out went to the other fast groups and is taken
 * over when they are back.
 */
/** The tasks a group is not weakened in: an attack and what belongs to one (the ring of a pocket or a siege, the men who hold him in front), a breakout, a withdrawal. */
const BUSY: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'block', 'pin', 'breakout', 'withdraw']);
/** (The second echelon is behind the first until that is through: what it has over, by the plan's own count (PlanMemory.over), may go. It is where most of what is over stands.) */
const busy = (g: BattleGroup, over: boolean): boolean => !!g.task && BUSY.has(g.task.kind) && !(over && g.task.kind === 'exploit' && g.task.go === false);

export const raidersOf = (world: World, owner: number): BattleGroup[] => groupsOf(world, owner).filter((g) => g.kind === 'raiders');

/** Has the side its first line: as many infantry groups as an army has that keeps a reserve, and one of them on the line? */
function hasLine(world: World, f: Faction): boolean {
  const foot = groupsOf(world, f.id).filter((g) => g.kind === 'infantry');
  return foot.length >= FORCE.reserveFrom && foot.some((g) => /^hold:\d/.test(f.forcePlan?.given[g.id] ?? '') || (g.task?.byPlayer && g.task.kind === 'hold'));
}

/** How many whole groups of light tanks the production keeps for them beside the army (groupProduction.targetArmy): one, or as many as the player asks for. More of the commander's own come out of the army's. */
export function raidersBuilt(world: World, f: Faction): number {
  const has = raidersOf(world, f.id).length;
  if (f.groupsSaid?.raid === 0 || (has === 0 && !(hasLine(world, f) && groupsOf(world, f.id).filter((g) => g.kind === 'armour').length >= 2))) return 0;
  if (has === 0 && f.groupsSaid?.raid === undefined && !f.forcePlan?.raids?.use) return 0; // (no raid for one: raidInput.howMany)
  return f.groupsSaid?.raid === undefined ? 1 : Math.min(f.groupsSaid?.raid, has + 1);
}

const away = (g: BattleGroup): boolean => g.task?.kind === 'raid' || !!g.task?.byPlayer;

/** It stands where it was told to be at home (it may be told so far behind his line). */
const atHome = (f: Faction, g: BattleGroup): boolean => { const h = f.forcePlan?.raids?.by[g.id]?.home; return !away(g) && g.state !== 'engaged' && (!h || dist(g.centre, h.at) <= RAID.guardR); };

/** May new light tanks still come? */
function lightsCome(world: World, f: Faction): boolean {
  const id = GROUPS.raiderTypes[0];
  const d = world.data.units.get(id);
  return f.orders.some((o) => o.unitId === id) || (!!d?.producible && !f.paused[id] && (f.weights[id] ?? 0) > 0 && world.unitsOf(f.id).filter((u) => u.hp > 0 && u.def === d).length < (f.caps[id] ?? Infinity));
}

/** Once a look, after thinkGroups: one is dissolved, filled or founded. */
export function manRaiders(world: World, f: Faction): void {
  if (!f.alive || f.besieged) return;
  const rs = raidersOf(world, f.id);
  const m = f.forcePlan?.raids;
  const want = Math.min(RAID.groupsMax, f.groupsSaid?.raid ?? m?.want ?? 1);
  const men = (g: BattleGroup): Unit[] => g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u);
  const dissolve = (g: BattleGroup): void => { regroup(world, f, men(g), 'armour'); };
  if (rs.length > want) {
    // (too many: one that is at home goes back to the army, the youngest first; who is out ends his raid)
    const g = [...rs].reverse().find((x) => atHome(f, x));
    if (g) dissolve(g);
    return;
  }
  // (THE COMMANDER'S OWN WITH NOTHING TO RAID, while the army wants for men: back to it. There is one again when there is a raid for one)
  if (f.groupsSaid?.raid === undefined && f.forcePlan?.short) { const g = rs.find((x) => m?.by[x.id]?.idle && atHome(f, x)); if (g) { dissolve(g); return; } }
  const r = rs.find((g) => !away(g) && g.members.length < coreFull('raiders'));
  if (!r && (rs.length >= want || !hasLine(world, f))) return;
  const fast = groupsOf(world, f.id).filter((g) => g.kind === 'armour');
  const lights = (g: BattleGroup): Unit[] => fittest(men(g));
  // (the commander's own: the group there is a raid for, and which the plan has over when it is not the first)
  const more = !r && f.groupsSaid?.raid === undefined;
  const from = fast.filter((g) => (!more || g.id === m?.more) && !g.task?.byPlayer && g.state !== 'engaged' && g.state !== 'cut' && !busy(g, more && rs.length > 0)
    // (THE FIRST FAST GROUP STAYS THE ARMY'S)
    && fast.some((o) => o !== g && o.strength >= FORCE.refitTo))
    .map((g) => ({ g, us: lights(g) })).filter((x) => (r ? x.us.length > 0 : canRaid(world, x.g)))
    .sort((a, b) => (r ? dist(a.g.centre, r.centre) - dist(b.g.centre, r.centre) : b.us.length - a.us.length) || a.g.id - b.g.id)[0];
  // (WHO CANNOT BE MADE FIT GOES BACK: all mended, too few to set out, and no light tank to come; four of them stood at home to the end of the game)
  if (!from) { if (r && atHome(f, r) && r.strength < FORCE.refitTo && men(r).every((u) => u.hp >= u.def.maxHp * 0.99) && !lightsCome(world, f)) dissolve(r); return; }
  const g = regroup(world, f, from.us.slice(0, coreFull('raiders') - (r?.members.length ?? 0)), 'raiders', r);
  if (!r) world.note(f.id, 'log.raidersFormed', { group: g.name, n: g.members.length }, 'info');
}
