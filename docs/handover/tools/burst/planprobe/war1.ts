// probe of the force plan in a whole war (hook in thinkForce): records per look of every side
import { appendFileSync, writeFileSync, readFileSync, writeSync } from 'node:fs';
import { sectorsOf } from '../src/sim/sectors';
import { SECTORS } from '../src/sim/sectorTable';
import { groupsOf } from '../src/sim/groups/battleGroups';
import { plainInput } from '../src/sim/groups/forcePlanInput';
import { buildGameData } from '../src/data/loader';
import { createMatch, step } from '../src/sim/sim';
import { setDirective } from '../src/sim/directive';
const arg = (k: string, d: string): string => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const seed = Number(arg('seed', '3')); const until = Number(arg('until', '600')); const out = arg('out', '');
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const match = createMatch(data, { infoMode: 'open', seed, difficulty: "normal", playerSlot: 0, spectate: true, ...JSON.parse(arg("map", "{}")) });
const w = match.world; const T0 = Date.now();
writeFileSync(out, '');
const covered = (o: number): number => { const pts = sectorsOf(w.factions[o]).flatMap((s: any) => s.stand); const ok = pts.filter((p: any) => w.aliveUnits.some((u: any) => u.owner === o && u.hp > 0 && u.def.role === 'combat' && Math.hypot(u.pos.x - p.x, u.pos.z - p.z) <= SECTORS.coverRadiusM)); return Math.round((100 * ok.length) / Math.max(1, pts.length)) / 100; };
const R = (x: number): number => Math.round(x * 10) / 10;
const buf: string[] = [];
let ms = 0, looks = 0, t1 = 0;
const nextIn = new Map<number, number>();
const wasTask = new Map<number, string>();
const lens = new Map<string, number>();
const nav = (g: any): any => { const u = g.members.map((i: number) => w.units.get(i)).find((x: any) => x && x.hp > 0 && x.def.kind === (g.kind === 'armour' ? 'vehicle' : 'infantry')); return u ? w.navFor(u) : null; };
const wayLen = (g: any, to: { x: number; z: number }): number => { const n = nav(g); if (!n) return -1; const r = n.pathByField(g.centre, to); if (!r.ok) return -1; let p = g.centre, s = 0; for (const q of r.points) { s += Math.hypot(q.x - p.x, q.z - p.z); p = q; } return s; };
(globalThis as any).__PLAN = {
  pre(_w: any, f: any, inp: any, m: any): void {
    if (w.time >= (nextIn.get(f.id) ?? 0)) { nextIn.set(f.id, w.time + 5); const p: any = plainInput(inp); p.groups = p.groups.map((g: any) => { const { exec, ...r } = g; return { ...r, phase: exec?.phase, mps: Math.min(50, ...g.members.map((id: number) => w.units.get(id)?.def.speed ?? 50)), fr: Math.round(inp.frontage(g)), st: Math.round(inp.standM(g)) }; }); buf.push(JSON.stringify({ k: 'in', t: R(w.time), side: f.id, inp: p, led: Object.entries(m.enemyAt ?? {}).map(([id, r]: any) => { const u = w.units.get(Number(id)); return [Number(id), R(r.p?.x ?? 0), R(r.p?.z ?? 0), r.v, r.s, r.armour ? 1 : 0, u?.owner ?? -1, u?.def.speed ?? 1.6]; }), ob: w.objectives.map((o) => [R(o.pos.x), R(o.pos.z), o.owner]), hq: w.factions.map((e: any) => [R(w.hqPos(e.id).x), R(w.hqPos(e.id).z)]), given: { ...m.given }, own: m.own?.mids ?? {} })); }
    t1 = performance.now();
  },
  post(_w: any, f: any, inp: any, m: any, plan: any): void {
    ms += performance.now() - t1; looks++; ((globalThis as any).__MEM ??= {})[f.id] = { m, plan };
    const rows = inp.groups.map((g: any) => { const t = plan.tasks.get(g.id); if (!t) return [g.id, g.kind]; const c = { x: (t.area.a.x + t.area.b.x) / 2, z: (t.area.a.z + t.area.b.z) / 2 }; const key = m.given[g.id] ?? ''; const sig = `${t.id}:${t.revision}`; const nw = wasTask.get(f.id * 1e6 + g.id) !== sig; if (nw) { wasTask.set(f.id * 1e6 + g.id, sig); } const way = nw && w.time > 100 ? Math.round(wayLen(g, c)) : undefined; return [g.id, g.kind, R(g.centre.x), R(g.centre.z), g.state, g.reason.replace('reason.group.', ''), t.id, t.revision, t.kind, R(c.x), R(c.z), Math.round(Math.hypot(t.area.a.x - t.area.b.x, t.area.a.z - t.area.b.z)), t.area.depthM, key, plan.why.get(g.id), Math.round(inp.worth(g)), g.exec?.phase ?? '', way ?? 0, g.members.length]; });
    buf.push(JSON.stringify({ k: 'pl', t: R(w.time), side: f.id, near: (() => { const h = w.hqPos(f.id); let n = 0, a = 0; for (const u of w.aliveUnits) if (u.owner === f.id) { a++; if (Math.hypot(u.pos.x - h.x, u.pos.z - h.z) < 220) n++; } return [n, a]; })(), alarm: Object.keys(m.homeBody ?? {}).length, dir: f.directive.kind, cov: Math.floor(w.time) % 5 === f.id ? covered(f.id) : undefined, op: m.op ? { id: m.op.option.id, kind: m.op.option.kind, th: !!m.op.through, since: R(m.op.since), en: Math.round(m.op.option.enemy), w: m.op.option.worth } : null, end: (m.ended ?? []).slice(-1)[0] ?? null, res: m.resStretch, idle: plan.idle, ref: plan.refused, dir: f.directive.kind, home: !!m.out?.homeAlert, bi: Object.entries((m as any).entered ?? {}).map(([k, e]: any) => `${k}${e.by ? "strike" : "open"}`).join(",") || (((m as any).breakIn) ? `${(m as any).breakIn.stretch}${(m as any).breakIn.answer}` : ""), cl: (m.counterLog ?? []).slice(-1)[0] ?? null, st: inp.stretches.map((s: any) => [s.id, R(s.area.a.x), R(s.area.a.z), R(s.area.b.x), R(s.area.b.z), Math.round(s.floor), Math.round(s.hold), s.attacked ? 1 : 0, s.threatened ? 1 : 0]), g: rows }));
  },
};
const owner = new Map<number, number>(); let flips = 0, flips3 = 0; const flipLog: string[] = [];
const alive = new Map<number, { o: number; c: boolean }>(); const lost: Record<string, number[]> = {}; let next = 0;
let forceAt = Number(arg('force', '0'));
while (w.time < until && !w.result) {
  step(match); w.fx.length = 0;
  if (forceAt > 0 && w.time >= forceAt) { forceAt = 0; const me = w.hqPos(0); const foe = [1, 2, 3].filter((i) => w.factions[i]).map((i) => w.hqPos(i)).sort((a, b) => Math.hypot(a.x - me.x, a.z - me.z) - Math.hypot(b.x - me.x, b.z - me.z))[0]; setDirective(w, w.factions[0], 'offensive', { x: me.x + (foe.x - me.x) * 0.55, z: me.z + (foe.z - me.z) * 0.55 }, null, true, true); }
  for (const o of w.objectives) { const a = owner.get(o.id); if (a !== undefined && a !== o.owner && a >= 0 && o.owner >= 0) { flips++; if (w.time > 300) flips3++; flipLog.push(`${Math.round(w.time)}:${a}>${o.owner}`); } owner.set(o.id, o.owner); }
  if (w.time >= next) {
    if (Math.round(next) % 30 === 0) for (const f of w.factions) { // census: every unit within 220 m of its capital
      const h = w.hqPos(f.id); const by = new Map<number, any>(); for (const g of groupsOf(w, f.id) as any) for (const i of g.members) by.set(i, g);
      const m = (globalThis as any).__MEM?.[f.id];
      buf.push(JSON.stringify({ k: 'census', t: Math.round(w.time), side: f.id, u: w.aliveUnits.filter((u: any) => u.owner === f.id && Math.hypot(u.pos.x - h.x, u.pos.z - h.z) < 220).map((u: any) => { const g = by.get(u.id); return [u.id, u.def.id, u.def.role, u.def.kind, g?.id ?? -1, g?.kind ?? '', g ? m?.m.given[g.id] ?? '' : '', g?.state ?? '', g ? String(g.reason).replace('reason.group.', '') : '', g ? m?.plan.why.get(g.id) ?? '' : '', Math.round(Math.hypot(u.pos.x - h.x, u.pos.z - h.z)), u.fixed ? 1 : 0]; }) }));
    }
    next += 5;
    for (const [id, r] of alive) { const u = w.units.get(id); if (!u || u.hp <= 0) { alive.delete(id); const L = (lost[w.time > 300 ? 'late' : 'early'] ??= [0, 0, 0, 0]); L[r.o]++; } }
    for (const u of w.aliveUnits) if (u.def.role === 'combat' && !alive.has(u.id)) alive.set(u.id, { o: u.owner, c: true });
    if (buf.length) { appendFileSync(out, buf.join('\n') + '\n'); buf.length = 0; }
  }
}
writeSync(1, `seed ${seed} t=${Math.round(w.time)} wall ${Math.round((Date.now() - T0) / 1000)} s | units ${w.aliveUnits.length} | places ${w.factions.map((f: any) => w.objectives.filter((o) => o.owner === f.id).length).join('/')} | flips ${flips} after 300: ${flips3} | lost early ${lost.early} late ${lost.late} | planForce ${(ms / looks).toFixed(2)} ms a look\n  flips ${flipLog.join(' ')}\n`);
