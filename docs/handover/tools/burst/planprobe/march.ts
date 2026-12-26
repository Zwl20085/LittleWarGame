// CLOSED LOOP OFFLINE: the plan's own decisions walk the groups; everything else (line, options, ledger, places, losses) from the recorded war.
import { readFileSync, writeSync, writeFileSync } from 'node:fs';
import * as P from '@plan/forcePlan';
const { newPlanMemory, planForce } = P as any;
const arg = (k: string, d: string): string => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const file = arg('in', ''); const out = arg('out', ''); const PACE = Number(arg('pace', '1')); const from = Number(arg('from', '0'));
type V = { x: number; z: number }; const D = (a: V, b: V): number => Math.hypot(a.x - b.x, a.z - b.z);
const mid = (a: any): V => ({ x: (a.a.x + a.b.x) / 2, z: (a.a.z + a.b.z) / 2 });
const toSeg = (p: V, a: V, b: V): number => { const l = D(a, b); if (l < 1) return D(p, a); const t = Math.max(0, Math.min(1, ((p.x - a.x) * (b.x - a.x) + (p.z - a.z) * (b.z - a.z)) / (l * l))); return D(p, { x: a.x + (b.x - a.x) * t, z: a.z + (b.z - a.z) * t }); };
const R = (x: number): number => Math.round(x * 10) / 10;
const recs = new Map<number, any[]>();
for (const l of readFileSync(file, 'utf8').split('\n')) if (l.startsWith('{"k":"in"')) { const r = JSON.parse(l); if (r.t >= from) (recs.get(r.side) ?? recs.set(r.side, []).get(r.side)!).push(r); }
const lines: string[] = [];
for (const [side, rs] of [...recs].sort((a, b) => a[0] - b[0])) {
  const m = newPlanMemory(); const pos = new Map<number, V>(); const task = new Map<number, any>(); const st = new Map<number, { s: string; at: number }>();
  const gone = new Set<number>(); const goneAt: Record<number, number> = {}; let contactAt = -1; let ops = 0, reached = 0; const opLog: string[] = [];
  for (let i = 0; i < rs.length - 1; i++) for (let t = rs[i].t; t < rs[i + 1].t - 0.5; t += 1) {
    const r = rs[i]; const inp = r.inp; const op = m.op;
    const groups = inp.groups.map((g: any) => {
      const p = pos.get(g.id) ?? { ...g.centre }; pos.set(g.id, p); const tk = task.get(g.id) ?? null; let s = st.get(g.id)?.s ?? 'gathering'; let phase = 'march'; const was = s;
      const rec = g.state === 'spent' || g.state === 'cut' ? g.state : '';
      if (tk) {
        const c = mid(tk.area); const isAtt = (tk.kind === 'attack' || tk.kind === 'exploit') && tk.axis?.length >= 2;
        const go = isAtt && tk.go !== false; const to = isAtt && !go ? tk.axis[0] : c;
        const near = isAtt && !go ? 150 : Math.max(120, tk.kind === 'hold' || tk.kind === 'screen' || tk.kind === 'pin' ? D(tk.area.a, tk.area.b) / 2 : 100);
        const d = tk.kind === 'hold' || tk.kind === 'screen' ? toSeg(p, tk.area.a, tk.area.b) : D(p, to);
        // (guns and men in place)
        if (d > near) { const v = Math.min(d, g.mps * PACE); p.x += ((to.x - p.x) / Math.max(1, D(p, to))) * v; p.z += ((to.z - p.z) / Math.max(1, D(p, to))) * v; s = 'moving'; if (d <= 450) phase = 'place'; } else { s = isAtt && go ? 'done' : 'ready'; phase = 'held'; }
        if (isAtt && !go && s === 'moving' && toSeg(p, tk.axis[0], c) < 300) { s = 'ready'; phase = 'gather'; }
      }
      if (rec) s = rec; if (s !== was) st.set(g.id, { s, at: t }); else if (!st.has(g.id)) st.set(g.id, { s, at: t });
      return { ...g, exec: undefined, phase, centre: { ...p }, state: s, stateAt: st.get(g.id)!.at, reason: '', task: tk };
    });
    const on = (a: V, b: V): number => r.led.reduce((n: number, e: any) => n + (toSeg({ x: e[1], z: e[2] }, a, b) <= 400 ? e[3] : 0), 0);
    let opAxis: any; if (op) { const o = op.option; const end = o.axis[o.axis.length - 1]; opAxis = { id: o.id, enemy: on(o.entry, op.through ? end : o.ground ?? end), ...(o.entry2 && o.axis2 ? { enemy2: on(o.entry2, o.axis2[o.axis2.length - 1]) } : {}) };
      // (the objective falls one minute after the first group of the first echelon stands on it)
      const at = groups.some((g: any) => (m.given[g.id] ?? '').startsWith(`attack:${o.id}`) && g.state === 'done' && D(g.centre, end) < 250); if (at && contactAt < 0) contactAt = t; if (!at) contactAt = -1; if (at && t - contactAt >= 60) { gone.add(o.id); goneAt[o.id] = t; } }
    const opts = inp.options.filter((o: any) => !gone.has(o.id) && o.kind === 'single').map((o: any) => ({ ...o }));
    if (op && op.option.kind === 'single' && !gone.has(op.option.id) && !opts.some((o: any) => o.id === op.option.id)) opts.push(op.option);
    const led = r.led.map((e: any) => ({ id: e[0], at: { x: e[1], z: e[2] }, worth: e[3], s: e[4], mps: e[7] }));
    const pin = { ...inp, now: t, groups, options: opts, gone: [...gone], opAxis, closed: undefined, arm2: null, lost: [], counter: inp.counter, raids: [], escorts: [], takes: inp.takes, taskIds: undefined, led, worth: (g: any) => g.worth, frontage: (g: any) => g.fr, standM: (g: any) => g.st, arrive: (g: any, q: V) => D(g.centre, q) / Math.max(0.3, g.mps * PACE), enemyIn: (o: any, T: number) => {
      const f = Math.atan2(o.axis[1].z - o.axis[0].z, o.axis[1].x - o.axis[0].x); const c = { x: o.entry.x + Math.cos(f) * 250, z: o.entry.z + Math.sin(f) * 250 };
      const near = inp.stretches.filter((x: any) => x.id >= 0).sort((a: any, b: any) => toSeg(o.entry, a.area.a, a.area.b) - toSeg(o.entry, b.area.a, b.area.b))[0]?.id;
      const come = led.reduce((n: number, e: any) => { const d = D(e.at, c); return n + (d <= 400 + e.mps * T * 0.5 && (d <= 400 || e.s === near) ? e.worth : 0); }, 0);
      const tot = (x: any): number => x.inp.groups.reduce((n: number, g: any) => n + g.worth, 0); const rate = Math.max(0, tot(r) - tot(rs[0])) / Math.max(1, r.t - rs[0].t);
      return Math.max(come, o.axisEnemy ?? 0) + rate * T * 0.5; } };
    const had = m.op ? `${m.op.option.id}|${m.op.since}` : ''; const plan = planForce(pin, m);
    const has = m.op ? `${m.op.option.id}|${m.op.since}` : '';
    if (has && has !== had) { ops++; const f = plan.main.first.flat().map((id: number) => Math.round(D(pos.get(id)!, m.op.option.entry))); opLog.push(`${Math.round(t)}: #${m.op.option.id} first at ${f.join(',')} m; before: ${(m.ended ?? []).slice(-1)[0]?.reason ?? '-'}`); }
    for (const g of groups) { const tt = plan.tasks.get(g.id); if (tt) task.set(g.id, tt); }
    const rows = groups.map((g: any) => { const tt = plan.tasks.get(g.id); if (!tt) return [g.id, g.kind]; const c = mid(tt.area); const old = g.task; const phase = !old || old.id !== tt.id ? 'march' : g.phase; return [g.id, g.kind, R(g.centre.x), R(g.centre.z), g.state, '', tt.id, tt.revision, tt.kind, R(c.x), R(c.z), Math.round(D(tt.area.a, tt.area.b)), tt.area.depthM, m.given[g.id] ?? '', plan.why.get(g.id), g.worth, phase, 0, 0]; });
    lines.push(JSON.stringify({ k: 'pl', t: R(t), side, op: m.op ? { id: m.op.option.id, since: m.op.since } : null, end: (m.ended ?? []).slice(-1)[0] ?? null, idle: plan.idle, res: m.resAt, st: inp.stretches.map((s: any) => [s.id, R(s.area.a.x), R(s.area.a.z), R(s.area.b.x), R(s.area.b.z), Math.round(s.floor), Math.round(s.hold), s.attacked ? 1 : 0, s.threatened ? 1 : 0]), g: rows }));
  }
  writeSync(1, `side ${side}: operations ${ops}, ended ${(m.ended ?? []).map((e: any) => `#${e.id} ${e.reason} ${Math.round(e.age)}s`).join('; ')}\n${opLog.map((x) => `    ${x}\n`).join('')}`);
}
writeFileSync(out, lines.join('\n') + '\n');
