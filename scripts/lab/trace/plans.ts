import { appendFileSync, readFileSync, writeFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { newPlanMemory, planForce, type PlanInput, type PlanMemory } from '../../../src/sim/groups/forcePlan';
import { forceInput, forcePlanOf, plainInput } from '../../../src/sim/groups/forcePlanInput';
import { createMatch, step } from '../../../src/sim/sim';

/**
 * THE FORCE PLANS OF A WHOLE WAR (docs/LABS.md), not a lab scenario: 4 AI sides, shipped size, minutes of wall time.
 *   node scripts/lab/trace/plans.mjs [--seed 7] [--until 600] [--every 20] [--dump FILE]
 * prints per sample and side what the plan does (operation, echelons, reserve, or why it has none); with `--dump` it also
 * saves the PlanInput of every side, one JSON a line.
 *   node scripts/lab/trace/plans.mjs --replay FILE [--why] [--account] [--churn]
 * runs `planForce` over such a file, offline, in seconds: a change of the plan is checked on the same inputs.
 */
const arg = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const strArg = (k: string): string | null => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : null; };
const replay = strArg('replay');
if (replay) {
  const mem = new Map<number, PlanMemory>();
  const seenTask = new Map<number, Map<number, { id: number; rev: number; line: boolean; a: { x: number; z: number }; b: { x: number; z: number } }>>();
  const changed = new Map<number, { looks: number; all: number; line: number; slid: number; slidM: number; lineTasks: number; came: number; left: number; newId: number; newRev: number }>();
  const stat = new Map<number, { n: number; op: number; reserve: number; idle: Record<string, number>; attacked: number; threatened: number; stretches: number; begun: number; first: number[] }>();
  for (const line of readFileSync(replay, 'utf8').split('\n').filter((x) => x)) {
    const rec = JSON.parse(line) as { t: number; side: number; inp: PlanInput & { groups: (PlanInput['groups'][number] & { worth: number })[] } };
    const m = mem.get(rec.side) ?? mem.set(rec.side, newPlanMemory()).get(rec.side)!;
    const st = stat.get(rec.side) ?? stat.set(rec.side, { n: 0, op: 0, reserve: 0, idle: {}, attacked: 0, threatened: 0, stretches: 0, begun: 0, first: [] }).get(rec.side)!;
    const had = m.op?.option.id;
    const plan = planForce({ ...rec.inp, worth: (g) => (g as { worth?: number }).worth ?? 1 }, m);
    st.n++;
    // (THE TASKS THAT CHANGED between two looks of the file: a new number or a new revision; of the line: hold, screen, pin; `slid`: the same task, its ground moved)
    {
      const was = seenTask.get(rec.side) ?? seenTask.set(rec.side, new Map()).get(rec.side)!;
      const ch = changed.get(rec.side) ?? changed.set(rec.side, { looks: 0, all: 0, line: 0, slid: 0, slidM: 0, lineTasks: 0, came: 0, left: 0, newId: 0, newRev: 0 }).get(rec.side)!;
      for (const [id, t] of plan.tasks) {
        const lineK = t.kind === 'hold' || t.kind === 'screen' || t.kind === 'pin';
        const o = was.get(id);
        ch.looks++;
        if (lineK) ch.lineTasks++;
        if (o && (o.id !== t.id || o.rev !== t.revision)) { ch.all++; if (lineK || o.line) ch.line++; if (lineK && !o.line) ch.came++; else if (!lineK && o.line) ch.left++; else if (lineK && o.id !== t.id) ch.newId++; else if (lineK) ch.newRev++; }
        else if (o && lineK) { const d = Math.max(Math.hypot(o.a.x - t.area.a.x, o.a.z - t.area.a.z), Math.hypot(o.b.x - t.area.b.x, o.b.z - t.area.b.z)); if (d > 1) { ch.slid++; ch.slidM += d; } }
        was.set(id, { id: t.id, rev: t.revision, line: lineK, a: { ...t.area.a }, b: { ...t.area.b } });
      }
    }
    if (plan.main) { st.op++; if (plan.main.option.id !== had) { st.begun++; st.first.push(plan.main.first.flat().length); const lim = (mem.get(rec.side) as { op?: { limited?: boolean } } | undefined)?.op?.limited; writeSync(1, `  t=${Math.round(rec.t ?? 0)} side ${rec.side} begins #${plan.main.option.id} ${lim ? 'LIMITED' : 'whole'} first ${plan.main.first.flat().length} second ${plan.main.second.length} refused ${JSON.stringify(plan.refused).slice(0, 300)}\n`); } }
    else st.idle[plan.idle || '-'] = (st.idle[plan.idle || '-'] ?? 0) + 1;
    if (process.argv.includes('--account') && [200, 400, 600].some((x) => Math.abs(rec.t - x) <= 1)) writeSync(1, `t=${rec.t} side ${rec.side}: stretches ${rec.inp.stretches.length} attacked ${rec.inp.stretches.filter((x) => x.attacked).length} | ${Object.entries(plan.account).map(([k, v]) => `${k} ${v}`).join(' ')}\n`);
    if (!plan.main && process.argv.includes('--why')) writeSync(1, `t=${rec.t} side ${rec.side}: ${plan.refused.join(' | ').slice(0, 400)}\n`);
    if (plan.reserve.length > 0) st.reserve++;
    st.stretches += rec.inp.stretches.length;
    st.attacked += rec.inp.stretches.filter((x) => x.attacked).length;
    st.threatened += rec.inp.stretches.filter((x) => x.threatened).length;
  }
  for (const [side, st] of [...stat].sort((a, b) => a[0] - b[0])) {
    const m = mem.get(side)!;
    const ch = changed.get(side);
    if (ch) writeSync(1, `side ${side} TASKS: ${ch.looks} group-looks | changed ${ch.all} (of the line ${ch.line} of ${ch.lineTasks}: came to it ${ch.came}, left it ${ch.left}, stayed with another task ${ch.newId}, with a new revision ${ch.newRev}) | line tasks whose ground slid ${ch.slid}, ${ch.slid ? Math.round(ch.slidM / ch.slid) : 0} m a time\n`);
    if (process.argv.includes('--churn')) writeSync(1, `    causes (units x looks): ${Object.entries(m.churn?.by ?? {}).filter(([k]) => k !== 'first' && !k.startsWith('first ')).sort((x, y) => y[1] - x[1]).slice(0, 12).map(([k, v]) => `${k} ${v}`).join(' | ')}\n`);
    writeSync(1, `side ${side}: ${st.n} looks | operation under way ${st.op} | begun ${st.begun} (first echelon groups ${st.first.join(',') || '-'}) | idle ${JSON.stringify(st.idle)} | reserve ${st.reserve} | stretches attacked ${(100 * st.attacked / Math.max(1, st.stretches)).toFixed(0)} % threatened ${(100 * st.threatened / Math.max(1, st.stretches)).toFixed(0)} % | counter looks ${m.counterLooks ?? 0} struck ${m.counterStruck ?? 0}\n    ended: ${(m.ended ?? []).map((e) => `#${e.id} ${e.reason} after ${Math.round(e.age)} s`).join('; ') || '-'}\n`);
  }
  process.exit(0);
}

const dump = strArg('dump');
if (dump) writeFileSync(dump, '');
const every = arg('every', 20);
const until = arg('until', 600);
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: arg('seed', 7), difficulty: 'normal', playerSlot: 0, spectate: true });
const w = match.world;
let next = 0;
while (w.time < until && !w.result) {
  step(match);
  w.fx.length = 0;
  if (w.time < next) continue;
  next = w.time + every;
  for (const f of w.factions) {
    if (!f.alive) continue;
    if (dump) appendFileSync(dump, `${JSON.stringify({ t: Math.round(w.time), side: f.id, inp: plainInput(forceInput(w, f)) })}\n`);
    const plan = forcePlanOf(f);
    const main = plan?.main;
    writeSync(1, `t=${Math.round(w.time)} side ${f.id}: places ${w.objectives.filter((o) => o.owner === f.id).length} | ${f.directive.kind} | ${main ? `operation #${main.option.id} first ${main.first.flat().length} second ${main.second.length}` : `no operation: ${plan?.idle ?? '-'}`} | reserve ${plan?.reserve.length ?? 0}\n`);
  }
}
