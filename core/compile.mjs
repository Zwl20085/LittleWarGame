// Runs core/compiler: node core/compile.mjs (from the root of the repository).
import { build } from 'esbuild';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
const made = resolve('node_modules/.cache/core-compiler.mjs');
await build({ entryPoints: ['core/compiler/main.ts'], bundle: true, platform: 'node', format: 'esm', external: ['typescript'], outfile: made, logLevel: 'error' });
await import(pathToFileURL(made).href);
