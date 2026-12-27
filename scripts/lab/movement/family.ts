import type { Family, FamilyRow } from '../core/family';
import { mean } from '../core/stats';
import { layout, num, pct } from '../core/table';
import { runMove, type MoveResult } from './run';
import { parseScenario, type Scenario } from './scenario';

/** Family "movement": columns cross a small map by the sim's own movement step (run.ts). */
const finite = (v: readonly number[]): number[] => v.filter((x) => Number.isFinite(x));

/** Units per minute at their places, from the first arrival to the last one seen. */
const flow = (r: MoveResult): number => (r.arrived >= 2 && r.lastS > r.firstS ? ((r.arrived - 1) * 60) / (r.lastS - r.firstS) : NaN);

function metrics(rs: readonly MoveResult[]): Record<string, number> {
  const m = (pick: (r: MoveResult) => number): number => mean(finite(rs.map(pick)));
  return {
    units: m((r) => r.units), arrived: m((r) => r.arrived / r.units), lost: m((r) => r.lost), allS: m((r) => r.allS), allSMax: Math.max(...rs.map((r) => r.allS)), firstS: m((r) => r.firstS), t50: m((r) => r.t50),
    perMin: m(flow), peakJam: m((r) => r.peakJam), peakJamMax: Math.max(...rs.map((r) => r.peakJam)), vehicles: m((r) => r.vehicles),
    stuckS: m((r) => r.stuckS), stuckPerUnit: m((r) => r.stuckS / r.units), longestStopS: m((r) => r.longestStopS), forded: m((r) => r.forded),
    footFordShare: m((r) => (r.foot > 0 ? r.footForded / r.foot : NaN)), peakBridge: m((r) => r.peakBridge), peakBridgeMax: Math.max(...rs.map((r) => r.peakBridge)),
    maxQueue: m((r) => r.maxQueue), maxQueueMax: Math.max(...rs.map((r) => r.maxQueue)), waitS: m((r) => r.waitS), deckStopS: m((r) => r.deckStopS),
    closestM: m((r) => r.closestM), closestMin: Math.min(...finite(rs.map((r) => r.closestM)), Infinity), closestAnyM: m((r) => r.closestAnyM),
    playerLastS: m((r) => r.rowLastS[0]), retreatLastS: m((r) => r.rowLastS[1]), partyLastS: m((r) => r.rowLastS[2]), supplyLastS: m((r) => r.rowLastS[3]), otherLastS: m((r) => r.rowLastS[4]),
  };
}

type M = Record<string, number>;
const COLUMNS: readonly { readonly head: string; readonly cell: (m: M) => string }[] = [
  { head: 'units (veh)', cell: (m) => `${num(m.units)} (${num(m.vehicles)})` },
  { head: 'arrived %', cell: (m) => pct(m.arrived) },
  { head: 'all in s (worst)', cell: (m) => `${num(m.allS)} (${num(m.allSMax)})` },
  { head: 'first / median s', cell: (m) => `${num(m.firstS)} / ${num(m.t50)}` },
  { head: 'units/min', cell: (m) => num(m.perMin, 1) },
  { head: 'peak veh in 60 m (worst)', cell: (m) => `${num(m.peakJam, 1)} (${num(m.peakJamMax)})` },
  { head: 'stuck s total', cell: (m) => num(m.stuckS) },
  { head: 'per unit', cell: (m) => num(m.stuckPerUnit, 1) },
  { head: 'longest stop s', cell: (m) => num(m.longestStopS) },
  { head: 'by ford', cell: (m) => num(m.forded, 1) },
  { head: 'foot fording %', cell: (m) => (Number.isFinite(m.footFordShare) ? pct(m.footFordShare) : '-') },
  { head: 'peak veh at bridge mouth (worst)', cell: (m) => `${num(m.peakBridge, 1)} (${num(m.peakBridgeMax)})` },
  { head: 'lost', cell: (m) => num(m.lost, 1) },
  // 6.0 stage E, the crossing arbiter (crossingArbiter.ts).
  { head: 'max queue at a door (worst)', cell: (m) => `${num(m.maxQueue, 1)} (${num(m.maxQueueMax)})` },
  { head: 'waited s', cell: (m) => num(m.waitS) },
  { head: 'stopped on deck s', cell: (m) => num(m.deckStopS) },
  { head: 'closest on deck m: one class (worst) / any', cell: (m) => (Number.isFinite(m.closestM) ? `${num(m.closestM, 1)} (${num(m.closestMin, 1)}) / ${num(m.closestAnyM, 1)}` : '-') },
  { head: 'last in s: player / retreat / party / supply / other', cell: (m) => [m.playerLastS, m.retreatLastS, m.partyLastS, m.supplyLastS, m.otherLastS].map((v) => (Number.isFinite(v) ? num(v) : '-')).join(' / ') },
];

function table(rows: readonly FamilyRow<MoveResult>[]): string {
  const compared = rows.some((r) => r.variant !== '');
  const head = ['scenario', ...(compared ? ['variant'] : []), ...COLUMNS.map((c) => c.head)];
  const body = rows.map((r) => { const m = metrics(r.results); return [r.name, ...(compared ? [r.variant] : []), ...COLUMNS.map((c) => c.cell(m))]; });
  return layout(head, body, head.map((_, i) => i < (compared ? 2 : 1)));
}

const SWEEP: readonly { readonly name: string; readonly key: string; readonly d: number }[] = [
  { name: 'seconds until all are in', key: 'allS', d: 0 }, { name: 'units per minute', key: 'perMin', d: 1 },
  { name: 'peak vehicles within 60 m of a crossing end', key: 'peakJam', d: 1 }, { name: 'stuck seconds, total', key: 'stuckS', d: 0 },
];

export const movement: Family<Scenario, MoveResult> = {
  name: 'movement',
  defaultN: 4,
  parse: parseScenario,
  run: runMove,
  metrics,
  table,
  sweep: (names, values, at) => SWEEP.map((s) => `${s.name}\n${layout(['scenario', ...values], names.map((n) => [n, ...values.map((v) => num(metrics(at(n, v))[s.key], s.d))]), [true, ...values.map(() => false)])}`).join('\n\n'),
};
