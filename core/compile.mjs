// Runs core/compiler: node core/compile.mjs (from the root of the repository).
import { build } from 'esbuild';
await build({ entryPoints: ['core/compiler/main.ts'], bundle: true, platform: 'node', format: 'esm', external: ['typescript'], outfile: 'node_modules/.cache/core-compiler.mjs', logLevel: 'error' });
await import(`${process.cwd()}/node_modules/.cache/core-compiler.mjs`);
