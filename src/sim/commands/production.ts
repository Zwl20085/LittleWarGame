import { declineOrder, cancelQueued, placeSlots, replan, unitCount } from '../production';
import { railYard } from '../railGuns';
import { RAIL_GUNS } from '../railGunTable';
import { startBuilding, ECON_KINDS } from '../econ';
import { placeById, placeOwner } from '../settlements';
import { releaseFund } from '../econai';
import { startCaps } from '../template';
import type { Command, CommandOutcome } from '../commands';
import type { Match } from '../sim';
import type { Faction } from '../types';
import { OK, fail, producibleId } from './shared';

type C<T extends Command['type']> = Extract<Command, { type: T }>;

/** He has touched the settings of a type: what he cancelled of it before is forgotten, and the plan is made anew. */
function touched(match: Match, f: Faction, id: string): CommandOutcome {
  if (f.declined?.[id] !== undefined) { f.declined = { ...f.declined }; delete f.declined[id]; }
  replan(match.world, f);
  return OK;
}

/** Back to the automatic, one type or all: the weight of the mix he chose at the start, his side's own cap, not paused. */
export function applyResetProduction(match: Match, f: Faction, c: C<'resetProduction'>): CommandOutcome {
  const d = match.world.data.rules.proposed_defaults;
  if (c.unitId !== undefined && !producibleId(match.world, c.unitId)) return fail('BAD_VALUE');
  const start = f.startWeights ?? d.production_unit_weights;
  const caps = startCaps(match.world, f);
  for (const id of c.unitId !== undefined ? [c.unitId] : Object.keys(d.production_unit_weights)) {
    f.weights = { ...f.weights, [id]: start[id] ?? 0 };
    f.caps = { ...f.caps, [id]: caps[id] ?? 0 };
    f.paused = { ...f.paused, [id]: false };
    touched(match, f, id);
  }
  return OK;
}

/** (far beyond any use; the sizes stay finite) */
const MAX_WEIGHT = 1e4;

export function applySetWeight(match: Match, f: Faction, c: C<'setWeight'>): CommandOutcome {
  if (!Number.isFinite(c.weight) || c.weight < 0 || !producibleId(match.world, c.unitId)) return fail('BAD_VALUE');
  f.weights = { ...f.weights, [c.unitId]: Math.min(MAX_WEIGHT, c.weight) };
  return touched(match, f, c.unitId);
}

export function applySetCap(match: Match, f: Faction, c: C<'setCap'>): CommandOutcome {
  const w = match.world;
  if (!Number.isFinite(c.cap) || c.cap < 0 || !w.data.units.has(c.unitId) || !producibleId(w, c.unitId)) return fail('BAD_VALUE');
  f.caps = { ...f.caps, [c.unitId]: Math.round(c.cap) };
  return touched(match, f, c.unitId);
}

export function applyTogglePause(match: Match, f: Faction, c: C<'togglePause'>): CommandOutcome {
  const w = match.world;
  if (!w.data.units.has(c.unitId) || !producibleId(w, c.unitId)) return fail('BAD_VALUE');
  f.paused = { ...f.paused, [c.unitId]: !f.paused[c.unitId] };
  return touched(match, f, c.unitId);
}

export function applyQueueUnit(match: Match, f: Faction, c: C<'queueUnit'>, actor: number): CommandOutcome {
  const w = match.world;
  // Front commanders are appointed by the supreme HQ, never bought.
  if (!w.data.units.get(c.unitId)?.producible || c.unitId === w.data.rules.command.commander_unit) return fail('BAD_VALUE');
  const rail = RAIL_GUNS[c.unitId];
  if (rail) {
    if (!railYard(w, f)) return fail('NO_RAILWAY');
    if (unitCount(w, f, c.unitId) + f.manualQueue.filter((q) => q.unitId === c.unitId).length >= rail.most) return fail('RAIL_LIMIT');
  }
  if (c.placeId !== undefined) {
    // 2.2: queue at a chosen place, which must be ours and have a slot of the unit's facility.
    const p = placeById(w, c.placeId);
    if (!p) return fail('BAD_VALUE');
    if (placeOwner(w, p) !== actor) return fail('NOT_OWNER');
    if (placeSlots(w, p, w.data.units.get(c.unitId)!.facility) <= 0) return fail('NO_SLOT');
    f.manualQueue = [...f.manualQueue, { id: w.newId(), unitId: c.unitId, placeId: c.placeId }];
    replan(w, f);
    return OK;
  }
  f.manualQueue = [...f.manualQueue, { id: w.newId(), unitId: c.unitId }];
  replan(w, f);
  return OK;
}

export function applyBuildEcon(match: Match, f: Faction, c: C<'buildEcon'>): CommandOutcome {
  if (!ECON_KINDS.includes(c.kind)) return fail('BAD_VALUE');
  const r = startBuilding(match.world, f, c.placeId, c.kind);
  if (typeof r !== 'string') return OK;
  return fail(r === 'INSUFFICIENT_P' || r === 'INSUFFICIENT_M' || r === 'NOT_OWNER' || r === 'NO_SLOT' || r === 'NO_STRIP' || r === 'MOST_FIELDS' ? r : r === 'CONTESTED' ? 'CONTESTED' : 'BAD_VALUE');
}

export function applyCancelOrder(match: Match, f: Faction, c: C<'cancelOrder'>): CommandOutcome {
  return declineOrder(match.world, f, c.orderId) ? OK : fail('NO_ORDER');
}

export function applyCancelQueued(f: Faction, c: C<'cancelQueued'>): CommandOutcome {
  return cancelQueued(f, c.queueId) ? OK : fail('NO_ORDER');
}

export function applySetAlloc(f: Faction, c: C<'setAlloc'>): CommandOutcome {
  if (!Array.isArray(c.alloc) || c.alloc.length !== 3 || c.alloc.some((v) => typeof v !== 'number' || !Number.isFinite(v) || v < 0)) return fail('BAD_VALUE');
  const sum = c.alloc[0] + c.alloc[1] + c.alloc[2];
  if (!Number.isFinite(sum) || !(sum > 0)) return fail('BAD_VALUE');
  f.alloc = [c.alloc[0] / sum, c.alloc[1] / sum, c.alloc[2] / sum];
  return OK;
}

export function applySetAutoInvest(match: Match, f: Faction, c: C<'setAutoInvest'>): CommandOutcome {
  if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
  f.autoInvest = c.on;
  if (!c.on) releaseFund(match.world, f);
  return OK;
}

export function applySetAuto(f: Faction, c: C<'setAuto'>): CommandOutcome {
  if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
  f.autoEconomy = c.on;
  return OK;
}

export function applySetLock(f: Faction, c: C<'setLock'>): CommandOutcome {
  if (![0, 1, 2].includes(c.index) || typeof c.locked !== 'boolean') return fail('BAD_VALUE');
  const locks: [boolean, boolean, boolean] = [...f.locks];
  locks[c.index] = c.locked;
  f.locks = locks;
  return OK;
}

export function applyResetAlloc(match: Match, f: Faction): CommandOutcome {
  f.alloc = [...match.world.data.rules.economy.allocation_default] as [number, number, number];
  return OK;
}
