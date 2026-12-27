// The maps of both cores compared, and the time each takes: core/check.sh map [seeds]
import { generateMap } from '../src/sim/mapgen';
import { Core, differ } from './core';

const core = await Core.load(`core/rust/target/wasm32-unknown-unknown/${process.env.PROFILE ?? 'release'}/lw_sim.wasm`);
let [ts, rs, bad] = [0, 0, 0];
const sizes = ['medium', 'large'] as const;
for (let seed = Number(process.argv[4] ?? 1); seed <= Number(process.argv[2] ?? 6); seed++) for (const factions of process.argv[3] ? [Number(process.argv[3])] : [2, 4]) {
  const opt = { seed, factions, size: sizes[seed % 2] };
  let t = performance.now();
  const a = generateMap(opt);
  ts += performance.now() - t;
  console.log('ts', JSON.stringify(opt), ts | 0);
  t = performance.now();
  core.map(opt);
  rs += performance.now() - t;
  const b = core.mapJson();
  console.log(JSON.stringify(opt), 'total TypeScript', ts.toFixed(0), 'Rust', rs.toFixed(0), 'ms', core.bytes() >> 20, 'MiB');
  const d = differ(a, b);
  if (d.length) { bad++; console.log(JSON.stringify(opt), d.slice(0, 8)); }
}
console.log(`${bad} maps differ; TypeScript ${ts.toFixed(0)} ms, Rust ${rs.toFixed(0)} ms`);
