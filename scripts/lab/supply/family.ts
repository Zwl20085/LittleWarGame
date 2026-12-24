import type { Family, FamilyRow } from '../core/family';
import { mean } from '../core/stats';
import { layout, num, pct } from '../core/table';
import { runSupply, type SupplyResult } from './run';
import { parseScenario, type Scenario } from './scenario';

/** Family "supply": fronts short of ammunition, one stock, a truck fleet and the sim's own convoy logic (run.ts). */
function metrics(rs: readonly SupplyResult[]): Record<string, number> {
  const m = (pick: (r: SupplyResult) => number): number => mean(rs.map(pick).filter((x) => Number.isFinite(x)));
  const worst = (pick: (r: SupplyResult) => number): number => Math.max(...rs.map(pick));
  return {
    frontUnits: m((r) => r.frontUnits), trucks: m((r) => r.trucks), outPeak: m((r) => r.outPeak), outPeakMax: worst((r) => r.outPeak), outMean: m((r) => r.outMean),
    delivered: m((r) => r.delivered), burned: m((r) => r.burned), loads: m((r) => r.delivered / r.truckLoad), supplyRatio: m((r) => (r.burned > 0 ? r.delivered / r.burned : NaN)),
    fedEnd: m((r) => r.fedEnd), fedMin: m((r) => r.fedMin), ammoEnd: m((r) => r.ammoEnd), ammoMin: m((r) => r.ammoMin), emptyEnd: m((r) => r.emptyEnd), worstFrontAmmoEnd: m((r) => r.worstFrontAmmoEnd), groups: m((r) => r.groups), groupsFed: m((r) => r.groupsFed), worstGroupAmmoEnd: m((r) => r.worstGroupAmmoEnd),
    mouthPeak: m((r) => r.mouthPeak), mouthPeakMax: worst((r) => r.mouthPeak), idleMean: m((r) => r.idleMean), idleEnd: m((r) => r.idleEnd), firstS: m((r) => r.firstS),
    cutS: m((r) => r.cutS), interdictedS: m((r) => r.interdictedS), sentCutPeak: worst((r) => r.sentCutPeak), pocketUnits: m((r) => r.pocketUnits), seal: m((r) => r.seal), sealedAtS: m((r) => r.sealedAtS),
    dumps: m((r) => r.dumps), dumped: m((r) => r.dumped), lostCargo: m((r) => r.lostCargo), reachStart: m((r) => r.reachStart), reachEnd: m((r) => r.reachEnd), routeEndM: m((r) => r.routeEndM),
    ratioHalf1: m((r) => r.ratioHalf1), ratioHalf2: m((r) => r.ratioHalf2),
    prisoners: m((r) => r.prisoners), haltedS: m((r) => r.haltedS), haltedAtS: m((r) => r.haltedAtS), givenUpAtS: m((r) => r.givenUpAtS), advancedM: m((r) => r.advancedM),
    gunsMinAtS: m((r) => r.gunsMinAtS), gunsLate: m((r) => r.gunsLate), mgLate: m((r) => r.mgLate),
    gunsMin: m((r) => r.gunsMin), mgMin: m((r) => r.mgMin), footMin: m((r) => r.footMin),
    ammoP10: m((r) => r.ammoP10), ammoP50: m((r) => r.ammoP50), ammoP90: m((r) => r.ammoP90),
    trucksLost: m((r) => r.trucksLost), trucksAstray: worst((r) => r.trucksAstray), unitsLost: m((r) => r.unitsLost),
  };
}

type M = Record<string, number>;
const COLUMNS: readonly { readonly head: string; readonly cell: (m: M) => string }[] = [
  { head: 'units / trucks', cell: (m) => `${num(m.frontUnits)} / ${num(m.trucks)}` },
  { head: 'trucks out peak (worst) / mean', cell: (m) => `${num(m.outPeak, 1)} (${num(m.outPeakMax)}) / ${num(m.outMean, 1)}` },
  { head: 'delivered (loads)', cell: (m) => `${num(m.delivered)} (${num(m.loads, 1)})` },
  { head: 'used up', cell: (m) => num(m.burned) },
  { head: 'deliv./used', cell: (m) => num(m.supplyRatio, 2) },
  { head: 'at 80 %+ end / lowest %', cell: (m) => `${pct(m.fedEnd)} / ${pct(m.fedMin)}` },
  { head: 'mean ammo end / lowest %', cell: (m) => `${pct(m.ammoEnd)} / ${pct(m.ammoMin)}` },
  { head: 'worst front %', cell: (m) => pct(m.worstFrontAmmoEnd) },
  { head: 'groups / with a mission / worst group %', cell: (m) => (Number.isFinite(m.groups) ? `${num(m.groups)} / ${num(m.groupsFed)} / ${pct(m.worstGroupAmmoEnd)}` : '-') },
  { head: 'empty %', cell: (m) => pct(m.emptyEnd) },
  { head: 'at a mouth peak (worst)', cell: (m) => `${num(m.mouthPeak, 1)} (${num(m.mouthPeakMax)})` },
  { head: 'idle with cargo mean / end', cell: (m) => `${num(m.idleMean, 1)} / ${num(m.idleEnd, 1)}` },
  { head: 'first hand-over s', cell: (m) => num(m.firstS) },
  { head: 'trucks lost / astray', cell: (m) => `${num(m.trucksLost, 1)} / ${num(m.trucksAstray)}` },
  { head: 'units lost', cell: (m) => num(m.unitsLost, 1) },
];

/** 6.0 stage D: the network's side of the same runs (trace, pockets, dumps, reach). */
const NET: readonly { readonly head: string; readonly cell: (m: M) => string }[] = [
  { head: 'cut s / interdicted s', cell: (m) => `${num(m.cutS)} / ${num(m.interdictedS)}` },
  { head: 'trucks toward cut peak', cell: (m) => num(m.sentCutPeak) },
  { head: 'pocket units / seal % / sealed at s', cell: (m) => `${num(m.pocketUnits)} / ${pct(m.seal)} / ${num(m.sealedAtS)}` },
  { head: 'dumps / cargo dumped / lost', cell: (m) => `${num(m.dumps)} / ${num(m.dumped)} / ${num(m.lostCargo)}` },
  { head: 'reach at start / at end', cell: (m) => `${num(m.reachStart, 2)} / ${num(m.reachEnd, 2)}` },
  { head: 'feed route end m', cell: (m) => num(m.routeEndM) },
  { head: 'deliv./used 1st / 2nd half', cell: (m) => `${num(m.ratioHalf1, 2)} / ${num(m.ratioHalf2, 2)}` },
  { head: 'ammo p10 / p50 / p90 %', cell: (m) => `${pct(m.ammoP10)} / ${pct(m.ammoP50)} / ${pct(m.ammoP90)}` },
  { head: 'lowest ammo guns / MG / rest %', cell: (m) => `${pct(m.gunsMin)} / ${pct(m.mgMin)} / ${pct(m.footMin)}` },
  { head: 'guns lowest at s | last 120 s guns / MG %', cell: (m) => `${num(m.gunsMinAtS)} | ${pct(m.gunsLate)} / ${pct(m.mgLate)}` },
  { head: 'prisoners', cell: (m) => num(m.prisoners, 1) },
  { head: 'party halted s / at s / recall at s / advanced m', cell: (m) => `${num(m.haltedS)} / ${num(m.haltedAtS)} / ${num(m.givenUpAtS)} / ${num(m.advancedM)}` },
];

function table(rows: readonly FamilyRow<SupplyResult>[]): string {
  const compared = rows.some((r) => r.variant !== '');
  const one = (cols: typeof COLUMNS): string => {
    const head = ['scenario', ...(compared ? ['variant'] : []), ...cols.map((c) => c.head)];
    const body = rows.map((r) => { const m = metrics(r.results); return [r.name, ...(compared ? [r.variant] : []), ...cols.map((c) => c.cell(m))]; });
    return layout(head, body, head.map((_, i) => i < (compared ? 2 : 1)));
  };
  return `${one(COLUMNS)}\n\nthe supply network (6.0 stage D)\n${one(NET)}`;
}

const SWEEP: readonly { readonly name: string; readonly key: string; readonly f: (x: number) => string }[] = [
  { name: 'mean ammunition of the front units at the end, %', key: 'ammoEnd', f: pct }, { name: 'lowest mean ammunition, %', key: 'ammoMin', f: pct },
  { name: 'front units out of ammunition at the end, %', key: 'emptyEnd', f: pct }, { name: 'cargo delivered / cargo used up', key: 'supplyRatio', f: (x) => num(x, 2) }, { name: 'squads surrendered', key: 'prisoners', f: (x) => num(x, 1) }, { name: 'units lost', key: 'unitsLost', f: (x) => num(x, 1) },
  { name: 'trucks out for the fronts, mean', key: 'outMean', f: (x) => num(x, 1) }, { name: 'trucks out, peak', key: 'outPeak', f: (x) => num(x, 1) },
  { name: 'vehicles standing at a crossing mouth, peak', key: 'mouthPeak', f: (x) => num(x, 1) }, { name: 'trucks idle with cargo, mean', key: 'idleMean', f: (x) => num(x, 1) },
];

export const supply: Family<Scenario, SupplyResult> = {
  name: 'supply',
  defaultN: 2,
  parse: parseScenario,
  run: runSupply,
  metrics,
  table,
  sweep: (names, values, at) => SWEEP.map((s) => `${s.name}\n${layout(['scenario', ...values], names.map((n) => [n, ...values.map((v) => s.f(metrics(at(n, v))[s.key]))]), [true, ...values.map(() => false)])}`).join('\n\n'),
};
