import { groundSeenBy } from './frontline';
import { orderSite } from './groups/groupWorks';
import type { Command, CommandFail, CommandOutcome } from './commands';
import { startMinefield, tierRules } from './minefields';
import type { Match } from './sim';
import type { Faction } from './types';
import { startUpgrade } from './worksTiers';
import { orderLine } from './beltPlan';

/**
 * 3.0 player commands for defensive works (V30 §7, §8), validated here so
 * commands.ts keeps a one-line hook. The HQ's engineers do the work (fortplans.planStructures).
 */
type WorksCommand = Extract<Command, { type: 'upgradeWork' | 'upgradeLine' | 'layMines' }>;

const OK: CommandOutcome = { ok: true };
const fail = (reason: CommandFail): CommandOutcome => ({ ok: false, reason });

const finite = (p: { x: number; z: number } | undefined): boolean => !!p && Number.isFinite(p.x) && Number.isFinite(p.z);

export function applyWorks(match: Match, f: Faction, c: WorksCommand): CommandOutcome {
  const w = match.world;
  switch (c.type) {
    case 'upgradeWork': {
      const fort = w.fortById(c.fortId);
      if (!fort || fort.hp <= 0) return fail('STALE_TARGET');
      const r = startUpgrade(w, f, fort);
      if (!r) { orderSite(f, fort.id); return OK; }
      return fail(r === 'NO_UPGRADE' ? 'MAX_LEVEL' : r);
    }
    case 'upgradeLine': {
      const bay = w.fortById(c.fortId);
      if (!bay || bay.hp <= 0 || bay.kind !== 'trench') return fail('STALE_TARGET');
      if (bay.owner !== f.id) return fail('NOT_OWNER');
      return orderLine(w, bay) ? OK : fail('MAX_LEVEL');
    }
    case 'layMines': {
      if (!finite(c.pos) || !Number.isFinite(c.facing) || !tierRules(w)) return fail('BAD_VALUE');
      const o = groundSeenBy(match, f.id).ownerAt(c.pos);
      if (o >= 0 && o !== f.id) return fail('BAD_SITE');
      const m = tierRules(w)!.minefield;
      if (f.p < m.cost_p) return fail('INSUFFICIENT_P');
      if (f.m < m.cost_m) return fail('INSUFFICIENT_M');
      const field = startMinefield(w, f, c.pos, c.facing);
      if (!field) return fail('BAD_SITE');
      orderSite(f, field.id);
      return OK;
    }
  }
}
