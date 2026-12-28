import { STORM } from '../stormGate';
import { isCutOff } from '../supplyState';
import { thinkTransport } from '../transportjobs';
import type { Faction } from '../types';
import type { World } from '../world';
import { groupsOf, thinkGroups } from './battleGroups';
import type { BattleGroup } from './contracts';
import { thinkStance } from './stance';
import { askStaff, staffMissing, staffWait, takeStaff } from '../staff';
import { lookForce, orderForce, takeForce } from './forcePlanInput';
import { opNews } from './opNews';
import { thinkPlayerOrders } from './playerOrders';
import { EXEC_HOOKS, stepGroups } from './groupExec';
import { dealTanks } from './tankDeal';
import { thinkCommanders } from './groupCommanders';
import { noteFacts } from './groupFacts';
import { thinkGroupFires } from './groupFires';
import { thinkGroupWorks } from './groupWorks';
import { stepRaids } from './raidInput';
import { manRaiders } from './raiders';
import { thinkSalvo } from './salvoPlan';
import { stormsCapital } from './storms';

/**
 * 6.0 THE ONE ENTRY OF THE COMMAND STRUCTURE FOR A SIDE (docs/ARCHITECTURE_6.md, sections 5 and 6).
 *
 * Once a second, in two parts at fixed ticks (`commandPart`), each reading what the one before it wrote:
 *   LOOK (lookCommand): the world is read once and thought about; the order is written, nobody is told
 *   1. thinkGroups      the register: who is in which battle group (arrivals, losses, merging)     battleGroups.ts
 *   2. thinkStance      does the HQ attack at all, by the odds and its template                   stance.ts
 *      lookForce        the line, and where the enemy is known to be                              forcePlanInput.ts
 *      askStaff         all the force plan reads goes to the staff, which judges it meanwhile      staff.ts (forcePlanInput.judgeForce / forcePlan.ts)
 *   ORDER (orderCommand), COMMAND_TICKS.order later, to the groups as they are then
 *      takeForce        the staff's answer: the plan's memory, and which group does which task     forcePlanInput.ts
 *      orderForce       the table into the register                                                forcePlanInput.ts / handOver.ts
 *   3. thinkGroupFires  the artillery groups: what they fire on, the preparation of an assault     groupFires.ts
 *   4. stepGroups       every group: its task -> a UnitTask for each member, its state upward       groupExec.ts
 *   5. thinkCommanders  who leads which group, his place behind it, his replacement                 groupCommanders.ts
 *   6. thinkGroupWorks  what is built where the groups hold, and which engineer builds what       groupWorks.ts
 * The unit layer (unitAction.ts) then reads Unit.order6 at the unit's own think.
 *
 * The delay is a number of ticks and never "when it is ready", so that a war is the same at every speed and on every machine: in the game the
 * staff is a thread of its own, and a war that comes to the order before its answer waits for it (`staffWait`). The player's own
 * commands do not wait for a look: they are tasks the moment he gives them (playerOrders.ts), carried out at the next order tick.
 *
 * sim.step calls these. What was there before it, and where each behaviour went: docs/CUTOVER_6.md.
 */
export function lookCommand(world: World, f: Faction): void {
  if (!f.alive) return;
  STORM.of = stormsCapital;
  thinkGroups(world, f);
  manRaiders(world, f); // the side's raiding groups are founded, filled at home and dissolved (raiders.ts)
  thinkPlayerOrders(world, f); // the player's arrows and lines: bindings that ended, arrows that are done (playerOrders.ts)
  thinkSalvo(world, f); // the rocket batteries: where they stand, what they fire at (salvoPlan.ts)
  thinkStance(world, f);
  askStaff(world, f, lookForce(world, f));
}

export function orderCommand(world: World, f: Faction): void {
  if (!f.alive) return;
  EXEC_HOOKS.cut = groupCut;
  const a = takeStaff(world, f);
  if (a) {
    for (const n of a.notes) world.note(n.faction, n.key, n.params, n.severity);
    takeForce(world, f, a);
  }
  orderForce(world, f);
  opNews(world, f); // the events of the plan's operation, told to the side's own log (opNews.ts)
  thinkGroupFires(world, f);
  stepGroups(world, groupsOf(world, f.id));
  dealTanks(world, f.id, groupsOf(world, f.id)); // (who deals with the tanks that reach a group's foot: tankDeal.ts)
  stepRaids(world, f, groupsOf(world, f.id)); // (what raiders do at a building, a track: raidInput.ts)
  thinkCommanders(world, f);
  thinkGroupWorks(world, f);
  noteFacts(world, groupsOf(world, f.id)); // (for the group list: groupFacts.ts)
  // (the transport jobs of the side: trucks and trains are not in groups)
  thinkTransport(world, f);
}

/**
 * WHEN IN THE SECOND: the sides follow each other `apart` ticks, so that no two of them think in one tick, and none in the ticks that
 * carry the once-a-second work of the world (0) and the sight (0 and 10), nor in those of
 * the front field (13 and 18 of every other second). Between a side's look and its order its plan is judged beside the war (staff.ts). A side's front info is built `info` (every other second, sim.ts),
 * the tick before its look, so that it reads fresh information. For at most four sides.
 */
export const COMMAND_TICKS = { info: 1, look: 2, order: 9, apart: 5 } as const;

/** What the coming tick waits for: the staff's answer for the side that orders at it, when it is not there yet; null: nothing. */
export function commandWait(world: World): Promise<void> | null {
  return world.result ? null : staffWait(world, (f) => commandPart(world.tick, world.tickHz, f) === 'order');
}
/** Does it wait? */
export function commandWaits(world: World): boolean {
  return !world.result && staffMissing(world, (f) => commandPart(world.tick, world.tickHz, f) === 'order');
}

/** The part of the command that side `f` does in this tick. */
export function commandPart(tick: number, hz: number, f: number): 'look' | 'order' | null {
  const at = (tick - f * COMMAND_TICKS.apart) % hz;
  return at === COMMAND_TICKS.look ? 'look' : at === COMMAND_TICKS.order ? 'order' : null;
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
