import type { Faction, Unit } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { coreFull, GROUPS, groupsOf, regroup } from './battleGroups';
import type { BattleGroup, GroupTask } from './contracts';
import { FORCE } from './forcePlan';
import { canRaid, RAID } from './raidInput';

/**
 * 6.0 THE RAIDING GROUPS (docs/ARCHITECTURE_6.md 6.12): every side that can afford it keeps a group of light tanks whose only duty is to
 * raid (raidInput.ts chooses what), and more while the plan has fast groups over and he has roads for them (raidInput.howMany), or as many as the
 * player sets (Faction.raidGroups). It is no part of the army the force plan deals: not in its holds, attacks, counter-attacks or reserve.
 * It comes home for good for one reason only, a fact: the capital is besieged (Faction.besieged).
 *
 * This file FOUNDS it and FILLS it: when the side has its first line and a second fast group, the light tanks of one fast group, enough
 * of them to set out with, become the raiders. The production builds a whole group of light tanks beside the army (groupProduction.targetArmy), and the register gives new ones to
 * the raiders while they are at home (battleGroups.groupFor); what was built while they were out went to the other fast groups and is taken
 * over when they are back.
 */
/** The tasks a group is not weakened in. */
const BUSY: ReadonlySet<GroupTask['kind']> = new Set(['attack', 'exploit', 'breakout', 'withdraw']);

export const raidersOf = (world: World, owner: number): BattleGroup[] => groupsOf(world, owner).filter((g) => g.kind === 'raiders');

/** Has the side its first line: as many infantry groups as an army has that keeps a reserve, and one of them on the line? */
function hasLine(world: World, f: Faction): boolean {
  const foot = groupsOf(world, f.id).filter((g) => g.kind === 'infantry');
  return foot.length >= FORCE.reserveFrom && foot.some((g) => /^hold:\d/.test(f.forcePlan?.given[g.id] ?? '') || (g.task?.byPlayer && g.task.kind === 'hold'));
}

/** How many whole groups of light tanks the production keeps for them beside the army (groupProduction.targetArmy): one, or as many as the player asks for. More of the commander's own come out of the army's. */
export function raidersBuilt(world: World, f: Faction): number {
  const has = raidersOf(world, f.id).length;
  if (f.raidGroups === 0 || (has === 0 && !(hasLine(world, f) && groupsOf(world, f.id).filter((g) => g.kind === 'armour').length >= 2))) return 0;
  return f.raidGroups === undefined ? 1 : Math.min(f.raidGroups, has + 1);
}

const away = (g: BattleGroup): boolean => g.task?.kind === 'raid' || !!g.task?.byPlayer;

/** Once a look, after thinkGroups: one is dissolved, filled or founded. */
export function manRaiders(world: World, f: Faction): void {
  if (!f.alive || f.besieged) return;
  const rs = raidersOf(world, f.id);
  const m = f.forcePlan?.raids;
  const want = Math.min(RAID.groupsMax, f.raidGroups ?? m?.want ?? 1);
  if (rs.length > want) {
    // (too many: one that is at home goes back to the army, the youngest first; who is out ends his raid)
    const g = [...rs].reverse().find((x) => !away(x) && x.state !== 'engaged');
    if (g) regroup(world, f, g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u), 'armour');
    return;
  }
  const r = rs.find((g) => !away(g) && g.members.length < coreFull('raiders'));
  if (!r && (rs.length >= want || !hasLine(world, f))) return;
  const fast = groupsOf(world, f.id).filter((g) => g.kind === 'armour');
  const lights = (g: BattleGroup): Unit[] => g.members.map((id) => world.unitAlive(id)).filter((u): u is Unit => !!u && GROUPS.raiderTypes.includes(u.def.id));
  // (the commander's second and further ones: the group the plan has over and a road for)
  const more = !r && rs.length > 0 && f.raidGroups === undefined;
  const from = fast.filter((g) => (!more || g.id === m?.more) && !g.task?.byPlayer && g.state !== 'engaged' && g.state !== 'cut' && !(g.task && BUSY.has(g.task.kind))
    // (THE FIRST FAST GROUP STAYS THE ARMY'S)
    && fast.some((o) => o !== g && o.strength >= FORCE.refitTo))
    .map((g) => ({ g, us: lights(g) })).filter((x) => (r ? x.us.length > 0 : canRaid(world, x.g)))
    .sort((a, b) => (r ? dist(a.g.centre, r.centre) - dist(b.g.centre, r.centre) : b.us.length - a.us.length) || a.g.id - b.g.id)[0];
  if (!from) return;
  const g = regroup(world, f, from.us.slice(0, coreFull('raiders') - (r?.members.length ?? 0)), 'raiders', r);
  if (!r) world.note(f.id, 'log.raidersFormed', { group: g.name, n: g.members.length }, 'info');
}
