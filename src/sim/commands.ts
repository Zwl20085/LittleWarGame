import type { SalvoArm } from './indirectTable';
import type { PlaneKind } from './airTable';
import { applyAir } from './commands/air';
import { applyGroupTask } from './commands/groups';
import type { Level } from './orderPriority';
import type { EconKind } from '../data/types';
import type { Match } from './sim';
import { applyWorks } from './worksCommands';
import type { DirectiveKind } from './types';
import type { V2 } from './vec';
import {
  applyBuildEcon, applyCancelOrder, applyCancelQueued, applyResetProduction, applyQueueUnit, applyResetAlloc, applySetAlloc, applySetAuto, applySetAutoInvest,
  applySetCap, applySetLock, applySetWeight, applyTogglePause,
} from './commands/production';
import { applyCancelZone, applySetDirective } from './commands/directive';
import { applyFocus, applyHoldRockets, applyHoldTow, applyUnitOrder } from './commands/units';
import { applyBuildRoad, applyExtendRail, applyRepairRail } from './commands/transport';
import { applyCancelResearch, applyResearch } from './commands/upgrades';
import { applySetAutoCommand, applySetRaidGroups, applySetSalvoGroups, applySetAutoEngineering, applySetAutoResearch } from './commands/auto';
import { fail } from './commands/shared';
import { applyNavy } from './commands/navy';
import { applyPact } from './commands/pact';
import { applyDrawn } from './commands/drawn';
import { applyEngineer } from './commands/engineer';
import type { DefenceTemplate } from './drawnOrders';

/**
 * Player commands = the supreme HQ's job (2.2, docs/V22_SPEC.md §1): the war effort (production,
 * economy) and ONE universal directive (offensive / advance / defend / fortify / contract, with an
 * optional axis point and, for fortify, an optional line that becomes a fortified zone). Fronts are
 * opened, merged and dissolved by the theatre; each front commander answers the directive with its
 * own order. Unit micro (move / attack-move / focus …) stays optional.
 */
export type Command =
  | { type: 'setWeight'; unitId: string; weight: number }
  | { type: 'setCap'; unitId: string; cap: number }
  | { type: 'togglePause'; unitId: string }
  /** One-off production; placeId = queue at that place (2.2). */
  | { type: 'queueUnit'; unitId: string; placeId?: string }
  /** 2.2: build (or rebuild on a ruin) an economic building at an owned town / city. */
  | { type: 'buildEcon'; placeId: string; kind: EconKind }
  /** Production settings back to the automatic: one type, or all. */
  | { type: 'resetProduction'; unitId?: string }
  | { type: 'cancelOrder'; orderId: number }
  /** Take back an own order that has not started yet (Faction.manualQueue). */
  | { type: 'cancelQueued'; queueId: number }
  | { type: 'setAlloc'; alloc: [number, number, number] }
  | { type: 'setAuto'; on: boolean }
  /** 2.2.1: automatic investment in economic buildings (off returns the money set aside). */
  | { type: 'setAutoInvest'; on: boolean }
  /** 3.0.1: the HQ staff run research / engineering / the directive for the player (default on; off = take over). */
  | { type: 'setAutoResearch'; on: boolean }
  | { type: 'setAutoEngineering'; on: boolean }
  | { type: 'setAutoCommand'; on: boolean }
  /** 6.0: so many raiding groups; null: as many as the commander finds right. */
  | { type: 'setRaidGroups'; n: number | null }
  /** The rocket batteries: how many are built (null: the commander decides). */
  | { type: 'setSalvoGroups'; n: number | null; arm?: SalvoArm }
  /** 6.1 aircraft (air.ts): the staff buys and sends them (on) or only the player; buy one; the recon aircraft's place (null: the staff's choice); a strike on a place. */
  | { type: 'setAutoAir'; on: boolean }
  | { type: 'buyPlane'; kind: PlaneKind }
  | { type: 'flyRecon'; at: V2 | null }
  | { type: 'flyStrike'; at: V2 | null }
  | { type: 'flyRaid'; at: V2 | null }
  | { type: 'setLock'; index: number; locked: boolean }
  | { type: 'resetAlloc' }
  /**
   * 2.2 universal directive. `axis` = main effort (offensive) / threatened place (defend, fortify);
   * `line` (fortify only) becomes a permanent fortified zone held by the battle groups.
   */
  /** 3.0 `force`: the HUD Force toggle (true / false); unset = forced when the same directive is re-issued within insist_window_s. */
  | { type: 'setDirective'; kind: DirectiveKind; axis?: V2; line?: { a: V2; b: V2 }; force?: boolean }
  /** 2.1: stop a fortified-zone project (works already standing remain). */
  | { type: 'cancelZone'; zoneId: number }
  /** 3.0: upgrade a work or lay a minefield (worksTiers.ts). */
  | { type: 'upgradeWork'; fortId: number }
  /** 5.2: raise the whole trench line of this bay by one level (beltPlan.orderLine; sections are paid as they start). */
  | { type: 'upgradeLine'; fortId: number }
  | { type: 'layMines'; pos: V2; facing: number }
  | { type: 'unitOrder'; unitIds: number[]; order: 'move' | 'moveHold' | 'attackMove' | 'retreat' | 'hold' | 'face' | 'resume'; pos?: V2; queue?: boolean }
  | { type: 'focus'; unitIds: number[]; targetId: number }
  /** 6.0 stage E: the squads named keep their rockets (on) or fire them by themselves again (off). */
  | { type: 'holdRockets'; unitIds: number[]; on: boolean }
  /** 6.0 stage E: the towed guns named are moved by hand only (on) or limber behind their trucks again (off). */
  | { type: 'holdTow'; unitIds: number[]; on: boolean }
  /** 3.0 unit upgrades: pay for and start researching an item at the capital; cancel the research under way. */
  | { type: 'research'; upgradeId: string }
  | { type: 'cancelResearch' }
  /** 3.0 engineers: lay a road a -> b (<= road_job.max_len_m; bridges short gaps). */
  | { type: 'buildRoad'; a: V2; b: V2 }
  /** 3.0 engineers: rebuild a cut rail line the faction holds at both ends. */
  | { type: 'repairRail'; lineId: number }
  /** 3.0 engineers: extend the rail from own station `stationIdx` to own town / city `to` (objective index). */
  | { type: 'extendRail'; stationIdx: number; to: number }
  /**
   * 6.0 drawn orders (drawnOrders.ts). A defence line: polyline + works template (`flip`: the enemy is on the other
   * side; `unitIds`: engineers put on it); its price is charged at once. Cancel refunds what was not begun.
   */
  | { type: 'drawDefenceLine'; points: V2[]; template: DefenceTemplate; flip?: boolean; unitIds?: number[] }
  | { type: 'cancelDefenceLine'; lineId: number }
  | { type: 'assignLineEngineers'; lineId: number; unitIds: number[] }
  /** 6.0 attack axis: polyline tail -> objective; `unitIds` = its force (none: the nearest battle groups, groups/playerOrders.ts). */
  | { type: 'drawAttackArrow'; points: V2[]; unitIds?: number[]; level?: Level }
  | { type: 'cancelAttackArrow'; taskId: number }
  /** 6.0 battle groups (groups/battleGroups.ts): the player gives a group a task at a place, or takes it away (`none`). */
  | { type: 'groupTask'; groupId: number; task: 'hold' | 'attack' | 'reserve' | 'withdraw' | 'none'; pos?: V2; level?: Level }
  /** Command priority (orderPriority.ts): the level of one of the player's own commands: an attack arrow (task id), a defence line (line id), a barrage (mission id), an engineer job (`kind` + id: a pontoon, a demolition, a repair, works), or his direct orders to `unitIds`. */
  | { type: 'setPriority'; target: 'arrow' | 'line' | 'barrage' | 'job' | 'unit'; id: number; level: Level; kind?: string; unitIds?: number[] }
  /** 6.0 stage E fire missions (fireMission.ts): a barrage on a line a - b, halfW m to each side (a = b: a circle), `rounds` a gun; cancel one; may the HQ open missions of its own? */
  /** `arm` salvo, missile: all that one battery has aboard (groups/salvoPlan.ts), else the howitzers. */
  | { type: 'orderBarrage'; a: V2; b: V2; halfW: number; rounds?: number; arm?: SalvoArm }
  | { type: 'cancelBarrage'; missionId: number; arm?: SalvoArm }
  | { type: 'setAutoArtillery'; on: boolean }
  /**
   * 6.0 stage C engineers (demolition.ts, pontoon.ts). Charges on bridge site `site` (`unitIds`: engineers to lay
   * them; `blow`: fire as soon as they are ready), fire them, take them off; a pontoon across the river at `pos`.
   */
  | { type: 'prepareDemolition'; site: number; unitIds?: number[]; blow?: boolean }
  | { type: 'blowBridge'; site: number }
  | { type: 'cancelDemolition'; site: number }
  | { type: 'buildPontoon'; pos: V2; unitIds?: number[] }
  | { type: 'cancelPontoon'; fortId: number }
  /** At sea (commands/navy.ts): lay down a ship in an own port, take the order back, run (`on`) / forbid (`off`) / leave to the staff (null) the sea lane to a port; the fleet command builds and leads by itself, or not. */
  | { type: 'buildShip'; unitId: string; placeId: string }
  | { type: 'cancelShip'; orderId: number }
  | { type: 'seaLane'; placeId: string; wish: 'on' | 'off' | null }
  | { type: 'setAutoFleet'; on: boolean }
  /** A landing (groups/landing.ts): the battle group of `unitIds` (none: the nearest free one of foot) goes ashore near `pos`; `callOff`: a group that has not reached the beach comes back. */
  | { type: 'landing'; pos: V2; unitIds?: number[] }
  | { type: 'callOffLanding'; groupId: number }
  /** 6.0 pacts (pacts.ts): ask side `to` for one, answer an offer, end the one in force. */
  | { type: 'pact'; act: 'ask' | 'accept' | 'refuse' | 'end'; to?: number };

export type CommandFail =
  | 'FACTION_DEAD' | 'NOT_OWNER' | 'STALE_TARGET' | 'UNREACHABLE' | 'BAD_VALUE' | 'ROUTING'
  | 'LOCKED' | 'INSUFFICIENT_M' | 'INSUFFICIENT_P' | 'OUT_OF_BOUNDS' | 'NO_ORDER' | 'NO_SLOT' | 'CONTESTED'
  | 'LINE_SHORT' | 'LINE_ONLY_FORTIFY' | 'BAD_SITE' | 'MAX_LEVEL' | 'BUSY'
  | 'TOO_LONG' | 'BAD_TERRAIN' | 'NOT_CUT' | 'JOB_BUSY' | 'NOT_HELD' | 'NO_SHIP' | 'NO_PORT' | 'NO_FORCE' | 'NO_BEACH' | 'NO_WAY' | 'HAS_STATION' | 'TRANSPORT_OFF'
  | 'DISABLED' | 'OWNED' | 'RESEARCH_BUSY' | 'NO_RESEARCH' | 'NO_FORCE' | 'NO_ENGINEER' | 'LINE_LONG' | 'AXIS_SHORT' | 'DRAW_OFF'
  | 'BRIDGE_NOT_HELD' | 'CHARGES_SET' | 'NO_CHARGES' | 'ENEMY_NEAR' | 'NO_RIVER' | 'RIVER_WIDE' | 'CROSSING_NEAR'
  | 'NO_GUNS' | 'OUT_OF_RANGE' | 'TOO_CLOSE' | 'NO_AMMO' | 'FIRE_OFF' | 'FIXED_GROUP'
  | 'PACT_OFF' | 'PACT_LIMIT' | 'PACT_NO_REASON' | 'PACT_NONE' | 'ALLY'
  | 'NO_PLANE';

export interface CommandEnvelope {
  readonly commandId: number;
  readonly issuedTick: number;
  readonly actor: number;
  readonly cmd: Command;
}

/** A group order some units could not obey (6.0, commands/units.ts): how many of the `of` units named, and why. */
export interface OrderSkipped { readonly of: number; readonly routing: number; readonly unreachable: number }

/** `skipped` is set only on a group order that part of the group could not obey; the rest obeyed. */
export type CommandOutcome = { ok: true; skipped?: OrderSkipped } | { ok: false; reason: CommandFail };

/** Validates and applies commands at the start of the next tick; records a replayable log. */
export class CommandBus {
  private pending: CommandEnvelope[] = [];
  readonly history: CommandEnvelope[] = [];
  private nextId = 1;
  onResult: ((env: CommandEnvelope, out: CommandOutcome) => void) | null = null;

  issue(match: Match, actor: number, cmd: Command): number {
    const env = { commandId: this.nextId++, issuedTick: match.world.tick, actor, cmd };
    this.pending.push(env);
    return env.commandId;
  }

  flush(match: Match): void {
    const batch = this.pending;
    this.pending = [];
    for (const env of batch) {
      const out = apply(match, env);
      this.history.push(env);
      this.onResult?.(env, out);
    }
  }
}

/** Validates and dispatches one command to its handler module (src/sim/commands/*.ts); validation order is per handler. */
function apply(match: Match, env: CommandEnvelope): CommandOutcome {
  const f = match.world.factions[env.actor];
  if (!f || !f.alive) return fail('FACTION_DEAD');
  const c = env.cmd;
  const actor = env.actor;
  switch (c.type) {
    case 'setWeight': return applySetWeight(match, f, c);
    case 'setCap': return applySetCap(match, f, c);
    case 'togglePause': return applyTogglePause(match, f, c);
    case 'resetProduction': return applyResetProduction(match, f, c);
    case 'queueUnit': return applyQueueUnit(match, f, c, actor);
    case 'buildEcon': return applyBuildEcon(match, f, c);
    case 'upgradeWork':
    case 'upgradeLine':
    case 'layMines':
      return applyWorks(match, f, c);
    case 'cancelOrder': return applyCancelOrder(match, f, c);
    case 'cancelQueued': return applyCancelQueued(f, c);
    case 'research': return applyResearch(match, f, c);
    case 'cancelResearch': return applyCancelResearch(match, f);
    case 'setAlloc': return applySetAlloc(f, c);
    case 'setAutoInvest': return applySetAutoInvest(match, f, c);
    case 'setAuto': return applySetAuto(f, c);
    case 'setAutoResearch': return applySetAutoResearch(match, f, c);
    case 'setAutoEngineering': return applySetAutoEngineering(f, c);
    case 'setAutoCommand': return applySetAutoCommand(f, c);
    case 'setRaidGroups': return applySetRaidGroups(f, c);
    case 'setSalvoGroups': return applySetSalvoGroups(f, c);
    case 'setAutoAir':
    case 'buyPlane':
    case 'flyRecon':
    case 'flyStrike':
    case 'flyRaid':
      return applyAir(match, f, c);
    case 'setLock': return applySetLock(f, c);
    case 'resetAlloc': return applyResetAlloc(match, f);
    case 'setDirective': return applySetDirective(match, f, c);
    case 'cancelZone': return applyCancelZone(f, c);
    case 'unitOrder': return applyUnitOrder(match, c, actor);
    case 'buildRoad': return applyBuildRoad(match, c, actor);
    case 'repairRail': return applyRepairRail(match, c, actor);
    case 'extendRail': return applyExtendRail(match, c, actor);
    case 'focus': return applyFocus(match, c, actor);
    case 'holdRockets': return applyHoldRockets(match, c, actor);
    case 'holdTow': return applyHoldTow(match, c, actor);
    case 'drawDefenceLine':
    case 'cancelDefenceLine':
    case 'assignLineEngineers':
    case 'drawAttackArrow':
    case 'cancelAttackArrow':
    case 'orderBarrage':
    case 'cancelBarrage':
    case 'setAutoArtillery':
    case 'setPriority':
      return applyDrawn(match, f, c);
    case 'buildShip':
    case 'cancelShip':
    case 'seaLane':
    case 'setAutoFleet':
    case 'landing':
    case 'callOffLanding':
      return applyNavy(match, f, c);
    case 'pact': return applyPact(match, f, c);
    case 'groupTask':
      return applyGroupTask(match, f, c);
    case 'prepareDemolition':
    case 'blowBridge':
    case 'cancelDemolition':
    case 'buildPontoon':
    case 'cancelPontoon':
      return applyEngineer(match, f, c);
  }
}
