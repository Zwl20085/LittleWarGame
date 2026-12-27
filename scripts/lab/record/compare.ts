import { tablesOf, type Table } from './tables';
import type { WarRecord } from './record';

/** One cell of two sets of runs. `noise`: the difference is within what the seeds (or, for one seed, counting) would give; null: one seed and no way to tell. */
export interface Diff { readonly a: number; readonly b: number; readonly sa: number; readonly sb: number; readonly d: number; readonly noise: boolean | null }
export interface DiffRow { readonly key: readonly string[]; readonly cells: readonly Diff[] }
export interface DiffTable { readonly table: Table; readonly rows: readonly DiffRow[] }

/** Two-sided 95 % Student t by degrees of freedom. */
const T95 = [NaN, 12.71, 4.3, 3.18, 2.78, 2.57, 2.45, 2.36, 2.31, 2.26, 2.23];
const t95 = (df: number): number => T95[Math.max(1, Math.floor(df))] ?? 2.1;

export function diff(a: readonly number[], b: readonly number[], count: boolean): Diff {
  const fin = (v: readonly number[]): number[] => v.filter(Number.isFinite);
  const [x, y] = [fin(a), fin(b)];
  const mean = (v: readonly number[]): number => (v.length ? v.reduce((n, k) => n + k, 0) / v.length : NaN);
  const [ma, mb] = [mean(x), mean(y)];
  // Spread between seeds; a count's is at least its own square root.
  const sd = (v: readonly number[], m: number): number => {
    const s = v.length > 1 ? Math.sqrt(v.reduce((n, k) => n + (k - m) ** 2, 0) / (v.length - 1)) : NaN;
    return count ? Math.max(Number.isNaN(s) ? 0 : s, Math.sqrt(Math.max(0, m))) : s;
  };
  const [sa, sb] = [sd(x, ma), sd(y, mb)];
  const se = Math.sqrt(sa ** 2 / x.length + sb ** 2 / y.length);
  const d = mb - ma;
  const df = x.length + y.length - 2;
  const noise = Number.isNaN(d) ? null : d === 0 ? true : Number.isNaN(se) ? null : Math.abs(d) <= (df > 0 ? t95(df) : 2) * se;
  return { a: ma, b: mb, sa, sb, d, noise };
}

/** Every table of `a` beside `b`: the mean of the runs' own values, their spread, the difference. */
export function compareWars(a: readonly WarRecord[], b: readonly WarRecord[], side: number | null = null): DiffTable[] {
  const [ta, tb] = [a.map((r) => tablesOf([r], side)), b.map((r) => tablesOf([r], side))];
  return tablesOf([...a, ...b], side).map((shape) => {
    const find = (ts: readonly Table[][]): ((row: string, col: string) => number[]) => {
      const maps = ts.map((t) => {
        const x = t.find((y) => y.id === shape.id);
        const m = new Map<string, number>();
        x?.rows.forEach((r) => r.cells.forEach((v, i) => m.set(`${r.key.join('|')}#${x.cols[i].key}`, v)));
        return m;
      });
      const sums = new Set(shape.cols.filter((c) => c.sum).map((c) => c.key));
      return (row, c) => maps.map((m) => m.get(`${row}#${c}`) ?? (sums.has(c) ? 0 : NaN));
    };
    const [fa, fb] = [find(ta), find(tb)];
    return {
      table: shape,
      rows: shape.rows.map((r) => ({ key: r.key, cells: shape.cols.map((c) => diff(fa(r.key.join('|'), c.key), fb(r.key.join('|'), c.key), !!c.sum && !DAMAGE.has(shape.id) && !DAMAGE.has(c.key))) })),
    };
  });
}

/** Sums of hit points and money: not counts of units, so a square root says nothing about their noise. */
const DAMAGE: ReadonlySet<string> = new Set(['damage', 'taken', 'dmg', 'costLost', 'costKilled', 'tDamage', 'sDamage']);
