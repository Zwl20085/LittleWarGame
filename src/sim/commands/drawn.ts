import type { Command, CommandOutcome } from '../commands';
import { cancelAxisTask, openAxisTask } from '../drawnAxis';
import { assignLineEngineers, cancelDefenceLine, openDefenceLine } from '../drawnLines';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, validUnitIds } from './shared';

type DrawnCommand = Extract<Command, { type: 'drawDefenceLine' | 'cancelDefenceLine' | 'assignLineEngineers' | 'drawAttackArrow' | 'cancelAttackArrow' }>;

/**
 * 6.0 drawn orders (docs/V6_DESIGN.md 3.2): the player's side of drawnLines.ts / drawnAxis.ts. The handlers only check
 * the message's shape; the orders themselves are validated and made by `openDefenceLine` / `openAxisTask`, which an AI
 * planner calls directly.
 */
export function applyDrawn(match: Match, f: Faction, c: DrawnCommand): CommandOutcome {
  const w = match.world;
  switch (c.type) {
    case 'drawDefenceLine': {
      if (c.flip !== undefined && typeof c.flip !== 'boolean') return fail('BAD_VALUE');
      if (c.unitIds !== undefined && !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      const r = openDefenceLine(w, f, { points: c.points, template: c.template, flip: c.flip, manual: true, engineers: c.unitIds, ownerAt: (p) => match.front.ownerAt(p) });
      return r.ok ? OK : fail(r.reason);
    }
    case 'cancelDefenceLine':
      if (!Number.isInteger(c.lineId)) return fail('BAD_VALUE');
      return cancelDefenceLine(w, f, c.lineId) ? OK : fail('NO_ORDER');
    case 'assignLineEngineers': {
      if (!Number.isInteger(c.lineId) || !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      const n = assignLineEngineers(w, f, c.lineId, c.unitIds);
      return n < 0 ? fail('NO_ORDER') : n === 0 ? fail('NO_ENGINEER') : OK;
    }
    case 'drawAttackArrow': {
      if (c.unitIds !== undefined && !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      const r = openAxisTask(w, f, { points: c.points, unitIds: c.unitIds && c.unitIds.length > 0 ? c.unitIds : undefined, manual: true });
      if (!r.ok) return fail(r.reason);
      return r.skipped > 0 ? { ok: true, skipped: { of: r.task.need + r.skipped, routing: 0, unreachable: r.skipped } } : OK;
    }
    case 'cancelAttackArrow':
      if (!Number.isInteger(c.taskId)) return fail('BAD_VALUE');
      return cancelAxisTask(w, f, c.taskId) ? OK : fail('NO_ORDER');
  }
}
