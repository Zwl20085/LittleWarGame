import { isSalvo } from './indirectTable';
import { salvoAt } from './groups/salvoPlan';
import { thinkUnit6 } from './groups/unitAction';
import { rearOf } from './supplyState';
import { selectTarget } from './combat';
import { moveTo, stop } from './movement';
import { thinkConvoyTruck } from './convoy';
import { musterDuty } from './muster';
import { isSupplyTruck } from './formulas';
import type { Unit } from './types';
import { lerpV, dist, type V2 } from './vec';
import type { World } from './world';
import { plated } from './armourFacing';
import { rocketReady } from './rounds';
import { maskedLong } from './lineOfFire';
import { steering } from './template';
import { goalState } from './goalState';
import { goalLost, spread } from './behaviorUtil';
import { regroup, startRegroup } from './tacticsFallback';
import { runAway } from './routTactics';
import { marchIfSafe } from './tacticsMarch';


/** Next to a connected supply truck with an engineer (field repair point, §6.4). */
export function nearRepairPoint(world: World, u: Unit): boolean {
  const s = world.data.rules.supply;
  for (const o of world.spatial.query(u.pos.x, u.pos.z, s.truck_recovery_radius_m)) {
    if (o.owner === u.owner && isSupplyTruck(o.def) && o.hp > 0 && o.supplied) return true;
  }
  return false;
}

export function needsRetreat(world: World, u: Unit): boolean {
  if (isSupplyTruck(u.def)) return u.hp <= u.def.maxHp * 0.3;
  return u.hp <= u.def.maxHp * steering(world, world.factions[u.owner]).retreat_hp;
}

export function readyToReturn(world: World, u: Unit): boolean {
  const s = world.data.rules.supply;
  return u.hp >= u.def.maxHp * s.return_hp_ratio && u.morale >= s.return_morale && (u.primary === null || u.ammo >= s.return_ammo_ratio);
}

/**
 * Unit executor (≈0.4 s). Every unit is led by its group's task (groups/unitAction.ts); a supply truck, which is in no group,
 * by its supply mission.
 */
export function thinkUnit(world: World, u: Unit): void {
  if (u.railGun) return; // (railGuns.ts)
  if (!isSupplyTruck(u.def)) return thinkUnit6(world, u);
  thinkTruck(world, u);
}

/** A supply truck: rout, the player's order, the way back for repair, its gate's muster; else its rounds (convoy.ts). */
function thinkTruck(world: World, u: Unit): void {
  if (u.hp <= 0) return;
  if (u.behavior === 'evacuate') {
    stop(u);
    return;
  }
  const hq = world.hqPos(u.owner);
  // Routing is not overridable by orders (§5).
  if (u.routing) {
    if (u.behavior !== 'routing') world.note(u.owner, 'log.unitRouting', { unit: u.def.id }, 'info');
    u.behavior = 'routing';
    u.status = 'status.routing';
    runAway(world, u, hq);
    u.targetId = null;
    return;
  }
  // Rout over: a badly damaged one goes back for repair, the others gather behind the line.
  if (u.behavior === 'routing') {
    const hurt = needsRetreat(world, u);
    u.behavior = hurt ? 'retreat' : 'advance';
    if (!hurt) startRegroup(u);
  }
  if (u.manual && runManual(world, u)) return;
  if (regroup(world, u)) return;
  if (u.behavior !== 'retreat' && u.behavior !== 'recover' && needsRetreat(world, u)) {
    u.behavior = 'retreat';
    u.status = 'status.retreat';
  }
  if (u.behavior === 'retreat') {
    marchIfSafe(world, u);
    const zone = rearOf(world, u) ?? lerpV(hq, world.cityOf(u.owner).exit, 1.2); // (cut off, it goes to its pocket's middle)
    moveTo(world, u, { x: zone.x + spread(u, 30).x, z: zone.z + spread(u, 30).z });
    if (dist(u.pos, hq) < world.data.rules.supply.city_recovery_radius_m) u.behavior = 'recover';
    return;
  }
  if (u.behavior === 'recover') {
    if (dist(u.pos, hq) > world.data.rules.supply.city_recovery_radius_m && !nearRepairPoint(world, u)) {
      u.behavior = 'retreat';
      return;
    }
    u.status = 'status.recovering';
    stop(u);
    if (readyToReturn(world, u)) u.behavior = 'rally';
    return;
  }
  if (musterDuty(world, u, moveTo, stop)) return;
  thinkConvoyTruck(world, u);
}

/** Standing at the place movement gave it for an order to `p` (which may lie some way from `p`). */
function restsAt(u: Unit, p: V2): boolean {
  const g = goalState(u);
  return g.state === 'arrived' && g.wanted !== null && dist(g.wanted, p) < 1;
}

/** Manual command lifecycle (VISUAL_UX §5.2). Returns true if a manual task controlled the unit. */
export function runManual(world: World, u: Unit): boolean {
  const m = u.manual!;
  const mc = world.data.rules.manual_control;
  if (u.act6) u.act6.sentBack = false;
  switch (m.type) {
    case 'move': {
      moveTo(world, u, m.dest);
      if (u.pathFailed || goalLost(u, m.dest)) {
        if (!m.home) world.note(u.owner, 'log.unreachable', { unit: u.def.id }, 'warn');
        return finishManual(world, u);
      }
      selectTarget(world, u, null);
      u.status = m.home ? 'status.pactHome' : 'status.manualMove';
      if (dist(u.pos, m.dest) <= mc.move_completion_radius_m || restsAt(u, m.dest)) {
        if (m.arrivedAt === null) m.arrivedAt = world.time;
        if (!m.hold && world.time - m.arrivedAt >= mc.move_completion_hold_seconds) return finishManual(world, u);
        if (m.hold) u.manual = { type: 'hold', pos: { ...m.dest } };
      }
      return true;
    }
    case 'attackMove': {
      selectTarget(world, u, m.dest);
      const t = world.unitAlive(u.targetId);
      if (t && !u.primary?.canFireMoving) stop(u);
      else moveTo(world, u, m.dest);
      if (!t && goalLost(u, m.dest)) {
        world.note(u.owner, 'log.unreachable', { unit: u.def.id }, 'warn');
        return finishManual(world, u);
      }
      u.status = 'status.manualAttackMove';
      if ((dist(u.pos, m.dest) < 15 || restsAt(u, m.dest)) && !t) {
        if (m.clearSince === null) m.clearSince = world.time;
        if (world.time - m.clearSince >= mc.attack_move_clear_seconds) return finishManual(world, u);
      } else m.clearSince = null;
      return true;
    }
    case 'focus': {
      const t = world.unitAlive(m.targetId);
      if (!t || world.time - m.startedAt > mc.focus_max_seconds || (!world.knows(u.owner, t))) return finishManual(world, u);
      u.targetId = t.id;
      u.targetSince = world.time;
      const w = u.primary;
      const d = dist(u.pos, t.pos);
      if (isSalvo(u)) {
        // (a rocket launcher: one salvo at where it stands)
        if (u.fireOrder) return true;
        if (u.ammo < u.primary!.ammoCost) return finishManual(world, u);
        u.targetId = null;
        if (d > u.primary!.range * 0.95) moveTo(world, u, t.pos);
        else {
          stop(u);
          if (salvoAt(world, u, t.pos, t) === 'OUT_OF_RANGE') { // (too near, or a crest between them: waiting does not help)
            world.note(u.owner, 'log.barrageDropped', { fail: 'OUT_OF_RANGE', x: Math.round(t.pos.x), z: Math.round(t.pos.z) }, 'warn');
            return finishManual(world, u);
          }
        }
        u.status = 'status.manualFocus';
        return true;
      }
      // (a squad with a rocket goes near enough for it; a vehicle behind a friendly hull drives on until its lane is clear)
      const reach = Math.min(w?.range ?? 0, plated(t.def) && rocketReady(u) ? world.data.weapons.get('rocket_launcher')?.range ?? Infinity : Infinity);
      if (w && (d > reach * 0.9 || (u.def.kind === 'vehicle' && d > 30 && maskedLong(world, u, t)))) moveTo(world, u, t.pos);
      else stop(u);
      u.status = 'status.manualFocus';
      return true;
    }
    case 'retreat': {
      const hq = world.hqPos(u.owner);
      moveTo(world, u, lerpV(hq, world.cityOf(u.owner).exit, 1.2));
      selectTarget(world, u, null);
      u.status = 'status.manualRetreat';
      if (dist(u.pos, hq) < world.data.rules.supply.city_recovery_radius_m) {
        if (u.queue.length > 0) return finishManual(world, u);
        // There it is mended before it goes back to its group, however little it is hurt (a combat unit by survive.retire, a truck by its own state).
        u.manual = null;
        u.behavior = 'recover';
        if (u.act6) u.act6.sentBack = true;
      }
      return true;
    }
    case 'hold': {
      if (dist(u.pos, m.pos) > 6) moveTo(world, u, m.pos);
      else stop(u);
      selectTarget(world, u, null);
      if (m.facing !== undefined && u.targetId === null && u.def.kind === 'crew' && u.setup === 'set' && !u.fireOrder) u.turret = m.facing;
      u.status = 'status.manualHold';
      return true;
    }
  }
}

function finishManual(world: World, u: Unit): boolean {
  const home = u.manual?.type === 'move' && !!u.manual.home;
  u.manual = u.queue.shift() ?? null;
  if (!u.manual) {
    u.behavior = 'advance';
    if (!home) world.note(u.owner, 'log.resumeAuto', { unit: u.def.id }, 'info');
  }
  return false;
}

