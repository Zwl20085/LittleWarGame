import { COMMAND6_AB, HOLDING } from './groups/contracts';
import { inArea } from './groups/groupExec';
import type { BeltClass, BeltRules } from '../data/types';
import { beltLines, type BeltLine } from './beltLines';
import { sectionJob, type Taken } from './beltSites';
import { beltRules, isBuiltIn, levelOf, repairable } from './beltTable';
import { trySpend } from './economy';
import { assignBuilders, freeHand } from './fortplans';
import { HOME } from './commandTable';
import { availableM } from './production';
import { enemyNear, STRUCT, structureDef, type StructureKind } from './structures';
import { Ground } from './terrain';
import type { Faction, Fort, Unit } from './types';
import { dist } from './vec';
import { segDist } from './works';
import { startUpgrade, TIERS } from './worksTiers';
import type { World } from './world';

/**
 * 5.2: the supreme HQ's work on trench levels, once per HQ think (worksTiers.planWorksTiers; every faction,
 * the player's too): rebuild and mend damaged belts, carry on with the lines the player ordered
 * (Fort.goal), and - an AI, or a player who leaves engineering to the staff - raise the lines that matter:
 * the capital's first, then ordered zones, river crossings and long-held front lines, one level at a time,
 * within `ai.budget_share` of all the M the faction has spent.
 */

/** M put into belts by the planner so far (budget). */
const spentM = new WeakMap<Faction, number>();
export const beltSpentM = (f: Faction): number => spentM.get(f) ?? 0;

const quiet = (world: World, f: Faction, site: Fort): boolean => !enemyNear(world, f.id, site.pos, STRUCT.noBuildEnemyM);

function engineersFor(world: World, f: Faction, site: Fort): Unit[] {
  return world.unitsOf(f.id)
    .filter((u) => u.def.id === 'engineer' && freeHand(f, u, world) && dist(u.pos, site.pos) < TIERS.poolR)
    .sort((a, b) => dist(a.pos, site.pos) - dist(b.pos, site.pos) || a.id - b.id);
}

/** Built-in works under (re)construction and damaged parts of belts, worst first. */
export function beltRepairs(world: World, f: Faction): Fort[] {
  const r = beltRules(world);
  if (!r) return [];
  return world.forts
    .filter((w) => w.owner === f.id && w.hp > 0 && !w.upgrade && ((isBuiltIn(w) && w.progress < 1) || (repairable(w) && w.hp < w.maxHp * r.repair.from_hp_ratio)))
    .sort((a, b) => a.hp / a.maxHp - b.hp / b.maxHp || a.id - b.id);
}

/** Knocked-out works of standing bays are paid for (`repair.rebuild_cost_share`) and become building sites again. */
function rebuildRuins(world: World, f: Faction, r: BeltRules): void {
  let open = world.forts.filter((w) => w.owner === f.id && isBuiltIn(w) && w.hp > 0 && w.progress < 1).length;
  for (const w of world.forts) {
    if (open >= r.repair.max_open) return;
    if (w.owner !== f.id || !isBuiltIn(w) || w.hp > 0 || !quiet(world, f, w)) continue;
    const d = structureDef(world, w.kind as StructureKind);
    const p = d.cost_p * r.repair.rebuild_cost_share;
    const m = d.cost_m * r.repair.rebuild_cost_share;
    if (availableM(world, f) < m || !trySpend(f, p, m).ok) continue;
    w.hp = w.maxHp;
    w.progress = 0;
    open++;
  }
}

/** Why a line matters (null: it does not now). */
export function beltClass(world: World, f: Faction, r: BeltRules, line: BeltLine): BeltClass | null {
  if (line.lengthM < r.ai.min_line_m) return null;
  if (dist(line.mid, world.hqPos(f.id)) <= HOME.worksRadiusM + 100) return 'capital';
  if (f.zones.some((z) => !z.cancelled && segDist(line.mid, z.a, z.b) <= TIERS.zoneWorkM)) return 'zone';
  // (6.0 command structure: a line some group holds; before it, one near a front)
  const held = COMMAND6_AB.on ? (f.groups?.list ?? []).some((g) => g.task && HOLDING.has(g.task.kind) && g.task.kind !== 'garrison' && inArea(line.mid, g.task.area))
    : f.fronts.some((s) => dist(s.front, line.mid) <= r.ai.active_front_m);
  if (!held) return null;
  return facesWater(world, r, line) ? 'crossing' : 'front';
}

/** Water or a ford ahead of the line's middle within `crossing_look_m`. */
function facesWater(world: World, r: BeltRules, line: BeltLine): boolean {
  for (let d = 20; d <= r.ai.crossing_look_m; d += 10) {
    const x = line.mid.x + Math.cos(line.facing) * d;
    const z = line.mid.z + Math.sin(line.facing) * d;
    if (!world.terrain.inBounds(x, z)) return false;
    const g = world.terrain.groundAt(x, z);
    if (g === Ground.Water || g === Ground.Ford) return true;
  }
  return false;
}

/** Level the HQ wants a line at: by how long it has stood, up to its class's cap. */
export function wantedLevel(world: World, r: BeltRules, line: BeltLine, cls: BeltClass): number {
  const done = line.bays.map((b) => b.doneAt ?? world.time).sort((x, y) => x - y);
  const age = world.time - done[done.length >> 1]; // the median bay: a few re-dug ones do not make it a new line
  let want = 1;
  while (want < Math.min(r.levels.length, r.ai.max_level[cls]) && age >= r.ai.level_after_s[want]) want++;
  return want;
}

/** The line's next section: its lowest level first, from the middle outward; null when none can start now. */
function nextSection(world: World, f: Faction, line: BeltLine, toLevel: (b: Fort) => number): Fort | null {
  return [...line.bays]
    .filter((b) => !b.upgrade && levelOf(b) < toLevel(b))
    .sort((x, y) => levelOf(x) - levelOf(y) || dist(x.pos, line.mid) - dist(y.pos, line.mid) || x.id - y.id)
    .find((b) => quiet(world, f, b)) ?? null;
}

/** Sections of lines the player ordered (paid as they start; no budget). */
function startOrdered(world: World, f: Faction, lines: readonly BeltLine[], room: number): number {
  for (const line of lines) {
    while (room > 0) {
      const bay = nextSection(world, f, line, (b) => (b.goal ?? 0) + 1);
      if (!bay || startUpgrade(world, f, bay)) break;
      room--;
    }
  }
  return room;
}

/** The HQ's own choice, by class weight, then the lower level, then the older line. */
function startChosen(world: World, f: Faction, r: BeltRules, lines: readonly BeltLine[], room: number): void {
  const wants = lines
    .map((line) => ({ line, cls: beltClass(world, f, r, line) }))
    .filter((x): x is { line: BeltLine; cls: BeltClass } => x.cls !== null)
    .map((x) => ({ ...x, want: wantedLevel(world, r, x.line, x.cls) }))
    .filter((x) => x.line.level < x.want)
    .sort((x, y) => r.ai.weight[y.cls] - r.ai.weight[x.cls] || x.line.level - y.line.level || x.line.id - y.line.id);
  for (const x of wants) {
    while (room > 0) {
      const bay = nextSection(world, f, x.line, () => Math.min(x.want, x.line.level + 1));
      const job = bay ? sectionJob(world, bay) : null;
      if (!bay || !job) break;
      if (beltSpentM(f) + job.costM > r.ai.budget_share * f.spentTotalM) return;
      if (f.p < job.costP * r.ai.reserve_mul || availableM(world, f) < job.costM * r.ai.reserve_mul) return;
      if (startUpgrade(world, f, bay)) return;
      spentM.set(f, beltSpentM(f) + job.costM);
      room--;
    }
  }
}

/** Per HQ think (worksTiers.planWorksTiers, which assigns the engineers of open sections). */
export function planBelts(world: World, f: Faction): void {
  const r = beltRules(world);
  if (!r || !f.alive) return;
  rebuildRuins(world, f, r);
  for (const site of beltRepairs(world, f).slice(0, r.repair.max_open)) {
    if (quiet(world, f, site)) assignBuilders(world, [site], () => engineersFor(world, f, site), 'front');
  }
  const open = world.forts.filter((w) => w.owner === f.id && w.kind === 'trench' && w.hp > 0 && w.upgrade).length;
  const lines = beltLines(world, f.id);
  const room = startOrdered(world, f, lines, r.ai.max_open_sections - open);
  if (room <= 0 || world.time < r.ai.start_s || (f.isPlayer && !f.autoEngineering)) return;
  startChosen(world, f, r, lines, room);
}

/** Player command (worksCommands): raise the whole line of `bay` by one level; false when it is at the top. */
export function orderLine(world: World, bay: Fort): boolean {
  const r = beltRules(world);
  const line = r ? beltLines(world, bay.owner).find((l) => l.bays.some((b) => b.id === bay.id)) : undefined;
  if (!r || !line || line.level >= r.levels.length) return false;
  for (const b of line.bays) b.goal = Math.max(b.goal ?? 0, line.level);
  return true;
}

/** Price of raising the whole line by one level now (UI; sections are paid as they start). */
export function linePrice(world: World, line: BeltLine): { p: number; m: number } {
  const planned: Taken[] = [];
  const jobs = line.bays.filter((b) => levelOf(b) === line.level && !b.upgrade).map((b) => sectionJob(world, b, planned));
  return { p: jobs.reduce((s, j) => s + (j?.costP ?? 0), 0), m: jobs.reduce((s, j) => s + (j?.costM ?? 0), 0) };
}
