// Bundles the battle pack into ONE file for another computer: node scripts/battlepack/pack.mjs [OUT.mjs] [--build NAME]
import { execFileSync } from 'node:child_process';
import { readFileSync, statSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const argv = process.argv.slice(2);
const b = argv.indexOf('--build');
let name = b >= 0 ? argv.splice(b, 2)[1] : '';
if (!name) name = execFileSync('git', ['rev-parse', '--short', 'HEAD'], { cwd: ROOT }).toString().trim();
const outfile = resolve(argv[0] ?? 'littlewar-battles.mjs');
const text = (f) => JSON.stringify(readFileSync(resolve(ROOT, 'docs/data', f), 'utf8'));
await build({
  entryPoints: [resolve(ROOT, 'scripts/battlepack/main.ts')], outfile, bundle: true, platform: 'node', format: 'esm', target: 'node20', minifySyntax: true, minifyWhitespace: true, logLevel: 'error',
  define: { UNITS_CSV: text('units.csv'), WEAPONS_CSV: text('weapons.csv'), RULES_JSON: text('rules.json'), BUILD: JSON.stringify(name) },
});
console.log(`${outfile} ${Math.round(statSync(outfile).size / 1024)} KB, build ${name}`);
