import { endSentBack } from '../groups/unitContext';
import { groundSeenBy } from '../frontline';
import type { World } from '../world';
import { playerTakes } from '../worksHold';
import type { Command, CommandFail, CommandOutcome } from '../commands';
import { blowBridge, cancelDemolition, prepareDemolition, type DemolitionFail } from '../demolition';
import { cancelPontoon, openPontoon, type PontoonFail } from '../pontoon';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, finiteV2, validUnitIds } from './shared';

/** The engineers the player named for an errand are the player's from now: their mission or works job is told at once (unitIntent.playerTakes). */
function named(w: World, owner: number, ids: readonly number[] | undefined): void {
  for (const id of ids ?? []) { const u = w.unitAlive(id); if (u && u.owner === owner && u.def.id === 'engineer') { playerTakes(u); endSentBack(u); } }
}

type EngineerCommand = Extract<Command, { type: 'prepareDemolition' | 'blowBridge' | 'cancelDemolition' | 'buildPontoon' | 'cancelPontoon' }>;

const DEMOLITION_FAIL: Record<DemolitionFail, CommandFail> = {
  BAD_VALUE: 'BAD_VALUE', STALE_TARGET: 'STALE_TARGET', DISABLED: 'DISABLED', BUSY: 'CHARGES_SET', NOT_HELD: 'BRIDGE_NOT_HELD', CONTESTED: 'ENEMY_NEAR',
  INSUFFICIENT_M: 'INSUFFICIENT_M', NO_ENGINEER: 'NO_ENGINEER', NO_ORDER: 'NO_CHARGES', NOT_OWNER: 'NOT_OWNER',
};
const PONTOON_FAIL: Record<PontoonFail, CommandFail> = {
  BAD_VALUE: 'BAD_VALUE', OUT_OF_BOUNDS: 'OUT_OF_BOUNDS', DISABLED: 'DISABLED', BAD_SITE: 'NO_RIVER', TOO_LONG: 'RIVER_WIDE', BUSY: 'CROSSING_NEAR',
  CONTESTED: 'ENEMY_NEAR', INSUFFICIENT_M: 'INSUFFICIENT_M',
};

/**
 * 6.0 stage C engineer orders (docs/V6_DESIGN.md 4.5): the player's side of demolition.ts and pontoon.ts. The handlers
 * check only the message's shape; the orders are validated and made by `prepareDemolition` / `blowBridge` /
 * `openPontoon`, which the HQ's planners call directly.
 */
export function applyEngineer(match: Match, f: Faction, c: EngineerCommand): CommandOutcome {
  const w = match.world;
  const ownerAt = (p: { x: number; z: number }): number => groundSeenBy(match, f.id).ownerAt(p);
  switch (c.type) {
    case 'prepareDemolition': {
      if (!Number.isInteger(c.site) || (c.unitIds !== undefined && !validUnitIds(c.unitIds)) || (c.blow !== undefined && typeof c.blow !== 'boolean')) return fail('BAD_VALUE');
      const r = prepareDemolition(w, f, c.site, { manual: true, ownerAt, engineers: c.unitIds, blowWhenReady: c.blow });
      if (r.ok) named(w, f.id, c.unitIds);
      return r.ok ? OK : fail(DEMOLITION_FAIL[r.reason]);
    }
    case 'blowBridge': {
      if (!Number.isInteger(c.site)) return fail('BAD_VALUE');
      const r = blowBridge(w, f, c.site);
      return r.ok ? OK : fail(DEMOLITION_FAIL[r.reason]);
    }
    case 'cancelDemolition': {
      if (!Number.isInteger(c.site)) return fail('BAD_VALUE');
      const r = cancelDemolition(w, f, c.site);
      return r.ok ? OK : fail(DEMOLITION_FAIL[r.reason]);
    }
    case 'buildPontoon': {
      if (!finiteV2(c.pos) || (c.unitIds !== undefined && !validUnitIds(c.unitIds))) return fail('BAD_VALUE');
      const r = openPontoon(w, f, c.pos, { manual: true, ownerAt, engineers: c.unitIds });
      if (r.ok) named(w, f.id, c.unitIds);
      return r.ok ? OK : fail(PONTOON_FAIL[r.reason]);
    }
    case 'cancelPontoon':
      if (!Number.isInteger(c.fortId)) return fail('BAD_VALUE');
      return cancelPontoon(w, f, c.fortId) ? OK : fail('STALE_TARGET');
  }
}
