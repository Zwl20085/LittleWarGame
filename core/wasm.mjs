// The Rust core for the game (vite.config.ts): built when src/sim, the compiler or the runtime has changed, else as it was built last.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join, resolve } from 'node:path';

const ROOT = resolve(import.meta.dirname, '..');
const FROM = ['src/sim', 'src/data', 'core/compiler', 'core/build.sh', 'core/rust/Cargo.toml', 'core/rust/Cargo.lock', 'core/rust/src/lib.rs', 'core/rust/src/rt'];
const files = (p) => (statSync(p).isDirectory() ? readdirSync(p).sort().flatMap((n) => files(join(p, n))) : [p]);

/** The bytes of the core. */
export function coreWasm() {
  const h = createHash('sha256');
  for (const p of FROM) for (const f of files(join(ROOT, p))) h.update(f.slice(ROOT.length)).update(readFileSync(f));
  const dir = join(ROOT, 'node_modules/.cache/core');
  const kept = join(dir, `${h.digest('hex').slice(0, 16)}.wasm`);
  if (!existsSync(kept)) {
    console.log('[core] the rules have changed: the Rust core is built (about two minutes)');
    execFileSync(join(ROOT, 'core/build.sh'), { cwd: ROOT, stdio: 'inherit', env: { ...process.env, PROFILE: 'release' } });
    mkdirSync(dir, { recursive: true });
    writeFileSync(kept, readFileSync(join(ROOT, 'core/rust/target/wasm32-unknown-unknown/release/lw_sim.wasm')));
  }
  return readFileSync(kept);
}
