import type { GameData } from '../../src/data/types';
import { groupOf } from '../../src/sim/groups/battleGroups';
import { populationCap } from '../../src/sim/production';
import { targetArmy } from '../../src/sim/groups/groupProduction';
import { createMatch, step } from '../../src/sim/sim';
import { unitValue } from '../../src/sim/strength';
import type { MatchConfig, Unit } from '../../src/sim/types';
import { watchCommand } from './watch';
import { WarRecorder, worldHash } from '../lab/record/recorder';

/**
 * ONE WHOLE WAR, KEPT FOR A READER WHO WAS NOT THERE (docs/LABS.md, "Battle pack"): every `EVERY_S` s one row a side with the
 * economy, the army against its plan, what the battle groups do, who stands still on the road; the events; the time of every
 * tick; the record of who killed whom. It only reads: a war is the same with and without it.
 */
export interface Job { readonly id: string; readonly config: Partial<MatchConfig>; readonly untilS: number }

const EVERY_S = 15;
/** "Stuck": on its way and moved less than this in `EVERY_S`. */
const STUCK_M = 3;
const HOME_M = 250;
const r = Math.round;
const r1 = (x: number): number => Math.round(x * 10) / 10;
const quantile = (a: readonly number[], q: number): number => (a.length ? a[Math.min(a.length - 1, Math.floor(q * a.length))] : 0);
const times = (raw: readonly number[]): Record<string, number> => {
  const a = [...raw].sort((x, y) => x - y);
  return { n: a.length, mean: r1(a.reduce((x, y) => x + y, 0) / Math.max(1, a.length)), p50: r1(quantile(a, 0.5)), p95: r1(quantile(a, 0.95)), p99: r1(quantile(a, 0.99)), max: r1(a[a.length - 1] ?? 0), over16: r1((100 * a.filter((x) => x > 16.7).length) / Math.max(1, a.length)), over50: r1((100 * a.filter((x) => x > 50).length) / Math.max(1, a.length)) };
};

export function playWar(data: GameData, job: Job, clock: () => number, progress: (s: number) => void): unknown {
  const t0 = clock();
  const match = createMatch(data, { mapId: 'generated', mapSize: 'medium', factions: 4, infoMode: 'open', seed: 7, difficulty: 'normal', playerSlot: 0, spectate: true, pacts: true, doctrines: ['random', 'random', 'random', 'random'].slice(0, Number(job.config.factions ?? 4)) as 'random'[], ...job.config }); // (as the start screen has them; without the word there are no pacts)
  const w = match.world;
  const created = clock() - t0;
  const rec = new WarRecorder(w, job.untilS, 60);
  const watch = watchCommand(w);
  const attacks: { side: number; id: number; kind: string; at: number; ours?: number; enemy: number[]; ends?: number; why?: string }[] = [];
  const rows: unknown[][] = w.factions.map(() => []);
  const events: [number, string][] = [];
  const perMinute: Record<string, number>[] = [];
  const all: number[] = [];
  let minute: number[] = [];
  const owners = new Map(w.objectives.map((o) => [o.id, o.owner]));
  const at = new Map<number, { x: number; z: number }>();
  const ops = w.factions.map(() => ({ id: -1, since: -1, ended: 0 }));
  const alive = w.factions.map((f) => f.alive);
  const countered: number[] = [];
  let pact = '';
  const say = (s: string): void => { events.push([r(w.time), s]); };
  const name = (o: number): string => (o < 0 ? '-' : w.factions[o].roman);

  const lookEvents = (): void => {
    for (const o of w.objectives) {
      const was = owners.get(o.id);
      if (was !== o.owner) { say(`place ${o.kind} ${o.id}: ${name(was ?? -1)} > ${name(o.owner)}`); owners.set(o.id, o.owner); }
    }
    for (const f of w.factions) {
      if (alive[f.id] && !f.alive) { alive[f.id] = false; say(`side ${f.roman} is out`); }
      const m = f.forcePlan;
      const k = ops[f.id];
      const id = m?.op?.option.id ?? -1;
      const since = m?.op?.since ?? -1;
      if (id !== k.id || since !== k.since) { if (id >= 0) { const o = m!.op!.option; attacks.push({ side: f.id, id, kind: o.kind, at: since, enemy: [o.enemy, ...(o.enemy2 !== undefined ? [o.enemy2] : [])].map(r) }); say(`${f.roman} attack #${id} begun, ${o.kind}`); } k.id = id; k.since = since; }
      const on = [...attacks].reverse().find((a) => a.side === f.id);
      if (on && on.ours === undefined && m?.op?.force !== undefined && on.at === m.op.since) on.ours = r(m.op.force);
      for (const x of m?.ended ?? []) if (x.at > k.ended) { k.ended = x.at; const a = [...attacks].reverse().find((y) => y.side === f.id && y.id === x.id && y.ends === undefined); if (a) { a.ends = r1(x.at); a.why = x.reason; } say(`${f.roman} attack #${x.id} ended: ${x.reason}, after ${r(x.age)} s`); }
      for (const x of m?.counterLog ?? []) if (x.at > (countered[f.id] ?? -1)) { countered[f.id] = x.at; say(`${f.roman} ground entered at stretch ${x.stretch}: his ${r(x.enemy)}, ours ${r(x.ours)}, ${x.struck ? 'struck' : `not struck (fails in ${r(x.failsIn ?? 0)} s, ${r(x.pool ?? 0)} could be sent)`} ${x.why}`); }
    }
    const p = w.pacts?.pact;
    const now = p ? `${p.members.map(name).join('+')} against ${name(p.against)}${p.notice ? ' (notice)' : ''}` : '';
    if (now !== pact) { say(now ? `pact ${now}` : 'no pact any more'); pact = now; }
  };

  const sample = (): void => {
    const us: Unit[][] = w.factions.map(() => []);
    for (const u of w.units.values()) if (u.hp > 0 && !u.fixed) us[u.owner]?.push(u);
    for (const f of w.factions) {
      if (!f.alive) continue;
      const mine = us[f.id];
      const home = w.hqPos(f.id);
      const have: Record<string, number> = {};
      const tasks: Record<string, number> = {};
      let worth = 0, stuck = 0, stuckHome = 0, nearHome = 0, noGroup = 0, dry = 0, broken = 0, firing = 0;
      for (const u of mine) {
        have[u.def.id] = (have[u.def.id] ?? 0) + 1;
        const h = Math.hypot(u.pos.x - home.x, u.pos.z - home.z) < HOME_M;
        const was = at.get(u.id);
        const still = !!was && u.pathIdx < u.path.length && Math.hypot(u.pos.x - was.x, u.pos.z - was.z) < STUCK_M;
        at.set(u.id, { x: u.pos.x, z: u.pos.z });
        if (h) nearHome++;
        if (still) { stuck++; if (h) stuckHome++; }
        if (u.def.role !== 'combat') continue;
        worth += unitValue(u);
        const g = groupOf(w, u);
        if (!g) noGroup++;
        const key = g?.task ? `${g.task.kind}/${g.state}` : 'none';
        tasks[key] = (tasks[key] ?? 0) + 1;
        if (u.ammo <= 0) dry++;
        if (u.behavior === 'routing') broken++;
        if (w.time - u.lastFiredAt < 5) firing++;
      }
      const reasons: Record<string, number> = {};
      for (const g of f.groups?.list ?? []) if (g.task && g.state !== 'done') { const k = `${g.task.kind}/${g.state}: ${g.reason}`; reasons[k] = (reasons[k] ?? 0) + g.members.length; }
      const plan: Record<string, number> = {};
      for (const [k, n] of targetArmy(w, f)) plan[k] = r(n);
      const why: Record<string, string> = {};
      for (const [k, x] of Object.entries(f.why ?? {})) why[k] = `${x.k}${(x as { for?: string }).for ? `:${(x as { for?: string }).for}` : ''}`;
      rows[f.id].push({
        t: r(w.time), pop: [r(f.popPresent), r(f.popReserved), r(populationCap(w, f))], p: r(f.p), m: r(f.m), inP: r(f.incomeP), inM: r(f.incomeM), split: f.alloc.map((x) => r(x * 100)).join('/'),
        have, plan, orders: f.orders.length, ready: f.orders.filter((o) => o.remaining <= 0).length, why,
        places: w.objectives.filter((o) => o.owner === f.id).length, worth: r(worth), tasks, reasons, opAge: ops[f.id].since >= 0 ? r(w.time - ops[f.id].since) : 0, noGroup, dry, broken, firing, nearHome, stuck, stuckHome, lost: f.lostUnits, made: f.producedUnits,
        attack: ops[f.id].id >= 0 ? 1 : 0,
      });
    }
  };

  const from = clock();
  let last = -1;
  let error = '';
  try {
    while (w.time < job.untilS && !w.result) {
      const a = clock();
      step(match);
      const d = clock() - a;
      all.push(d); minute.push(d);
      w.fx.length = 0;
      rec.tick();
      const s = Math.floor(w.time);
      if (s === last) continue;
      last = s;
      lookEvents();
      watch.second();
      if (s % EVERY_S === 0) sample();
      if (s > 0 && s % 60 === 0) { perMinute.push({ minute: s / 60, units: w.aliveUnits.length, works: w.forts.length, ...times(minute) }); minute = []; }
      if (s % 30 === 0) progress(s);
    }
  } catch (e) { error = e instanceof Error ? `${e.message}\n${(e.stack ?? '').split('\n').slice(0, 12).map((x) => x.replace(/\(?(?:file:\/\/)?[^\s()]*[\\/]/, '(')).join('\n')}` : String(e); }
  const wall = (clock() - from) / 1000;
  const total = times(all);
  return {
    id: job.id, config: job.config, untilS: job.untilS, endS: r(w.time), winners: w.result ? w.result.winners.map(name) : null, error, hash: worldHash(w),
    createdMs: r(created), wallS: r(wall), speed: r1(w.time / Math.max(0.001, wall)), tickMs: total, perMinute, events, rows, attacks, command: watch.result(), record: error ? null : rec.result(Number(job.config.seed ?? 7)),
  };
}
