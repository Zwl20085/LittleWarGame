import { readFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { createMatch, step } from '../../../src/sim/sim';
import type { Unit } from '../../../src/sim/types';

/**
 * WHO MOVES A UNIT'S GOAL (docs/AI_DESIGN.md, structure analysis): a whole war, and from `--from` to `--until` s every
 * new goal of a unit more than 60 m from its last one, with its owner before and after and the function that asked.
 */
const arg = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const from = arg('from', 180);
const until = arg('until', 330);
const say = (s: string): void => { writeSync(1, `${s}\n`); };
Error.stackTraceLimit = 14;
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: arg('seed', 7), difficulty: 'normal', playerSlot: 0, spectate: true });
const w = match.world;
const ownerOf = (u: Unit): string => (u.intent ? `${u.intent.owner}#${u.intent.missionId}` : u.manual ? 'manual' : u.opRole !== 'line' ? `role:${u.opRole}` : 'front');
const kind = (k: string): string => k.replace(/#.*/, '');
interface Rec { x: number; z: number; own: string; at: number; px?: number; pz?: number; pat?: number }
const last = new Map<number, Rec>();
const add = (m: Map<string, number>, k: string, n = 1): void => { m.set(k, (m.get(k) ?? 0) + n); };
const cause = new Map<string, number>(); const pair = new Map<string, number>(); const by = new Map<string, number>(); const byClass = new Map<string, number>();
const layer = new Map<string, number>(); const ownPair = new Map<string, number>(); const time = new Map<string, number>(); const stay = new Map<string, number[]>();
let jumps = 0; let back = 0; let unitS = 0; let metres = 0; let soon = 0;
const ownNow = new Map<number, { own: string; at: number }>();
const SKIP = /^(openGoal|contractFor|set|note|moveTo|stop|goTo|Object|step|at |setGoal|.*[gG]oalState|.*setter)/;
const watch = (u: Unit): void => {
  let g = (u as { goal?: unknown }).goal as { wanted: { x: number; z: number } } | undefined;
  Object.defineProperty(u, 'goal', { configurable: true, enumerable: true, get: () => g, set: (v) => {
    g = v;
    if (!v?.wanted || w.time < from || u.def.kind === undefined || u.def.id === 'supply_truck') return;
    const own = ownerOf(u);
    const l = last.get(u.id);
    const p = v.wanted as { x: number; z: number };
    if (!l) { last.set(u.id, { x: p.x, z: p.z, own, at: w.time }); return; }
    const d = Math.hypot(p.x - l.x, p.z - l.z);
    if (d <= 60) { if (d > 0) { l.own = own; } return; }
    jumps++; metres += d; add(byClass, u.def.id); add(perUnit, String(u.id)); add(size, d < 100 ? 'a 60-100 m' : d < 200 ? 'b 100-200 m' : d < 400 ? 'c 200-400 m' : d < 800 ? 'd 400-800 m' : 'e over 800 m');
    if (u.intent) { const m = u.intent.goal; const nw = Math.hypot(p.x - m.x, p.z - m.z) <= 60; const od = Math.hypot(l.x - m.x, l.z - m.z) <= 60; add(fit, `${nw ? 'to the mission place' : 'to another place'}${od ? ', from the mission place' : ''}`); }
    else add(fit, 'no mission');
    if (ex.length < 40 && u.id % 7 === 0) ex.push(`${w.time.toFixed(1)} #${u.id} ${u.def.id} ${own} ${u.status} jump ${Math.round(d)} m, to goal ${Math.round(Math.hypot(p.x - u.pos.x, p.z - u.pos.z))} m, mission place off ${u.intent ? Math.round(Math.hypot(p.x - u.intent.goal.x, p.z - u.intent.goal.z)) : '-'}`);
    if (w.time - l.at < 20) soon++;
    if (l.px !== undefined && Math.hypot(p.x - l.px, p.z - l.pz!) <= 60 && w.time - l.pat! < 60) back++;
    const fns = (new Error().stack ?? '').split('\n').slice(2).map((s) => /at (?:Object\.)?([\w$.]+) /.exec(s)?.[1] ?? '').filter((s) => s && !SKIP.test(s));
    add(by, fns.slice(0, 2).join(' < '));
    const c = u.routing || u.behavior === 'routing' || u.behavior === 'retreat' || u.behavior === 'recover' ? 'broken, retreat, recovery' : own === l.own ? `same owner, other place: ${kind(own)}` : kind(own) === kind(l.own) ? `other mission of the same kind: ${kind(own)}` : 'other owner';
    add(cause, c);
    if (c === 'other owner') add(pair, `${kind(l.own)} -> ${kind(own)}`);
    last.set(u.id, { x: p.x, z: p.z, own, at: w.time, px: l.x, pz: l.z, pat: l.at });
  } });
};
const seen = new WeakSet<Unit>();
const perUnit = new Map<string, number>(); const fit = new Map<string, number>(); const size = new Map<string, number>(); const ex: string[] = [];
const t0 = Date.now();
let n = 0;
while (w.time < until && !w.result) {
  step(match); w.fx.length = 0;
  for (const u of w.aliveUnits) if (!seen.has(u)) { seen.add(u); if (!u.fixed) watch(u); }
  if (w.time < from || ++n % 5) continue;
  for (const u of w.aliveUnits) {
    if (u.fixed || u.def.id === 'supply_truck') continue;
    unitS += 5 / w.tickHz;
    const own = ownerOf(u);
    add(time, kind(own), 5 / w.tickHz);
    const o = ownNow.get(u.id);
    if (!o) ownNow.set(u.id, { own, at: -1 });
    else if (o.own !== own) {
      add(ownPair, `${kind(o.own)} -> ${kind(own)}`);
      if (o.at >= 0) (stay.get(kind(o.own)) ?? stay.set(kind(o.own), []).get(kind(o.own))!).push(w.time - o.at);
      ownNow.set(u.id, { own, at: w.time });
    }
  }
}
const min = unitS / 60;
const table = (t: string, m: Map<string, number>, k = 18): void => { const sum = [...m.values()].reduce((a, b) => a + b, 0); say(`\n${t}`); for (const [a, b] of [...m].sort((x, y) => y[1] - x[1]).slice(0, k)) say(`  ${((100 * b) / sum).toFixed(1).padStart(5)} %  ${Math.round(b).toString().padStart(7)}  ${a}`); };
say(`${from}-${until} s, ${Math.round(min)} unit-minutes, wall ${Math.round((Date.now() - t0) / 1000)} s`);
say(`goal jumps over 60 m: ${jumps} = ${(jumps / min).toFixed(2)} per unit-minute, mean ${Math.round(metres / jumps)} m; ${Math.round((100 * soon) / jumps)} % within 20 s of the one before; ${Math.round((100 * back) / jumps)} % go back to the place before last within 60 s`);
table('cause', cause); table('size', size); table('mission units: where the new goal lies', fit);
{ const v = [...perUnit.values()].sort((a, b) => b - a); const sum = v.reduce((a, b) => a + b, 0); let c = 0; let k = 0; while (c < sum / 2) c += v[k++]; say(`\n${v.length} units jumped; half of all jumps are made by ${k} units; most by one unit ${v[0]}`); }
say(ex.join('\n')); table('owner pairs of the jumps with another owner', pair); table('asked by', by, 30); table('class', byClass);
table('unit-seconds by owner', time); table('all owner changes (sampled)', ownPair, 25);
say('\nmedian stay with an owner that was seen to begin and end (s)');
for (const [k, v] of stay) { v.sort((a, b) => a - b); say(`  ${k}: ${v[v.length >> 1].toFixed(0)} (n ${v.length}, under 20 s ${Math.round((100 * v.filter((x) => x < 20).length) / v.length)} %)`); }
void layer;
