import { dist, type V2 } from '../vec';
import type { Area, BattleGroup, GroupTask } from './contracts';
import { FORCE, type PlanMemory } from './forcePlan';

/**
 * 6.0 LEAVING GROUND (docs/CUTOVER_6.md, gaps 10 and 11): between the force plan's table and the register (thinkForce). The plan
 * says WHERE each group is to be; this says WHEN a group that holds ground may leave it.
 *
 *   GOING BACK TOGETHER   two or more groups that hold and are to hold farther back go by bounds of groups: every second one along
 *                         the line goes, the others stand and cover. When those who went STAND, the others go, past them, one
 *                         bound (FORCE.fallbackM) farther; and so on until all are where the plan wants them.
 *   RELIEF IN PLACE       a group that the plan replaces on its stretch by another leaves when that one STANDS on it.
 *
 * Both wait for events, never for a time. Nobody waits who is turned or outweighed (the executor takes him back of himself), cut,
 * or spent; two groups that relieve each other both go. Pure but for PlanMemory.back, which is plain data.
 */
export interface BackMemory {
  /** Which half goes now; the other covers. */
  turn: 0 | 1;
  half: Record<number, 0 | 1>;
  /** The ground a group goes to or stands on between here and there; none: it is still where it held. */
  leg: Record<number, { id: number; revision: number; kind: 'withdraw' | 'hold'; area: Area; last: boolean }>;
}

type Groups = readonly BattleGroup[];
type Tasks = Map<number, GroupTask>;

const mid = (a: Area): V2 => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const HOLDS: ReadonlySet<GroupTask['kind']> = new Set<GroupTask['kind']>(['hold', 'screen']);
/** It cannot stay, whatever it covers. */
const loose = (g: BattleGroup): boolean => !!g.exec?.back || g.state === 'spent' || g.state === 'cut' || g.state === 'blocked';
const toward = (p: V2, q: V2, t: number): V2 => ({ x: p.x + (q.x - p.x) * t, z: p.z + (q.z - p.z) * t });
const behind = (a: Area, facing: number, m: number): Area => ({ a: { x: a.a.x - Math.cos(facing) * m, z: a.a.z - Math.sin(facing) * m }, b: { x: a.b.x - Math.cos(facing) * m, z: a.b.z - Math.sin(facing) * m }, depthM: a.depthM });

/** Is `t` ground behind what `cur` covers, and not beside it? */
function isBack(cur: Area, facing: number, t: Area): boolean {
  const p = mid(cur);
  const q = mid(t);
  const d = (p.x - q.x) * Math.cos(facing) + (p.z - q.z) * Math.sin(facing);
  return d > Math.max(FORCE.sameAreaM, cur.depthM) && d > Math.abs((q.z - p.z) * Math.cos(facing) - (q.x - p.x) * Math.sin(facing));
}

function goBack(groups: Groups, tasks: Tasks, m: PlanMemory, isTask: (g: BattleGroup, planId: number) => boolean): void {
  let b = m.back;
  const byId = new Map(groups.map((g) => [g.id, g]));
  const goal = (g: BattleGroup): GroupTask | null => { const t = tasks.get(g.id); return t && HOLDS.has(t.kind) ? t : null; };
  const goes = (g: BattleGroup): boolean => {
    const t = goal(g);
    return !!t && !!g.task && !g.task.byPlayer && HOLDS.has(g.task.kind) && !loose(g) && isBack(g.task.area, g.task.facing, t.area);
  };
  const all = groups.filter((g) => !b?.leg[g.id] && goes(g));
  if (!b) {
    if (all.length < 2) return;
    const f = all[0].task!.facing;
    const along = (g: BattleGroup): number => { const p = mid(g.task!.area); return p.z * Math.cos(f) - p.x * Math.sin(f); };
    b = m.back = { turn: 0, half: {}, leg: {} };
    [...all].sort((p, q) => along(p) - along(q) || p.id - q.id).forEach((g, i) => { b!.half[g.id] = (i % 2) as 0 | 1; });
  }
  // (one that is told to go back while the others are on the way joins the smaller half)
  const count = (h: 0 | 1): number => Object.values(b!.half).filter((x) => x === h).length;
  for (const g of all) if (b.half[g.id] === undefined) b.half[g.id] = count(0) <= count(1) ? 0 : 1;
  // (there: it takes its place as a holder, in the last leg with the plan's own task; it STANDS when that reports so)
  for (const g of groups) {
    const l = b.leg[g.id];
    const t = goal(g);
    if (!l || !t || l.kind !== 'withdraw' || !isTask(g, l.id) || g.state !== 'done') continue;
    l.kind = 'hold';
    if (l.last) l.id = t.id; else l.revision++;
  }
  const stands = (g: BattleGroup): boolean => { const l = b!.leg[g.id]; return !!l && l.kind === 'hold' && isTask(g, l.id) && (g.state === 'ready' || g.state === 'engaged'); };
  for (const id of Object.keys(b.half).map(Number)) {
    const g = byId.get(id);
    const l = b.leg[id];
    // (there; gone; wanted elsewhere; or it goes of itself)
    if (!g || !goal(g) || g.task?.byPlayer || loose(g) || (l ? l.last && stands(g) : !goes(g))) { delete b.half[id]; delete b.leg[id]; }
  }
  const of = (h: 0 | 1): BattleGroup[] => Object.keys(b!.half).map(Number).filter((id) => b!.half[id] === h).map((id) => byId.get(id)!);
  const ground = (g: BattleGroup): Area => b!.leg[g.id]?.area ?? g.task!.area;
  const left = (g: BattleGroup): number => dist(mid(ground(g)), mid(goal(g)!.area));
  const send = (g: BattleGroup, covers: readonly BattleGroup[]): void => {
    const cur = ground(g);
    const to = goal(g)!.area;
    const r = left(g);
    const rest = covers.length > 0 ? Math.max(0, Math.min(...covers.map(left)) - FORCE.fallbackM) : 0;
    if (rest >= r) return; // (it is behind them already)
    const k = r > 0 ? 1 - rest / r : 1;
    b!.leg[g.id] = { id: m.seq++, revision: 1, kind: 'withdraw', area: { a: toward(cur.a, to.a, k), b: toward(cur.b, to.b, k), depthM: to.depthM }, last: rest === 0 };
  };
  const began = Object.keys(b.leg).length > 0;
  if (!began) for (const g of of(b.turn)) send(g, of(b.turn === 0 ? 1 : 0));
  else if (of(b.turn).every(stands)) {
    // THE OTHERS STAND: they cover now, and who covered goes
    b.turn = b.turn === 0 ? 1 : 0;
    for (const g of of(b.turn)) send(g, of(b.turn === 0 ? 1 : 0));
  }
  if (Object.keys(b.half).length === 0) { delete m.back; return; }
  for (const id of Object.keys(b.half).map(Number)) {
    const l = b.leg[id];
    const t = tasks.get(id)!;
    if (!l) tasks.delete(id); // (it stays as it was told)
    else if (l.kind === 'withdraw' || !l.last) tasks.set(id, { id: l.id, revision: l.revision, kind: l.kind, area: l.area, facing: t.facing, level: t.level, byPlayer: false, ...(l.kind === 'hold' ? { fallback: behind(l.area, t.facing, FORCE.fallbackM) } : {}) });
  }
}

function relieve(groups: Groups, tasks: Tasks, m: PlanMemory, isTask: (g: BattleGroup, planId: number) => boolean): void {
  /** Who is to go, and those who come for his ground. */
  const waits = new Map<BattleGroup, BattleGroup[]>();
  for (const g of groups) {
    const t = tasks.get(g.id);
    if (!t || !g.task || g.task.byPlayer || !HOLDS.has(g.task.kind) || isTask(g, t.id) || loose(g) || m.back?.half[g.id] !== undefined) continue;
    const next = groups.filter((r) => { const tr = r === g ? undefined : tasks.get(r.id); return !!tr && !r.task?.byPlayer && isTask(g, tr.id); });
    if (next.length === 0 || next.some((r) => r.task?.id === g.task!.id && (r.state === 'ready' || r.state === 'engaged'))) continue;
    waits.set(g, next);
  }
  // (who waits for one that waits for him would wait for ever: only those stay for whom somebody can come)
  const comes = new Set(groups.filter((g) => !waits.has(g)));
  for (let more = true; more;) {
    more = false;
    for (const [g, next] of waits) if (!comes.has(g) && next.some((r) => comes.has(r))) { comes.add(g); more = true; }
  }
  for (const g of waits.keys()) if (comes.has(g)) tasks.delete(g.id);
}

/** The table as it is told now: a group without a row keeps the task it has. */
export function handOver(groups: Groups, plan: ReadonlyMap<number, GroupTask>, m: PlanMemory): Map<number, GroupTask> {
  const tasks = new Map(plan);
  const isTask = (g: BattleGroup, planId: number): boolean => g.task !== null && g.task.id === (m.regIds?.[planId] ?? -1);
  goBack(groups, tasks, m, isTask);
  relieve(groups, tasks, m, isTask);
  return tasks;
}
