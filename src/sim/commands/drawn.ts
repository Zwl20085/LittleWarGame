import { calledOff } from '../groups/prepPlan';
import { cancelRail, orderRailFire } from '../railGuns';
import { allyGround } from '../pactGround';
import { cancelArrow6, cancelLine6, openArrow6, openLine6, relevel6 } from '../groups/playerOrders';
import { ENGINEER_JOBS } from '../engineerTable';
import { isLevel } from '../orderPriority';
import type { Command, CommandOutcome } from '../commands';
import { cancelMission, fireBoard, openMission } from '../fireMission';
import { ARMS, cancelSalvo, orderSalvo } from '../groups/salvoPlan';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, validUnitIds, finiteV2 } from './shared';

type DrawnCommand = Extract<Command, { type: 'drawDefenceLine' | 'cancelDefenceLine' | 'drawAttackArrow' | 'cancelAttackArrow' | 'orderBarrage' | 'cancelBarrage' | 'setAutoArtillery' | 'setPriority' }>;

/**
 * 6.0 drawn orders (docs/V6_DESIGN.md 3.2): the player's side of groups/playerOrders.ts and drawnAxis.ts. The handlers only check
 * the message's shape; the orders themselves are validated and made there.
 */
export function applyDrawn(match: Match, f: Faction, c: DrawnCommand): CommandOutcome {
  const w = match.world;
  switch (c.type) {
    case 'drawDefenceLine': {
      if (c.flip !== undefined && typeof c.flip !== 'boolean') return fail('BAD_VALUE');
      const r = openLine6(w, f, c.points, c.flip);
      return r.ok ? OK : fail(r.reason);
    }
    case 'cancelDefenceLine':
      if (!Number.isInteger(c.lineId)) return fail('BAD_VALUE');
      return cancelLine6(w, f, c.lineId) ? OK : fail('NO_ORDER');
    case 'drawAttackArrow': {
      if (c.unitIds !== undefined && !validUnitIds(c.unitIds)) return fail('BAD_VALUE');
      if (c.level !== undefined && !isLevel(c.level)) return fail('BAD_VALUE');
      if (Array.isArray(c.points) && c.points.length && finiteV2(c.points[c.points.length - 1]) && allyGround(w, f.id, c.points[c.points.length - 1])) return fail('ALLY');
      // 6.0 battle groups: the arrow is obeyed by the groups near its tail (groups/playerOrders.ts)
      const r6 = openArrow6(w, f, { points: c.points, unitIds: c.unitIds, level: c.level });
      return r6.ok ? OK : fail(r6.reason);
    }
    case 'orderBarrage': {
      if (finiteV2(c.a) && finiteV2(c.b) && allyGround(w, f.id, { x: (c.a.x + c.b.x) / 2, z: (c.a.z + c.b.z) / 2 })) return fail('ALLY');
      if (c.arm === 'rail') {
        const r = finiteV2(c.a) && finiteV2(c.b) ? orderRailFire(w, f, { a: c.a, b: c.b, halfW: c.halfW }) : 'BAD_VALUE';
        return r === null ? OK : fail(r === 'UNSEEN' ? 'OUT_OF_RANGE' : r);
      }
      if (c.arm !== undefined) {
        if (!(c.arm in ARMS)) return fail('BAD_VALUE');
        const s = finiteV2(c.a) && finiteV2(c.b) ? orderSalvo(w, f, { a: c.a, b: c.b, halfW: c.halfW }, c.arm) : null;
        return !s ? fail('BAD_VALUE') : s.ok ? OK : fail(s.reason === 'UNSEEN' ? 'OUT_OF_RANGE' : s.reason);
      }
      const r = openMission(w, f, { kind: 'player', shape: { a: c.a, b: c.b, halfW: c.halfW }, rounds: c.rounds });
      return r.ok ? OK : fail(r.reason === 'UNSEEN' ? 'OUT_OF_RANGE' : r.reason);
    }
    case 'cancelBarrage':
      if (!Number.isInteger(c.missionId)) return fail('BAD_VALUE');
      if (c.arm === 'rail') { const had = f.railBooks?.some((b) => b.id === c.missionId) ?? false; calledOff(f, c.missionId); cancelRail(f, c.missionId); return had ? OK : fail('NO_ORDER'); }
      if (c.arm === undefined) calledOff(f, c.missionId);
      return (c.arm !== undefined ? cancelSalvo(f, c.missionId) : cancelMission(w, f, c.missionId)) ? OK : fail('NO_ORDER');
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
        const t = f.command.tasks.list.find((x) => x.id === c.id);
        if (!t) return fail('NO_ORDER');
        t.level = c.level;
        // (its units carry the level: the door compares it when another command asks for them)
        relevel6(w, f, 'arrow', t.id);
        return OK;
      }
      if (c.target === 'line') {
        const l = f.drawn?.lines.find((x) => x.id === c.id);
        if (!l) return fail('NO_ORDER');
        l.level = c.level;
        relevel6(w, f, 'line', l.id);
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
      return cancelArrow6(w, f, c.taskId) ? OK : fail('NO_ORDER');
  }
}
