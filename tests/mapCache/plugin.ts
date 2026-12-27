import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, rmSync, statSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { normalizePath, type Plugin } from 'vite';

/**
 * MAPS ARE GENERATED ONCE (tests only; the game never loads this). Drawing a map and its terrain takes 4-10 s and was most of
 * what the slow tests did, the same maps again and again. The tests share them on disk:
 *
 *   node_modules/.cache/little-war-maps/<source>/<key>
 *
 * `source` is the text of every file the generation is made of, as it was LOADED (each file tells its own hash, so an edit
 * during a run or in watch mode never puts a map under the wrong name); the key (store.ts) covers the options and every
 * exported table, so a test that turns a switch gets its own map. Every caller gets a copy of its own. A test OF the
 * generation (same seed, same map) says so with `freshMaps` (store.ts). `LWG_MAP_CACHE=off` generates everything.
 *
 * This plugin appends the hooks to the source as vitest loads it; nothing of it is in src. (Paths with `/`, as vite has them on Windows too.)
 */
const ROOT = normalizePath(resolve(dirname(fileURLToPath(import.meta.url)), '../..'));
const SIM = `${ROOT}/src/sim`;
const STORE = `${ROOT}/tests/mapCache/store.ts`;
const BASE = `${ROOT}/node_modules/.cache/little-war-maps`;
const KEEP_MS = 2 * 60 * 60 * 1000;
const IMPORT_RE = /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*'(\.[^']+)'/gm;
const hash = (text: string): string => createHash('sha256').update(text).digest('hex');

/** `entry` and every file it imports, sorted. */
function sourcesOf(entry: string): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
      const at = normalizePath(resolve(dirname(file), spec));
      visit(existsSync(`${at}.ts`) ? `${at}.ts` : at);
    }
  };
  visit(entry);
  return [...seen].sort();
}

/** `find` must be there exactly once: a rename in src must fail here, not switch the cache off unseen. */
function replaceOnce(code: string, find: string, by: string): string {
  if (code.split(find).length !== 2) throw new Error(`tests/mapCache/plugin.ts: '${find}' is not in the source exactly once; adapt the hook`);
  return code.replace(find, by);
}

/** Maps of other source go once no run has used them for two hours (store.ts marks the use). */
function sweep(): void {
  if (!existsSync(BASE)) return;
  for (const d of readdirSync(BASE)) {
    try {
      if (Date.now() - statSync(join(BASE, d)).mtimeMs > KEEP_MS) rmSync(join(BASE, d), { recursive: true, force: true });
    } catch { /* in use: next time */ }
  }
}

export function mapCache(): Plugin[] {
  if (process.env.LWG_MAP_CACHE === 'off') return [];
  sweep();
  process.env.LWG_MAP_CACHE_DIR = BASE;
  process.env.LWG_MAP_CACHE_FORMAT = `${process.version} ${process.arch} ${hash(readFileSync(STORE, 'utf8'))}`;

  const store = JSON.stringify(STORE);
  const terrain = sourcesOf(`${SIM}/terrain.ts`);
  const map = [...new Set([...sourcesOf(`${SIM}/mapgen.ts`), ...terrain])].sort();
  /** The modules `files`, by name, for the hook that needs their tables. */
  const modules = (files: string[]): { imports: string; list: string } => ({
    imports: files.map((f, i) => `import * as __m${i} from ${JSON.stringify(f)};`).join('\n'),
    list: `() => ({ ${files.map((f, i) => `${JSON.stringify(basename(f))}: __m${i}`).join(', ')} })`,
  });
  const hooks: Record<string, (code: string) => string> = {
    'mapgen.ts': (c) => `${replaceOnce(c, 'export function generateMap(', 'function __generate(')}
import { cachedMap as __cachedMap } from ${store};
${modules(map).imports}
const __modules = ${modules(map).list};
export function generateMap(opt) { return __cachedMap(opt, __generate, __modules); }
`,
    'terrain.ts': (c) => `${c}
import { hookTerrain as __hookTerrain } from ${store};
${modules(terrain).imports}
__hookTerrain(Terrain, ${modules(terrain).list});
`,
    'countryside.ts': (c) => `${c}
import { hookRural as __hookRural } from ${store};
__hookRural({ statsOf, wornOf, lanesOf, siteOf });
`,
  };
  return [{
    name: 'lwg-test-map-cache',
    enforce: 'pre',
    transform(code, id) {
      const [path, query] = id.split('?');
      const file = normalizePath(path);
      if (query || !map.includes(file)) return null;
      const name = basename(file);
      return { code: `${hooks[name]?.(code) ?? code}
import { noteSource as __noteSource } from ${store};
__noteSource(${JSON.stringify(name)}, ${JSON.stringify(hash(code))});
`, map: null };
    },
  }];
}
