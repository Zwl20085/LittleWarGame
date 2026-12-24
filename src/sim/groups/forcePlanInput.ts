import { threatsOf } from '../defenceTable';
import { planEnvelop, trappedIn } from '../envelop';
import { AXES, boldness } from '../sectorAxis';
import { shifted } from '../sectorContact';
import { lookSectors, sectorsOf, type Sector } from '../sectors';
import { strengthAt, unitValue } from '../strength';
import type { Faction, Unit } from '../types';
import { dist, type V2 } from '../vec';
import type { World } from '../world';
import { groupsOf, setTask, slotOf } from './battleGroups';
import { COMMAND6_AB, type Area, type BattleGroup, type GroupTask, type Level } from './contracts';
import { firingArea, preparationOf } from './groupFires';
import { FORCE, newPlanMemory, planForce, type ForcePlan, type OpOption, type PlanInput, type PlanMemory, type Stretch } from './forcePlan';
import { matchStretches, newStretchBook, type StretchEvent } from './stretches';

/**
 * 6.0 THE FORCE PLAN IN THE WORLD: builds planForce's input from the pure judgement that exists (the cut of the line,
 * the contact, the confirmed threats, the objectives, the superiority, the envelopment's geometry) and writes the
 * table into the register. Runs only when COMMAND6_AB.on. It reads no Front and touches no unit.
 *
 *   THE LOOK       sectors.lookSectors: cut, contact, threats, without the dealing.
 *   THE STRETCHES  lasting (stretches.ts): each new cut is matched to them by the ground shared.
 *   THE ENEMY      a ledger, changed by events: a unit is entered when it is first known near a stretch, struck when
 *                  it is destroyed or no longer known, moved when another stretch is nearer. What he can bring to a
 *                  stretch in time: what is entered there and `nearShare` of what is entered beside it.
 *   FLOOR / HOLD   floor: the screen the sector's cut asks for. hold: `holdShare` of what he can bring (the drill's
 *                  2 : 1 read from the defender's side), never less than the floor.
 *   THE OPTIONS    an enemy place within reach of a stretch that is not threatened (entry: the nearest); from
 *                  FORCE.envelopBold the grand envelopment's geometry (envelop.planEnvelop). The operation under way
 *                  stays offered while its reason stands: the place is the enemy's, the ring holds somebody.
 * The memory is on the faction (`f.forcePlan`) and travels in the save.
 */
export const FORCE_IN = {
  /** A stretch's ground behind its line (m). */
  depthM: 250,
  /** Options offered: the best this many by worth. */
  options: 6,
  /** An enemy unit is entered at a stretch within this of it (m); of what is entered beside a stretch this share can come in time. */
  enemyReachM: 1200,
  nearShare: 0.5,
  /** `hold` of what the enemy can bring. */
  holdShare: 0.5,
  /** A river on the way: the option is worth this much less (m of way). */
  riverCostM: 400,
  /** The ring's ground (m). */
  ringDepthM: 150,
  /** The wish for production: one armour group in this many groups. */
  armourPer: 5,
};
const ENVELOP_ID = 100000;

const last = new WeakMap<Faction, ForcePlan>();
/** The last table of the side (traces, the HUD). Derived: not saved. */
export const forcePlanOf = (f: Faction): ForcePlan | null => last.get(f) ?? null;
const toSeg = (p: V2, a: Area): number => {
  const len = dist(a.a, a.b);
  if (len < 1) return dist(p, a.a);
  const t = Math.max(0, Math.min(1, ((p.x - a.a.x) * (a.b.x - a.a.x) + (p.z - a.a.z) * (a.b.z - a.a.z)) / (len * len)));
  return dist(p, { x: a.a.x + (a.b.x - a.a.x) * t, z: a.a.z + (a.b.z - a.a.z) * t });
};

export function forceInput(world: World, f: Faction, m: PlanMemory = (f.forcePlan ??= newPlanMemory())): PlanInput {
  const groups = groupsOf(world, f.id);
  const worthOf = new Map<number, number>();
  let units = 0;
  let value = 0;
  const force: Unit[] = [];
  for (const g of groups) {
    let v = 0;
    for (const id of g.members) {
      const u = world.units.get(id);
      if (!u || u.hp <= 0) continue;
      v += unitValue(u);
      units++;
      if (!g.task?.byPlayer && (g.kind === 'infantry' || g.kind === 'armour')) force.push(u);
    }
    worthOf.set(g.id, v);
    value += v;
  }
  const mean = units > 0 ? value / units : 1;

  // the stretches: the sectors' cut, matched to the lasting ones
  const sectors = sectorsOf(f) as readonly Sector[];
  const book = (m.book ??= newStretchBook());
  const { ids, events } = matchStretches(book, sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), facing: s.facing })));
  const areas = sectors.map((s) => ({ a: shifted(s, s.a), b: shifted(s, s.b), depthM: FORCE_IN.depthM }));
  const hot = new Map<number, Level>();
  for (const t of threatsOf(f)) for (const id of t.sectors) hot.set(id, Math.max(hot.get(id) ?? 0, t.level) as Level);

  // the enemy ledger: entered, struck and moved by events
  const led = (m.enemyAt ??= {});
  for (const e of events as readonly StretchEvent[]) if (e.kind === 'merge') for (const k of Object.keys(led)) if (led[Number(k)].s === e.from) led[Number(k)].s = e.into;
  const seen = new Set<number>();
  for (const u of world.units.values()) {
    if (u.hp <= 0 || u.primary === null || !world.isHostile(f.id, u.owner) || !world.knows(f.id, u)) continue;
    let at = -1;
    let bd = FORCE_IN.enemyReachM;
    areas.forEach((a, i) => { const d = toSeg(u.pos, a); if (d < bd - 1e-6) { bd = d; at = i; } });
    if (at < 0) continue;
    seen.add(u.id);
    const rec = led[u.id];
    if (!rec) led[u.id] = { s: ids[at], v: u.def.costP + u.def.costM, armour: slotOf(u) === 'tank' };
    else if (rec.s !== ids[at]) rec.s = ids[at];
  }
  for (const k of Object.keys(led)) if (!seen.has(Number(k))) delete led[Number(k)];
  const entered = new Map<number, number>();
  const armour = new Set<number>();
  for (const r of Object.values(led)) { entered.set(r.s, (entered.get(r.s) ?? 0) + r.v); if (r.armour) armour.add(r.s); }
  const beside = (p: Area, q: Area): boolean => Math.min(dist(p.a, q.a), dist(p.a, q.b), dist(p.b, q.a), dist(p.b, q.b)) <= FORCE.besideM;
  const enemyAt = (i: number): number => (entered.get(ids[i]) ?? 0) + areas.reduce((n, a, k) => n + (k !== i && beside(a, areas[i]) ? (entered.get(ids[k]) ?? 0) * FORCE_IN.nearShare : 0), 0);
  const stretches: Stretch[] = sectors.map((s, i) => {
    const enemy = enemyAt(i);
    const floor = s.required * mean;
    return { id: ids[i], area: areas[i], facing: s.facing, floor, hold: Math.max(floor, enemy * FORCE_IN.holdShare), enemy, threat: Math.max(hot.get(s.id) ?? 0, s.threat) as Level };
  });

  // the options
  const capitals = world.factions.filter((e) => e.alive && e.id !== f.id).map((e) => world.hqPos(e.id));
  const options: OpOption[] = [];
  world.objectives.forEach((o, k) => {
    if (o.owner < 0 || o.owner === f.id || !world.isHostile(f.id, o.owner) || capitals.some((c) => dist(c, o.pos) <= AXES.capitalClearM)) return;
    let best = -1;
    sectors.forEach((s, i) => {
      const d = dist(s.standMid, o.pos);
      if (d > AXES.targetMaxM || d < 120 || stretches[i].threat >= 2) return;
      if (best < 0 || d < dist(sectors[best].standMid, o.pos) - 1e-6) best = i;
    });
    if (best < 0) return;
    const s = sectors[best];
    const enemy = Math.max(stretches[best].enemy, strengthAt(world, f.id, o.pos, 250));
    const river = s.river === 'crossing';
    // (worth: near and weakly held first, a river costs; the same measure for every side)
    options.push({ id: k + 1, kind: 'single', entry: { ...s.standMid }, axis: [shifted(s, s.standMid, -AXES.tailBackM), { ...o.pos }], enemy, armour: armour.has(ids[best]), river, worth: -(dist(s.standMid, o.pos) + enemy * AXES.enemyCostM + (river ? FORCE_IN.riverCostM : 0)) });
  });
  options.sort((p, q) => q.worth - p.worth || p.id - q.id);
  const offered = options.slice(0, FORCE_IN.options);
  // (the operation under way stays offered while its reason stands, whatever its rank among the options now)
  const cur = m.op?.option;
  if (cur && cur.kind === 'single' && !offered.some((o) => o.id === cur.id)) { const still = options.find((o) => o.id === cur.id); if (still) offered.push(still); }
  const bold = boldness(world, f);
  if (cur && cur.kind === 'envelop') {
    // (assault: as it was begun; sealed: while somebody is left in the ring)
    const ring = [cur.entry, cur.axis[1] ?? cur.entry, cur.axis[cur.axis.length - 1], cur.axis2?.[1] ?? cur.entry2!, cur.entry2!];
    if (m.op!.phase === 'assault' || trappedIn(world, f, ring).length > 0) offered.push(cur);
  } else if (!m.op && bold >= FORCE.envelopBold && force.length > 0) {
    const e = planEnvelop(world, f, force);
    if (e) {
      const nearest = (p: V2): number => { let b = 0; areas.forEach((a, i) => { if (toSeg(p, a) < toSeg(p, areas[b]) - 1e-6) b = i; }); return b; };
      const i0 = nearest(e.tails[0]);
      const i1 = nearest(e.tails[1]);
      const pocket = { x: (e.tails[0].x + e.tails[1].x + e.junction.x) / 3, z: (e.tails[0].z + e.tails[1].z + e.junction.z) / 3 };
      if (areas.length > 1 && i0 !== i1) offered.push({
        id: ENVELOP_ID, kind: 'envelop', worth: e.score,
        entry: { ...e.tails[0] }, axis: [e.tails[0], e.breaks[0], e.junction].map((p) => ({ ...p })), enemy: Math.max(1, stretches[i0].enemy), armour: armour.has(ids[i0]) || armour.has(ids[i1]),
        entry2: { ...e.tails[1] }, axis2: [e.tails[1], e.breaks[1], e.junction].map((p) => ({ ...p })), enemy2: Math.max(1, stretches[i1].enemy),
        ring: [{ a: { ...e.breaks[0] }, b: { ...e.junction }, depthM: FORCE_IN.ringDepthM }, { a: { ...e.junction }, b: { ...e.breaks[1] }, depthM: FORCE_IN.ringDepthM }],
        pocket,
      });
    }
  }
  const rangeOf = (g: BattleGroup): number => Math.max(0, ...g.members.map((id) => world.units.get(id)?.primary?.range ?? 0));
  return {
    owner: f.id,
    now: world.time,
    groups,
    stretches,
    events,
    options: offered,
    bold,
    worth: (g) => worthOf.get(g.id) ?? 1,
    firingArea: (task, g) => firingArea(task, rangeOf(g)),
    preparation: (id) => preparationOf(world, id),
  };
}

/**
 * One computation for the side, once a second (groups/command6.ts, after thinkGroups): the look, the table, and the
 * table into the register. A group is told only when its task changed; `go` alone is set as a flag on the task it has.
 * A player's task is never written over.
 */
export function thinkForce(world: World, f: Faction): ForcePlan | null {
  if (!COMMAND6_AB.on || !f.alive) return null;
  lookSectors(world, f);
  const m = (f.forcePlan ??= newPlanMemory());
  const told = (m.told ??= {});
  const reg = (m.regIds ??= {});
  const inp = forceInput(world, f, m);
  const plan = planForce(inp, m);
  last.set(f, plan);
  const alive = new Set<number>();
  for (const g of inp.groups) {
    alive.add(g.id);
    g.merged.length = 0;
    g.refill = plan.refill.get(g.id) ?? 1;
    const t = plan.tasks.get(g.id);
    if (!t || g.task?.byPlayer) continue;
    const sig = `${t.id}:${t.revision}`;
    if (told[g.id] === sig && g.task) {
      if (g.task.go !== t.go) g.task.go = t.go; // (a flag, not a new task)
      continue;
    }
    told[g.id] = sig;
    // (the register numbers the tasks; the plan's number is mapped to it once)
    const known = reg[t.id];
    const { id: _id, revision: _rev, ...body } = t as GroupTask;
    setTask(world, g as BattleGroup, known === undefined ? body : { ...body, id: known });
    if (known === undefined && g.task) reg[t.id] = g.task.id;
  }
  for (const k of Object.keys(told)) if (!alive.has(Number(k))) delete told[Number(k)];
  // The groups wanted (production): infantry to cover every stretch's hold, the reserve and a main effort with its
  // second echelon against the best option; one armour group per `armourPer` infantry groups; guns for the effort.
  const fit = inp.groups.filter((g) => g.kind === 'infantry' || g.kind === 'armour');
  const meanGroup = fit.length > 0 ? fit.reduce((n, g) => n + inp.worth(g), 0) / fit.length : 0;
  if (meanGroup > 0) {
    const holdAll = inp.stretches.reduce((n, s) => n + s.hold, 0);
    const effort = inp.options.length > 0 ? Math.min(...inp.options.map((o) => o.enemy)) * FORCE.ratio * (1 + FORCE.echelonShare) : 0;
    const all = Math.ceil(((holdAll + effort) / meanGroup) / (1 - FORCE.reserveShare));
    const armour = Math.floor(all / FORCE_IN.armourPer);
    m.wish = { infantry: Math.max(1, all - armour), armour, artillery: effort > 0 ? 1 : 0 };
  }
  return plan;
}
