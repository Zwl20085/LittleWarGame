import type { CommandFail, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { V2 } from '../vec';

/** Shared validators / result helpers for the command handler modules. */
export const fail = (reason: CommandFail): CommandOutcome => ({ ok: false, reason });
export const OK: CommandOutcome = { ok: true };

export const finiteV2 = (p: V2 | undefined): p is V2 => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

/**
 * Sanity bound on the id list of one message (malformed input), far above any army: not a selection limit. Up to 6.0 this
 * was 64 and an order naming more units was refused whole (`BAD_VALUE`): a large box selection could not be commanded.
 */
const MAX_ORDER_IDS = 65536;
export const validUnitIds = (ids: number[] | undefined): ids is number[] => Array.isArray(ids) && ids.length <= MAX_ORDER_IDS && ids.every((i) => Number.isInteger(i));

/** A unit the player may produce (review HIGH 3: not the train, not a front commander). */
export const producibleId = (w: Match['world'], id: string): boolean => !!w.data.units.get(id)?.producible && id !== w.data.rules.command.commander_unit;
