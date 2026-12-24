import { existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { compareWars } from './compare';
import { compareHtml, reportHtml, type WarSet } from './html';
import { diffCsv, diffText, tableCsv, tableText } from './print';
import { RECORD_VERSION, type WarRecord } from './record';
import { tablesOf } from './tables';

/** Where records go when --out names no folder: beside the other measurements, outside git. */
export const OUT_ROOT = '.probe/6.0/war';
/** Groups for --show, beside single table ids. */
const GROUPS: Readonly<Record<string, RegExp>> = { curves: /^t[A-Z]/, sides: /^s[A-Z]/, all: /./ };
const DEFAULT = ['casualty', 'class'];

export interface Shown { readonly ids: readonly string[]; readonly side: number | null }

/** --show a,b and --side n. Without --show: the casualty matrix and the table per class. */
export function shownOf(opts: ReadonlyMap<string, readonly string[]>): Shown {
  const ids = (opts.get('show') ?? []).flatMap((s) => s.split(',')).map((s) => s.trim()).filter(Boolean);
  const side = opts.get('side')?.at(-1);
  if (side !== undefined && !/^\d$/.test(side)) throw new Error(`--side takes a side's number (0, 1, ...), not "${side}"`);
  return { ids: ids.length ? ids : DEFAULT, side: side === undefined ? null : Number(side) };
}

const wanted = <T>(ts: readonly T[], id: (t: T) => string, s: Shown): T[] => {
  const have = ts.map(id);
  for (const x of s.ids) if (!GROUPS[x] && !have.includes(x)) throw new Error(`--show: no table "${x}" (${[...new Set([...have.filter((h) => !/^[ts][A-Z]/.test(h)), ...Object.keys(GROUPS)])].join(', ')}, or one curve: ${have.filter((h) => /^[ts][A-Z]/.test(h)).join(', ')})`);
  return ts.filter((t) => s.ids.some((x) => x === id(t) || GROUPS[x]?.test(id(t))));
};

export function warText(sets: readonly WarSet[], s: Shown): string {
  return sets.flatMap((v) => wanted(tablesOf(v.rs, s.side), (t) => t.id, s).map((t) => `${sets.length > 1 ? `[${v.name}] ` : ''}${s.side === null ? '' : `side ${s.side}, `}${tableText(t, v.rs.length > 1)}`)).join('\n\n');
}

export function compareText(a: WarSet, b: WarSet, s: Shown): string {
  return wanted(compareWars(a.rs, b.rs, s.side), (t) => t.table.id, s).map((t) => diffText(t, a.name, b.name, a.rs.length, b.rs.length)).join('\n\n');
}

const slug = (s: string): string => s.replace(/[^\w.=-]+/g, '_').slice(0, 60) || 'war';
const stamp = (): string => new Date().toISOString().replace(/[-:]/g, '').replace('T', '-').slice(0, 15);
export const outDir = (root: string | undefined, name: string): string => root ?? join(OUT_ROOT, `${slug(name)}-${stamp()}`);

function writeCompare(dir: string, a: WarSet, b: WarSet): void {
  mkdirSync(join(dir, 'csv'), { recursive: true });
  for (const t of compareWars(a.rs, b.rs)) if (t.rows.length) writeFileSync(join(dir, 'csv', `${t.table.id}.csv`), diffCsv(t));
  writeFileSync(join(dir, 'compare.html'), compareHtml(a, b));
}

/**
 * Writes records.json (the raw records: what `compare` reads), a CSV folder per variant (whole war, and side0 ...), report.html,
 * and for every further variant a comparison with the first.
 */
export function writeWars(dir: string, title: string, sets: readonly WarSet[]): void {
  mkdirSync(dir, { recursive: true });
  writeFileSync(join(dir, 'records.json'), JSON.stringify({ v: RECORD_VERSION, title, variants: sets }));
  sets.forEach((s, k) => {
    const base = join(dir, sets.length > 1 ? `csv-${k}-${slug(s.name)}` : 'csv');
    const sides = Math.max(...s.rs.map((r) => r.sides));
    for (const side of [null, ...Array.from({ length: sides }, (_, i) => i)]) {
      const d = side === null ? base : join(base, `side${side}`);
      mkdirSync(d, { recursive: true });
      for (const t of tablesOf(s.rs, side)) if (t.rows.length) writeFileSync(join(d, `${t.id}.csv`), tableCsv(t));
    }
    if (k > 0) writeCompare(join(dir, `compare-${k}-${slug(s.name)}`), sets[0], s);
  });
  writeFileSync(join(dir, 'report.html'), reportHtml(title, sets));
}

/** A run to compare: its folder or its records.json, with "#k" for its k-th variant (0: the first). */
export function readWars(arg: string): WarSet {
  const [path, k = '0'] = arg.split('#');
  if (!existsSync(path)) throw new Error(`no run at "${path}"`);
  const file = statSync(path).isDirectory() ? join(path, 'records.json') : path;
  const o = JSON.parse(readFileSync(file, 'utf8')) as { v: number; variants: { name: string; rs: WarRecord[] }[] };
  if (o.v !== RECORD_VERSION) throw new Error(`${file}: record version ${o.v}, this lab reads ${RECORD_VERSION}`);
  const set = o.variants[Number(k)];
  if (!set) throw new Error(`${file} has ${o.variants.length} variants, not #${k}`);
  return set;
}

/** `compare A B [--show ..] [--side n] [--out DIR]`: two earlier runs side by side. */
export function compareRuns(words: readonly string[], opts: ReadonlyMap<string, readonly string[]>): string {
  if (words.length !== 2) throw new Error('compare takes two runs: folders written by earlier runs (or their records.json, "#1" for a variant)');
  const read = words.map(readWars);
  const [a, b] = read.map((s, i) => (read[0].name === read[1].name ? { ...s, name: `${s.name} (${words[i].replace(/\/(records\.json)?(#\d+)?$/, '').split('/').at(-1)})` } : s));
  const dir = outDir(opts.get('out')?.at(-1), 'compare');
  writeCompare(dir, a, b);
  return `${compareText(a, b, shownOf(opts))}\n\nwritten: ${dir}/compare.html, ${dir}/csv/`;
}
