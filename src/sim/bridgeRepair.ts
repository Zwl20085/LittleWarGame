import { freeForWorks } from './unitIntent';
import { onBridgeRepaired, setWreck } from './bridgeCut';
import { onEngineerDuty } from './engineerDuty';
import { BRIDGE_DAMAGE, BRIDGE_STATE, bridgesBlockMovement, isDown, ledger, type Ledger } from './bridgeLedger';
import { moveTo, stop } from './movement';
import { dropJob, jobOf } from './structures';
import { ENGINEER_AB } from './engineerTable';
import { onTransportJob } from './transportjobs';
import { workMul } from './upgradestats';
import type { BridgeSite as Site } from './bridgeSites';
import { trySpend } from './economy';
import { availableM } from './production';
import type { Fort, Unit } from './types';
import { dist, headingTo, type V2 } from './vec';
import type { World } from './world';

/**
 * Bridge repair (5.0 bridges, step 2): a destroyed bridge becomes an engineer work site built
 * like a pontoon (engineering.ts thinkBridgeBuilder: a `pontoon` fort with `repairOf` = the
 * site id). Finishing it restores the crossing exactly as it was, undamaged (bridgeCut.ts).
 *
 * Who orders it:
 * - a group whose route to its objective crosses the river near the fallen bridge (instead of
 *   a new pontoon; engineering.ts bridgeSiteFor), and
 * - the supreme HQ for a bridge with both ends in its own territory (its supply runs there),
 *   checked every `thinkS`; the nearest group's engineers then take it (`assignM`).
 * No repair starts within `delayS` of the fall, so a contested bridge cannot flip the
 * navigation back and forth faster than that. Deterministic: no random numbers.
 */
export const BRIDGE_REPAIR = {
  /**
   * Machine-parts cost (× army scale); a new pontoon costs 15. 0: the long runs showed every
   * faction's M stock below zero in a war (it all goes into units), so any price stopped every
   * repair; the cost of a repair is the engineer's time.
   */
  costM: 0,
  /** Engineer work (s for one engineer); a new pontoon takes 70. */
  workSeconds: 50,
  /** Earliest start after the fall (s). */
  delayS: 60,
  /** HQ check period for bridges in own territory (s). */
  hqThinkS: 10,
  /** A group's engineers take an own repair site this close to the group (m). */
  assignM: 900,
  /** A fallen bridge this close to a group's river span is repaired instead of a new pontoon (m). */
  spanM: 380,
  /** Hit points of the work site (a pontoon's). */
  hp: 900,
  /** The HQ sends its nearest free engineer within this of the work site (m; transport jobs use 2 200). */
  workerM: 2200,
  /** An engineer this close to the work site's bank builds (m). */
  workM: 14,
  /** Unit think period the work is credited per (s; as pontoons). */
  thinkS: 0.4,
} as const;

/** HQ-assigned repair workers: work site (fort) id -> engineer id, per world. */
const workers = new WeakMap<World, Map<number, number>>();

/** `u` is the HQ's worker on a bridge repair (transport jobs and works leave it alone). */
export function onRepairDuty(world: World, u: Unit): boolean {
  // 6.0: laying charges, floating an ordered pontoon and breaching are errands of the same standing (engineerDuty.ts).
  if (onEngineerDuty(u, world.time)) return true;
  const m = workers.get(world);
  if (!m || m.size === 0) return false;
  for (const id of m.values()) if (id === u.id) return true;
  return false;
}

/** Engineer hook (behavior.thinkUnit, next to transport duty): the assigned worker walks to the bank and builds. */
export function repairDuty(world: World, u: Unit): boolean {
  const m = workers.get(world);
  if (!m || m.size === 0 || u.def.id !== 'engineer' || u.manual || u.routing) return false;
  for (const [fid, uid] of m) {
    if (uid !== u.id) continue;
    const fort = world.forts.find((f) => f.id === fid);
    if (!fort || fort.repairOf === undefined || !liveRepair(fort, fort.repairOf) || !fort.start) {
      m.delete(fid);
      return false;
    }
    if (dist(u.pos, fort.start) > BRIDGE_REPAIR.workM) moveTo(world, u, fort.start);
    else {
      stop(u);
      if (u.moraleState === 'normal') {
        creditRepair(world, fort, BRIDGE_REPAIR.thinkS * workMul(u));
      }
    }
    u.status = 'status.bridging';
    return true;
  }
  return false;
}

/**
 * `seconds` of one engineer's work on repair site `fort`: first the wreck in the river is cleared (6.0,
 * DEMOLITION.wreckSeconds), then the span is rebuilt; finished = the bridge is back.
 */
export function creditRepair(world: World, fort: Fort, seconds: number): void {
  const i = fort.repairOf;
  if (i === undefined) return;
  const l = ledger(world);
  let left = seconds;
  if (l.wreckS[i] > 0) {
    const use = Math.min(l.wreckS[i], left);
    setWreck(l, i, l.wreckS[i] - use < 1e-9 ? 0 : l.wreckS[i] - use);
    l.version++;
    left -= use;
  }
  if (left <= 0) return;
  fort.progress = Math.min(1, fort.progress + left / BRIDGE_REPAIR.workSeconds);
  if (fort.progress >= 1) completeRepair(world, fort);
}

const fitWorker = (u: Unit | null, fort: Fort): boolean =>
  !!u && u.hp > 0 && !u.manual && !u.routing && !u.rail && dist(u.pos, fort.pos) <= BRIDGE_REPAIR.workerM;

/** Every live repair site keeps one HQ worker: the nearest free engineer of its owner. */
function assignWorkers(world: World): void {
  let m = workers.get(world);
  for (const fort of world.forts) {
    if (fort.repairOf === undefined || !liveRepair(fort, fort.repairOf)) continue;
    if (!m) workers.set(world, (m = new Map()));
    const cur = m.get(fort.id);
    if (cur !== undefined && fitWorker(world.unitAlive(cur), fort)) continue;
    let best: Unit | null = null;
    let bd: number = BRIDGE_REPAIR.workerM;
    // 6.0 (ENGINEER_JOBS: a crossing repair is the first job): with no free engineer, the nearest one on a works job is taken off it.
    let busy: Unit | null = null;
    let busyD: number = BRIDGE_REPAIR.workerM;
    for (const u of world.aliveUnits) {
      if (u.owner !== fort.owner || u.def.id !== 'engineer' || !fitWorker(u, fort)) continue;
      if (onTransportJob(world, u) || onRepairDuty(world, u)) continue;
      if (!freeForWorks(u)) continue; // one owner (unitIntent.ts): only a free engineer
      const d = dist(u.pos, fort.pos);
      if (jobOf(world, u) !== null) {
        if (d < busyD) { busyD = d; busy = u; }
      } else if (d < bd) { bd = d; best = u; }
    }
    if (!best && busy && ENGINEER_AB.dispatch) {
      dropJob(busy);
      best = busy;
    }
    if (best) m.set(fort.id, best.id);
    else m.delete(fort.id);
  }
}

/** What a group's engineers are sent to (engineering.ts BridgeSite with the site id). */
export interface RepairSite {
  readonly a: V2;
  readonly b: V2;
  readonly mid: V2;
  readonly repairOf: number;
}

const liveRepair = (f: Fort, i: number): boolean => f.repairOf === i && f.hp > 0 && f.progress < 1;

export function repairFortOf(world: World, i: number): Fort | undefined {
  return world.forts.find((f) => liveRepair(f, i));
}

/** The two span ends, the one nearer `from` first (the engineers' bank). */
function ends(s: Site, from: V2): [V2, V2] {
  const c = Math.cos(s.angle);
  const sn = Math.sin(s.angle);
  const p = { x: s.x + (c * s.length) / 2, z: s.z + (sn * s.length) / 2 };
  const q = { x: s.x - (c * s.length) / 2, z: s.z - (sn * s.length) / 2 };
  return dist(p, from) <= dist(q, from) ? [p, q] : [q, p];
}

function siteFor(s: Site, from: V2): RepairSite {
  const [a, b] = ends(s, from);
  return { a, b, mid: { x: s.x, z: s.z }, repairOf: s.id };
}

const ready = (world: World, l: Ledger, i: number): boolean => isDown(l.state[i]) && world.time - l.destroyedAt[i] >= BRIDGE_REPAIR.delayS;

/**
 * For a group of `owner` at `from`: an own repair under way within `assignM`, else (when its
 * route crosses the river at `span`) a fallen bridge near the span that no closer crossing
 * replaces. Null when blocking is off or nothing applies.
 */
export function repairSiteFor(world: World, owner: number, from: V2, span: { mid: V2 } | null, nearestCrossing: number): RepairSite | null {
  if (!bridgesBlockMovement(world)) return null;
  const l = ledger(world);
  let best: RepairSite | null = null;
  let bd: number = BRIDGE_REPAIR.assignM;
  for (const f of world.forts) {
    if (f.owner !== owner || f.repairOf === undefined || f.hp <= 0 || f.progress >= 1) continue;
    const d = dist(f.pos, from);
    if (d < bd) { bd = d; best = siteFor(l.sites[f.repairOf], from); }
  }
  if (best || !span) return best;
  let sd = Math.min(BRIDGE_REPAIR.spanM, nearestCrossing);
  for (let i = 0; i < l.sites.length; i++) {
    const s = l.sites[i];
    if (s.kind !== 'road' || !ready(world, l, i)) continue;
    const other = repairFortOf(world, i);
    if (other && other.owner !== owner) continue; // another faction is repairing it
    const d = dist(s, span.mid);
    if (d < sd) { sd = d; best = siteFor(s, from); }
  }
  return best;
}

/** Start the work site of `site` for `owner` (paid); null when the faction cannot pay. */
export function startRepair(world: World, owner: number, site: RepairSite): Fort | null {
  // One work site per bridge, built only by the faction that started it.
  const existing = repairFortOf(world, site.repairOf);
  if (existing) return existing.owner === owner ? existing : null;
  const l = ledger(world);
  if (!ready(world, l, site.repairOf)) return null;
  const f = world.factions[owner];
  const cost = BRIDGE_REPAIR.costM * (world.data.rules.proposed_defaults.army_scale ?? 1);
  if (availableM(world, f) < cost || !trySpend(f, 0, cost).ok) return null;
  const fort: Fort = {
    id: world.newId(), owner, kind: 'pontoon', pos: site.mid, facing: headingTo(site.a, site.b),
    hp: BRIDGE_REPAIR.hp, maxHp: BRIDGE_REPAIR.hp, progress: 0, occupant: null, length: dist(site.a, site.b), start: site.a, end: site.b,
    repairOf: site.repairOf,
  };
  world.forts.push(fort);
  world.note(owner, 'log.bridgeRepairStarted', { x: Math.round(site.mid.x), z: Math.round(site.mid.z) }, 'info');
  return fort;
}

/** A repair work site was finished: the bridge is back; the work site goes. */
export function completeRepair(world: World, fort: Fort): void {
  const i = fort.repairOf;
  const k = world.forts.indexOf(fort);
  if (k >= 0) world.forts.splice(k, 1);
  if (i === undefined || !isDown(ledger(world).state[i])) return;
  onBridgeRepaired(world, i);
  world.note(fort.owner, 'log.bridgeRepaired', { x: Math.round(fort.pos.x), z: Math.round(fort.pos.z) }, 'info');
}

/**
 * Once per game second (sim.ts): repair state and progress for the renderer, dead work sites
 * cleared, and every `thinkS` the HQ orders repairs of fallen bridges inside its territory.
 */
export function bridgeSecond(world: World, ownerAt: (p: V2) => number): void {
  if (!bridgesBlockMovement(world)) return;
  const l = ledger(world);
  let any = false;
  for (let i = 0; i < l.state.length; i++) if (isDown(l.state[i])) { any = true; break; }
  if (!any) return;
  for (let k = world.forts.length - 1; k >= 0; k--) {
    const f = world.forts[k];
    if (f.repairOf !== undefined && f.hp <= 0) world.forts.splice(k, 1);
  }
  for (let i = 0; i < l.state.length; i++) {
    if (!isDown(l.state[i])) continue;
    const fort = repairFortOf(world, i);
    const state = fort ? BRIDGE_STATE.repairing : BRIDGE_STATE.destroyed;
    const prog = fort ? Math.round(fort.progress * BRIDGE_DAMAGE.wearScale) : 0;
    if (l.state[i] !== state || l.repair[i] !== prog) {
      l.state[i] = state;
      l.repair[i] = prog;
      l.version++;
    }
  }
  assignWorkers(world);
  if (Math.round(world.time) % BRIDGE_REPAIR.hqThinkS !== 0) return;
  for (let i = 0; i < l.sites.length; i++) {
    if (!ready(world, l, i) || repairFortOf(world, i)) continue;
    const s = l.sites[i];
    const [p, q] = ends(s, s);
    const o = ownerAt(p);
    if (o < 0 || ownerAt(q) !== o || !world.factions[o]?.alive) continue;
    startRepair(world, o, siteFor(s, world.hqPos(o)));
  }
}
