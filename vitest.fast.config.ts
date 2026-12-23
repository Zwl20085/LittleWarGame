import { readFileSync } from 'node:fs';
import { defineConfig, mergeConfig } from 'vitest/config';
import base from './vite.config';

/**
 * `npm run test:fast`: everything except the files of tests/slowFiles.json (file -> seconds it took when the list
 * was made). A new test file is in the fast run until somebody adds it to the list. `npm run test:full` runs all.
 */
const slow = Object.keys(JSON.parse(readFileSync(new URL('./tests/slowFiles.json', import.meta.url), 'utf8')) as Record<string, number>);

export default mergeConfig(base, defineConfig({ test: { exclude: ['node_modules/**', ...slow.map((f) => `tests/${f}`)], slowTestThreshold: 2000 } }));
