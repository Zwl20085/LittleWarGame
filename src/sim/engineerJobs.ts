import { levelNum, type Level } from './orderPriority';
import { setOwnClock } from './unitIntent';
import { beltRules, levelOf, levelRule } from './beltTable';
import { ledger } from './bridgeLedger';
import { onRepairDuty } from './bridgeRepair';
import { breachDuty, breachSecond } from './breach';
import { BRIDGE_REPAIR } from './bridgeRepair';
import { chargedSites, chargeOf, demolitionDuty, demolitionSecond } from './demolition';
import { drawnOpenSites } from './drawnLines';
import { dutyOf } from './engineerDuty';
import { DEMOLITION, ENGINEER_AB, ENGINEER_JOBS, WIRE, type EngineerJobKind } from './engineerTable';
import type { EngineerJobClass } from './fieldworksTable';
import { assignBuilders, freeHand, isLabourSite } from './fortplans';
import { COMMAND6_AB } from './groups/contracts';
import { inArea } from './groups/groupExec';
import { HOME } from './commandTable';
import { pontoonDuty, pontoonSecond } from './pontoon';
import { availableM } from './production';
import { assignJob, enemyNear, jobOf, STRUCT } from './structures';
import { Ground } from './terrain';
import { onTransportJob } from './transportjobs';
import { isCommTrench } from './trenchSlots';
import type { Faction, Fort, Unit } from './types';
import { dist, type V2 } from './vec';
import { startWire, wireAt, wireCost, wireSections, wireSecond } from './wire';
import { needsWork } from './worksTiers';
import type { World } from './world';

/**
 * 6.0 stage C: the engineers' work as one list (docs/V6_DESIGN.md 4.5; "engineers are of little use" was the owner's
 * report). Every source of engineer work keeps its own rules (bridge repair, pontoons, charges, breaching, drawn
 * lines, front works, wire, upgrades); this file
 *  - ranks them by the one table (engineerTable.ENGINEER_JOBS.rank) and publishes the list on the faction
 *    (`Faction.engJobs`, plain data: the panel reads it from the snapshot),
 *  - hands every idle engineer the open job of the best rank within reach (`dispatch`), and
 *  - plans the HQ's wire in front of its trench lines (`planWire`).
 * It is also the one hook of stage C in the tick (`engineerSecond`) and in the unit executor (`engineerDuty`).
 */

export interface EngineerJobView {
  readonly kind: EngineerJobKind;
  /** Bridge site id (repair, demolition), fort id (pontoon, breach, works) or drawn line id. */
  readonly id: number;
  readonly x: number;
  readonly z: number;
  /** 0..1. */
  readonly progress: number;
  /** Engineers on it now. */
  readonly workers: number;
  /** orderPriority.ts: the level of the command behind the job (a drawn line's; absent: normal). */
  readonly level?: Level;
  /** Demolition: the charges are ready. */
  readonly ready?: boolean;
}

/** Unit hook (behavior.thinkUnit, next to the bridge-repair duty): charges, an ordered pontoon, a breach. */
export function engineerDuty(world: World, u: Unit): boolean {
  if (u.def.id !== 'engineer' || !dutyOf(u, world.time)) return false;
  return demolitionDuty(world, u) || pontoonDuty(world, u) || breachDuty(world, u);
}

/** Once per game second (sim.ts): wire, pontoons, charges, breaches, then the job list and the idle engineers. */
export function engineerSecond(world: World, ownerAt: (p: V2) => number): void {
  setOwnClock(world.time);
  wireSecond(world);
  pontoonSecond(world, ownerAt);
  demolitionSecond(world, ownerAt);
  breachSecond(world);
  if (Math.round(world.time) % ENGINEER_JOBS.thinkS !== 0) return;
  for (const f of world.factions) {
    if (!f.alive) continue;
    const jobs = collectJobs(world, f);
    f.engJobs = jobs.list.slice(0, ENGINEER_JOBS.listMax);
    // (6.0 command structure: one deal for all sites, groups/groupWorks.ts)
    if (!COMMAND6_AB.on && ENGINEER_AB.dispatch && !(f.isPlayer && !f.autoEngineering)) dispatch(world, f, jobs.forts);
  }
}

/** Per HQ think (fortplans.planStructures): the HQ's own wire. */
export function planEngineerWorks(world: World, f: Faction): void {
  planWire(world, f);
}

// ---------------------------------------------------------------- the list

interface FortJob { readonly fort: Fort; readonly kind: EngineerJobKind; readonly cls: EngineerJobClass }

/** Class of a works job: a drawn line's, wire, an upgrade, rear (round the capital) or front. */
function fortJobKind(world: World, f: Faction, fort: Fort, drawn: ReadonlySet<number>): { kind: EngineerJobKind; cls: EngineerJobClass } {
  if (drawn.has(fort.id)) return { kind: 'drawn', cls: fort.kind === 'wire' || fort.kind === 'minefield' ? 'obstacle' : 'front' };
  if (fort.kind === 'wire' || fort.kind === 'minefield') return { kind: 'wire', cls: 'obstacle' };
  if (fort.upgrade) return { kind: 'upgrade', cls: 'upgrade' };
  if (dist(fort.pos, world.hqPos(f.id)) <= HOME.worksRadiusM) return { kind: 'rear', cls: 'rear' };
  return { kind: 'front', cls: 'front' };
}

const workersOn = (world: World, f: Faction, id: number): number => {
  let n = 0;
  for (const u of world.unitsOf(f.id)) if (u.def.id === 'engineer' && u.hp > 0 && (jobOf(world, u) === id || dutyOf(u, world.time)?.target === id)) n++;
  return n;
};

/** The open engineer jobs of `f`, best rank first, and the works among them (for the dispatcher). */
export function collectJobs(world: World, f: Faction): { list: EngineerJobView[]; forts: FortJob[] } {
  const list: EngineerJobView[] = [];
  const forts: FortJob[] = [];
  const l = ledger(world);
  const drawn = drawnOpenSites(world, f);
  const near = (p: V2, r: number): number => {
    let n = 0;
    for (const u of world.spatial.queryOwners(p.x, p.z, r, 1 << f.id)) if (u.def.id === 'engineer' && u.hp > 0) n++;
    return n;
  };
  for (const fort of world.forts) {
    if (fort.owner !== f.id || fort.hp <= 0) continue;
    if (fort.kind === 'pontoon') {
      if (fort.progress >= 1) continue;
      if (fort.repairOf !== undefined) {
        const total = DEMOLITION.wreckSeconds + BRIDGE_REPAIR.workSeconds;
        const done = DEMOLITION.wreckSeconds - l.wreckS[fort.repairOf] + fort.progress * BRIDGE_REPAIR.workSeconds;
        list.push({ kind: 'repair', id: fort.repairOf, x: fort.pos.x, z: fort.pos.z, progress: done / total, workers: near(fort.start ?? fort.pos, 30) });
      } else list.push({ kind: 'pontoon', id: fort.id, x: fort.pos.x, z: fort.pos.z, progress: fort.progress, workers: near(fort.start ?? fort.pos, 30) });
      continue;
    }
    if (fort.bayId !== undefined || !needsWork(fort)) continue;
    const k = fortJobKind(world, f, fort, drawn);
    forts.push({ fort, ...k });
    if (k.kind !== 'drawn') list.push({ kind: k.kind, id: fort.id, x: fort.pos.x, z: fort.pos.z, progress: fort.upgrade ? fort.upgrade.progress : fort.progress, workers: workersOn(world, f, fort.id) });
  }
  for (const i of chargedSites(world)) {
    const c = chargeOf(world, i);
    const s = l.sites[i];
    if (c && c.owner === f.id && s) list.push({ kind: 'demolition', id: i, x: s.x, z: s.z, progress: c.progress, workers: c.worker === null ? 0 : 1, ready: c.ready });
  }
  const breaches = new Map<number, number>();
  for (const u of world.unitsOf(f.id)) {
    const d = u.def.id === 'engineer' ? dutyOf(u, world.time) : null;
    if (d?.kind === 'breach') breaches.set(d.target, (breaches.get(d.target) ?? 0) + 1);
  }
  for (const [id, n] of breaches) {
    const fort = world.fortById(id);
    if (fort) list.push({ kind: 'breach', id, x: fort.pos.x, z: fort.pos.z, progress: 1 - fort.hp / Math.max(1, fort.maxHp), workers: n });
  }
  for (const line of f.drawn?.lines ?? []) {
    if (line.state === 'done' || line.sites === 0) continue;
    const mid = line.points[Math.floor(line.points.length / 2)];
    list.push({ kind: 'drawn', id: line.id, x: mid.x, z: mid.z, progress: line.built / line.sites, workers: line.engineers.length, level: line.level });
  }
  const R = ENGINEER_JOBS.rank;
  // (orderPriority.ts: the level the player set on a job; a drawn line carries its own)
  const lv = f.command.levels;
  if (lv) for (let i = 0; i < list.length; i++) { const x = lv[`job:${list[i].kind}:${list[i].id}`]; if (x && !list[i].level) list[i] = { ...list[i], level: x }; }
  list.sort((a, b) => R[a.kind] - R[b.kind] || levelNum(b.level) - levelNum(a.level) || a.id - b.id); // (orderPriority.ts: kind, then level, then the older)
  forts.sort((a, b) => R[a.kind] - R[b.kind] || a.fort.id - b.fort.id);
  return { list, forts };
}

// ---------------------------------------------------------------- idle engineers

/** Is `u` an engineer with nothing to do (no job, no duty, no errand)? */
export function idleEngineer(world: World, f: Faction, u: Unit): boolean {
  return u.def.id === 'engineer' && !u.intent && freeHand(f, u, world) && jobOf(world, u) === null && !onRepairDuty(world, u) && !onTransportJob(world, u);
}

/**
 * 6.0 command structure: may `u` work at p under its group's task? One that builds or holds: inside its area. An engineer
 * standing by: anywhere (nobody else builds the rear works), and so any of them on a site the deal sent it to (`sent`: groups/groupWorks.ts).
 * On any other purpose it gives the job up.
 */
export function worksAt(u: Unit, p: V2, sent = false): boolean {
  const o = COMMAND6_AB.on ? u.order6 : undefined;
  if (!o) return true;
  return o.purpose === 'build' || o.purpose === 'hold' ? (sent && u.def.id === 'engineer') || inArea(p, o.area) : o.purpose === 'standBy' && u.def.id === 'engineer';
}

/** The job `u` would take: the best rank within reach that still wants a hand, the nearest among equals. Pure. */
export function pickJob(world: World, u: Unit, jobs: readonly FortJob[], taken: ReadonlyMap<number, number>): FortJob | null {
  const R = ENGINEER_JOBS.rank;
  let best: FortJob | null = null;
  let br = Infinity;
  let bd = Infinity;
  for (const j of jobs) {
    const r = R[j.kind];
    if (r > br) continue;
    const d = dist(u.pos, j.fort.pos);
    if (d > ENGINEER_JOBS.reachM || (r === br && d >= bd) || !worksAt(u, j.fort.pos)) continue;
    if ((taken.get(j.fort.id) ?? 0) >= 2) continue;
    if (isLabourSite(world, j.fort) || enemyNear(world, u.owner, j.fort.pos, STRUCT.noBuildEnemyM)) continue;
    best = j;
    br = r;
    bd = d;
  }
  return best;
}

/** Every idle engineer of `f` takes the best open works job (the crossing jobs take their own engineers: bridgeRepair, pontoon, demolition, breach). */
export function dispatch(world: World, f: Faction, jobs: readonly FortJob[]): number {
  if (jobs.length === 0) return 0;
  const taken = new Map<number, number>();
  const idle: Unit[] = [];
  for (const u of world.unitsOf(f.id)) {
    if (u.def.id !== 'engineer' || u.hp <= 0) continue;
    const j = jobOf(world, u);
    if (j !== null) taken.set(j, (taken.get(j) ?? 0) + 1);
    else if (idleEngineer(world, f, u)) idle.push(u);
  }
  let n = 0;
  for (const u of idle) {
    const j = pickJob(world, u, jobs, taken);
    if (!j) continue;
    assignJob(world, u, j.fort, j.cls);
    taken.set(j.fort.id, (taken.get(j.fort.id) ?? 0) + 1);
    n++;
  }
  return n;
}

// ---------------------------------------------------------------- the HQ's wire

/**
 * Per HQ think: engineers are kept on the faction's open wire, and up to `WIRE.aiPerThink` new sections are started
 * `WIRE.aiAheadM` in front of its trench bays of level `WIRE.aiMinLevel` and up that have no wire yet (a level with
 * built-in wire, belts.levels[].wire, needs none).
 */
export function planWire(world: World, f: Faction): void {
  if (!ENGINEER_AB.wire || !f.alive) return;
  const open = world.forts.filter((w) => w.kind === 'wire' && w.owner === f.id && w.hp > 0 && w.progress < 1);
  if (open.length > 0) {
    assignBuilders(world, open, () => world.unitsOf(f.id).filter((u) => u.def.id === 'engineer' && freeHand(f, u, world)).sort((a, b) => dist(a.pos, open[0].pos) - dist(b.pos, open[0].pos) || a.id - b.id), 'obstacle');
  }
  if (!ENGINEER_AB.wireAi || (f.isPlayer && !f.autoEngineering) || open.length >= WIRE.aiPerThink * 2) return;
  const r = beltRules(world);
  const t = world.terrain;
  let started = 0;
  for (const bay of world.forts) {
    if (started >= WIRE.aiPerThink) break;
    if (bay.kind !== 'trench' || bay.owner !== f.id || bay.hp <= 0 || bay.progress < 1 || !bay.start || !bay.end || isCommTrench(bay)) continue;
    const level = levelOf(bay);
    if (level < WIRE.aiMinLevel || (r && levelRule(r, level)?.wire)) continue;
    const ox = Math.cos(bay.facing) * WIRE.aiAheadM;
    const oz = Math.sin(bay.facing) * WIRE.aiAheadM;
    for (const [a, b] of wireSections({ x: bay.start.x + ox, z: bay.start.z + oz }, { x: bay.end.x + ox, z: bay.end.z + oz })) {
      if (started >= WIRE.aiPerThink) break;
      const mid = { x: (a.x + b.x) / 2, z: (a.z + b.z) / 2 };
      if (!t.inBounds(mid.x, mid.z) || wireAt(world, mid)) continue;
      const g = t.groundAt(mid.x, mid.z);
      if (g === Ground.Water || g === Ground.Ford || g === Ground.Road || t.buildingH(mid.x, mid.z) > 0) continue;
      const c = wireCost(world, dist(a, b));
      if (f.p < c.p * 4 || availableM(world, f) < c.m * 4 || enemyNear(world, f.id, mid, WIRE.noBuildEnemyM)) continue;
      if (startWire(world, f, a, b, bay.facing)) started++;
    }
  }
}
