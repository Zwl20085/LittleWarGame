// One war in both cores: the same state after every tick, or where they part.
//   core/run.sh checkwar [seconds] [sides] [seed] [medium|large] [open|fog] [both|ts|rs]
// PLAYER=n: a player who orders n times a second at random. SNAP=n: what the page would get, compared every n ticks. APART=1: the staff of the Rust
// core is a second instance. WATCH=1: what a war without a screen tells (scripts/quickwar) as well. FULL=n: the whole state compared every n ticks. PROFILE: which build. WRITE=file: only what examples/native.rs starts from.
import { readFileSync, writeFileSync } from 'node:fs';
import { type Core, STEP } from '../src/core/core';
import { pack, unpack } from '../src/core/wire';
import { buildGameData } from '../src/data/loader';
import { createMatch } from '../src/sim/sim';
import { applySnapshot, type Snapshot } from '../src/sim/snapshot';
import { openWar, takeResults, warCommand, warOpened, warOver, warSnapshot, warStep } from '../src/sim/war';
import { makeMap, type World } from '../src/sim/world';
import { WATCH, watchResult, watchSecond, watchWar } from '../scripts/quickwar/watched';
import { differ, loadCore } from './differ';
import { player } from './player';

const [secs = '60', factions = '2', seed = '7', mapSize = 'medium', infoMode = 'open', side = 'both'] = process.argv.slice(2);
const every = (k: string): number => Number(process.env[k] ?? 0);
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const config = { mapId: 'generated', mapSize, factions: Number(factions), infoMode, seed: Number(seed), difficulty: 'normal', playerSlot: 0, spectate: !every('PLAYER') } as never;
if (process.env.WRITE) { writeFileSync(process.env.WRITE, pack(['openWar', data, config, false, makeMap(config)])); process.exit(0); }

const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function digest(w: World): number {
  let h = 2166136261;
  const mix = (v: number): void => { f64[0] = v; h = Math.imul(h ^ u32[0], 16777619); h = Math.imul(h ^ u32[1], 16777619); };
  for (const u of w.aliveUnits) for (const v of [u.id, u.pos.x, u.pos.z, u.hp, u.morale, u.suppression, u.ammo, u.heading, u.turret, u.path.length]) mix(v);
  for (const u of w.ships) for (const v of [u.id, u.pos.x, u.pos.z, u.hp, u.ammo]) mix(v);
  for (const p of w.planes) for (const v of [p.id, p.x, p.z, p.state.length, p.killed]) mix(v);
  for (const f of w.factions) { mix(f.p); mix(f.m); }
  mix(w.rngAi.seed); mix(w.rngCombat.seed); mix(w.rngScatter.seed);
  return h >>> 0;
}
const compare = (w: World, core: Core, max = 40): string[] => {
  const b = core.call<Record<string, unknown>>('state');
  const out: string[] = [];
  for (const p of Object.keys(b)) differ((w as unknown as Record<string, unknown>)[p], b[p], false, p, out, max);
  return out;
};
const stop = (what: string, l: string[] = []): never => { console.log(what); l.forEach((x) => console.log('  ', x)); process.exit(1); };

const core = side !== 'ts' ? await loadCore() : null;
const staff = core && every('APART') ? await loadCore() : null;
/** The asks of the core go to the other instance and its answers back, as between two threads. */
const serve = (): void => { if (core && staff) for (const ask of core.call<unknown[]>('asks')) core.call('answer', staff.call('judge', ask)); };
let t = performance.now();
const map = makeMap(config), sent = structuredClone(map); // (the match builds on its map)
const war = side !== 'rs' ? openWar(data, config, false, map) : null;
if (war) warOpened(war);
const t1 = performance.now();
staff?.call('openStaff', data, config, sent);
core?.call('openWar', data, config, !!staff, sent);
while (core && !core.call<boolean>('opened')) serve();
console.log(`opened: TypeScript ${(t1 - t).toFixed(0)} ms, Rust ${(performance.now() - t1).toFixed(0)} ms`);
if (war && core) { const d = compare(war.match.world, core); if (d.length) stop('they part at the start', d); }

// What the page makes of the snapshots of each: a field that is gone must be gone there too.
const pages = every('SNAP') ? [0, 1].map(() => createMatch(data, config, structuredClone(sent))) : [];
const order = player(Number(seed));
let a = 0, b = 0, c = 0, orders = 0, refused = 0;
const n = Number(secs) * 20;
for (let i = 1; i <= n; i++) {
  if (war && every('PLAYER') && i % Math.round(20 / every('PLAYER')) === 0) { const cmd = order(war.match.world); orders++; warCommand(war, 0, cmd); core?.call('command', 0, cmd); }
  if (war) { t = performance.now(); warStep(war); a += performance.now() - t; }
  if (core) {
    serve();
    t = performance.now();
    try { if (core.step() === STEP.waits) stop('it waits though it was answered'); } catch (e) { stop(`tick ${i}: ${String((e as Error).message)}`, [String((e as Error).stack?.match(/lw_sim3gen\w+/g)?.slice(0, 6))]); }
    b += performance.now() - t;
  }
  if (war && core) {
    const w = war.match.world;
    if (digest(w) !== core.digest() || every('FULL') && i % every('FULL') === 0 && compare(w, core, 1).length) stop(`tick ${i}: they part`, [...(orders ? [`${JSON.stringify(war.results)}`, `${JSON.stringify(core.call('results'))}`] : []), ...compare(w, core)]);
    if (every('SNAP') && i % every('SNAP') === 0) {
      const got = takeResults(war); refused += got.filter((x) => !x.out.ok).length;
      const r = differ(got, core.call('results'), true, 'results');
      const x = structuredClone(warSnapshot(war, false));
      t = performance.now(); const raw = core.raw('snapshot', false); c += performance.now() - t;
      const y = unpack(raw) as Snapshot;
      const d = [...r, ...differ(x, y, true)];
      applySnapshot(pages[0], x, 0); applySnapshot(pages[1], y, 0);
      if (!d.length) d.push(...differ(pages[0].world.factions, pages[1].world.factions, false, 'page.factions'));
      if (d.length) stop(`tick ${i}: the page would get something else`, [...d, 'and of the war itself:', ...compare(w, core), ...['pacts', 'hostile'].map((k) => `${k}: ${JSON.stringify((w as unknown as Record<string, unknown>)[k])}`)]);
    } else { w.fx.length = 0; core.blind(); }
    if (warOver(war)) { console.log(`over at ${i / 20} s:`, JSON.stringify(w.result)); break; }
  } else { if (war) war.match.world.fx.length = 0; core?.blind(); }
  if (i % 1200 === 0) { console.log(`${i / 20} s: ${war ? war.match.world.aliveUnits.length : ''} units, TypeScript ${(a / 1200).toFixed(2)}, Rust ${(b / 1200).toFixed(2)} ms/tick, ${core ? core.bytes / 2 ** 20 | 0 : 0} MiB${orders ? `, ${orders} orders, ${refused} refused` : ''}${c ? `, a snapshot ${(c / 1200 * every('SNAP')).toFixed(2)} ms` : ''}`); a = b = c = 0; }
}
if (war && core && every('WATCH')) {
  const until = war.match.world.time + 30;
  const x = watchWar(war, until, true, 10);
  core.call('watch', until, true, 10);
  for (;;) {
    const did = watchSecond(x, until);
    let also = core.call<number>('watchSecond', until);
    // (with a staff of its own it stops wherever something is asked)
    while (also === WATCH.waits || (staff && also === WATCH.more && core.tick < war.match.world.tick)) { serve(); also = core.call<number>('watchSecond', until); }
    if (did !== also) stop('one watches longer than the other'); if (did === WATCH.over) break;
  }
  const d = differ(watchResult(x, 1), core.call('watchResult', 1), true, 'watched');
  if (d.length) stop('they tell different things of it', d);
}
if (war && core) { const d = compare(war.match.world, core); console.log(`at the end: ${d.length} differences`); d.forEach((x) => console.log('  ', x)); if (d.length) process.exit(1); }
