import { readFileSync, writeSync } from 'node:fs';
import { buildGameData } from '../../../src/data/loader';
import { cutOffPlaces, groundOf } from '../../../src/sim/pactGround';
import { createMatch, step } from '../../../src/sim/sim';
import type { WarTap } from '../../../src/sim/warTap';
import { unitValue } from '../../../src/sim/strength';
import { dist } from '../../../src/sim/vec';

/**
 * WARS OF THREE AND FOUR SIDES WITH AND WITHOUT PACTS (docs/V6_DESIGN.md §10): one war under the sides' own HQs, watched for
 * what the pact layer is judged by: changes per side, how long pacts last, the same two back and forth, blood between
 * members, who wins and when, the share of the squads at the front, who stood on whose ground when a notice ended.
 *
 *   node scripts/lab/trace/pacts.mjs [--pacts 1] [--sides 4] [--seed 1] [--until 3600] [--every 300] [--max 4] [--map generated]
 *     [--scale 9]  a quarter of the armies (as the quickwar preset duel): several times faster
 *     [--boost 2 --strong 0]  side `strong` has so many times its starting army (put down beside it)
 *     [--ratio 1.2]           a pact sooner; [--life S] every pact is given notice after S s: how pacts end, in a short run
 *     [--wall S]              stop after S s of real time and give the totals so far
 */
const num = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const text = (k: string, d: string): string => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? process.argv[i + 1] : d; };
const say = (s: string): void => { writeSync(1, `${s}\n`); };
const on = num('pacts', 1) === 1;
const until = num('until', 3600);
const every = num('every', 300);
const rules = JSON.parse(readFileSync('docs/data/rules.json', 'utf8'));
rules.diplomacy.changes_max = num('max', rules.diplomacy.changes_max);
rules.diplomacy.ratio = num('ratio', rules.diplomacy.ratio);
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), JSON.stringify(rules));
const match = createMatch(data, { mapId: text('map', 'generated') as 'generated', mapSize: 'medium', factions: num('sides', 4), infoMode: 'open', seed: num('seed', 1), difficulty: 'normal', playerSlot: 0, spectate: true, pacts: on, ...(num('scale', 0) > 0 ? { armyScale: num('scale', 0) } : {}) });
const w = match.world;
const cpu0 = process.cpuUsage();
const wall0 = Date.now();
const wall = num('wall', Infinity) * 1000;
{
  const s = num('strong', 0);
  const own = [...w.unitsOf(s)].filter((u) => u.hp > 0 && !u.fixed);
  for (let k = 1; k < num('boost', 1); k++) for (const u of own) w.spawnUnit(s, u.def.id, w.nav(u.def.kind === 'vehicle', u.def.maxSlopeDeg).nearestPassable({ x: u.pos.x + 14 * k, z: u.pos.z + 14 * k }, 80) ?? u.pos, {});
}

let friendly = 0; // hit points taken between sides of one pact (shells in the air at its making; else none)
let stab = 0; // ... from who was under safe conduct
const lost = w.factions.map(() => 0);
/** [phase][by][of]: hit points taken, before the first pact, while one stands, after it. */
const blood = [0, 1, 2].map(() => w.factions.map(() => w.factions.map(() => 0)));
let had = false;
const phase = (): number => (w.pacts?.pact && !w.pacts.pact.notice ? 1 : had ? 2 : 0);
const nothing = (): void => {};
w.tap = {
  shot: nothing, source: nothing, impact: nothing, direct: nothing, removed: nothing,
  damage: (u, _dmg, hp, by) => { if (by !== u.owner && by >= 0) { lost[u.owner] += hp; blood[phase()][by][u.owner] += hp; if (ex?.ms.includes(by) && ex.ms.includes(u.owner)) exBlood += hp; if (w.inPact(by, u.owner)) friendly += hp; if (u.passOf === by) stab += hp; } },
} satisfies WarTap;

const FRONT_M = 350;
const atFront = (f: number): number => {
  const us = w.unitsOf(f).filter((u) => u.hp > 0 && !u.fixed && u.primary !== null);
  const foes = w.aliveUnits.filter((u) => u.hp > 0 && !u.fixed && u.primary !== null && w.isHostile(f, u.owner));
  return us.length ? us.filter((u) => foes.some((e) => dist(e.pos, u.pos) < FRONT_M)).length / us.length : 0;
};
const share = w.factions.map(() => ({ sum: 0, n: 0 }));
/** Per member while a pact stands, looked at once a minute: shares of its squads near the strong side, near an outsider, on an ally's ground; looks with an effort (at him, at others) and without. */
const member = w.factions.map(() => ({ n: 0, him: 0, other: 0, guest: 0, far: 0, effortHim: 0, effortOther: 0, none: 0 }));
const lookMembers = (): void => {
  const p = w.pacts?.pact;
  if (!p || p.notice) return;
  for (const m of p.members) {
    const us = w.unitsOf(m).filter((u) => u.hp > 0 && !u.fixed && u.primary !== null);
    const near = (at: { x: number; z: number }, who: (o: number) => boolean): boolean => w.aliveUnits.some((e) => e.hp > 0 && !e.fixed && e.primary !== null && who(e.owner) && dist(e.pos, at) < FRONT_M);
    const x = member[m];
    if (!us.length) continue;
    x.n++;
    x.him += us.filter((u) => near(u.pos, (o) => o === p.against)).length / us.length;
    x.other += us.filter((u) => near(u.pos, (o) => o !== p.against && !p.members.includes(o))).length / us.length;
    x.guest += us.filter((u) => { const g = groundOf(w, u.pos); return g !== m && p.members.includes(g); }).length / us.length;
    x.far += Math.min(...w.objectives.filter((o) => o.owner === m).map((o) => Math.min(...w.objectives.filter((e) => e.owner === p.against).map((e) => dist(e.pos, o.pos)))));
    const o = w.factions[m].forcePlan?.op?.option;
    const at = o ? groundOf(w, o.axis[o.axis.length - 1]) : -1;
    if (!o) x.none++; else if (at === p.against) x.effortHim++; else x.effortOther++;
  }
};
/** How mixed two former partners are: squads on the other's ground, squads within 300 m of one of his, towns cut off from their capital's ground. */
const mixed = (ms: readonly number[]): string => {
  const us = ms.map((m) => w.unitsOf(m).filter((u) => u.hp > 0 && !u.fixed && !u.railGun));
  const guests = ms.map((m, i) => us[i].filter((u) => { const g = groundOf(w, u.pos); return g !== m && ms.includes(g); }).length);
  const near = ms.map((_, i) => us[i].filter((u) => us.some((o, j) => j !== i && o.some((e) => dist(e.pos, u.pos) < 300))).length);
  const cut = ms.map((m) => cutOffPlaces(w, m).length);
  return `of ${us.map((x) => x.length).join('/')} squads ${guests.join('/')} on the other's ground, ${near.join('/')} within 300 m of his; towns cut off ${cut.join('/')} of ${ms.map((m) => w.objectives.filter((o) => o.owner === m).length).join('/')}`;
};
let ex: { ms: number[]; at: number } | null = null;
let forced = false;
let exMembers: number[] = [];
let exBlood = 0;
let key = '';
let since = 0;
const spells: { who: string; from: number; to: number }[] = [];
let warned = '';
while (!w.result && w.time < until && Date.now() - wall0 < wall) {
  step(match);
  if (w.tick % w.tickHz !== 0) continue;
  const life = num('life', 0);
  if (life && w.pacts?.pact && !w.pacts.pact.notice && w.time - w.pacts.pact.since >= life) { rules.diplomacy.end_margin = w.data.rules.diplomacy!.end_margin = 99; forced = true; }
  else if (forced) { w.data.rules.diplomacy!.end_margin = 0.8; forced = false; }
  const p = w.pacts?.pact;
  if (p?.notice && Math.round(w.time - p.notice.at) % 30 === 0) say(`      notice +${Math.round(w.time - p.notice.at)}: ${mixed(p.members)}`);
  if (ex && Math.round(w.time - ex.at) % 60 === 0 && w.time > ex.at) { say(`      war +${Math.round(w.time - ex.at)}: ${mixed(ex.ms)}; ${Math.round(exBlood)} hp taken of each other`); exBlood = 0; if (w.time - ex.at > 230) ex = null; }
  const now = p ? `${p.members.map((m) => w.factions[m].roman).join('+')}${p.notice ? ' under notice' : ''}` : '';
  if (now) had = true;
  if (now !== key) {
    say(`t=${Math.round(w.time)} ${now ? `PACT ${now} against ${w.factions[p!.against].roman}, he has ${p!.ratio.toFixed(2)} x theirs${p!.notice ? `, reason ${p!.notice.reason}` : ''}` : 'no pact'}`);
    if (key && !key.includes('notice')) spells.push({ who: key, from: since, to: w.time });
    if (key.includes('notice') && !now) {
      ex = { ms: exMembers, at: w.time }; exBlood = 0;
      say(`      war +0: ${mixed(exMembers)}`);
      const left = w.aliveUnits.filter((u) => u.passOf !== undefined);
      say(`      war again: ${left.length} squads still on the former partner's ground (${left.filter((u) => groundOf(w, u.pos) === u.passOf).length} deep in it)`);
    }
    key = now; since = w.time;
    exMembers = p ? [...p.members] : exMembers;
  }
  const dead = w.factions.filter((f) => !f.alive).map((f) => f.roman).join(',');
  if (dead !== warned) { say(`t=${Math.round(w.time)} OUT: ${dead}`); warned = dead; }
  if (Math.round(w.time) % 60 === 0) lookMembers();
  if (Math.round(w.time) % 60 === 0) for (const f of w.factions) if (f.alive) { share[f.id].sum += atFront(f.id); share[f.id].n++; }
  if (Math.round(w.time) % every === 0) {
    say(`t=${Math.round(w.time)} ${w.factions.map((f) => `${f.roman} ${f.alive ? `${Math.round(w.unitsOf(f.id).reduce((n, u) => n + (u.hp > 0 && !u.fixed && u.primary ? unitValue(u) : 0), 0) / 1000)}k ${w.unitsOf(f.id).filter((u) => u.hp > 0 && !u.fixed).length}u/${w.objectives.filter((o) => o.owner === f.id).length}p` : 'out'}`).join('  ')}; efforts at ${w.factions.map((f) => { const o = f.alive ? f.forcePlan?.op?.option : undefined; return `${f.roman}>${o ? w.factions[groundOf(w, o.axis[o.axis.length - 1])].roman : '-'}`; }).join(' ')}`);
  }
}
if (key && !key.includes('notice')) spells.push({ who: key, from: since, to: w.time });
const twice = spells.filter((s, i) => spells.slice(0, i).some((x) => x.who === s.who)).length;
const cpu = process.cpuUsage(cpu0);
say(`END t=${Math.round(w.time)} pacts ${on ? 'on' : 'off'} seed ${num('seed', 1)}: ${w.result ? `won by ${w.result.winners.map((s) => w.factions[s].roman).join('+')}` : 'not decided'}; alive ${w.factions.filter((f) => f.alive).map((f) => f.roman).join(',')}`);
const size = (n: number): string => { const m = spells.filter((s) => s.who.split('+').length === n); return `${m.length} (${Math.round(m.reduce((a, s) => a + s.to - s.from, 0))} s)`; };
say(`END pacts of two ${size(2)}, of three ${size(3)}`);
say(`END changes per side ${w.pacts ? w.pacts.sides.map((s) => s.used).join('/') : '-'}; pacts ${spells.map((s) => `${s.who} ${Math.round(s.from)}-${Math.round(s.to)}`).join(', ') || 'none'}; the same again ${twice}`);
['before any pact', 'during a pact', 'after it'].forEach((n, k) => say(`END blood ${n} (k hp, row hits column): ${blood[k].map((row, by) => `${w.factions[by].roman}: ${row.map((x) => (x / 1000).toFixed(1)).join(' ')}`).join(' | ')}`));
say(`END blood between members ${Math.round(friendly)} hp, under safe conduct ${Math.round(stab)} hp; lost to others ${lost.map((x) => Math.round(x / 1000)).join('/')}k hp`);
say(`END at the front (within ${FRONT_M} m of an enemy), mean share ${share.map((s) => (s.n ? (s.sum / s.n).toFixed(2) : '-')).join('/')}; cpu ${Math.round((cpu.user + cpu.system) / 1e6)} s`);
for (const f of w.factions) { const x = member[f.id]; if (x.n) say(`END member ${f.roman} (${x.n} looks): squads near the strong side ${(x.him / x.n).toFixed(2)}, near an outsider ${(x.other / x.n).toFixed(2)}, on an ally's ground ${(x.guest / x.n).toFixed(2)}; nearest places apart ${Math.round(x.far / x.n)} m; effort at him ${x.effortHim}, elsewhere ${x.effortOther}, none ${x.none}`); }
