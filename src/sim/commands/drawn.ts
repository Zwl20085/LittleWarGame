import { COMMAND6_AB } from '../groups/contracts';
import { cancelArrow6, cancelLine6, manLine6, nameEngineers6, openArrow6, relevel6 } from '../groups/playerOrders';
import { ENGINEER_JOBS } from '../engineerTable';
import { isLevel } from '../orderPriority';
import type { Command, CommandOutcome } from '../commands';
import { cancelAxisTask, openAxisTask } from '../drawnAxis';
import { assignLineEngineers, cancelDefenceLine, openDefenceLine } from '../drawnLines';
import { cancelMission, fireBoard, openMission } from '../fireMission';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, validUnitIds } from './shared';

type DrawnCommand = Extract<Command, { type: 'drawDefenceLine' | 'cancelDefenceLine' | 'assignLineEngineers' | 'drawAttackArrow' | 'cancelAttackArrow' | 'orderBarrage' | 'cancelBarrage' | 'setAutoArtillery' | 'setPriority' }>;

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
      // (6.0 battle groups: the line's holding goes to the infantry groups near it, named engineers are recorded on it for
      // the groups' works: groups/playerOrders.ts; none of the old marks of a unit is written)
      const r = openDefenceLine(w, f, { points: c.points, template: c.template, flip: c.flip, manual: true, engineers: COMMAND6_AB.on ? undefined : c.unitIds, ownerAt: (p) => match.front.ownerAt(p) });
      if (r.ok && COMMAND6_AB.on) { if (c.unitIds?.length) nameEngineers6(w, f, r.line.id, c.unitIds); manLine6(w, f, r.line); }
      return r.ok ? OK : fail(r.reason);
    }
    case 'cancelDefenceLine':
      if (!Number.isInteger(c.lineId)) return fail('BAD_VALUE');
      if (COMMAND6_AB.on) cancelLine6(w, f, c.lineId);
      return cancelDefenceLine(w, f, c.lineId) ? OK : fail('NO_ORDER');
    case 'assignLineEngineers': {
      if (!Number.isInteger(c.lineId) || !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      // (6.0 battle groups: the engineers are recorded on the line and the groups' works send them: playerOrders.nameEngineers6)
      const n = COMMAND6_AB.on ? nameEngineers6(w, f, c.lineId, c.unitIds) : assignLineEngineers(w, f, c.lineId, c.unitIds);
      return n < 0 ? fail('NO_ORDER') : n === 0 ? fail('NO_ENGINEER') : OK;
    }
    case 'drawAttackArrow': {
      if (c.unitIds !== undefined && !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      if (c.level !== undefined && !isLevel(c.level)) return fail('BAD_VALUE');
      if (COMMAND6_AB.on) {
        // 6.0 battle groups: the arrow is obeyed by the groups near its tail (groups/playerOrders.ts)
        const r6 = openArrow6(w, f, { points: c.points, unitIds: c.unitIds, level: c.level });
        return r6.ok ? OK : fail(r6.reason);
      }
      const r = openAxisTask(w, f, { points: c.points, unitIds: c.unitIds && c.unitIds.length > 0 ? c.unitIds : undefined, manual: true, level: c.level });
      if (!r.ok) return fail(r.reason);
      return r.skipped > 0 ? { ok: true, skipped: { of: r.task.need + r.skipped, routing: 0, unreachable: r.skipped } } : OK;
    }
    case 'orderBarrage': {
      const r = openMission(w, f, { kind: 'player', shape: { a: c.a, b: c.b, halfW: c.halfW }, rounds: c.rounds });
      return r.ok ? OK : fail(r.reason === 'UNSEEN' ? 'OUT_OF_RANGE' : r.reason);
    }
    case 'cancelBarrage':
      if (!Number.isInteger(c.missionId)) return fail('BAD_VALUE');
      return cancelMission(w, f, c.missionId) ? OK : fail('NO_ORDER');
    case 'setAutoArtillery':
      if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
      fireBoard(f).auto = c.on;
      if (!c.on) for (const m of fireBoard(f).missions) if (m.kind !== 'player') cancelMission(w, f, m.id);
      return OK;
    case 'setPriority': {
      // (the player's own commands only: the HQ sets the levels of its operations itself)
      if (!Number.isInteger(c.id) || !isLevel(c.level)) return fail('BAD_VALUE');
      if (c.target === 'unit') {
        // (his direct orders to these units: shown, and read wherever direct orders compete)
        if (!validUnitIds(c.unitIds)) return fail('BAD_VALUE');
        let n = 0;
        for (const id of c.unitIds) { const u = w.unitAlive(id); if (u && u.owner === f.id) { u.orderLevel = c.level === 'normal' ? undefined : c.level; n++; } }
        return n > 0 ? OK : fail('STALE_TARGET');
      }
      if (c.target === 'job') {
        if (typeof c.kind !== 'string' || !(c.kind in ENGINEER_JOBS.rank)) return fail('BAD_VALUE');
        const lv = (f.command.levels ??= {});
        if (c.level === 'normal') delete lv[`job:${c.kind}:${c.id}`];
        else lv[`job:${c.kind}:${c.id}`] = c.level;
        return OK;
      }
      if (c.target === 'arrow') {
        const t = f.command.tasks.list.find((x) => x.id === c.id && x.kind === 'axis' && x.manual);
        if (!t) return fail('NO_ORDER');
        t.level = c.level;
        // (its units carry the level: the door compares it when another command asks for them)
        if (COMMAND6_AB.on) { relevel6(w, f, 'arrow', t.id); return OK; }
        for (const id of t.force ?? []) { const u = w.unitAlive(id); if (u?.intent && u.intent.missionId === t.id) u.intent.level = c.level; }
        return OK;
      }
      if (c.target === 'line') {
        const l = f.drawn?.lines.find((x) => x.id === c.id && x.manual);
        if (!l) return fail('NO_ORDER');
        l.level = c.level;
        if (COMMAND6_AB.on) relevel6(w, f, 'line', l.id);
        return OK;
      }
      if (c.target === 'barrage') {
        const m = f.command.fire?.missions.find((x) => x.id === c.id && x.kind === 'player');
        if (!m) return fail('NO_ORDER');
        m.level = c.level;
        return OK;
      }
      return fail('BAD_VALUE');
    }
    case 'cancelAttackArrow':
      if (!Number.isInteger(c.taskId)) return fail('BAD_VALUE');
      if (COMMAND6_AB.on) return cancelArrow6(w, f, c.taskId) ? OK : fail('NO_ORDER');
      return cancelAxisTask(w, f, c.taskId) ? OK : fail('NO_ORDER');
  }
}
