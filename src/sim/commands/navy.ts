import type { Command, CommandOutcome } from '../commands';
import { cancelLanding, orderLanding } from '../groups/landing';
import { disband, firingWater, havenFor, orderShip } from '../naval/fleetPlan';
import { placeOf, setTask } from '../naval/navalExec';
import { nearestWater } from '../naval/seaNav';
import { nearHq } from '../naval/shore';
import { portsOf } from '../naval/seaSupply';
import { harbourOf, isMerchant, isSubmarine, isSupplyShip, isTroopShip, navyOf, SHIP_TYPES, type ShipTask, type ShipType } from '../naval/ships';
import { placeContested, placeOwner } from '../settlements';
import type { Match } from '../sim';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { fail, finiteV2, OK, validUnitIds } from './shared';

/**
 * The player at sea (docs/NAVAL_DESIGN.md 4). A ship he orders about is his (`ShipState.player`) until the order is done (a target sunk, a
 * place shelled, a cargo landed) or he hands it back (`resume`); one sent to a place or told to lie still stays there.
 */
type UnitOrder = Extract<Command, { type: 'unitOrder' }>;
/** A supply ship told to go this near an own quay lands what it carries there; a click this near it means the port (m). */
const PORT_CLICK_M = 260;

/** The player's word: now, or after what the ship is doing for him (`queue`). */
function tell(w: World, u: Unit, task: ShipTask, queue = false): void {
  const s = u.ship!;
  if (queue && s.player && s.task.kind !== 'hold') { s.queue.push(task); return; }
  s.queue = [];
  s.noShot = null;
  setTask(w, u, task, true);
}

/** How many of `ships` could not obey. */
export function orderShips(match: Match, ships: readonly Unit[], c: UnitOrder): number {
  const w = match.world;
  let left = 0;
  ships.forEach((u, k) => {
    if (isMerchant(u)) { left++; return; }
    switch (c.order) {
      case 'resume': u.ship!.queue = []; setTask(w, u, { kind: 'hold' }); return;
      case 'hold': case 'face': tell(w, u, { kind: 'hold' }); return;
      case 'retreat': {
        const p = havenFor(w, u.owner, u.pos);
        if (p) tell(w, u, { kind: isTroopShip(u) && u.ship!.aboard.length > 0 ? 'unload' : 'port', place: p.id }, c.queue); else left++;
        return;
      }
      default: if (!c.pos || !goTo(match, u, c.pos, k, c.queue)) left++;
    }
  });
  return left;
}

/** Sail to `pos`; a warship told to go ashore shells the place, a supply ship puts into the port there. */
function goTo(match: Match, u: Unit, pos: V2, k: number, queue = false): boolean {
  const w = match.world;
  if (isTroopShip(u) && !nearestWater(w, pos, 24)) return orderLanding(w, w.factions[u.owner], pos, [], u) === null;
  if (isSupplyShip(u) || isTroopShip(u)) {
    for (const p of portsOf(w, u.owner)) {
      const h = harbourOf(w, p.id)!;
      if (dist(h.quay, pos) > PORT_CLICK_M && dist(p.pos, pos) > PORT_CLICK_M) continue;
      if (isTroopShip(u)) { tell(w, u, u.ship!.aboard.length > 0 ? { kind: 'unload', place: p.id } : { kind: 'port', place: p.id }, queue); return true; }
      tell(w, u, u.ship!.sp > 1 || u.ship!.aboard.length > 0 ? { kind: 'haul', dest: p.id } : { kind: 'port', place: p.id }, queue);
      return true;
    }
  } else if (!nearestWater(w, pos, 60)) return bombard(match, u, pos, queue);
  // (several ships: side by side)
  const a = k * 2.4;
  const r = k === 0 ? 0 : 60 + 22 * k;
  const at = nearestWater(w, { x: pos.x + Math.cos(a) * r, z: pos.z + Math.sin(a) * r }, 500, 24);
  if (!at) return false;
  tell(w, u, { kind: 'move', at }, queue);
  return true;
}

function bombard(match: Match, u: Unit, at: V2, queue = false): boolean {
  if (!u.primary || isSubmarine(u)) return false;
  const w = match.world;
  if (nearHq(w, u.owner, at)) return false;
  const from = !queue && dist(u.pos, at) <= u.primary.range * 0.9 ? { ...u.pos } : firingWater(w, u, at);
  if (!from) return false;
  tell(w, u, { kind: 'bombard', at: { ...at }, from, shots: 0 }, queue);
  return true;
}

/** Fight this one: a ship is hunted down, a unit on land is shelled where it stands. Supply ships take no part. */
export function focusShips(match: Match, ships: readonly Unit[], target: Unit): number {
  let left = 0;
  for (const u of ships) {
    if (!u.primary) left++;
    else if (target.ship) tell(match.world, u, { kind: 'attack', target: target.id });
    else if (!bombard(match, u, target.pos)) left++;
  }
  return left;
}

export function applyNavy(match: Match, f: Faction, c: Extract<Command, { type: 'buildShip' | 'cancelShip' | 'seaLane' | 'setAutoFleet' | 'landing' | 'callOffLanding' }>): CommandOutcome {
  const w = match.world;
  if (!w.map.sea) return fail('DISABLED');
  const n = navyOf(f);
  switch (c.type) {
    case 'buildShip': {
      if (!(SHIP_TYPES as readonly string[]).includes(c.unitId)) return fail('BAD_VALUE');
      const p = placeOf(w, c.placeId);
      if (!p || !harbourOf(w, c.placeId)) return fail('BAD_VALUE');
      if (placeOwner(w, p) !== f.id) return fail('NOT_OWNER');
      if (placeContested(w, p)) return fail('CONTESTED');
      if (n.orders.some((o) => o.place === p.id)) return fail('BUSY');
      const def = w.data.units.get(c.unitId)!;
      if (w.time < def.unlockSeconds) return fail('LOCKED');
      // (what the fleet has set aside for its own next ship goes to his first; what is lacking is saved for)
      orderShip(w, f, c.unitId as ShipType, p.id);
      return OK;
    }
    case 'cancelShip': {
      const o = n.orders.find((q) => q.id === c.orderId);
      if (!o) return fail('NO_ORDER');
      // (what is not yet built is paid back)
      const def = w.data.units.get(o.unitId)!;
      const k = o.paid ? Math.max(0, 1 - o.done / o.seconds) : 0; // (what waits for its money has cost nothing: the fund goes back by itself)
      f.p += def.costP * k; f.m += def.costM * k;
      f.spentTotalP -= def.costP * k; f.spentTotalM -= def.costM * k;
      n.orders = n.orders.filter((q) => q !== o);
      return OK;
    }
    case 'seaLane': {
      if (!harbourOf(w, c.placeId) || (c.wish !== null && c.wish !== 'on' && c.wish !== 'off')) return fail('BAD_VALUE');
      n.laneWish = { ...n.laneWish };
      if (c.wish === null) delete n.laneWish[c.placeId]; else n.laneWish[c.placeId] = c.wish;
      return OK;
    }
    case 'landing': {
      if (!finiteV2(c.pos) || (c.unitIds !== undefined && !validUnitIds(c.unitIds))) return fail('BAD_VALUE');
      const no = orderLanding(w, f, c.pos, c.unitIds ?? [], null);
      return no ? fail(no) : OK;
    }
    case 'callOffLanding': return cancelLanding(w, f, c.groupId) ? OK : fail('NO_ORDER');
    case 'setAutoFleet': {
      if (typeof c.on !== 'boolean') return fail('BAD_VALUE');
      n.auto = c.on;
      if (!c.on) disband(w, f);
      return OK;
    }
  }
}
