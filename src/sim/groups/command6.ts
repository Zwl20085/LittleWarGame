import { unlinkedZoneSites } from '../econZones';
import { isCutOff } from '../supplyState';
import { thinkTransport } from '../transportjobs';
import type { Faction } from '../types';
import type { World } from '../world';
import { groupsOf, thinkGroups } from './battleGroups';
import { COMMAND6_AB, type BattleGroup } from './contracts';
import { thinkDirective } from './doctrineInput';
import { thinkForce } from './forcePlanInput';
import { opNews } from './opNews';
import { thinkPlayerOrders } from './playerOrders';
import { EXEC_HOOKS, stepGroups } from './groupExec';
import { thinkCommanders } from './groupCommanders';
import { noteFacts } from './groupFacts';
import { thinkGroupFires } from './groupFires';
import { thinkGroupWorks } from './groupWorks';
import { stepRaids } from './raidInput';

/**
 * 6.0 THE ONE ENTRY OF THE COMMAND STRUCTURE FOR A SIDE (docs/ARCHITECTURE_6.md, sections 5 and 6).
 *
 * Once a second, in this order, each reading what the one before it wrote:
 *   1. thinkGroups      the register: who is in which battle group (arrivals, losses, merging)     battleGroups.ts
 *   2. thinkDirective   the HQ's own directive, by its doctrine                                    doctrineInput.ts
 *      thinkForce       the force plan: which group does which task                                forcePlanInput.ts / forcePlan.ts
 *   3. thinkGroupFires  the artillery groups: what they fire on, the preparation of an assault     groupFires.ts
 *   4. stepGroups       every group: its task -> a UnitTask for each member, its state upward       groupExec.ts
 *   5. thinkCommanders  who leads which group, his place behind it, his replacement                 groupCommanders.ts
 *   6. thinkGroupWorks  what is built where the groups hold, and which engineer builds what       groupWorks.ts
 * The unit layer (unitAction.ts) then reads Unit.order6 at the unit's own think.
 *
 * sim.step calls this IN THE PLACE OF the old thinking of the high command, the drawn axes, the roam hunt, the exit
 * block and the fronts when COMMAND6_AB.on; with the switch off nothing here runs and the step is as it was.
 * What of the old thinking still runs beside it, and what goes: ARCHITECTURE_6.md section 6.
 */
export function thinkCommand6(world: World, f: Faction): void {
  if (!COMMAND6_AB.on || !f.alive) return;
  EXEC_HOOKS.cut = groupCut;
  thinkGroups(world, f);
  thinkPlayerOrders(world, f); // the player's arrows and lines: bindings that ended, arrows that are done (playerOrders.ts)
  thinkDirective(world, f);
  thinkForce(world, f);
  opNews(world, f); // the events of the plan's operation, told to the side's own log (opNews.ts)
  thinkGroupFires(world, f);
  stepGroups(world, groupsOf(world, f.id));
  stepRaids(world, f, groupsOf(world, f.id)); // (what raiders do at a depot, a zone, a track: raidInput.ts)
  thinkCommanders(world, f);
  thinkGroupWorks(world, f);
  noteFacts(world, groupsOf(world, f.id)); // (for the group list: groupFacts.ts)
  // (kept of the old high command: the transport jobs of the side — trucks and trains are not in groups)
  thinkTransport(world, f, unlinkedZoneSites(world, f.id)); // (and to economic sites no road reaches yet)
}

/**
 * A group is CUT when at least half of its living members are cut off from supply (supplyState.isCutOff: in a pocket,
 * or beyond the trace, for the time the supply rules set). The judgement of the state is the supply code's; this only
 * counts heads.
 */
export function groupCut(world: World, g: BattleGroup): boolean {
  let n = 0;
  let cut = 0;
  for (const id of g.members) {
    const u = world.units.get(id);
    if (!u || u.hp <= 0) continue;
    n++;
    if (isCutOff(world, u)) cut++;
  }
  return n > 0 && cut * 2 >= n;
}
