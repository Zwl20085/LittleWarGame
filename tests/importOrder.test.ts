import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, relative, resolve, sep } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

/**
 * Import-cycle guard. A production bundle evaluates the modules of an import cycle in an order
 * set by whichever member is reached first, which shifts when unrelated files change. A module
 * of a cycle that reads another member's binding while being evaluated (a top-level call or
 * constant built from an import) then throws "Cannot access 'X' before initialization" at page
 * load (2026-12-08: crownAtlas.ts read IMPOSTOR at top level, cycle impostor -> vegMaterial ->
 * crownAtlas -> impostor). Here every module of every value-import cycle under src/sim and
 * src/render is imported first, on its own, from a fresh module registry: any such read fails.
 */

const ROOT = resolve(__dirname, '..');
const SRC = join(ROOT, 'src');

function sources(dir: string, out: string[] = []): string[] {
  for (const f of readdirSync(dir)) {
    const p = join(dir, f);
    if (statSync(p).isDirectory()) sources(p, out);
    else if (f.endsWith('.ts') && !f.endsWith('.d.ts') && !f.endsWith('.worker.ts')) out.push(p);
  }
  return out;
}

/** Value imports (not `import type`, not all-`type` name lists) between files under src. */
function importGraph(): Map<string, string[]> {
  const re = /^\s*(?:import|export)\s+(?!type\b)(?:[^'"]*?from\s+)?['"]([^'"]+)['"]/gm;
  const g = new Map<string, string[]>();
  for (const f of sources(SRC)) {
    const deps: string[] = [];
    for (const m of readFileSync(f, 'utf8').matchAll(re)) {
      if (!m[1].startsWith('.')) continue;
      const names = /\{([^}]*)\}/.exec(m[0]);
      if (names && names[1].split(',').every((n) => n.trim() === '' || n.trim().startsWith('type '))) continue;
      const p = resolve(dirname(f), m[1]);
      const hit = [`${p}.ts`, join(p, 'index.ts')].find((c) => existsSync(c));
      if (hit) deps.push(hit);
    }
    g.set(f, deps);
  }
  return g;
}

/** Members of the strongly connected components with more than one module (Tarjan). */
function cycleMembers(g: Map<string, string[]>): string[] {
  let n = 0;
  const index = new Map<string, number>();
  const low = new Map<string, number>();
  const stack: string[] = [];
  const on = new Set<string>();
  const out: string[] = [];
  const visit = (v: string): void => {
    index.set(v, n);
    low.set(v, n++);
    stack.push(v);
    on.add(v);
    for (const w of g.get(v) ?? []) {
      if (!g.has(w)) continue;
      if (!index.has(w)) { visit(w); low.set(v, Math.min(low.get(v)!, low.get(w)!)); } else if (on.has(w)) low.set(v, Math.min(low.get(v)!, index.get(w)!));
    }
    if (low.get(v) !== index.get(v)) return;
    const comp: string[] = [];
    let w: string;
    do { w = stack.pop()!; on.delete(w); comp.push(w); } while (w !== v);
    if (comp.length > 1) out.push(...comp);
  };
  for (const v of g.keys()) if (!index.has(v)) visit(v);
  return out;
}

const scoped = (f: string): boolean => {
  const r = relative(SRC, f).split(sep).join('/');
  return r.startsWith('sim/') || r.startsWith('render/');
};

describe('import cycles', () => {
  const members = cycleMembers(importGraph()).filter(scoped).sort();

  it('finds the cycles it guards (sanity)', () => {
    expect(members.length).toBeGreaterThan(0);
  });

  it('every module of a cycle evaluates when it is the first one imported', async () => {
    const failed: string[] = [];
    for (const f of members) {
      vi.resetModules();
      try {
        await import(/* @vite-ignore */ f);
      } catch (e) {
        failed.push(`${relative(ROOT, f)}: ${e instanceof Error ? e.message : String(e)}`);
      }
    }
    expect(failed).toEqual([]);
  }, 240000);
});
