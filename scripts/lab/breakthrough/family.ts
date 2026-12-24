import type { Family, FamilyRow } from '../core/family';
import { layout, num } from '../core/table';
import { writeReport } from './report';
import { runDrill, type BtResult } from './run';
import { parseScenario, type Scenario } from './scenario';

/** Family "breakthrough": one local attack up a ladder of rungs, with the drill's sensors (run.ts) and its report (report.ts). */
const fin = (v: number[]): number[] => v.filter((x) => Number.isFinite(x));
const avg = (v: number[]): number => { const f = fin(v); return f.length ? f.reduce((a, b) => a + b, 0) / f.length : NaN; };

export function metrics(rs: readonly BtResult[]): Record<string, number> {
  const m = (f: (r: BtResult) => number): number => avg(rs.map(f));
  return {
    n: m((r) => r.n), lostA: m((r) => r.lost[0]), lostD: m((r) => r.lost[1]),
    depth120: m((r) => r.depth120), depth300: m((r) => r.depth300), depthMax: m((r) => r.depthMax), median300: m((r) => r.median300),
    taken: m((r) => r.taken), takenS: m((r) => r.takenS), gapS: m((r) => r.gapS), gapRuns: rs.filter((r) => Number.isFinite(r.gapS)).length / Math.max(1, rs.length),
    gapOpenS: m((r) => r.gapOpenS), pastEnd: m((r) => r.pastEnd), pastMax: m((r) => r.pastMax),
    advancing: m((r) => r.advancingS / Math.max(1, r.shortS)), jumps: m((r) => r.jumpsPerUnitMin),
    assigned: m((r) => (r.funnel[1]?.n ?? 0) / Math.max(1, r.n)), entered: m((r) => (r.funnel[9]?.n ?? 0) / Math.max(1, r.n)), passed: m((r) => (r.funnel[10]?.n ?? 0) / Math.max(1, r.n)),
    threatS: m((r) => r.threatS), reserveStartS: m((r) => r.reserveStartS), reserveFireS: m((r) => r.reserveFireS), counters: m((r) => r.counters), ranS: m((r) => r.ranS),
  };
}

type M = Record<string, number>;
const COLUMNS: readonly { readonly head: string; readonly cell: (m: M) => string }[] = [
  { head: 'attackers', cell: (m) => num(m.n) },
  { head: 'depth m at 120 / 300 s (best)', cell: (m) => `${num(m.depth120)} / ${num(m.depth300)} (${num(m.depthMax)})` },
  { head: 'median at 300 s', cell: (m) => num(m.median300) },
  { head: 'places taken (at s)', cell: (m) => `${num(m.taken, 2)} (${num(m.takenS)})` },
  { head: 'lost A / D', cell: (m) => `${num(m.lostA, 1)} / ${num(m.lostD, 1)}` },
  { head: 'first gap s (runs %)', cell: (m) => `${num(m.gapS)} (${num(m.gapRuns * 100)})` },
  { head: 'past the line end / most', cell: (m) => `${num(m.pastEnd, 1)} / ${num(m.pastMax, 1)}` },
  { head: 'assigned / entered / passed %', cell: (m) => `${num(m.assigned * 100)} / ${num(m.entered * 100)} / ${num(m.passed * 100)}` },
  { head: 'advancing % of time short of the line', cell: (m) => num(m.advancing * 100) },
  { head: 'goal jumps /unit/min', cell: (m) => num(m.jumps, 2) },
  { head: 'threat / reserve moves / fires s', cell: (m) => `${num(m.threatS)} / ${num(m.reserveStartS)} / ${num(m.reserveFireS)}` },
];

function table(rows: readonly FamilyRow<BtResult>[]): string {
  const many = new Set(rows.map((r) => r.variant)).size > 1;
  const body = rows.map((r, i) => { const m = metrics(r.results); return [i > 0 && rows[i - 1].name === r.name ? '' : r.name, ...(many ? [r.variant] : []), ...COLUMNS.map((c) => c.cell(m))]; });
  const head = ['scenario', ...(many ? ['variant'] : []), ...COLUMNS.map((c) => c.head)];
  const out = layout(head, body, head.map((_, i) => i < (many ? 2 : 1)));
  const where = writeReport(rows);
  return `${out}\n${where}`;
}

function sweep(names: readonly string[], values: readonly string[], at: (name: string, value: string) => readonly BtResult[]): string {
  const keys = ['depth300', 'taken', 'lostA', 'lostD', 'gapS', 'passed'] as const;
  return keys.map((k) => `${k}\n${layout(['scenario', ...values], names.map((n) => [n, ...values.map((v) => num(metrics(at(n, v))[k], k === 'taken' || k === 'passed' ? 2 : 0))]), [true])}`).join('\n\n');
}

export const breakthrough: Family<Scenario, BtResult> = { name: 'breakthrough', defaultN: 4, parse: parseScenario, run: runDrill, metrics, table, sweep };
