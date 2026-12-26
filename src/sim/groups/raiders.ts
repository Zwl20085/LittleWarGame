import type { Faction, Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { coreFull, GROUPS, groupsOf, regroup } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { FORCE } from './forcePlan';

/**
 * 6.0 THE RAIDING GROUP (docs/ARCHITECTURE_6.md 6.12): every side that can afford it keeps ONE group of light tanks whose only duty is to
 * raid (raidInput.ts chooses what). It is no part of the army the force plan deals: not in its holds, attacks, counter-attacks or reserve.
 * It comes home for good for one reason only, a fact: the capital is besieged (Faction.besieged).
 *
 * This file FOUNDS it and FILLS it: when the side has its first line and a second fast group, the light tanks of one fast group, enough
 * of them to set out with, become the raiders. The production builds a whole group of light tanks beside the army (groupProduction.targetArmy), and the register gives new ones to
 * the raiders while they are at home (battleGroups.groupFor); what was built while they were out went to the other fast groups and is taken
 * over when they are back.
 */
/** The tasks a group is not weakened in. */
const BUSY: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'breakout', 'withdraw']);

export const raidersOf = (world: World, owner: number): BattleGroup | undefined => groupsOf(world, owner).find((g) => g.kind === 'raiders');

/** Has the side its first line: as many infantry groups as an army has that keeps a reserve, and one of them on the line? */
function hasLine(world: World, f: Faction): boolean {
  const foot = groupsOf(world, f.id).filter((g) => g.kind === 'infantry');
  return foot.length >= FORCE.reserveFrom && foot.some((g) => /^hold:\d/.test(f.forcePlan?.given[g.id] ?? '') || (g.task?.byPlayer && g.task.kind === 'hold'));
}

/** Is a raiding group part of the army the side builds: it has one, or its first line and the beginning of a second fast group? (groupProduction.targetArmy) */
export const wantsRaiders = (world: World, f: Faction): boolean => !!raidersOf(world, f.id) || (hasLine(world, f) && groupsOf(world, f.id).filter((g) => g.kind === 'armour').length >= 2);

/** Once a look, after thinkGroups. */
export function manRaiders(world: World, f: Faction): void {
  if (!f.alive || f.besieged) return;
  const r = raidersOf(world, f.id);
  if (r && (r.task?.kind === 'raid' || r.task?.byPlayer)) return;
  const room = coreFull('raiders') - (r?.members.length ?? 0);
  if (room <= 0 || (!r && !hasLine(world, f))) return;
  const fast = groupsOf(world, f.id).filter((g) => g.kind === 'armour');
  const lights = (g: BattleGroup): Unit[] => g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && GROUPS.raiderTypes.includes(u.def.id));
  const from = fast.filter((g) => !g.task?.byPlayer && g.state !== 'engaged' && g.state !== 'cut' && !(g.task && BUSY.has(g.task.kind))
    // (THE FIRST FAST GROUP STAYS THE ARMY'S)
    && fast.some((o) => o !== g && o.strength >= FORCE.refitTo))
    .map((g) => ({ g, us: lights(g) })).filter((x) => x.us.length >= (r ? 1 : coreFull('raiders') * FORCE.refitTo))
    .sort((a, b) => (r ? dist(a.g.centre, r.centre) - dist(b.g.centre, r.centre) : b.us.length - a.us.length) || a.g.id - b.g.id)[0];
  if (!from) return;
  const g = regroup(world, f, from.us.slice(0, room), 'raiders', r);
  if (!r) world.note(f.id, 'log.raidersFormed', { group: g.name, n: g.members.length }, 'info');
}
