import { infiltrationReports } from '../infiltration';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { infilRules } from '../zoc';
import { groupsOf, isBattery } from './battleGroups';
import { HOLDING, type Area, type BattleGroup, type GroupTask } from './contracts';
import { inArea } from './groupExec';

/**
 * 6.0 WHO ANSWERS FOR THE GROUND THAT IS IN NO GROUP'S AREA (docs/CUTOVER_6.md, gap 8).
 *
 * An enemy who has slipped through is hunted by the group in whose area he stands (groupExec: `intruder`). Between and
 * behind the areas he is known by the rear reports (infiltration.ts, unchanged: a noted report is worth its minimum).
 * Every such report has ONE group that answers: the nearest reserve; a side without a free reserve: the nearest group
 * that stands on its ground and is not in a fight. It sends its reserve seats, by the same detachment as inside its area.
 * (Guards are fixed weapons: they answer by fire for the place they stand in and are never sent.)
 *
 * Nothing is marked on a unit and nothing is kept: the answer is worked out from the reports and the groups at the look.
 */
const STANDS: ReadonlySet<GroupTask['kind']> = new Set([...HOLDING, 'reserve']);
/** (the raiders answer nothing: raiders.ts) */
const free = (g: BattleGroup): boolean => g.kind !== 'guard' && g.kind !== 'raiders' && g.kind !== 'artillery' && !isBattery(g) && g.members.length > 0 && !g.task?.byPlayer && g.state !== 'spent' && g.state !== 'cut' && (g.task?.kind === 'reserve' || (g.state !== 'engaged' && g.state !== 'blocked'));

const LINE: ReadonlySet<GroupTask['kind']> = new Set(['hold', 'screen']);
const gap = (p: V2, a: Area): number => {
  const len = dist(a.a, a.b);
  const t = len < 1 ? 0 : Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return dist(p, { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t });
};

/**
 * Has an enemy at `p` got THROUGH side `owner`'s line? He stands behind the nearest stretch that a group of it holds (a
 * stretch has a length: the capital and other places held all round are no line), and
 * outside that stretch (inside it he is the holder's: an attack on the line is no infiltration). Read from our own line,
 * not from what the enemy's units are ordered to do. A side that holds nothing has no line to be behind: everybody
 * deep in its ground counts.
 */
export function throughLine(world: World, owner: number, p: V2): boolean {
  let best: GroupTask | null = null;
  let bd = Infinity;
  for (const g of groupsOf(world, owner)) {
    if (!g.task || g.kind === 'guard' || !LINE.has(g.task.kind) || dist(g.task.area.a, g.task.area.b) < 1) continue;
    const d = gap(p, g.task.area);
    if (d < bd) { bd = d; best = g.task; }
  }
  if (!best) return true;
  const { area, facing } = best;
  return !inArea(p, area) && (p.x - (area.a.x + area.b.x) / 2) * Math.cos(facing) + (p.z - (area.a.z + area.b.z) / 2) * Math.sin(facing) < 0;
}

/** Where group `id` of side `owner` is to send its detachment outside its area: a known enemy there, or null. */
export function rearCall(world: World, owner: number, id: number): V2 | null {
  const f = world.factions[owner];
  const reports = f ? infiltrationReports(f) : [];
  if (!reports.some((r) => r.noted)) return null;
  const matchM = infilRules(world).report_match_m;
  const standing = groupsOf(world, owner).filter((g) => g.task && g.kind !== 'guard' && STANDS.has(g.task.kind));
  const able = standing.filter(free);
  const reserves = able.filter((g) => g.task!.kind === 'reserve');
  const pool = reserves.length > 0 ? reserves : able;
  for (const r of reports) {
    if (!r.noted) continue;
    let at: V2 | null = null;
    let bd = Infinity;
    for (const u of r.ids) {
      const m = world.unitAlive(u);
      if (!m || !world.knows(owner, m) || standing.some((g) => inArea(m.pos, g.task!.area))) continue;
      const d = dist(m.pos, r.pos);
      if (d < bd) { bd = d; at = m.pos; }
    }
    if (!at) continue;
    // (who has set out against it stays the one, while he is out there)
    const out = standing.find((g) => g.exec?.hunt && !inArea(g.exec.hunt, g.task!.area) && dist(g.exec.hunt, r.pos) < matchM);
    if (out) { if (out.id === id) return { ...at }; continue; }
    const to = at;
    const near = pool.reduce<BattleGroup | null>((b, g) => (b === null || dist(g.centre, to) < dist(b.centre, to) || (dist(g.centre, to) === dist(b.centre, to) && g.id < b.id) ? g : b), null);
    if (near?.id === id) return { ...at };
  }
  return null;
}
