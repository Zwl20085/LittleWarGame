// npm run core:check -- src/sim as Rust: translated, built (with checks) and compared with the TypeScript core tick by tick, in two wars at once.
import { build as bundle } from 'esbuild';
import { spawn } from 'node:child_process';
import { build } from './build.mjs';

build('quick');
const at = 'node_modules/.cache/core-checkwar.mjs';
await bundle({ entryPoints: ['core/checkwar.ts'], bundle: true, platform: 'node', format: 'esm', outfile: at, logLevel: 'error' });
const WARS = [
  { args: ['150', '2', '9'], env: { SNAP: '5', PLAYER: '3' } },
  { args: ['60', '4', '5', 'medium', 'fog'], env: { SNAP: '7', PLAYER: '4', APART: '1', WATCH: '1' } },
];
const ends = await Promise.all(WARS.map(({ args, env }) => new Promise((done) => {
  const p = spawn(process.execPath, ['--stack-size=4000', at, ...args], { stdio: 'inherit', env: { ...process.env, PROFILE: 'quick', ...env } });
  p.on('exit', done);
})));
process.exit(ends.some((x) => x !== 0) ? 1 : 0);
