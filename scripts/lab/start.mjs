// Starts a lab tool: bundles its TypeScript entry with esbuild (about 0.1 s; esbuild comes with vite) and
// runs it. The module `lab-tables` is written here: every exported UPPER_CASE object of src/sim and
// src/data, so a new switch or table can be used with --set the moment it is exported.
//   node scripts/lab/start.mjs <run|sweep|list> ...     the lab (scripts/lab/main.ts): short experiments only
//   node scripts/lab/start.mjs production ...           the production cells (scripts/lab/production)
//   node scripts/lab/start.mjs quickwar ...             whole wars at reduced size (scripts/quickwar)
//   node scripts/lab/start.mjs release-check ...        the ONE long run, before a release only (npm run release:check)
// (`battle run|sweep` still works: the old name of the lab.)
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const LAB = 'scripts/lab/main.ts';
const QUICKWAR = 'scripts/quickwar/main.ts';
/**
 * Tool -> its entry and the words put before the caller's arguments.
 * release-check is the only long run of the project and no lab command starts it. For now it is the whole-war
 * gate (quickwar `full`: five shipped games to 3000 s). To be merged into it, so that they stop being separate
 * long runs: scripts/soak.ts, scripts/lab30/anomaly.ts, scripts/challenge.ts and scripts/perf.ts.
 */
const ENTRY = {
  run: [LAB, ['run']], sweep: [LAB, ['sweep']], list: [LAB, ['list']],
  production: ['scripts/lab/production/main.ts', []],
  quickwar: [QUICKWAR, []],
  'release-check': [QUICKWAR, ['full', '--core', 'rust']],
};
const TABLE_RE = /^export const ([A-Z][A-Z0-9_]*)\b[^=\n]*= (?:Object\.freeze\()?\{/gm;

function tablesModule() {
  const found = new Map();
  for (const dir of ['src/sim', 'src/sim/groups', 'src/data']) { // (groups: the battle groups' tables)
    for (const f of readdirSync(resolve(ROOT, dir)).filter((x) => x.endsWith('.ts')).sort()) {
      for (const [, name] of readFileSync(resolve(ROOT, dir, f), 'utf8').matchAll(TABLE_RE)) {
        if (found.has(name)) throw new Error(`table ${name} is exported by both ${found.get(name)} and ${dir}/${f}: rename one`);
        found.set(name, `${dir}/${f}`);
      }
    }
  }
  const lines = [...found].map(([name, f]) => `import { ${name} } from ${JSON.stringify(resolve(ROOT, f).replaceAll('\\', '/'))};`);
  return `${lines.join('\n')}\nexport const TABLES = { ${[...found.keys()].join(', ')} };`;
}

const argv = process.argv.slice(2);
if (argv[0] === 'battle') argv.shift();
const [tool, ...rest] = argv;
if (!Object.hasOwn(ENTRY, tool ?? '')) throw new Error(`unknown lab tool "${tool}" (${Object.keys(ENTRY).join(', ')})`);
const [entry, first] = ENTRY[tool];
const args = [...first, ...rest];
const dir = resolve(ROOT, 'node_modules/.cache/lwg-lab');
mkdirSync(dir, { recursive: true });
const outfile = resolve(dir, `${tool}-${process.pid}.mjs`);
await build({
  entryPoints: [resolve(ROOT, entry)], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: 'inline', logLevel: 'error',
  plugins: [{
    name: 'lab-tables',
    setup(b) {
      b.onResolve({ filter: /^lab-tables$/ }, () => ({ path: 'lab-tables', namespace: 'lab' }));
      b.onLoad({ filter: /.*/, namespace: 'lab' }, () => ({ contents: tablesModule(), loader: 'js', resolveDir: ROOT }));
    },
  }],
});
const child = spawn(process.execPath, ['--enable-source-maps', outfile, ...args], { cwd: ROOT, stdio: 'inherit' });
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, () => child.kill(sig));
child.on('exit', (code) => {
  rmSync(outfile, { force: true });
  process.exitCode = code ?? 1;
});
