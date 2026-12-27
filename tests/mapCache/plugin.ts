import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import type { Plugin } from 'vite';

/**
 * MAPS ARE GENERATED ONCE (tests only; the game never loads this). Drawing a map and its terrain takes 4-10 s and was most of
 * what the slow tests did, the same maps again and again. The tests share them on disk:
 *
 *   node_modules/.cache/little-war-maps/<fingerprint>/<key>
 *
 * `fingerprint` covers the text of every source file mapgen.ts and terrain.ts import, so a change to any of them starts an
 * empty cache; the key (store.ts) covers the options and every exported table, so a test that turns a switch gets its own map.
 * Every caller gets a copy of its own. A test OF the generation (same seed, same map) says so with `freshMaps` (store.ts).
 * `LWG_MAP_CACHE=off` generates everything.
 *
 * This plugin appends the hooks to three modules as vitest loads them; nothing of it is in src.
 */
const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '../..');
const SIM = join(ROOT, 'src/sim');
const STORE = join(ROOT, 'tests/mapCache/store.ts');
const IMPORT_RE = /^\s*(?:import|export)\s+(?!type\b)[^;]*?\bfrom\s*'(\.[^']+)'/gm;

/** The files the generation is made of: mapgen.ts, terrain.ts and what they import, sorted. */
export function mapSources(): string[] {
  const seen = new Set<string>();
  const visit = (file: string): void => {
    if (seen.has(file)) return;
    seen.add(file);
    for (const [, spec] of readFileSync(file, 'utf8').matchAll(IMPORT_RE)) {
      const at = resolve(dirname(file), spec);
      visit(existsSync(`${at}.ts`) ? `${at}.ts` : at);
    }
  };
  visit(join(SIM, 'mapgen.ts'));
  visit(join(SIM, 'terrain.ts'));
  return [...seen].sort();
}

function fingerprint(files: readonly string[]): string {
  const h = createHash('sha256').update(`${process.version} ${process.arch}`);
  for (const f of [...files, STORE]) h.update(`\0${basename(f)}\0`).update(readFileSync(f));
  return h.digest('hex').slice(0, 16);
}

/** `find` must be there exactly once: a rename in src must fail here, not switch the cache off unseen. */
function replaceOnce(code: string, find: string, by: string): string {
  if (code.split(find).length !== 2) throw new Error(`tests/mapCache/plugin.ts: '${find}' is not in the source exactly once; adapt the hook`);
  return code.replace(find, by);
}

export function mapCache(): Plugin[] {
  if (process.env.LWG_MAP_CACHE === 'off') return [];
  const files = mapSources();
  const base = join(ROOT, 'node_modules/.cache/little-war-maps');
  const dir = join(base, fingerprint(files));
  if (existsSync(base)) for (const old of readdirSync(base)) if (join(base, old) !== dir) rmSync(join(base, old), { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  process.env.LWG_MAP_CACHE_DIR = dir;

  const store = JSON.stringify(STORE);
  const tables = files.map((f, i) => `import * as __t${i} from ${JSON.stringify(f)};`).join('\n');
  const hooks: Record<string, (code: string) => string> = {
    'mapgen.ts': (c) => `${replaceOnce(c, 'export function generateMap(', 'function __generate(')}
import { cachedMap as __cachedMap, setTables as __setTables } from ${store};
${tables}
__setTables(() => [${files.map((_, i) => `__t${i}`).join(', ')}]);
export function generateMap(opt) { return __cachedMap(opt, __generate); }
`,
    'terrain.ts': (c) => `${c}
import { hookTerrain as __hookTerrain } from ${store};
__hookTerrain(Terrain);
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
      const [file, query] = id.split('?');
      if (query || dirname(file) !== SIM) return null;
      const hook = hooks[basename(file)];
      return hook ? { code: hook(code), map: null } : null;
    },
  }];
}
