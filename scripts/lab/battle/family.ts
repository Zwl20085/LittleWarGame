import type { Family, FamilyRow } from '../core/family';
import { firesMetrics, firesTable, type Fires } from '../core/fires';
import { fight, type FightResult } from './fight';
import { parseScenario, type Scenario } from './scenario';
import { pairedZ, summarize, type Summary } from './summary';
import { resultTable, sweepTables } from './table';

/** Family "combat": two sides fight on a small arena by the unit AI (fight.ts), many dice per scenario. */
const flat = (s: Summary): Record<string, number> => ({
  winA: s.winA, winB: s.winB, none: s.none, t25: s.t25, t50: s.t50, t75: s.t75, tMean: s.tMean, margin: s.margin, marginSe: s.marginSe, exchange: s.exchange,
  costA: s.a.cost, costB: s.b.cost, lostA: s.a.lost, lostB: s.b.lost, ammoA: s.a.ammo, ammoB: s.b.ammo, footMoving: s.footMoving, vehMoving: s.vehMoving,
});

const firesOf = (rs: readonly FightResult[]): Fires[] => rs.flatMap((r) => (r.fires ? [r.fires] : []));

export const combat: Family<Scenario, FightResult> = {
  name: 'combat',
  defaultN: 24,
  parse: parseScenario,
  run: fight,
  metrics: (rs) => ({ ...flat(summarize(rs)), ...(rs[0]?.fires ? firesMetrics(firesOf(rs)) : {}) }),
  summary: summarize,
  table: (rows: readonly FamilyRow<FightResult>[]) => {
    const metered = rows.filter((r) => r.results[0]?.fires);
    const main = resultTable(rows.map((r) => ({ name: r.name, variant: r.variant, s: summarize(r.results), ...(r.base ? pairedZ(r.base, r.results) : {}) })));
    return metered.length ? `${main}\n\n${firesTable(metered.map((r) => ({ name: r.name, variant: r.variant, rs: firesOf(r.results) })))}` : main;
  },
  sweep: (names, values, at) => sweepTables(names, values, (n, v) => summarize(at(n, v))),
};
