import { layout } from '../core/table';
import type { Diff, DiffTable } from './compare';
import type { Col, Table } from './tables';

/** Terminal and CSV text of the record tables. Class and weapon ids as in units.csv and weapons.csv. */
export function fmt(c: Col, x: number, mean = false): string {
  if (Number.isNaN(x)) return '-';
  if (!Number.isFinite(x)) return 'inf';
  if (c.pct) return (100 * x).toFixed(c.d);
  return x.toFixed(c.sum && mean && Math.abs(x) < 100 ? Math.max(1, c.d) : c.d);
}

const dot = (t: Table, s: string): string => (t.heat && Number(s) === 0 ? '.' : s);

/** `mean`: the numbers are means of several wars, so counts get a decimal. */
export function tableText(t: Table, mean = false): string {
  const rows = t.rows.map((r) => [...r.key, ...r.cells.map((x, i) => dot(t, fmt(t.cols[i], x, mean)))]);
  return `${t.en}${mean ? ' (mean per war)' : ''}\n${layout([...t.keys, ...t.cols.map((c) => c.en)], rows, [...t.keys.map(() => true), ...t.cols.map(() => false)])}`;
}

/** `*`: beyond the noise of the seeds; `?`: one seed, cannot tell. */
export const mark = (d: Diff): string => (Number.isNaN(d.d) || d.d === 0 ? '' : d.noise === null ? '?' : d.noise ? '' : '*');

export function diffText(t: DiffTable, a: string, b: string, nA: number, nB: number): string {
  const cell = (d: Diff, c: Col): string => (d.a === d.b && (d.a === 0 || Number.isNaN(d.a)) ? '.' : `${fmt(c, d.a, nA > 1)}>${fmt(c, d.b, nB > 1)}${mark(d)}`);
  const rows = t.rows.map((r) => [...r.key, ...r.cells.map((d, i) => cell(d, t.table.cols[i]))]);
  return `${t.table.en}: ${a} (${nA} wars) > ${b} (${nB} wars); * beyond noise, ? one seed and no way to tell\n${layout([...t.table.keys, ...t.table.cols.map((c) => c.en)], rows, [...t.table.keys.map(() => true), ...t.table.cols.map(() => false)])}`;
}

const cell = (s: string): string => (/[",\n]/.test(s) ? `"${s.replaceAll('"', '""')}"` : s);
const n = (x: number): string => (Number.isFinite(x) ? String(Number(x.toPrecision(6))) : '');
const line = (v: readonly string[]): string => v.map(cell).join(',');
/** Shares are written as 0..1. Two keys of one kind (attacker and victim class) are numbered. */
const heads = (t: Table): string[] => t.keys.map((k, i) => (t.keys.indexOf(k) === i ? k : `${k}${i + 1}`));

export const tableCsv = (t: Table): string => `${[line([...heads(t), ...t.cols.map((c) => c.key)]), ...t.rows.map((r) => line([...r.key, ...r.cells.map(n)]))].join('\n')}\n`;

export function diffCsv(t: DiffTable): string {
  const rows = t.rows.flatMap((r) => r.cells.map((d, i) => line([...r.key, t.table.cols[i].key, n(d.a), n(d.sa), n(d.b), n(d.sb), n(d.d), d.noise === null ? '' : d.noise ? 'within' : 'beyond'])));
  return `${[line([...heads(t.table), 'column', 'a', 'a_sd', 'b', 'b_sd', 'difference', 'noise']), ...rows].join('\n')}\n`;
}
