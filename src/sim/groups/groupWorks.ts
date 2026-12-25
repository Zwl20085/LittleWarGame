import { HQ } from '../commandTable';
import { threatsOf } from '../defenceTable';
import { drawnSiteLevels } from '../drawnLines';
import { zoneRules } from '../econZones';
import { collectJobs, idleEngineer, worksAt } from '../engineerJobs';
import { ENGINEER_JOBS, type EngineerJobKind } from '../engineerTable';
import { noBuildEnemyMFor } from '../fieldworks';
import { isLabourSite, planStructures, PLANS, siteNear, zoneSites } from '../fortplans';
import { levelNum } from '../orderPriority';
import { sectorsOf } from '../sectors';
import { hostileMask } from '../spatial';
import { assignJob, dropJob, enemyNear, jobOf, startStructure, STRUCT, underFire } from '../structures';
import type { Faction, Fort, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { needsWork, TIERS, tryEmplacement, tryMines } from '../worksTiers';
import { groupOf, groupsOf, registerOf } from './battleGroups';
import { HOLDING, type Area, type BattleGroup, type GroupTask } from './contracts';
import { inArea } from './groupExec';

/**
 * 6.0 THE WORKS OF A SIDE UNDER THE COMMAND STRUCTURE (docs/ARCHITECTURE_6.md; docs/CUTOVER_6.md section 5).
 *
 *   WHAT   follows from the tasks: a group that holds ground gets works there, by what stands opposite (`wanted`). The
 *          squads dig their own bays (proposeWork.ts); what is built here is what takes engineers. Besides that the
 *          works that belong to no group: the capital's line, the fortified zones, the player's drawn lines, trench
 *          levels, wire, repairs and labour (fortplans.planStructures, which reads no front with the switch on).
 *   WHO    is ONE deal over all open sites (`dealEngineers`), in place of a pool of builders per planner: the player's
 *          works by their level, then by the way: the engineer and the site nearest to each other. The job belongs to the
 *          ground: he keeps it over his group's orders until it is done, the ground is lost, or a crossing or a work of the
 *          player's needs him. He is given work on the ground his group holds or is on its way to hold, and elsewhere if it is quiet.
 *   HOW    is the unit's: proposeWork.ts.
 *
 * There is no list of wishes to keep: what stands or is begun in a group's area is counted, so a lost work is wanted
 * again and nothing has to be saved. Every start is paid here: on a quiet stretch only from a full stock (TIERS.spareMul),
 * on one that is attacked or toward which a body is on its way as soon as the stock holds its own price (`spareFor`).
 */
export const GROUP_WORKS = {
  /** Known enemies this near a group's ground (m) are opposite it. */
  oppositeM: 900,
  /** Wanted in the area: with an enemy opposite, and besides that when the task is under threat (level 2 and up). */
  opposed: { pillbox: 1 } as Readonly<Partial<Record<'pillbox' | 'bunker', number>>>,
  hot: { pillbox: 2, bunker: 1 } as Readonly<Partial<Record<'pillbox' | 'bunker', number>>>,
  /** Mines this far in front of the line, buildings this far behind its forward edge (m). */
  minesAheadM: TIERS.zoneMinesM,
  backM: 12,
  /** Hands on one site. */
  hands: PLANS.buildersPerSite,
} as const;

const HOLDS: ReadonlySet<GroupTask['kind']> = new Set<GroupTask['kind']>([...[...HOLDING].filter((k) => k !== 'screen'), 'take']);
/** The kinds whose area is ground the enemy has (ARCHITECTURE_6.md 6.10), until the group reports it taken. */
const SEIZES: ReadonlySet<GroupTask['kind']> = new Set<GroupTask['kind']>(['attack', 'exploit', 'take', 'pin', 'raid']);
/**
 * May the engineers of `g` build at `p`? Never on ground their group has yet to take. Where they do build is where the group
 * STANDS, and that is read from the engineer's own order (groupExec gives a pin's engineers the ground behind its base of
 * fire): engineerJobs.worksAt, never from the task's area.
 */
export const mayBuildAt = (g: Pick<BattleGroup, 'task' | 'state'> | undefined, p: V2): boolean => !g?.task || !SEIZES.has(g.task.kind) || (g.state === 'done' && g.task.kind !== 'pin') || !inArea(p, g.task.area);

/** The groups that stand on their ground to stay (one that takes a place: once it has it). */
const holdingOf = (world: World, f: Faction): BattleGroup[] => groupsOf(world, f.id).filter((g) => g.kind !== 'guard' && g.task !== null && HOLDS.has(g.task.kind) && (g.task.kind !== 'take' || g.state === 'done'));

export interface WorksWanted { pillbox: number; bunker: number; mines: boolean; atGun: boolean }
/** What a task wants on its ground, by what is known opposite it. Pure. */
export function wanted(task: Pick<GroupTask, 'kind' | 'level'>, foes: { any: boolean; armour: boolean }): WorksWanted {
  const none = { pillbox: 0, bunker: 0, mines: false, atGun: false };
  if (!HOLDS.has(task.kind) || !foes.any) return none;
  const row = task.level >= 2 ? GROUP_WORKS.hot : GROUP_WORKS.opposed;
  return { pillbox: row.pillbox ?? 0, bunker: row.bunker ?? 0, mines: task.level >= 2, atGun: foes.armour };
}

/** Once a second (command6.ts, after the groups have dealt their tasks); the planning keeps the HQ's rhythm. */
export function thinkGroupWorks(world: World, f: Faction): void {
  if (!f.alive) return;
  const s = Math.floor(world.time);
  if (s % HQ.everySeconds === 0) {
    planStructures(world, f);
    if (!(f.isPlayer && !f.autoEngineering)) startForGroups(world, f);
  }
  if (s % ENGINEER_JOBS.thinkS === 0) dealEngineers(world, f);
}

function foesOpposite(world: World, f: Faction, area: Area): { any: boolean; armour: boolean } {
  const m = { x: (area.a.x + area.b.x) / 2, z: (area.a.z + area.b.z) / 2 };
  const out = { any: false, armour: false };
  for (const e of world.spatial.queryOwners(m.x, m.z, dist(area.a, area.b) / 2 + GROUP_WORKS.oppositeM, hostileMask(world, f.id))) {
    if (e.hp <= 0 || !e.primary || !world.knows(f.id, e)) continue;
    out.any = true;
    if (e.def.role === 'combat' && e.def.kind === 'vehicle') out.armour = true;
  }
  return out;
}

/** One start in a look at most: the group under the greater threat first. */
function startForGroups(world: World, f: Faction): void {
  if (world.time < TIERS.startS) return;
  const holding = holdingOf(world, f).sort((a, b) => b.task!.level - a.task!.level || a.id - b.id);
  for (const g of holding) if (startIn(world, f, g.task!)) return;
}

/** What must be left in stock beyond a work's own price, in prices: nothing where the stretch is attacked or threatened. */
export function spareFor(f: Faction, task: Pick<GroupTask, 'level' | 'area'>): number {
  if (task.level >= 2) return 0;
  const at = new Set(threatsOf(f).filter((t) => t.level >= 1).flatMap((t) => t.sectors));
  return at.size > 0 && sectorsOf(f).some((s) => at.has(s.id) && inArea(s.standMid, task.area)) ? 0 : TIERS.spareMul - 1;
}

function startIn(world: World, f: Faction, task: GroupTask): boolean {
  const { area, facing } = task;
  const want = wanted(task, foesOpposite(world, f, area));
  if (want.pillbox === 0) return false;
  const here = world.forts.filter((w) => w.owner === f.id && w.hp > 0 && inArea(w.pos, area));
  // (one building at a time on a group's ground: it has one or two engineers)
  if (here.some((w) => (w.kind === 'pillbox' || w.kind === 'bunker' || w.kind === 'at_emplacement') && w.progress < 1)) return false;
  const reserve = spareFor(f, task);
  for (const kind of ['pillbox', 'bunker'] as const) {
    if (here.filter((w) => w.kind === kind).length >= want[kind]) continue;
    for (const p of spots(area, facing)) {
      if (here.some((w) => (w.kind === 'pillbox' || w.kind === 'bunker') && dist(w.pos, p) < PLANS.zone.trenchSpacingM)) continue;
      const at = siteNear(world, kind, p, facing);
      if (!at || !inArea(at, area) || enemyNear(world, f.id, at, STRUCT.noBuildEnemyM)) continue;
      return startStructure(world, f, kind, at, facing, reserve) !== null;
    }
  }
  const m = spots(area, facing)[0];
  if (want.atGun && tryEmplacement(world, f, m, facing, reserve)) return true;
  return want.mines && tryMines(world, f, ahead(m, facing, GROUP_WORKS.minesAheadM + GROUP_WORKS.backM), facing, reserve);
}

const ahead = (p: V2, facing: number, m: number): V2 => ({ x: p.x + Math.cos(facing) * m, z: p.z + Math.sin(facing) * m });
/** Where a building stands best: the middle of the forward edge, then to its sides. */
function spots(area: Area, facing: number): V2[] {
  const len = dist(area.a, area.b);
  if (len < 1) {
    // (a place: on the side toward the enemy, then round to the flanks)
    return [0, 0.6, -0.6, 1.2, -1.2].map((a) => ahead(area.a, facing + a, area.depthM * 0.6));
  }
  return [0.5, 0.25, 0.75, 0.05, 0.95].map((t) => ahead({ x: area.a.x + (area.b.x - area.a.x) * t, z: area.a.z + (area.b.z - area.a.z) * t }, facing, -GROUP_WORKS.backM));
}

// ---------------------------------------------------------------- who builds

interface Site { readonly id: number; readonly pos: V2; readonly kind: EngineerJobKind; readonly want: number; readonly asked: boolean; readonly order: number; readonly threat: number; readonly fort: Fort | null }

/** The open sites of the side in the order they are served. */
function sitesOf(world: World, f: Faction): Site[] {
  const out: Site[] = [];
  const drawn = drawnSiteLevels(world, f);
  const zones = f.isPlayer ? zoneSites(f) : null; // (the fortified zones are lines he drew)
  const ordered = f.groups?.ordered ?? {};
  const holding = holdingOf(world, f);
  const threatAt = (p: V2): number => holding.reduce((n, g) => (g.task!.level > n && inArea(p, g.task!.area) ? g.task!.level : n), 0);
  const put = (id: number, pos: V2, kind: EngineerJobKind, want: number, fort: Fort | null): void => {
    const set = f.command.levels?.[`job:${kind}:${id}`];
    const asked = drawn.has(id) || ordered[id] || !!zones?.has(id) || set !== undefined || (!!fort?.upgrade && (fort.goal ?? 0) > 0);
    // (the HQ's own works are at the normal level; the player's go before them from there up, and after them at `low`)
    out.push({ id, pos, kind, want, fort, asked, order: asked ? levelNum(set ?? drawn.get(id)) + 0.5 : 1, threat: threatAt(pos) });
  };
  for (const j of collectJobs(world, f).forts) {
    if (isLabourSite(world, j.fort) || enemyNear(world, f.id, j.fort.pos, noBuildEnemyMFor(world, j.fort, STRUCT.noBuildEnemyM))) continue;
    put(j.fort.id, j.fort.pos, j.kind, GROUP_WORKS.hands, j.fort);
  }
  const zr = zoneRules(world);
  if (zr) for (const z of world.econZones) {
    if (z.owner !== f.id || z.ruined || z.progress >= 1 || isLabourSite(world, z) || enemyNear(world, f.id, z.pos, STRUCT.noBuildEnemyM)) continue;
    put(z.id, z.pos, 'rear', zr.builders, null);
  }
  const R = ENGINEER_JOBS.rank;
  // (auto engineering off: the player's engineers go to what he ordered himself, and to nothing else)
  return out.filter((s) => s.asked || !(f.isPlayer && !f.autoEngineering)).sort((a, b) => b.order - a.order || R[a.kind] - R[b.kind] || b.threat - a.threat || a.id - b.id);
}

/** The player ordered this site himself (worksCommands.ts): it is served as his drawn lines are, until it is finished. */
export function orderSite(f: Faction, id: number): void {
  (registerOf(f).ordered ??= {})[id] = true;
}
function dropFinished(world: World, f: Faction): void {
  const m = f.groups?.ordered;
  for (const k of m ? Object.keys(m) : []) {
    const id = Number(k);
    const fort = world.fortById(id);
    if (!(fort && fort.hp > 0 && fort.owner === f.id && needsWork(fort)) && !world.econZones.some((z) => z.id === id && z.owner === f.id && !z.ruined && z.progress < 1)) delete m![id];
  }
}

/**
 * HOW LONG THE GROUND AT `p` WILL BE OURS (s), as the plan's holders have it: for good where one of them stands or behind our line; not at
 * all on ground nobody holds with the line behind it (the line's own mines lie that far ahead of it); and before a body beyond holding
 * (threat level 3) until it gets there.
 */
export function oursFor(world: World, f: Faction, p: V2): number {
  if (!holdingOf(world, f).some((g) => inArea(p, g.task!.area))) {
    let s: ReturnType<typeof sectorsOf>[number] | null = null;
    for (const x of sectorsOf(f)) if (!s || dist(x.standMid, p) < dist(s.standMid, p)) s = x;
    if (s && (p.x - s.standMid.x) * Math.cos(s.facing) + (p.z - s.standMid.z) * Math.sin(s.facing) > GROUP_WORKS.minesAheadM + GROUP_WORKS.backM) return 0;
  }
  return threatsOf(f).reduce((n, t) => (t.level >= 3 && t.closing > 0 ? Math.min(n, dist(t.pos, p) / t.closing) : n), Infinity);
}

/** May `u` be given this site: by the order it is under, by the ground its group is to hold (on its way there too), or as a hand of a quiet group. */
function mayTake(world: World, u: Unit, s: Site, d: number): boolean {
  const g = groupOf(world, u);
  if (!s.asked && !mayBuildAt(g, s.pos)) return false;
  if (worksAt(u, s.pos, s.asked)) return true;
  const task = g?.task;
  const holds = !!task && HOLDS.has(task.kind) && (task.kind !== 'take' || g!.state === 'done');
  if (holds && (s.asked || inArea(s.pos, task!.area))) return true;
  return (holds || u.order6?.purpose === 'build') && (task?.level ?? 0) < 2 && g?.state !== 'engaged' && d <= PLANS.zone.poolR;
}

/**
 * The open sites get their hands: the player's by their level, then always the engineer and the site with the shortest way
 * between them, if he is there before the ground is lost. Returns how many engineers were given a (new) site.
 */
export function dealEngineers(world: World, f: Faction): number {
  dropFinished(world, f);
  const ours = new Map<number, number>();
  const all = sitesOf(world, f);
  for (const s of all) ours.set(s.id, s.asked ? Infinity : oursFor(world, f, s.pos));
  const byId = new Map(all.map((s) => [s.id, s]));
  const on = new Map<number, number>();
  const idle: Unit[] = [];
  const busy = new Map<Unit, Site>();
  for (const u of world.unitsOf(f.id)) {
    if (u.def.id !== 'engineer' || u.hp <= 0) continue;
    const j = jobOf(u);
    // (broken, or the plan has given the ground up: the job is over)
    if (j !== null && (u.routing || ours.get(j) === 0)) dropJob(u);
    if (jobOf(u) === null) { if (idleEngineer(world, u)) idle.push(u); continue; }
    on.set(j!, (on.get(j!) ?? 0) + 1);
    const s = byId.get(j!);
    if (s && !s.asked) busy.set(u, s);
  }
  /** THE JUDGEMENT THAT TAKES A JOB AWAY IS THE ONE THAT GIVES IT (structures.jobStep): else an engineer under fire is sent out, called back and sent out again. */
  const could = (u: Unit, s: Site): boolean => { const fort = world.fortById(s.id); return !fort || !underFire(world, u, fort); };
  const free = new Set(idle);
  const R = ENGINEER_JOBS.rank;
  let n = 0;
  for (const order of [...new Set(all.map((s) => s.order))].sort((a, b) => b - a)) {
    const pairs: { u: Unit; s: Site; d: number; taken: number }[] = [];
    for (const s of all) {
      if (s.order !== order || (on.get(s.id) ?? 0) >= s.want) continue;
      const add = (u: Unit, taken: number): void => { const d = dist(u.pos, s.pos); if (d <= ENGINEER_JOBS.reachM && d / u.def.speed < ours.get(s.id)!) pairs.push({ u, s, d, taken }); };
      for (const u of free) add(u, 0);
      if (s.asked) for (const [u, old] of busy) if (old.order < s.order) add(u, 1);
    }
    pairs.sort((a, b) => a.taken - b.taken || a.d - b.d || R[a.s.kind] - R[b.s.kind] || a.s.id - b.s.id || a.u.id - b.u.id);
    for (const { u, s, d, taken } of pairs) {
      if ((on.get(s.id) ?? 0) >= s.want || !(taken ? busy.has(u) : free.has(u)) || !could(u, s) || !mayTake(world, u, s, d)) continue;
      const old = busy.get(u);
      if (old) on.set(old.id, on.get(old.id)! - 1);
      free.delete(u);
      busy.delete(u);
      assignJob(u, s);
      on.set(s.id, (on.get(s.id) ?? 0) + 1);
      n++;
    }
  }
  return n;
}
