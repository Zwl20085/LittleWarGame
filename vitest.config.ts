import { availableParallelism } from 'node:os';
import { defineConfig, mergeConfig } from 'vitest/config';
import { LongestFirst } from './tests/longestFirst';
import { mapCache } from './tests/mapCache/plugin';
import base from './vite.config';

/** vitest leaves one core idle; on a machine of four or fewer that is a quarter of the work, and its main process does next to nothing. */
const cores = availableParallelism();
const maxForks = Math.max(cores - 1, Math.min(cores, 4));

/** `npm test`, `npx vitest run <file>`: the game's own build settings, maps generated once, the long files first. */
export default mergeConfig(base, defineConfig({
  plugins: [mapCache()],
  test: { environment: 'node', include: ['tests/**/*.test.ts'], poolOptions: { forks: { maxForks, minForks: 1 } }, sequence: { sequencer: LongestFirst } },
} as never));
