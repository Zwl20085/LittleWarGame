// The same war in both cores, compared after every tick: core/run.sh checkwar [seconds] [factions] [seed] [medium|large] [open|fog] [side: ts, rs or both]
import { readFileSync, writeFileSync } from 'node:fs';
import { buildGameData } from '../src/data/loader';
import { createMatch, step } from '../src/sim/sim';
import type { World } from '../src/sim/world';
import { Core, differ } from './core';

const [secs = '60', factions = '2', seed = '7', mapSize = 'medium', infoMode = 'open', side = 'both'] = process.argv.slice(2);
const data = buildGameData(readFileSync('docs/data/units.csv', 'utf8'), readFileSync('docs/data/weapons.csv', 'utf8'), readFileSync('docs/data/rules.json', 'utf8'));
const config = { mapId: 'generated', mapSize, factions: Number(factions), infoMode, seed: Number(seed), difficulty: 'normal', playerSlot: 0, spectate: true };

// (`WRITE=file`: what `examples/native.rs war file ticks` starts from)
if (process.env.WRITE) { writeFileSync(process.env.WRITE, `${Core.text(data)}\n${Core.text(config)}`); process.exit(0); }

const f64 = new Float64Array(1), u32 = new Uint32Array(f64.buffer);
function digest(w: World): number {
  let h = 2166136261;
  const mix = (v: number): void => { f64[0] = v; h = Math.imul(h ^ u32[0], 16777619); h = Math.imul(h ^ u32[1], 16777619); };
  for (const u of w.aliveUnits) for (const v of [u.id, u.pos.x, u.pos.z, u.hp, u.morale, u.suppression, u.ammo, u.heading, u.turret, u.path.length]) mix(v);
  for (const f of w.factions) { mix(f.p); mix(f.m); }
  mix(w.rngAi.seed); mix(w.rngCombat.seed); mix(w.rngScatter.seed);
  return h >>> 0;
}
const PARTS = ['tick', 'aliveUnits', 'ships', 'factions', 'objectives', 'projectiles', 'planes', 'bombs', 'forts', 'places', 'econ', 'rngCombat', 'rngScatter', 'rngAi', 'hostile', 'pacts', 'result', 'nextId', 'visibleTo', 'lastSeen'];
function compare(w: World, core: Core, max = 40): string[] {
  const b = core.dump() as Record<string, unknown>;
  const out: string[] = [];
  for (const p of PARTS) differ((w as unknown as Record<string, unknown>)[p], b[p], p, out, max);
  return out;
}

const ts = side !== 'rs', rs = side !== 'ts';
const core = rs ? await Core.load(`core/rust/target/wasm32-unknown-unknown/${process.env.PROFILE ?? 'release'}/lw_sim.wasm`) : null;
let t = performance.now();
const m = ts ? createMatch(data, config as never) : null;
const t1 = performance.now();
core?.create(data, config);
console.log(`made: TypeScript ${(t1 - t).toFixed(0)} ms, Rust ${(performance.now() - t1).toFixed(0)} ms`);
if (m && core) { const d = compare(m.world, core); console.log(`at the start: ${d.length} differences`); d.forEach((x) => console.log('  ', x)); if (digest(m.world) !== core.digest()) process.exit(1); }
let a = 0, b = 0;
const n = Number(secs) * 20;
for (let i = 1; i <= n; i++) {
  if (m) { t = performance.now(); step(m); a += performance.now() - t; m.world.fx.length = 0; }
  if (core) { t = performance.now(); try { core.step(); } catch (e) { console.log(`tick ${i}: ${String((e as Error).message)}`, (e as Error).stack?.match(/lw_sim3gen\w+/g)?.slice(0, 6)); process.exit(1); } b += performance.now() - t; }
  if (m && core && (digest(m.world) !== core.digest() || process.env.FULL && i % Number(process.env.FULL) === 0 && compare(m.world, core, 1).length)) { console.log(`tick ${i}: they part`); compare(m.world, core).forEach((x) => console.log('  ', x)); process.exit(1); }
  if (i % 1200 === 0) { console.log(`${i / 20} s: ${m ? m.world.aliveUnits.length : ''} units, TypeScript ${(a / 1200).toFixed(2)}, Rust ${(b / 1200).toFixed(2)} ms/tick, ${core ? core.bytes() / 2 ** 20 : 0} MiB`); a = b = 0; }
}
if (m && core) { const d = compare(m.world, core); console.log(`at the end: ${d.length} differences`); d.forEach((x) => console.log('  ', x)); }
