import { groupById, setTask } from '../groups/battleGroups';
import { firingArea } from '../groups/groupFires';
import { unbind } from '../groups/playerOrders';
import { type GroupKind, type GroupTaskKind, type Level as TaskLevel } from '../groups/contracts';
import { isLevel, ORDER_PRIORITY } from '../orderPriority';
import type { Match } from '../sim';
import type { Faction } from '../types';
import type { Command, CommandOutcome } from '../commands';
import { allyGround } from '../pactGround';
import { fail, OK } from './shared';

type GroupCommand = Extract<Command, { type: 'groupTask' }>;

/** What the player may ask of a group himself (the rest are the HQ's and the executor's). */
export const PLAYER_GROUP_TASKS = ['hold', 'attack', 'reserve', 'withdraw'] as const satisfies readonly GroupTaskKind[];
/** Of `kind`: a guard is fixed weapons and garrisons, which stand where they stand; a rocket battery holds and takes no ground. */
export const playerTasksOf = (kind: GroupKind): readonly (typeof PLAYER_GROUP_TASKS)[number][] => (kind === 'guard' ? [] : kind === 'salvo' || kind === 'missile' ? ['reserve', 'withdraw'] : PLAYER_GROUP_TASKS);
/** The place a player's task covers when he gives one point (m). */
export const GROUP_TASK_R = 200;
/** ... of a reserve or a withdrawal, which are orders to GO there: with 200 m a group 170 m off was in place already and stood still. Guns stand close together. */
export const GROUP_GO_R = { group: 100, guns: 60 } as const;

/**
 * 6.0 the player gives a battle group a task (docs/ARCHITECTURE_6.md section 5, rule 5): an AREA round the place he
 * clicked, facing from the group toward it (an attack) or away from his capital (a hold); `none` takes the task away,
 * and the HQ's force plan may give the group one again.
 * GUNS do not go to the place, they bring it under fire: an attack or a hold given to an artillery group is a `support`
 * task whose area is where the battery stands for it (groupFires.firingArea), and it reports in place there.
 */
export function applyGroupTask(match: Match, f: Faction, c: GroupCommand): CommandOutcome {
  const w = match.world;
  if (!Number.isInteger(c.groupId)) return fail('BAD_VALUE');
  const g = groupById(w, c.groupId);
  if (!g || g.owner !== f.id) return fail('STALE_TARGET');
  // (a task from the panel is the group's own: it leaves the arrow or the line it was bound to; a refused one changes nothing)
  if (c.task === 'none') { unbind(f, g.id); setTask(w, g, null); return OK; }
  if (!(PLAYER_GROUP_TASKS as readonly string[]).includes(c.task) || !c.pos || !Number.isFinite(c.pos.x) || !Number.isFinite(c.pos.z)) return fail('BAD_VALUE');
  if (!playerTasksOf(g.kind).includes(c.task)) return fail('FIXED_GROUP');
  if (!w.terrain.inBounds(c.pos.x, c.pos.z)) return fail('OUT_OF_BOUNDS');
  if (c.level !== undefined && !isLevel(c.level)) return fail('BAD_VALUE');
  if (c.task === 'attack' && allyGround(w, f.id, c.pos)) return fail('ALLY');
  const hq = w.hqPos(f.id);
  const from = c.task === 'attack' ? g.centre : hq;
  const facing = Math.atan2(c.pos.z - from.z, c.pos.x - from.x);
  const level = ORDER_PRIORITY.level[c.level ?? 'normal'] as TaskLevel;
  const area = { a: { ...c.pos }, b: { ...c.pos }, depthM: c.task === 'reserve' || c.task === 'withdraw' ? (g.kind === 'artillery' ? GROUP_GO_R.guns : GROUP_GO_R.group) : GROUP_TASK_R };
  const axis = c.task === 'attack' ? [{ ...g.centre }, { ...c.pos }] : undefined;
  unbind(f, g.id);
  const range = g.kind === 'artillery' && (c.task === 'attack' || c.task === 'hold') ? Math.max(0, ...g.members.map((id) => w.unitAlive(id)?.primary?.range ?? 0)) : 0;
  if (range > 0) setTask(w, g, { kind: 'support', area: firingArea({ kind: c.task, area, facing, axis }, range, w.terrain), at: { ...c.pos }, facing, level, byPlayer: true });
  else setTask(w, g, { kind: c.task, area, facing, axis, level, byPlayer: true });
  return OK;
}
