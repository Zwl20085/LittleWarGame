import type { Family, FamilyRow } from '../core/family';
import { firesMetrics, firesTable, type Fires } from '../core/fires';
import { mean } from '../core/stats';
import { layout, num, pct } from '../core/table';
import { runCommand, type CmdResult } from './run';
import { parseScenario, type Scenario } from './scenario';

/** Family "command": two preset armies on a small map under the sim's own HQ and front planners (run.ts). */
type PairKey = { [K in keyof CmdResult]: CmdResult[K] extends readonly [number, number] ? K : never }[keyof CmdResult];
const PAIRS: readonly PairKey[] = ['units', 'lost', 'simCoverEnd', 'simCoverMin', 'sectors', 'sectorsOpen', 'coverEnd', 'coverMin', 'gapEnd', 'frontageEnd', 'blobEnd', 'coverS', 'reassign', 'attackShare', 'guardShare', 'idleShare', 'pocketMax', 'pocketSealedS', 'prisoners', 'slotJumps', 'stuck', 'captured', 'fronts', 'penMax', 'penEnd', 'lostOver', 'behindEnd', 'sealed', 'threatS', 'reserveS', 'counters', 'counterPincers', 'countersDone', 'trades', 'pincersSeen', 'withdrawals', 'closedS', 'caught', 'escaped'];

/** Every pair as `name0`, `name1` (the two sides) and `name` (their mean), over the runs; offMap is the worst run. */
function metrics(rs: readonly CmdResult[]): Record<string, number> {
  const fin = (v: number[]): number[] => v.filter((x) => Number.isFinite(x));
  const out: Record<string, number> = {};
  for (const k of PAIRS) {
    out[`${k}0`] = mean(fin(rs.map((r) => r[k][0])));
    out[`${k}1`] = mean(fin(rs.map((r) => r[k][1])));
    out[k] = (out[`${k}0`] + out[`${k}1`]) / 2;
  }
  out.gapEndMax = Math.max(...rs.flatMap((r) => r.gapEnd));
  out.offMap = Math.max(...rs.map((r) => r.offMap));
  out.supplyBlockedS = rs.reduce((a, r) => a + r.supplyBlockedS, 0) / rs.length;
  out.supplyRecalled = rs.reduce((a, r) => a + r.supplyRecalled, 0) / rs.length;
  for (const k of ['incomeM', 'supplyPerMin', 'produced', 'meanAmmo', 'stockEnd', 'treasuryM', 'pocketRings', 'pocketBreakouts', 'reliefs', 'mainsOpened', 'holdingsOpened', 'probesOpened'] as const) out[k] = rs.reduce((a, r) => a + r[k], 0) / rs.length;
  out.ranS = mean(rs.map((r) => r.ranS));
  out.prepHoldS = mean(rs.map((r) => r.prepHoldS));
  for (const k of FIRE_KINDS) { out[`opened_${k}`] = mean(rs.map((r) => r.fireOpened[k] ?? 0)); out[`rounds_${k}`] = mean(rs.map((r) => r.fireRounds[k] ?? 0)); }
  if (rs[0]?.fires) Object.assign(out, firesMetrics(firesOf(rs)));
  return out;
}

const firesOf = (rs: readonly CmdResult[]): Fires[] => rs.flatMap((r) => (r.fires ? [r.fires] : []));

type M = Record<string, number>;
const FIRE_KINDS = ['defensive', 'preparation', 'rolling', 'counterBattery', 'interdiction'] as const;
const both = (m: M, k: string, f: (x: number) => string): string => `${f(m[`${k}0`])} / ${f(m[`${k}1`])}`;
const COLUMNS: readonly { readonly head: string; readonly cell: (m: M) => string }[] = [
  { head: 'units W / E', cell: (m) => both(m, 'units', (x) => num(x)) },
  { head: 'front covered % (sim)', cell: (m) => both(m, 'simCoverEnd', pct) },
  { head: 'lowest %', cell: (m) => both(m, 'simCoverMin', pct) },
  { head: 'sectors (open)', cell: (m) => `${num(m.sectors0, 1)} (${num(m.sectorsOpen0, 1)}) / ${num(m.sectors1, 1)} (${num(m.sectorsOpen1, 1)})` },
  { head: '1400 m line covered % (lab)', cell: (m) => both(m, 'coverEnd', pct) },
  { head: 'lowest %', cell: (m) => both(m, 'coverMin', pct) },
  { head: 'largest gap m', cell: (m) => both(m, 'gapEnd', (x) => num(x)) },
  { head: 'frontage %', cell: (m) => both(m, 'frontageEnd', pct) },
  { head: 'blob %', cell: (m) => both(m, 'blobEnd', pct) },
  { head: '60 % cover at s', cell: (m) => both(m, 'coverS', (x) => num(x)) },
  { head: 'reassign /unit/min', cell: (m) => both(m, 'reassign', (x) => num(x, 2)) },
  { head: 'attacking % of unit-time', cell: (m) => both(m, 'attackShare', pct) },
  { head: 'home guard %', cell: (m) => both(m, 'guardShare', pct) },
  { head: 'idle %', cell: (m) => both(m, 'idleShare', pct) },
  { head: 'ops opened: main, holding, probe', cell: (m) => `${num(m.mainsOpened, 1)}, ${num(m.holdingsOpened, 1)}, ${num(m.probesOpened, 1)}` },
  { head: 'fire missions (rounds): def, prep, roll, c-bat, interd; H-hour +s', cell: (m) => `${FIRE_KINDS.map((k) => `${num(m[`opened_${k}`], 1)} (${num(m[`rounds_${k}`])})`).join(', ')}; ${num(m.prepHoldS)}` },
  { head: 'own pocket: largest sealed, at s', cell: (m) => `${num(m.pocketMax0, 1)} at ${num(m.pocketSealedS0)} / ${num(m.pocketMax1, 1)} at ${num(m.pocketSealedS1)}` },
  { head: 'pocket: rings, break-outs, reliefs, prisoners', cell: (m) => `${num(m.pocketRings, 1)}, ${num(m.pocketBreakouts, 1)}, ${num(m.reliefs, 1)}, ${num(m.prisoners0, 1)} / ${num(m.prisoners1, 1)}` },
  { head: 'slot jumps /unit/min', cell: (m) => both(m, 'slotJumps', (x) => num(x, 2)) },
  { head: 'stuck', cell: (m) => both(m, 'stuck', (x) => num(x, 1)) },
  { head: 'taken', cell: (m) => both(m, 'captured', (x) => num(x, 1)) },
  { head: 'lost', cell: (m) => both(m, 'lost', (x) => num(x, 1)) },
  { head: 'penetration max>end m', cell: (m) => `${num(m.penMax0)}>${num(m.penEnd0)} / ${num(m.penMax1)}>${num(m.penEnd1)}` },
  { head: 'lost over the line', cell: (m) => both(m, 'lostOver', (x) => num(x, 1)) },
  { head: 'enemy behind line', cell: (m) => both(m, 'behindEnd', (x) => num(x, 1)) },
  { head: 'sealed', cell: (m) => both(m, 'sealed', pct) },
  { head: 'threat at s', cell: (m) => both(m, 'threatS', (x) => num(x)) },
  { head: 'reserve fires +s', cell: (m) => both(m, 'reserveS', (x) => num(x)) },
  { head: 'counters (2-sided, done)', cell: (m) => `${num(m.counters0, 1)} (${num(m.counterPincers0, 1)}, ${num(m.countersDone0, 1)}) / ${num(m.counters1, 1)} (${num(m.counterPincers1, 1)}, ${num(m.countersDone1, 1)})` },
  { head: 'withdrawn front, salient', cell: (m) => `${num(m.trades0, 1)}, ${num(m.withdrawals0, 1)} / ${num(m.trades1, 1)}, ${num(m.withdrawals1, 1)}` },
  { head: 'pincer seen', cell: (m) => both(m, 'pincersSeen', (x) => num(x, 1)) },
  { head: 'pincer closed at s (caught, escaped)', cell: (m) => `${num(m.closedS0)} (${num(m.caught0, 1)}, ${num(m.escaped0, 1)}) / ${num(m.closedS1)} (${num(m.caught1, 1)}, ${num(m.escaped1, 1)})` },
  { head: 'fronts', cell: (m) => both(m, 'fronts', (x) => num(x, 1)) },
  { head: 'off map', cell: (m) => num(m.offMap) },
  { head: 'M income /min | supply M /min (share %) | produced | ammo % | stock SP | M left', cell: (m) => (m.incomeM > 0 ? `${num(m.incomeM)} | ${num(m.supplyPerMin, 1)} (${num((100 * m.supplyPerMin) / m.incomeM, 1)}) | ${num(m.produced, 1)} | ${num(100 * m.meanAmmo)} | ${num(m.stockEnd)} | ${num(m.treasuryM)}` : '-') },
  { head: 'axis blocked by supply s / ended so', cell: (m) => `${num(m.supplyBlockedS)} / ${num(m.supplyRecalled, 1)}` },
];

function table(rows: readonly FamilyRow<CmdResult>[]): string {
  const compared = rows.some((r) => r.variant !== '');
  const head = ['scenario', ...(compared ? ['variant'] : []), ...COLUMNS.map((c) => c.head)];
  const body = rows.map((r) => { const m = metrics(r.results); return [r.name, ...(compared ? [r.variant] : []), ...COLUMNS.map((c) => c.cell(m))]; });
  const metered = rows.filter((r) => r.results[0]?.fires);
  const main = layout(head, body, head.map((_, i) => i < (compared ? 2 : 1)));
  return metered.length ? `${main}\n\n${firesTable(metered.map((r) => ({ name: r.name, variant: r.variant, rs: firesOf(r.results) })))}` : main;
}

const SWEEP: readonly { readonly name: string; readonly key: string; readonly f: (x: number) => string }[] = [
  { name: 'front covered at the end by the sim\'s measure, % (mean of the two sides)', key: 'simCoverEnd', f: pct }, { name: '1400 m line covered at the end by the lab\'s measure, % (mean of the two sides)', key: 'coverEnd', f: pct }, { name: 'largest gap at the end, m (mean of the two sides)', key: 'gapEnd', f: (x) => num(x) },
  { name: 'blob index at the end, %', key: 'blobEnd', f: pct }, { name: 'units lost (mean of the two sides)', key: 'lost', f: (x) => num(x, 1) },
  { name: 'reassignments per unit per minute', key: 'reassign', f: (x) => num(x, 2) },
];

export const command: Family<Scenario, CmdResult> = {
  name: 'command',
  defaultN: 2,
  parse: parseScenario,
  run: runCommand,
  metrics,
  table,
  sweep: (names, values, at) => SWEEP.map((s) => `${s.name}\n${layout(['scenario', ...values], names.map((n) => [n, ...values.map((v) => s.f(metrics(at(n, v))[s.key]))]), [true, ...values.map(() => false)])}`).join('\n\n'),
};
