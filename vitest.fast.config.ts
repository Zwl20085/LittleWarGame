import { defineConfig, mergeConfig } from 'vitest/config';
import { slowFiles } from './tests/longestFirst';
import base from './vitest.config';

/**
 * `npm run test:fast`: everything except the files of tests/slowFiles.json (those of 10 s and more when the list was made).
 * A new test file is in the fast run until somebody adds it to the list. `npm run test:full` runs all.
 */
export default mergeConfig(base, defineConfig({ test: { exclude: ['node_modules/**', ...Object.keys(slowFiles).map((f) => `tests/${f}`)], slowTestThreshold: 2000 } }));
