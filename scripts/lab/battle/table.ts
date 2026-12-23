import type { SideSummary, Summary } from './summary';

/** Plain-text tables of the battle lab. */
export interface Row { readonly name: string; readonly variant: string; readonly s: Summary; readonly z?: number; readonly diff?: number }

const SHORT: Readonly<Record<string, string>> = { infantry: 'rifle', engineer: 'eng', at_gun: 'at', light_tank: 'light', medium_tank: 'medium', heavy_tank: 'heavy', supply_truck: 'truck' };
const pct = (x: number): string => (Number.isNaN(x) ? '-' : (100 * x).toFixed(0));
const num = (x: number, d = 0): string => (Number.isNaN(x) ? '-' : Number.isFinite(x) ? x.toFixed(d) : 'inf');

export const losses = (s: SideSummary): string => Object.entries(s.types).map(([id, t]) => `${SHORT[id] ?? id} ${num(t.killed, 1)}${t.broken >= 0.05 ? `+${num(t.broken, 1)}` : ''}/${num(t.n)}`).join(' ');

interface Column { readonly head: string; readonly left?: boolean; readonly cell: (r: Row) => string }

const COLUMNS: readonly Column[] = [
  { head: 'scenario', left: true, cell: (r) => r.name },
  { head: 'variant', left: true, cell: (r) => r.variant },
  { head: 'cost A/B', cell: (r) => `${num(r.s.a.cost)}/${num(r.s.b.cost)}` },
  { head: 'win% A/B/-', cell: (r) => `${pct(r.s.winA)}/${pct(r.s.winB)}/${pct(r.s.none)}` },
  { head: 't s (q1-q3)', cell: (r) => (Number.isNaN(r.s.t50) ? '-' : `${num(r.s.t50)} (${num(r.s.t25)}-${num(r.s.t75)})`) },
  { head: 'margin', cell: (r) => `${r.s.margin >= 0 ? '+' : ''}${num(r.s.margin, 2)} ±${num(r.s.marginSe, 2)}` },
  { head: 'lost A', cell: (r) => num(r.s.a.lost) },
  { head: 'lost B', cell: (r) => num(r.s.b.lost) },
  { head: 'B/A', cell: (r) => num(r.s.exchange, 2) },
  { head: 'ammo A/B', cell: (r) => `${num(r.s.a.ammo, 1)}/${num(r.s.b.ammo, 1)}` },
  { head: 'mv% foot/veh', cell: (r) => `${pct(r.s.footMoving)}/${pct(r.s.vehMoving)}` },
  { head: 'A out (killed+broken/of)', left: true, cell: (r) => losses(r.s.a) },
  { head: 'B out', left: true, cell: (r) => losses(r.s.b) },
];
const CHANGE: Column = { head: 'change (z)', cell: (r) => (r.z === undefined || r.diff === undefined ? '' : `${r.diff >= 0 ? '+' : ''}${num(r.diff, 2)} (${num(r.z, 1)})${Math.abs(r.z) >= 2.5 ? ' *' : ''}`) };

export function layout(head: readonly string[], rows: readonly (readonly string[])[], left: readonly boolean[]): string {
  const w = head.map((h, i) => Math.max(h.length, ...rows.map((r) => r[i].length)));
  const line = (c: readonly string[]): string => c.map((x, i) => (left[i] ? x.padEnd(w[i]) : x.padStart(w[i]))).join(' | ').trimEnd();
  return [line(head), w.map((n) => '-'.repeat(n)).join('-|-'), ...rows.map(line)].join('\n');
}

export function resultTable(rows: readonly Row[]): string {
  const compared = rows.some((r) => r.variant !== '');
  const cols = COLUMNS.filter((c) => compared || c.head !== 'variant');
  const all = compared ? [...cols.slice(0, 6), CHANGE, ...cols.slice(6)] : cols;
  return layout(all.map((c) => c.head), rows.map((r) => all.map((c) => c.cell(r))), all.map((c) => c.left === true));
}

const SWEEP_METRICS: readonly { readonly name: string; readonly cell: (s: Summary) => string }[] = [
  { name: 'win % A/B', cell: (s) => `${pct(s.winA)}/${pct(s.winB)}` },
  { name: 'margin (share of its money B lost - share A lost)', cell: (s) => num(s.margin, 2) },
  { name: 'seconds to decision (median)', cell: (s) => num(s.t50) },
  { name: 'money exchange B lost / A lost', cell: (s) => num(s.exchange, 2) },
];

/** One small table per metric: scenarios down, the values of the swept key across. */
export function sweepTables(names: readonly string[], values: readonly string[], at: (name: string, value: string) => Summary): string {
  return SWEEP_METRICS.map((m) => `${m.name}\n${layout(['scenario', ...values], names.map((n) => [n, ...values.map((v) => m.cell(at(n, v)))]), [true, ...values.map(() => false)])}`).join('\n\n');
}
