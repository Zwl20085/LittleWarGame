// Bundles and runs scripts/lab/trace/pacts.ts (see there): a war of three or four sides, with or without pacts. Many minutes of wall time.
import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, '../../..');
const dir = resolve(ROOT, 'node_modules/.cache/lwg-lab');
mkdirSync(dir, { recursive: true });
const outfile = resolve(dir, `pacts-${process.pid}.mjs`);
await build({ entryPoints: [resolve(HERE, 'pacts.ts')], bundle: true, platform: 'node', format: 'esm', outfile, logLevel: 'error', banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
spawn(process.execPath, [outfile, ...process.argv.slice(2)], { stdio: 'inherit', cwd: ROOT }).on('exit', (c) => process.exit(c ?? 1));
