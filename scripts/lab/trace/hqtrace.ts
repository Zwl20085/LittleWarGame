import { groupById, groupsOf } from '../../../src/sim/groups/battleGroups';
import { COMMAND6_AB } from '../../../src/sim/groups/contracts';
import { forceInput, forcePlanOf, plainInput } from '../../../src/sim/groups/forcePlanInput';
import { newPlanMemory, planForce, type PlanInput, type PlanMemory } from '../../../src/sim/groups/forcePlan';
import { appendFileSync, writeFileSync } from 'node:fs';
import { readFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { DEFENCE, pressLevel, threatsOf } from '../../../src/sim/defenceTable';
import { ENVELOP } from '../../../src/sim/envelopTable';
import { ENVELOP_STAT } from '../../../src/sim/envelop';
import { BOLD, HQ_OPS } from '../../../src/sim/hqOps';
import { AXES } from '../../../src/sim/sectorAxis';
import { concEnemy, frontMayAttack } from '../../../src/sim/sectorAxis';
import { unitValue } from '../../../src/sim/strength';
import { SECTOR_COUNT } from '../../../src/sim/sectorTable';
import { attackForce, sectorsOf } from '../../../src/sim/sectors';
import { SECTORS } from '../../../src/sim/sectorTable';
import { SUPPORT } from '../../../src/sim/supportPosts';
import { createMatch, step } from '../../../src/sim/sim';
import { hostileMask } from '../../../src/sim/spatial';
import { taskOver } from '../../../src/sim/tasks';

/** The corridor of an operation for the measure of its enemy: this far each side of the line from its entry to its ground (the plan's entry radius). */
const AXIS_R = 400;
const axisRec = new Map<number, { id: number; t0: number; a: { x: number; z: number }; b: { x: number; z: number }; priced: number; force: number; choice: string; go: string; goAt: number; contact: string; contactAt: number; in0: Set<number>; all0: Map<number, { d: number; task: string; v: number }> }>();
const churnWas = new Map<number, { unitLooks: number; by: Record<string, number> }>();
import type { Unit } from '../../../src/sim/types';

/**
 * HQ TRACE OF A WHOLE WAR (docs/LABS.md): the comparison war (4 AI sides, shipped size, seed 7 unless given) to
 * `until` s, and from `from` s on, every `every` s, one block per side: what its HQ is doing. Not a lab scenario:
 *   node scripts/lab/trace/run.mjs [--seed 7] [--from 200] [--until 840] [--every 30] [--side 0]
 * Per side: units and infantry squads; infantry by who owns it (sector / reserve / axis / none ...) with the share
 * moving and the share with an enemy within 400 m; the directive, boldness, threat levels; the operations and every
 * axis task of the HQ (kind, state, units of need, the party's mode, why it holds, age); the fronts (order, posture,
 * mode, units, may it attack); what the HQ counted since the last sample (SECTOR_COUNT is one table for all sides).
 */
const arg = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const seed = arg('seed', 7);
const from = arg('from', 200);
const until = arg('until', 840);
const every = arg('every', 30);
const only = arg('side', -1);
// --command6: the war under the new command structure (groups/command6.ts); the columns are the force plan's
const c6 = process.argv.includes('--command6');
COMMAND6_AB.on = c6;
const strArg = (k: string): string | null => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : null; };
// --dump FILE: every 20 s the PlanInput of every side, one JSON a line.  --replay FILE: planForce over such a file, offline, in seconds.
const dump = strArg('dump');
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
if (dump) writeFileSync(dump, '');
let dumpAt = 0;
const watch = strArg('watch');
const watchEvery = Number(strArg('watch-every') ?? 10);
let watchAt = 0;
let watchId = -1;
const watchPos = new Map<number, { x: number; z: number }>();
// --set "DEFENCE.pressInShare=0;HQ_OPS.restToReserve=false": numbers and booleans of these tables
const TABLES: Record<string, Record<string, unknown>> = { DEFENCE, HQ_OPS, BOLD, ENVELOP, AXES, SECTORS, SUPPORT };
const setAt = process.argv.indexOf('--set');
for (const kv of setAt >= 0 ? process.argv[setAt + 1].split(';').filter((x) => x) : []) {
  const m = /^(\w+)\.(\w+)=(.+)$/.exec(kv.trim());
  if (!m || !TABLES[m[1]] || !(m[2] in TABLES[m[1]])) throw new Error(`--set: unknown "${kv}"`);
  TABLES[m[1]][m[2]] = m[3] === 'true' ? true : m[3] === 'false' ? false : Number(m[3]);
}
const say = (s: string): void => { writeSync(1, `${s}\n`); };

const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed, difficulty: 'normal', playerSlot: 0, spectate: true });
const w = match.world;
const t0 = Date.now();
let next = from;
let before: Record<string, number> = {};
const lastPos = new Map<number, { x: number; z: number }>();
const lastGoal = new Map<number, { x: number; z: number }>();
const lastSectors = new Map<number, Map<number, { x: number; z: number }>>();
const lastSector = new Map<number, number>();
const held = (f: number): number => w.objectives.filter((o) => o.owner === f).length;
const kindOf = (t: { holding?: string; shoulderOf?: number; screen?: boolean; pin?: boolean; ring?: unknown; reopen?: unknown; reliefOf?: number; pocketId?: number; mission?: string; exploit?: unknown }): string =>
  t.mission === 'counter' ? 'counter' : t.holding ? t.holding : t.screen ? 'screen' : t.pin ? 'pin' : t.shoulderOf !== undefined ? 'shoulder' : t.ring ? 'ring' : t.reopen ? 'reopen' : t.reliefOf !== undefined ? 'relief' : t.pocketId !== undefined ? 'pocket' : t.exploit ? 'exploit' : 'MAIN';
const ownerWas = new Map<string, number>();
let flips = 0;
let takes = 0;
const lastIn = new Map<number, PlanInput>();
const forceStretch = (f: { id: number }, k: 'attacked' | 'threatened'): string => { const i = lastIn.get(f.id); return i ? `${i.stretches.filter((x) => x[k]).length}/${i.stretches.length}` : '?'; };
const jumpGoal = new Map<number, { x: number; z: number }>();
let jumps = 0;
const jumpsBy = { task: 0, leg: 0, seat: 0, self: 0 };
const jumpOrder = new Map<number, { key: string; task: string; purpose: string }>();
let unitS = 0;
let lastT = 0;
const opSeen = new Map<number, string>();
while (w.time < until && !w.result) {
  step(match);
  if (c6 && w.time - lastT >= 0.5) {
    // goal jumps: a unit's wanted place moved more than 60 m (per unit-minute, all sides)
    for (const u of w.aliveUnits) {
      if (u.def.role !== 'combat') continue;
      unitS += w.time - lastT;
      const g = u.goal?.wanted;
      const o = jumpGoal.get(u.id);
      // (the order it has thought with; until it has, the one before: then with the group's task of that moment)
      let now = jumpOrder.get(u.id) ?? { key: '', task: '', purpose: '' };
      if (u.order6 && u.act6?.revision === u.order6.revision) {
        const key = `${u.order6.groupId}:${u.order6.revision}`;
        const t = groupById(w, u.order6.groupId)?.task;
        if (now.key !== key) now = { key, task: `${u.order6.groupId}:${t?.id}:${t?.revision}`, purpose: u.order6.purpose };
      }
      if (g && o && Math.hypot(g.x - o.x, g.z - o.z) > 60) {
        jumps++;
        // ONE DEFINITION (agreed measure), against the order the unit ACTS ON (Act6.revision), not the one that lies on it: a new
        // order moves the goal at the unit's next think, up to half a second later, and used to be counted as the unit's own doing.
        //   (A) a new group task; (L) the same task, the next leg of its march; (B) the same task, a new seat or area;
        //   (C) none of these: the unit itself moved its goal under an unchanged order.
        const was = jumpOrder.get(u.id);
        if (!was || was.key === now.key) jumpsBy.self++;
        else if (was.task !== now.task) jumpsBy.task++;
        else if (was.purpose === 'move' && now.purpose === 'move') jumpsBy.leg++;
        else jumpsBy.seat++;
      }
      if (now !== jumpOrder.get(u.id)) jumpOrder.set(u.id, now);
      if (g) jumpGoal.set(u.id, { x: g.x, z: g.z });
    }
    lastT = w.time;
    if (watch && w.time >= watchAt) {
      watchAt = w.time + watchEvery;
      const [ws, wn] = watch.split('/');
      if (wn === 'attack' && watchId < 0) watchId = groupsOf(w, Number(ws)).find((x) => x.task?.kind === 'attack' && x.kind === 'infantry')?.id ?? -1;
      const g = groupsOf(w, Number(ws)).find((x) => (wn === 'attack' ? x.id === watchId : x.name === wn));
      if (g) {
        const x = g.exec as { phase?: string; leg?: number; legs?: { x: number; z: number }[]; with?: Record<number, true>; assembly?: { a: { x: number; z: number }; b: { x: number; z: number } } | null } | undefined;
        const leg = x?.legs?.[x.leg ?? 0];
        const d2 = (p: { x: number; z: number }, q: { x: number; z: number }): number => Math.round(Math.hypot(p.x - q.x, p.z - q.z));
        const tm = g.task ? { x: (g.task.area.a.x + g.task.area.b.x) / 2, z: (g.task.area.a.z + g.task.area.b.z) / 2 } : g.centre;
        say(`W t=${Math.round(w.time)} ${g.name} ${g.task?.kind}#${g.task?.id}r${g.task?.revision} go=${g.task?.go} ${g.state}/${x?.phase} leg ${x?.leg}/${(x?.legs?.length ?? 0) - 1}${leg ? ` @${Math.round(leg.x)},${Math.round(leg.z)}` : ''} centre ${Math.round(g.centre.x)},${Math.round(g.centre.z)} to area ${d2(g.centre, tm)} | members ${g.members.length} with ${Object.keys(x?.with ?? {}).length}`);
        const rows: string[] = [];
        for (const id of g.members) {
          const u = w.units.get(id);
          if (!u) continue;
          const was = watchPos.get(id);
          watchPos.set(id, { x: u.pos.x, z: u.pos.z });
          const o = u.order6;
          const om = o ? { x: (o.area.a.x + o.area.b.x) / 2, z: (o.area.a.z + o.area.b.z) / 2 } : null;
          rows.push(`${u.def.id.slice(0, 6)}${x?.with?.[id] ? '' : '(off)'} v${was ? (d2(was, u.pos) / watchEvery).toFixed(1) : '?'} leg${leg ? d2(u.pos, leg) : '-'} own${om ? d2(u.pos, om) : '-'} ${o?.purpose ?? '-'}${u.pinned ? ' PIN' : ''}${(u as { broken?: boolean }).broken ? ' BROKEN' : ''} ${u.act6?.p.by ?? '-'}${u.act6?.p.to ? `>${d2(u.pos, u.act6.p.to)}` : ''} ${u.def.kind !== 'infantry' ? `setup=${u.setup} dest=${u.dest ? d2(u.pos, u.dest) : '-'} path=${u.path?.length ?? 0} goal=${JSON.stringify(u.goal ?? null).slice(0, 80)} st=${u.status}` : ''}`);
        }
        say(`   ${rows.join(' | ')}`);
      }
    }
    if (dump && w.time >= dumpAt) { dumpAt = w.time + 20; for (const f of w.factions) if (f.alive) appendFileSync(dump, `${JSON.stringify({ t: Math.round(w.time), side: f.id, inp: plainInput(forceInput(w, f)) })}\n`); }
    for (const f of w.factions) {
      if (f.alive && w.time >= next - 1) lastIn.set(f.id, forceInput(w, f));
      const op = f.forcePlan?.op;
      // THE ENEMY ON THE AXIS, known and true, at the choice, at go, at first contact and at the end; and who came between.
      // (the trace reads the truth; the plan does not)
      {
        const led = f.forcePlan?.enemyAt ?? {};
        const val = (u: { def: { costP: number; costM: number } }): number => u.def.costP + u.def.costM;
        const seg = (p: { x: number; z: number }, a: { x: number; z: number }, b: { x: number; z: number }): number => { const dx = b.x - a.x, dz = b.z - a.z; const l2 = dx * dx + dz * dz; const t = l2 > 0 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.z - a.z) * dz) / l2)) : 0; return Math.hypot(p.x - a.x - dx * t, p.z - a.z - dz * t); };
        const taskNow = (owner: number, id: number): string => { const g = groupsOf(w, owner).find((x) => x.members.includes(id)); return g ? `${g.task?.kind ?? 'none'}${g.task?.opId !== undefined ? '(op)' : ''}` : 'no group'; };
        const cur = axisRec.get(f.id);
        const measure = (r: NonNullable<typeof cur>): { known: number; truth: number; in: Set<number> } => {
          let known = 0, truth = 0; const inside = new Set<number>();
          for (const u of w.units.values()) if (u.hp > 0 && w.isHostile(f.id, u.owner) && seg(u.pos, r.a, r.b) <= AXIS_R) { truth += val(u); inside.add(u.id); }
          for (const [k, e] of Object.entries(led)) if (e.p && seg(e.p, r.a, r.b) <= AXIS_R && w.units.get(Number(k))) known += e.v;
          return { known, truth, in: inside };
        };
        const fmt = (x: { known: number; truth: number }): string => `known ${Math.round(x.known)} true ${Math.round(x.truth)}`;
        if (cur && (!op || op.option.id !== cur.id)) {
          const end = measure(cur);
          const ended = (f.forcePlan?.ended ?? []).slice(-1)[0];
          const came: Record<string, number> = {};
          for (const id of end.in) {
            if (cur.in0.has(id)) continue;
            const u = w.units.get(id)!;
            const was = cur.all0.get(id);
            const k = !was ? `side ${u.owner}: NEW since the choice (replacement), now ${taskNow(u.owner, id)}` : `side ${u.owner}: was ${was.task} ${Math.round(was.d / 100) * 100} m off, now ${taskNow(u.owner, id)}`;
            came[k] = (came[k] ?? 0) + val(u);
          }
          let left = 0; for (const id of cur.in0) { const u = w.units.get(id); if (!u || u.hp <= 0) left += cur.all0.get(id)?.v ?? 0; }
          say(`  AXIS side ${f.id} #${cur.id} ${ended?.id === cur.id ? ended.reason : 'changed'} after ${Math.round(w.time - cur.t0)} s | priced ${Math.round(cur.priced)} first echelon ${Math.round(cur.force)} | choice: ${cur.choice} | go${cur.go ? ` t+${cur.goAt}: ${cur.go}` : ': never'} | contact${cur.contact ? ` t+${cur.contactAt}: ${cur.contact}` : ': never'} | end: ${fmt(end)} | of those there at the choice, dead ${Math.round(left)}`);
          say(`       came between: ${Object.entries(came).sort((p, q) => q[1] - p[1]).slice(0, 8).map(([k, v]) => `${Math.round(v)} ${k}`).join(' ; ') || 'nobody'}`);
          axisRec.delete(f.id);
        }
        if (op && !axisRec.has(f.id)) {
          const o = op.option;
          const r = { id: o.id, t0: w.time, a: { ...o.entry }, b: { ...(o.ground ?? o.axis[o.axis.length - 1]) }, priced: o.enemy, force: op.force ?? 0, choice: '', go: '', goAt: 0, contact: '', contactAt: 0, in0: new Set<number>(), all0: new Map<number, { d: number; task: string; v: number }>() };
          const m0 = measure(r);
          r.choice = fmt(m0); r.in0 = m0.in;
          for (const u of w.units.values()) if (u.hp > 0 && w.isHostile(f.id, u.owner)) r.all0.set(u.id, { d: seg(u.pos, r.a, r.b), task: taskNow(u.owner, u.id), v: val(u) });
          axisRec.set(f.id, r);
        }
        const r = axisRec.get(f.id);
        if (r && op) {
          const mine = groupsOf(w, f.id).filter((g) => g.task?.opId === r.id && g.task.kind === 'attack' && (g.task.echelon ?? 0) === 0);
          if (!r.force && op.force) r.force = op.force;
          if (!r.go && mine.some((g) => g.task?.go)) { r.go = fmt(measure(r)); r.goAt = Math.round(w.time - r.t0); }
          if (!r.contact && mine.some((g) => g.state === 'engaged')) { r.contact = fmt(measure(r)); r.contactAt = Math.round(w.time - r.t0); }
        }
      }
      const sig = op ? `${op.option.kind}#${op.option.id}/${op.phase}` : '-';
      if ((opSeen.get(f.id) ?? '-') !== sig) { say(`  [t=${w.time.toFixed(0)}] side ${f.id} operation: ${opSeen.get(f.id) ?? '-'} -> ${sig}${!op && f.forcePlan?.failed ? ` (failed: ${Object.keys(f.forcePlan.failed).join(',') || '-'})` : ''}`); opSeen.set(f.id, sig); }
    }
  }
  w.fx.length = 0;
  for (const o of w.objectives) {
    const was = ownerWas.get(o.id);
    if (was !== undefined && was !== o.owner && o.owner >= 0) { if (was >= 0) flips++; else takes++; }
    ownerWas.set(o.id, o.owner);
  }
  if (w.time < next) continue;
  next += every;
  const delta: string[] = [];
  for (const [k, v] of Object.entries(SECTOR_COUNT)) { const d = v - (before[k] ?? 0); if (d > 0 && /axis|op:|conc|envelop|pincer|main|carry|redirect|probe|holding|counter|bypass|shoulder|reserve|commit|exploit|stuck|massed|recall/i.test(k)) delta.push(`${k}=${d}`); }
  before = { ...SECTOR_COUNT };
  say(`\n===== t=${Math.round(w.time)} (wall ${Math.round((Date.now() - t0) / 1000)} s) units ${w.aliveUnits.length} places ${w.factions.map((f) => held(f.id)).join('/')} | since last: ${flips} places changed hands, ${takes} neutral taken`);
  flips = 0;
  takes = 0;
  say(`counts since last (all sides): ${delta.join(', ')}`);
  if (c6) {
    const perMin = (n: number): string => (n / Math.max(1, unitS / 60)).toFixed(2);
    say(`goal jumps over 60 m: ${(jumps / Math.max(1, unitS / 60)).toFixed(2)} per unit-minute (${jumps} in ${Math.round(unitS / 60)} unit-minutes since last); by cause: new group task ${perMin(jumpsBy.task)}, next leg of the same march ${perMin(jumpsBy.leg)}, new seat under the same task ${perMin(jumpsBy.seat)}, the unit itself under an unchanged order ${perMin(jumpsBy.self)}`);
    jumpsBy.task = 0; jumpsBy.leg = 0; jumpsBy.seat = 0; jumpsBy.self = 0;
    jumps = 0;
    unitS = 0;
    for (const f of w.factions) {
      if (!f.alive || (only >= 0 && f.id !== only)) continue;
      const gs = groupsOf(w, f.id);
      const plan = forcePlanOf(f);
      const m = f.forcePlan;
      const near = (g: { members: number[] }): boolean => g.members.some((id) => { const u = w.units.get(id); return !!u && u.hp > 0 && w.spatial.queryOwners(u.pos.x, u.pos.z, 400, hostileMask(w, f.id)).some((e) => e.hp > 0 && e.primary !== null); });
      const by: Record<string, number> = {};
      const st: Record<string, number> = {};
      for (const g of gs) { by[g.task?.kind ?? 'NONE'] = (by[g.task?.kind ?? 'NONE'] ?? 0) + 1; st[g.state] = (st[g.state] ?? 0) + 1; }
      const risk = plan ? [...plan.risk.values()] : [];
      say(`  side ${f.id}: places ${held(f.id)} | groups ${gs.length} (${gs.reduce((n, g) => n + g.members.length, 0)}u) no task ${by.NONE ?? 0} in contact ${gs.filter(near).length} | tasks ${Object.entries(by).map(([k, v]) => `${k}:${v}`).join(' ')} | states ${Object.entries(st).map(([k, v]) => `${k}:${v}`).join(' ')}`);
      say(`    plan: stretches ${plan?.risk.size ?? 0}, at risk ${risk.filter((r) => r > 0).length} (worth ${Math.round(risk.reduce((a, b) => a + b, 0))}) | operation ${m?.op ? `${m.op.option.kind}#${m.op.option.id} ${m.op.phase} age ${Math.round(w.time - m.op.since)} s ratio ${plan?.main?.ratio.map((r) => r.toFixed(1)).join('/')} first ${plan?.main?.first.map((a) => a.length).join('+')} second ${plan?.main?.second.length}` : `none (${plan?.idle || '-'})`} | reserve ${plan?.reserve.length ?? 0} | out ${JSON.stringify(m?.out ?? {})} wish ${JSON.stringify(m?.wish ?? {})}`);
      say(`    counter: ${m?.counterLooks ?? 0} looks with the enemy inside, struck ${m?.counterStruck ?? 0}; last: ${(m?.counterLog ?? []).slice(-2).map((c) => `t=${Math.round(c.at)} enemy ${c.enemy} reserve ${c.reserve} ${c.why}`).join(' | ') || '-'} | stretches attacked ${forceStretch(f, 'attacked')} threatened ${forceStretch(f, 'threatened')}`);
      {
        // (since the last sample: what the plan changed, by cause and reason; a unit-minute is 60 unit-looks)
        const c = m?.churn; const last = churnWas.get(f.id) ?? { unitLooks: 0, by: {} as Record<string, number> };
        const um = Math.max(1, (c?.unitLooks ?? 0) - last.unitLooks) / 60;
        const d = Object.entries(c?.by ?? {}).map(([k, v]) => [k, v - (last.by[k] ?? 0)] as const).filter(([, v]) => v > 0).sort((p, q) => q[1] - p[1]);
        say(`    task changes per unit-minute since the last sample ${(d.reduce((x, y) => x + y[1], 0) / um).toFixed(2)}: ${d.slice(0, 14).map(([k, v]) => `${k} ${(v / um).toFixed(3)}`).join(' | ')}`);
        churnWas.set(f.id, { unitLooks: c?.unitLooks ?? 0, by: { ...(c?.by ?? {}) } });
      }
      {
        // WHY NO ENVELOPMENT: the gates in their order. (1) boldness under the gate: none is even looked for; (2) an
        // operation under way: none is looked for; (3) the ground gave none (two entries, depth, a junction);
        // (4) offered but refused by the plan, with its reason.
        const li = lastIn.get(f.id);
        const env = (li?.options ?? []).filter((o) => o.kind === 'envelop');
        const why = env.length === 0 ? `the ground gave none: ${m?.envAsk?.why || 'not asked'}` : m?.op ? `offered ${env.map((o) => `#${o.id} (between the arms ${Math.round(o.object ?? 0)}, the arms face ${Math.round(o.enemy + (o.enemy2 ?? 0))})`).join(',')} while #${m.op.option.id} is under way` : false ? 'looked for, the ground gave none (two entries apart, depth, junction)' : `offered ${env.map((o) => `#${o.id}`).join(',')}; refused: ${(plan?.refused ?? []).filter((r) => env.some((o) => r.startsWith(`#${o.id} `))).join(' | ') || 'no (chosen or not first)'}`;
        say(`    envelopment: ${m?.op?.option.kind === 'envelop' ? 'UNDER WAY' : why}`);
        for (const x of (m?.lostLog ?? []).slice(-3)) say(`      place #${x.place} lost at t=${Math.round(x.at)} during #${x.op}: ${x.answer}`);
        // (the groups that stand outmatched now: the executor's own reading — its strip to the next way-point)
        for (const g of groupsOf(w, f.id)) {
          const x = g.exec as { own?: number; foe?: number; odds?: number; odds0?: number; resume?: string; side?: number } | undefined;
          // (odds and odds0 are written in the assault only: before it, own and foe alone; odds0 = the odds at commitment; side = metres left of its direction, negative right; resume = the phase it takes up)
          const inAssault = x?.resume === undefined || x.resume === 'assault';
          if (g.state === 'blocked' && g.reason === 'reason.group.outmatched') say(`      OUTMATCHED ${g.name} ${g.task?.kind}#${g.task?.id}r${g.task?.revision} since t=${Math.round(g.stateAt)}: own ${x?.own === undefined ? '-' : Math.round(x.own)} foe ${x?.foe === undefined ? '-' : Math.round(x.foe)}${inAssault ? ` odds ${x?.odds === undefined ? '-' : x.odds.toFixed(2)} (at commitment ${x?.odds0 === undefined ? '-' : x.odds0.toFixed(2)})` : ''}${x?.side ? ` moved its lanes ${Math.abs(Math.round(x.side))} m ${x.side > 0 ? 'left' : 'right'}` : ''}${x?.resume ? ` will resume ${x.resume}` : ''}`);
        }
        for (const x of (m?.armLog ?? []).slice(-3)) say(`      second arm asked at t=${Math.round(x.at)} for #${x.id} (${x.on}): ${x.why}`);
        if (f.id === 0) say(`    planEnvelop: ${ENVELOP_STAT.plans} plans found, ${ENVELOP_STAT.plans ? (ENVELOP_STAT.planMs / ENVELOP_STAT.plans).toFixed(1) : '-'} ms each (${ENVELOP_STAT.planMs} ms in all, the calls that found a pair); refused so far: ${Object.entries(SECTOR_COUNT).filter(([k]) => k.startsWith('envelopRefused:')).map(([k, v]) => `${k.slice(15)} ${v}`).join(', ') || '-'}`);
      }
      say(`    ended: ${(m?.ended ?? []).map((e) => `${e.kind}#${e.id} ${e.reason} at ${Math.round(e.at)} after ${Math.round(e.age)} s`).join('; ') || '-'}`);
      for (const e of (m?.ended ?? []).slice(-4)) if (e.detail) say(`      #${e.id} ${e.reason}: ${e.detail}`);
      for (const g of gs) {
        const t = g.task;
        const why = plan?.why.get(g.id) ?? '';
        const d = t ? Math.round(Math.hypot(g.centre.x - (t.area.a.x + t.area.b.x) / 2, g.centre.z - (t.area.a.z + t.area.b.z) / 2)) : 0;
        say(`    ${g.name.padEnd(13)} ${String(g.members.length).padStart(3)}u ${(t ? `${t.kind}#${t.id}r${t.revision}${t.go === undefined ? '' : t.go ? ' go' : ' wait'}${t.byPlayer ? ' PLAYER' : ''}` : 'NO TASK').padEnd(22)} ${g.state.padEnd(9)} ${g.reason.padEnd(24)} ${why.padEnd(20)} ${d} m from its area${near(g) ? ' CONTACT' : ''}`);
      }
    }
    continue;
  }
  for (const f of w.factions) {
    if (!f.alive || (only >= 0 && f.id !== only)) continue;
    const us = w.unitsOf(f.id).filter((u) => u.hp > 0);
    const inf = us.filter((u) => u.def.kind === 'infantry');
    const table = (label: string, set: readonly Unit[], r: number): string => {
      const owners = new Map<string, [number, number, number, number, number, number, number]>();
      for (const u of set) {
        const k = u.intent?.owner ?? (u.manual ? 'manual' : u.opRole !== 'line' ? `none:${u.opRole}` : u.behavior !== 'advance' ? `none:${u.behavior}` : 'none:front');
        const a = owners.get(k) ?? owners.set(k, [0, 0, 0, 0, 0, 0, 0]).get(k)!;
        a[0]++;
        const p = lastPos.get(u.id);
        if (p && Math.hypot(p.x - u.pos.x, p.z - u.pos.z) > every * 0.5) a[1]++;
        if (p) a[3] += Math.hypot(p.x - u.pos.x, p.z - u.pos.z);
        const g = u.goal?.wanted;
        const gw = lastGoal.get(u.id);
        if (g && gw && Math.hypot(g.x - gw.x, g.z - gw.z) > 80) a[4]++;
        if (u.rail) a[5]++;
        if (g) a[6] += Math.hypot(g.x - u.pos.x, g.z - u.pos.z);
        let near = false;
        for (const e of w.spatial.queryOwners(u.pos.x, u.pos.z, r, hostileMask(w, f.id))) if (e.hp > 0) { near = true; break; }
        if (near) a[2]++;
      }
          return `    ${label} by owner (n | moved % | enemy within ${r} m % | mean metres since last | goal moved over 80 m % | on a rail trip % | mean metres to its goal): ${[...owners].sort((p, q) => q[1][0] - p[1][0]).map(([k, a]) => `${k} ${a[0]} | ${Math.round((a[1] / a[0]) * 100)} | ${Math.round((a[2] / a[0]) * 100)} | ${Math.round(a[3] / a[0])} | ${Math.round((a[4] / a[0]) * 100)} | ${Math.round((a[5] / a[0]) * 100)} | ${Math.round(a[6] / a[0])}`).join('; ')}`;
    };
    const rows = [table('infantry', inf, 400), table('mg', us.filter((u) => u.def.id === 'mg'), 400), table('at_gun', us.filter((u) => u.def.id === 'at_gun'), 600)];
    for (const u of us) { lastPos.set(u.id, { x: u.pos.x, z: u.pos.z }); if (u.goal) lastGoal.set(u.id, { ...u.goal.wanted }); else lastGoal.delete(u.id); }
    const b = f.command.sectors;
    const secs = sectorsOf(f);
    say(`--- F${f.id} units ${us.length} inf ${inf.length} pop ${Math.round(f.popPresent)} | directive ${f.directive.kind} | bold ${(b?.bold ?? 0).toFixed(2)} | press ${pressLevel(f)} threats ${threatsOf(f).map((t) => `L${t.level}:${t.units}u s${Math.round(t.strength)}/own${Math.round(t.ownAll)} pk${t.pocket.length}/d${Math.round(t.depthM)}/in${Math.round(t.inPocket)}`).join(' ') || '-'} | home alarm ${f.command.homeThreat.active} | sectors ${secs.length} (enemy opposite ${secs.filter((s) => s.enemy > 0).length}) | attackForce ${attackForce(w, f).length} | finish ${f.command.finishTarget} | opsWait ${Math.round((b?.axisNextAt ?? 0) - w.time)}`);
    for (const r of rows) say(r);
    say(`    ops: ${(b?.ops ?? []).map((o) => `${o.kind}:${o.state}${o.phase ? `:${o.phase}` : ''} age ${Math.round(w.time - o.since)}`).join(', ') || '-'}`);
    for (const t of f.command.tasks.list) {
      if (t.kind !== 'axis' || taskOver(t)) continue;
      const force = (t.force ?? []).map((id) => w.unitAlive(id)).filter((u): u is Unit => !!u);
      const c = force.length > 0 ? { x: force.reduce((a, u) => a + u.pos.x, 0) / force.length, z: force.reduce((a, u) => a + u.pos.z, 0) / force.length } : null;
      const head = t.axis?.[t.axis.length - 1];
      const tail = t.axis?.[0];
      const s = t.party;
      say(`    axis #${t.id} ${t.manual === false ? kindOf(t) : 'ARROW'} ${t.state}${t.reason ? `/${t.reason}` : ''} ${force.length}u of ${t.need} bold ${(t.bold ?? 0).toFixed(2)} age ${Math.round(w.time - t.issuedAt)} len ${tail && head ? Math.round(Math.hypot(head.x - tail.x, head.z - tail.z)) : 0} togo ${c && head ? Math.round(Math.hypot(head.x - c.x, head.z - c.z)) : -1} party ${s ? `${s.posture}/${s.mode}/${s.reason.replace('reason.', '')}` : '-'} holds [${(t.holds ?? []).join(',')}] leg ${t.leg ?? 1}/${(t.axis?.length ?? 2) - 1}${t.hold ? ' WAITS' : ''}${t.stay ? ' stay' : ''}${t.reached ? ' reached' : ''}`);
    }
    say(`    fronts: ${f.fronts.map((s) => `${s.id}:${s.order.kind}/${s.posture}/${s.mode}/${s.reason.replace('reason.', '')}/${us.filter((u) => u.frontId === s.id).length}u${frontMayAttack(w, f, s) ? '' : ' WAITS'}`).join(' ')}`);
    // the sector line since the last sample: sectors new / gone, stand middles moved over 80 m, mean move, units that changed sector
    const was = lastSectors.get(f.id) ?? new Map<number, { x: number; z: number }>();
    const nowS = new Map(secs.map((x) => [x.id, { ...x.standMid }]));
    let moved = 0;
    let sum = 0;
    for (const [id, p] of nowS) { const q = was.get(id); if (!q) continue; const dd = Math.hypot(p.x - q.x, p.z - q.z); sum += dd; if (dd > 80) moved++; }
    const kept = [...nowS.keys()].filter((id) => was.has(id)).length;
    let changed = 0;
    let had = 0;
    for (const u of inf) { const sid = u.intent?.owner === 'sector' ? u.intent.missionId : -1; const o = lastSector.get(u.id); if (o !== undefined && o >= 0) { had++; if (sid !== o) changed++; } lastSector.set(u.id, sid ?? -1); }
    lastSectors.set(f.id, nowS);
    say(`    sector line: ${secs.length} sectors, ${nowS.size - kept} new, ${was.size - kept} gone, ${moved} moved over 80 m (mean ${Math.round(sum / Math.max(1, kept))} m); of ${had} squads a sector held ${changed} are no longer in the same one`);
    // concentration (HQ_OPS.concentrate): what the defender can bring to the weakest and to the median stretch, against the free force
    const ce = secs.filter((x) => x.enemy > 0).map((x) => concEnemy(w, f, x)).sort((p, q) => p - q);
    const free = attackForce(w, f);
    const fv = free.reduce((x, u) => x + unitValue(u), 0);
    if (ce.length > 0) say(`    concentration: free force ${free.length}u worth ${Math.round(fv)}; the defender can bring ${Math.round(ce[0])} to the weakest stretch (free : that = ${(fv / Math.max(1, ce[0])).toFixed(2)}), ${Math.round(ce[Math.floor(ce.length / 2)])} to the median one`);
    const d = f.command.defence;
    say(`    reserves: ${(d?.reserves ?? []).map((r) => `R${r.frontId}:${r.state}/${r.units.length}u`).join(' ') || '-'}`);
  }
}
say(`\nend t=${Math.round(w.time)} wall ${Math.round((Date.now() - t0) / 1000)} s`);
