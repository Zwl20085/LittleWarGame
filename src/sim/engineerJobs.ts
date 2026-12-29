import { ledger } from './bridgeLedger';
import { BRIDGE_REPAIR, repairDuty, repairNeeds } from './bridgeRepair';
import { chargedSites, chargeOf, demolitionDuty, demolitionNeeds, demolitionSecond } from './demolition';
import { dealErrands, dutyOf, type Need } from './engineerDuty';
import { DEMOLITION, ENGINEER_JOBS, type EngineerJobKind } from './engineerTable';
import { levelNum, type Level } from './orderPriority';
import { pontoonDuty, pontoonNeeds, pontoonSecond } from './pontoon';
import { jobFront, noteJobWorkers, transportDuty, transportNeeds } from './transportjobs';
import type { Faction, Unit } from './types';
import type { V2 } from './vec';
import type { World } from './world';

/**
 * The engineers' work as one list: bridges (repair, pontoons, charges), railways and roads. Every source keeps its own
 * rules; this file
 *  - ranks them by the one table (engineerTable.ENGINEER_JOBS.rank) and publishes the list on the faction
 *    (`Faction.engJobs`, plain data: the panel reads it from the snapshot), and
 *  - gathers what they need and has it dealt (`sendEngineers`), and says how many engineers are asked for
 *    (`Faction.engineersAsked`, read by groups/groupProduction.ts).
 * It is also the one hook of this work in the tick (`engineerSecond`) and in the unit executor (`engineerDuty`).
 */

export interface EngineerJobView {
  readonly kind: EngineerJobKind;
  /** Bridge site id (repair, demolition), fort id (pontoon) or transport job id (rail, road). */
  readonly id: number;
  readonly x: number;
  readonly z: number;
  /** 0..1. */
  readonly progress: number;
  /** Engineers on it now. */
  readonly workers: number;
  /** orderPriority.ts: the level the player gave the job (absent: normal). */
  readonly level?: Level;
  /** Demolition: the charges are ready. */
  readonly ready?: boolean;
}

/** Unit hook (groups/proposeWork.ts): the next step of the errand `u` is on. */
export function engineerDuty(world: World, u: Unit): boolean {
  switch (dutyOf(u)?.kind) {
    case 'repair': return repairDuty(world, u);
    case 'pontoon': return pontoonDuty(world, u);
    case 'demolition': return demolitionDuty(world, u);
    case 'rail':
    case 'road': return transportDuty(world, u);
    default: return false;
  }
}

/** The level the player gave the job behind a need (the highest, of several). */
function jobLevel(world: World, n: Need): number {
  const lv = world.factions[n.owner].command.levels;
  if (!lv || n.targets.length === 0) return levelNum(undefined);
  // (the list and his command name a repair by its bridge, the errand by its work site)
  return Math.max(...n.targets.map((t) => levelNum(lv[`job:${n.kind}:${n.kind === 'repair' ? world.fortById(t.id)?.repairOf ?? t.id : t.id}`])));
}

/** Who goes on which errand (engineerDuty.dealErrands), from what every kind needs. */
export function sendEngineers(world: World): void {
  const needs: Need[] = [...repairNeeds(world), ...pontoonNeeds(world), ...demolitionNeeds(world), ...transportNeeds(world)];
  dealErrands(world, needs.map((n) => ({ ...n, level: jobLevel(world, n) })));
  noteJobWorkers(world);
  for (const f of world.factions) f.engineersAsked = needs.reduce((n, x) => n + (x.owner === f.id && x.targets.length > 0 ? x.want : 0), 0);
}

/** Once per game second (sim.ts): pontoons, charges, who goes on which errand, then the job list. */
export function engineerSecond(world: World, ownerAt: (p: V2) => number): void {
  pontoonSecond(world, ownerAt);
  demolitionSecond(world, ownerAt);
  sendEngineers(world);
  if (Math.round(world.time) % ENGINEER_JOBS.thinkS !== 0) return;
  for (const f of world.factions) if (f.alive) f.engJobs = collectJobs(world, f).slice(0, ENGINEER_JOBS.listMax);
}

/** The open engineer jobs of `f`, best rank first. */
export function collectJobs(world: World, f: Faction): EngineerJobView[] {
  const list: EngineerJobView[] = [];
  const l = ledger(world);
  const crew = new Map<string, number>();
  for (const u of world.unitsOf(f.id)) {
    const d = u.def.arm === 'engineer' && u.hp > 0 ? dutyOf(u) : null;
    if (d) crew.set(`${d.kind}:${d.target}`, (crew.get(`${d.kind}:${d.target}`) ?? 0) + 1);
  }
  for (const fort of world.forts) {
    if (fort.owner !== f.id || fort.hp <= 0 || fort.kind !== 'pontoon' || fort.progress >= 1) continue;
    if (fort.repairOf !== undefined) {
      const total = DEMOLITION.wreckSeconds + BRIDGE_REPAIR.workSeconds;
      const done = DEMOLITION.wreckSeconds - l.wreckS[fort.repairOf] + fort.progress * BRIDGE_REPAIR.workSeconds;
      list.push({ kind: 'repair', id: fort.repairOf, x: fort.pos.x, z: fort.pos.z, progress: done / total, workers: crew.get(`repair:${fort.id}`) ?? 0 });
    } else list.push({ kind: 'pontoon', id: fort.id, x: fort.pos.x, z: fort.pos.z, progress: fort.progress, workers: crew.get(`pontoon:${fort.id}`) ?? 0 });
  }
  for (const i of chargedSites(world)) {
    const c = chargeOf(world, i);
    const s = l.sites[i];
    if (c && c.owner === f.id && s) list.push({ kind: 'demolition', id: i, x: s.x, z: s.z, progress: c.progress, workers: crew.get(`demolition:${i}`) ?? 0, ready: c.ready });
  }
  for (const j of world.transport?.jobs ?? []) {
    if (j.owner !== f.id) continue;
    const p = jobFront(j);
    list.push({ kind: j.kind, id: j.id, x: p.x, z: p.z, progress: j.progress, workers: crew.get(`${j.kind}:${j.id}`) ?? 0 });
  }
  const R = ENGINEER_JOBS.rank;
  const lv = f.command.levels;
  if (lv) for (let i = 0; i < list.length; i++) { const x = lv[`job:${list[i].kind}:${list[i].id}`]; if (x) list[i] = { ...list[i], level: x }; }
  return list.sort((a, b) => levelNum(b.level) - levelNum(a.level) || R[a.kind] - R[b.kind] || a.id - b.id); // (level, then kind, then the older: as they are served)
}
