import { ARMS } from '../groups/salvoPlan';
import { stopAutoResearch } from '../upgrades';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { COUNTED, mostOf } from '../groups/groupCount';
import { OK, fail } from './shared';

type C<T extends Command['type']> = Extract<Command, { type: T }>;

/**
 * 3.0.1 auto toggles (斗蛐蛐: the player may just watch). Each hands one 3.0 system to the HQ staff
 * (on, the default) or takes it over (off), like 2.2.1's `setAutoInvest`. Booleans only.
 */
export function applySetAutoResearch(match: Match, f: Faction, c: C<'setAutoResearch'>): CommandOutcome {
  if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
  f.autoResearch = c.on;
  if (!c.on) stopAutoResearch(match.world, f);
  return OK;
}

export function applySetAutoEngineering(f: Faction, c: C<'setAutoEngineering'>): CommandOutcome {
  if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
  f.autoEngineering = c.on;
  return OK;
}

/** On: the HQ takes the directive back at once (a manual directive in force stops pausing it). */
export function applySetAutoCommand(f: Faction, c: C<'setAutoCommand'>): CommandOutcome {
  if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
  f.autoCommand = c.on;
  if (c.on && f.directive.manual) f.directive = { ...f.directive, manual: false, forced: false };
  return OK;
}

/** `n` null: the commander decides again. */
export function applySetGroupCount(f: Faction, c: C<'setGroupCount'>): CommandOutcome {
  if (!COUNTED.includes(c.kind) || (c.n !== null && (!Number.isInteger(c.n) || c.n < 0 || c.n > mostOf(c.kind)))) return fail('BAD_VALUE');
  f.groupsSaid = { ...f.groupsSaid };
  if (c.n === null) { delete f.groupsSaid[c.kind]; return OK; }
  f.groupsSaid[c.kind] = c.n;
  const type = c.kind === 'raid' ? null : ARMS[c.kind].type;
  if (type !== null && f.declined?.[type] !== undefined) { f.declined = { ...f.declined }; delete f.declined[type]; } // (he wants them after all)
  return OK;
}
