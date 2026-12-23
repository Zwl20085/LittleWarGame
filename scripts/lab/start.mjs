// Starts a lab tool: bundles its TypeScript entry with esbuild (about 0.1 s; esbuild comes with vite) and
// runs it. The module `lab-tables` is written here: every exported UPPER_CASE object of src/sim and
// src/data, so a new switch or table can be used with --set the moment it is exported.
//   node scripts/lab/start.mjs battle run|sweep ...      node scripts/lab/start.mjs quickwar ...
import { spawn } from 'node:child_process';
import { mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const ENTRY = { battle: 'scripts/lab/battle/main.ts', quickwar: 'scripts/quickwar/main.ts' };
const TABLE_RE = /^export const ([A-Z][A-Z0-9_]*)\b[^=\n]*= (?:Object\.freeze\()?\{/gm;

function tablesModule() {
  const found = new Map();
  for (const dir of ['src/sim', 'src/data']) {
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

const [tool, ...args] = process.argv.slice(2);
if (!ENTRY[tool]) throw new Error(`unknown lab tool "${tool}"`);
const dir = resolve(ROOT, 'node_modules/.cache/lwg-lab');
mkdirSync(dir, { recursive: true });
const outfile = resolve(dir, `${tool}-${process.pid}.mjs`);
await build({
  entryPoints: [resolve(ROOT, ENTRY[tool])], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', sourcemap: 'inline', logLevel: 'error',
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
