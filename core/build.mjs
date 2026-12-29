// src/sim -> Rust -> wasm: node core/build.mjs [keep]. `keep`: core/rust/src/gen as it is; PROFILE=quick: a build with checks, soon made.
// `coreWasm` is the core for the game (vite.config.ts): built when src/sim, the compiler or the runtime has changed, else as it was built last.
// Needs cargo (rustup.rs) on whatever machine builds the game; who plays it needs nothing.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const RUST = join(ROOT, 'core/rust');
const TARGET = 'wasm32-unknown-unknown';
const FROM = ['src/sim', 'src/data', 'docs/data/rules.json', 'docs/data/units.csv', 'docs/data/weapons.csv', 'tsconfig.json', 'node_modules/typescript/package.json', 'core/compiler', 'core/compile.mjs', 'core/build.mjs', 'core/rust/Cargo.toml', 'core/rust/Cargo.lock', 'core/rust/src/lib.rs', 'core/rust/src/rt',
  'scripts/quickwar/watched.ts', 'scripts/quickwar/probe.ts', 'scripts/lab/record/record.ts', 'scripts/lab/record/recorder.ts'];
const files = (p) => (statSync(p).isDirectory() ? readdirSync(p).sort().flatMap((n) => files(join(p, n))) : [p]);
const run = (cmd, args, cwd, env = {}) => execFileSync(cmd, args, { cwd, stdio: 'inherit', env: { ...process.env, ...env } });

export function build(profile = 'release', keep = false) {
  if (!keep) run(process.execPath, [join(ROOT, 'core/compile.mjs')], ROOT);
  try {
    if (!execFileSync('rustup', ['target', 'list', '--installed'], { encoding: 'utf8' }).includes(TARGET)) run('rustup', ['target', 'add', TARGET], ROOT);
  } catch { /* no rustup: cargo says what is missing */ }
  run('cargo', ['build', '--profile', profile, '--target', TARGET], RUST, { RUSTFLAGS: '-C target-feature=+simd128,+bulk-memory -C link-arg=--export=__stack_pointer' });
  return join(RUST, 'target', TARGET, profile, 'lw_sim.wasm');
}

/** The bytes of the core. `made`: only if it is there already, else null. */
export function coreWasm(made = false) {
  const h = createHash('sha256');
  for (const p of FROM) for (const f of files(join(ROOT, p))) h.update(f.slice(ROOT.length).replaceAll('\\', '/')).update(readFileSync(f));
  const dir = join(ROOT, 'node_modules/.cache/core');
  const kept = join(dir, `${h.digest('hex').slice(0, 16)}.wasm`);
  if (!existsSync(kept)) {
    if (made) return null;
    console.log('[core] the rules have changed: the Rust core is built (about two minutes)');
    const bytes = readFileSync(build());
    mkdirSync(dir, { recursive: true });
    writeFileSync(kept, bytes);
  }
  return readFileSync(kept);
}

if (process.argv[1] === import.meta.filename) build(process.env.PROFILE, process.argv.includes('keep'));
