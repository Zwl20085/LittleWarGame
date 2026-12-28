import { ARMS } from '../groups/salvoPlan';
import { stopAutoResearch } from '../upgrades';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { RAID } from '../groups/raidInput';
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

export function applySetSalvoGroups(f: Faction, c: C<'setSalvoGroups'>): CommandOutcome {
  const arm = c.arm ?? 'salvo';
  if (!(arm in ARMS) || (c.n !== null && (!Number.isInteger(c.n) || c.n < 0 || c.n > ARMS[arm].playerMost))) return fail('BAD_VALUE');
  if (arm === 'salvo') f.salvoGroups = c.n ?? undefined; else if (arm === 'tactical') f.tacticalGroups = c.n ?? undefined; else f.missileGroups = c.n ?? undefined;
  const type = ARMS[arm].type;
  if (c.n !== null && f.declined?.[type] !== undefined) { f.declined = { ...f.declined }; delete f.declined[type]; } // (he wants them after all)
  return OK;
}

export function applySetRaidGroups(f: Faction, c: C<'setRaidGroups'>): CommandOutcome {
  // (set to undefined, not deleted: the browser's mirror only takes over the fields a side has)
  if (c.n === null) { f.raidGroups = undefined; return OK; }
  if (!Number.isInteger(c.n) || c.n < 0 || c.n > RAID.groupsMax) return fail('BAD_VALUE');
  f.raidGroups = c.n;
  return OK;
}
