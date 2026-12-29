import { endSentBack } from '../groups/unitContext';
import type { Command, CommandOutcome } from '../commands';
import { TOW } from '../tow';
import type { Match } from '../sim';
import { groupGoals } from '../groupOrder';
import type { ManualTask, Unit } from '../types';
import { headingTo, type V2 } from '../vec';
import { OK, fail, finiteV2, validUnitIds } from './shared';
import { focusShips, orderShips } from './navy';
import { clearDuty } from '../engineerDuty';
import { orderRailGuns } from '../railGuns';

const UNIT_ORDERS: readonly string[] = ['move', 'moveHold', 'attackMove', 'retreat', 'hold', 'face', 'resume'];

/** The actor's own mobile units among `ids`, each once (dead, foreign and fixed ones are not part of the order). */
function ownedUnits(match: Match, actor: number, ids: number[]): Unit[] {
  const out: Unit[] = [];
  const seen = new Set<number>();
  for (const id of ids) {
    if (seen.has(id)) continue;
    seen.add(id);
    const u = match.world.unitAlive(id);
    if (u && u.owner === actor && !u.fixed) out.push(u);
  }
  return out;
}

/**
 * One group order (docs/V6_DESIGN.md 3.3): validated once, for a group of any size. Units that cannot obey (routing; no
 * ground they can reach near the point) are left out and counted in the outcome (`skipped`), the others obey. Only when
 * nobody can obey does the order fail (`ROUTING` / `UNREACHABLE`).
 */
export function applyUnitOrder(match: Match, c: Extract<Command, { type: 'unitOrder' }>, actor: number): CommandOutcome {
  const w = match.world;
  if (!validUnitIds(c.unitIds) || !UNIT_ORDERS.includes(c.order)) return fail('BAD_VALUE');
  if (c.queue !== undefined && typeof c.queue !== 'boolean') return fail('BAD_VALUE');
  if (c.pos !== undefined) {
    if (!finiteV2(c.pos)) return fail('BAD_VALUE');
    if (!w.terrain.inBounds(c.pos.x, c.pos.z)) return fail('OUT_OF_BOUNDS');
  }
  if (c.order === 'face' && !c.pos) return fail('BAD_VALUE');
  const units = ownedUnits(match, actor, c.unitIds);
  if (units.length === 0) return fail('NOT_OWNER');
  // Ships keep their own orders (naval/ships.ts ShipTask).
  const ships = units.filter((u) => u.ship);
  if (ships.length > 0) {
    const left = orderShips(match, ships, c);
    if (left === ships.length && ships.length === units.length) return fail('UNREACHABLE');
    if (ships.length === units.length) return left > 0 ? { ok: true, skipped: { of: ships.length, routing: 0, unreachable: left } } : OK;
    return applyUnitOrder(match, { ...c, unitIds: units.filter((u) => !u.ship).map((u) => u.id) }, actor);
  }
  // Railway guns go where the lines go (railGuns.ts).
  const guns = units.filter((u) => u.railGun);
  if (guns.length > 0) {
    const left = orderRailGuns(w, guns, c.order === 'retreat' || c.order === 'resume' || c.order === 'face' ? c.order : c.order === 'hold' || !c.pos ? 'hold' : 'move', c.pos, c.queue === true);
    if (guns.length === units.length) return left === guns.length ? fail('NO_TRACK') : left > 0 ? { ok: true, skipped: { of: guns.length, routing: 0, unreachable: left } } : OK;
    const rest = applyUnitOrder(match, { ...c, unitIds: units.filter((u) => !u.railGun).map((u) => u.id) }, actor);
    // (who can not is told for the whole selection; it fails only when nobody can)
    if (!rest.ok) return left === guns.length ? rest : { ok: true, skipped: { of: units.length, routing: 0, unreachable: left + units.length - guns.length } };
    return left === 0 ? rest : { ok: true, skipped: { of: units.length, routing: rest.skipped?.routing ?? 0, unreachable: left + (rest.skipped?.unreachable ?? 0) } };
  }
  if (c.order === 'resume') {
    for (const u of units) {
      u.manual = null;
      u.queue = [];
      u.behavior = 'advance';
      endSentBack(u);
    }
    return OK;
  }
  const able = c.order === 'retreat' ? units : units.filter((u) => !u.routing);
  const routing = units.length - able.length;
  if (able.length === 0) return fail('ROUTING');
  // Goal slots so a group does not converge on one point (groupOrder.ts); an order without a point needs none.
  const goalsFor = (c.order === 'move' || c.order === 'moveHold' || c.order === 'attackMove') && c.pos ? groupGoals(w, able, c.pos) : null;
  const unreachable = goalsFor ? goalsFor.unreachable.length : 0;
  if (goalsFor && goalsFor.goals.size === 0) return fail('UNREACHABLE');
  for (const u of able) {
    const dest: V2 | undefined = goalsFor ? goalsFor.goals.get(u.id) : u.pos;
    if (!dest) continue;
    const task: ManualTask =
      c.order === 'move' ? { type: 'move', dest, arrivedAt: null, hold: false }
      : c.order === 'moveHold' ? { type: 'move', dest, arrivedAt: null, hold: true }
      : c.order === 'attackMove' ? { type: 'attackMove', dest, clearSince: null }
      : c.order === 'retreat' ? { type: 'retreat' }
      : c.order === 'face' && c.pos ? { type: 'hold', pos: { ...u.pos }, facing: headingTo(u.pos, c.pos) }
      : { type: 'hold', pos: { ...u.pos } };
    if (c.queue && u.manual && !(u.manual.type === 'move' && u.manual.home) && u.queue.length < w.data.rules.manual_control.max_queued_commands) u.queue.push(task);
    else {
      // The player's direct order beats every mission: the job that held it is told at once (engineerDuty.ts).
      clearDuty(u);
      u.manual = task;
      u.queue = [];
      u.thinkAt = 0;
      u.repathAt = 0;
    }
  }
  return routing + unreachable > 0 ? { ok: true, skipped: { of: units.length, routing, unreachable } } : OK;
}

export function applyFocus(match: Match, c: Extract<Command, { type: 'focus' }>, actor: number): CommandOutcome {
  const w = match.world;
  if (!validUnitIds(c.unitIds) || !Number.isInteger(c.targetId)) return fail('BAD_VALUE');
  const t = w.unitAlive(c.targetId);
  if (!t || !w.knows(actor, t)) return fail('STALE_TARGET');
  if (w.inPact(actor, t.owner)) return fail('ALLY');
  const units = ownedUnits(match, actor, c.unitIds);
  if (units.length === 0) return fail('NOT_OWNER');
  const ships = units.filter((u) => u.ship);
  if (ships.length > 0 && focusShips(match, ships, t) === units.length) return fail('UNREACHABLE');
  for (const u of units) {
    if (u.ship) continue;
    clearDuty(u);
    u.manual = { type: 'focus', targetId: t.id, startedAt: w.time };
    u.queue = []; // (as every order that is not told to wait its turn)
    u.thinkAt = 0;
  }
  return OK;
}

/** Hold or free the rocket launcher of the squads named (a standing choice, not an order: whatever they do goes on). Units without one are passed over. */
export function applyHoldRockets(match: Match, c: Extract<Command, { type: 'holdRockets' }>, actor: number): CommandOutcome {
  if (!validUnitIds(c.unitIds) || typeof c.on !== 'boolean') return fail('BAD_VALUE');
  const units = ownedUnits(match, actor, c.unitIds);
  if (units.length === 0) return fail('NOT_OWNER');
  for (const u of units) if (u.launcher) u.holdRockets = c.on;
  return OK;
}

/** 6.0 stage E (tow.ts): forbid or allow the tow truck of the guns named (a standing choice, not an order). Units that are not towed guns are passed over; a gun limbered now unhitches at its next look. */
export function applyHoldTow(match: Match, c: Extract<Command, { type: 'holdTow' }>, actor: number): CommandOutcome {
  if (!validUnitIds(c.unitIds) || typeof c.on !== 'boolean') return fail('BAD_VALUE');
  const units = ownedUnits(match, actor, c.unitIds);
  if (units.length === 0) return fail('NOT_OWNER');
  for (const u of units) if (TOW.rows[u.def.arm]) u.noTow = c.on;
  return OK;
}
