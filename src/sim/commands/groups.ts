import { groupById, setTask } from '../groups/battleGroups';
import { unbind } from '../groups/playerOrders';
import { COMMAND6_AB, type GroupTaskKind, type Level as TaskLevel } from '../groups/contracts';
import { isLevel, ORDER_PRIORITY } from '../orderPriority';
import type { Match } from '../sim';
import type { Faction } from '../types';
import type { Command, CommandOutcome } from '../commands';
import { fail, OK } from './shared';

type GroupCommand = Extract<Command, { type: 'groupTask' }>;

/** What the player may ask of a group himself (the rest are the HQ's and the executor's). */
export const PLAYER_GROUP_TASKS = ['hold', 'attack', 'reserve', 'withdraw'] as const satisfies readonly GroupTaskKind[];
/** The place a player's task covers when he gives one point (m). */
export const GROUP_TASK_R = 200;

/**
 * 6.0 the player gives a battle group a task (docs/ARCHITECTURE_6.md section 5, rule 5): an AREA round the place he
 * clicked, facing from the group toward it (an attack) or away from his capital (a hold); `none` takes the task away,
 * and the HQ's force plan may give the group one again.
 */
export function applyGroupTask(match: Match, f: Faction, c: GroupCommand): CommandOutcome {
  const w = match.world;
  if (!COMMAND6_AB.on) return fail('DISABLED');
  if (!Number.isInteger(c.groupId)) return fail('BAD_VALUE');
  const g = groupById(w, c.groupId);
  if (!g || g.owner !== f.id) return fail('STALE_TARGET');
  // (a task from the panel is the group's own: it leaves the arrow or the line it was bound to)
  unbind(f, g.id);
  if (c.task === 'none') { setTask(w, g, null); return OK; }
  if (!(PLAYER_GROUP_TASKS as readonly string[]).includes(c.task) || !c.pos || !Number.isFinite(c.pos.x) || !Number.isFinite(c.pos.z)) return fail('BAD_VALUE');
  if (!w.terrain.inBounds(c.pos.x, c.pos.z)) return fail('OUT_OF_BOUNDS');
  if (c.level !== undefined && !isLevel(c.level)) return fail('BAD_VALUE');
  const hq = w.hqPos(f.id);
  const from = c.task === 'attack' ? g.centre : hq;
  const facing = Math.atan2(c.pos.z - from.z, c.pos.x - from.x);
  setTask(w, g, {
    kind: c.task, area: { a: { ...c.pos }, b: { ...c.pos }, depthM: GROUP_TASK_R }, facing,
    axis: c.task === 'attack' ? [{ ...g.centre }, { ...c.pos }] : undefined,
    level: ORDER_PRIORITY.level[c.level ?? 'normal'] as TaskLevel, byPlayer: true,
  });
  return OK;
}
