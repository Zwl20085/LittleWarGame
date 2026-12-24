import { threatsOf } from '../defenceTable';
import { AXES, boldness, concEnemy } from '../sectorAxis';
import { shifted } from '../sectorContact';
import { sectorsOf } from '../sectors';
import { strengthAt, unitValue } from '../strength';
import type { Faction } from '../types';
import { dist } from '../vec';
import type { World } from '../world';
import { groupsOf, setTask } from './battleGroups';
import { COMMAND6_AB, type BattleGroup, type GroupTask, type Level } from './contracts';
import { firingArea, preparationOf } from './groupFires';
import { newPlanMemory, planForce, type ForcePlan, type OpOption, type PlanInput, type PlanMemory, type Stretch } from './forcePlan';

/**
 * 6.0 THE FORCE PLAN IN THE WORLD: builds planForce's input from the pure judgement that exists (the sectors' cut of
 * the line, what the defender can bring to a stretch, the confirmed threats, the objectives, the superiority) and
 * writes the table into the register. Runs only when COMMAND6_AB.on. It reads no Front.
 *
 * FIRST VERSION. Not offered yet: envelopment options (envelop.planEnvelop still answers in axis tasks) and the ring
 * of a sealed one. The plan's memory is held here per side and is NOT in the save (see the hand-back).
 */
export const FORCE_IN = {
  /** A stretch's ground behind its line (m), and its need per squad the sector wants. */
  depthM: 250,
  /** Options offered: the best this many by worth. */
  options: 6,
};

interface Held { m: PlanMemory; last: ForcePlan | null; ids: Map<number, number>; shown: Map<number, string> }
const held = new WeakMap<Faction, Held>();
export const forcePlanOf = (f: Faction): ForcePlan | null => held.get(f)?.last ?? null;

export function forceInput(world: World, f: Faction): PlanInput {
  const groups = groupsOf(world, f.id);
  const worthOf = new Map<number, number>();
  let units = 0;
  let value = 0;
  for (const g of groups) {
    let v = 0;
    for (const id of g.members) { const u = world.units.get(id); if (u && u.hp > 0) { v += unitValue(u); units++; } }
    worthOf.set(g.id, v);
    value += v;
  }
  const mean = units > 0 ? value / units : 1;
  const hot = new Map<number, Level>();
  for (const t of threatsOf(f)) for (const id of t.sectors) hot.set(id, Math.max(hot.get(id) ?? 0, t.level) as Level);
  const sectors = sectorsOf(f).filter((s) => s.state !== 'unmanned' || s.required > 0);
  const stretches: Stretch[] = sectors.map((s) => ({
    id: s.id,
    area: { a: shifted(s, s.a), b: shifted(s, s.b), depthM: FORCE_IN.depthM },
    facing: s.facing,
    need: Math.max(s.required, s.desired) * mean,
    enemy: s.enemy,
    threat: Math.max(hot.get(s.id) ?? 0, s.threat) as Level,
  }));
  // options: an enemy place within reach of a stretch that is not threatened; the entry is the stretch nearest to it
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  const options: OpOption[] = [];
  world.objectives.forEach((o, k) => {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) return;
    let best: (typeof sectors)[number] | null = null;
    for (const s of sectors) {
      const d = dist(s.standMid, o.pos);
      if (d > AXES.targetMaxM || d < 120 || (hot.get(s.id) ?? 0) >= 2 || s.threat === 2) continue;
      if (!best || d < dist(best.standMid, o.pos) - 1e-6) best = s;
    }
    if (!best) return;
    const enemy = Math.max(concEnemy(world, f, best), strengthAt(world, f.id, o.pos, 250));
    // (worth: near and weakly held first; the same measure for every side)
    options.push({ id: k + 1, kind: 'single', stretch: best.id, axis: [shifted(best, best.standMid, -AXES.tailBackM), { ...o.pos }], enemy, worth: -(dist(best.standMid, o.pos) + enemy * AXES.enemyCostM) });
  });
  options.sort((p, q) => q.worth - p.worth || p.id - q.id);
  const rangeOf = (g: BattleGroup): number => Math.max(0, ...g.members.map((id) => world.units.get(id)?.primary?.range ?? 0));
  return {
    owner: f.id,
    now: world.time,
    groups,
    stretches,
    options: options.slice(0, FORCE_IN.options),
    bold: boldness(world, f),
    worth: (g) => worthOf.get(g.id) ?? 1,
    firingArea: (task, g) => firingArea(task, rangeOf(g)),
    preparation: (id) => preparationOf(world, id),
  };
}

/** One computation for the side, at the HQ's think: the table goes into the register. A player's task is never written over. */
export function thinkForce(world: World, f: Faction): ForcePlan | null {
  if (!COMMAND6_AB.on || !f.alive) return null;
  let h = held.get(f);
  if (!h) held.set(f, (h = { m: newPlanMemory(), last: null, ids: new Map(), shown: new Map() }));
  const inp = forceInput(world, f);
  // (an operation under way stays offered while its objective is the enemy's, whatever its rank among the options now)
  const plan = planForce(inp, h.m);
  h.last = plan;
  for (const g of inp.groups) {
    for (const id of g.merged) h.shown.delete(id);
    g.merged.length = 0;
    g.refill = plan.refill.get(g.id) ?? 1;
  }
  for (const g of inp.groups) {
    const t = plan.tasks.get(g.id);
    if (!t || g.task?.byPlayer) continue;
    const sig = `${t.id}:${t.revision}`;
    if (h.shown.get(g.id) === sig && g.task) continue; // (nothing changed for this group: it is not told again)
    h.shown.set(g.id, sig);
    // (the register numbers the tasks; the plan's number is mapped to it once)
    const known = h.ids.get(t.id);
    const { id: _id, revision: _rev, ...body } = t as GroupTask;
    setTask(world, g as BattleGroup, known === undefined ? body : { ...body, id: known });
    if (known === undefined && g.task) h.ids.set(t.id, g.task.id);
  }
  return plan;
}
