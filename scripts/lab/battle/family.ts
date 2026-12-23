import type { Family, FamilyRow } from '../core/family';
import { fight, type FightResult } from './fight';
import { parseScenario, type Scenario } from './scenario';
import { pairedZ, summarize, type Summary } from './summary';
import { resultTable, sweepTables } from './table';

/** Family "combat": two sides fight on a small arena by the unit AI (fight.ts), many dice per scenario. */
const flat = (s: Summary): Record<string, number> => ({
  winA: s.winA, winB: s.winB, none: s.none, t25: s.t25, t50: s.t50, t75: s.t75, tMean: s.tMean, margin: s.margin, marginSe: s.marginSe, exchange: s.exchange,
  costA: s.a.cost, costB: s.b.cost, lostA: s.a.lost, lostB: s.b.lost, ammoA: s.a.ammo, ammoB: s.b.ammo, footMoving: s.footMoving, vehMoving: s.vehMoving,
});

export const combat: Family<Scenario, FightResult> = {
  name: 'combat',
  defaultN: 24,
  parse: parseScenario,
  run: fight,
  metrics: (rs) => flat(summarize(rs)),
  summary: summarize,
  table: (rows: readonly FamilyRow<FightResult>[]) => resultTable(rows.map((r) => ({ name: r.name, variant: r.variant, s: summarize(r.results), ...(r.base ? pairedZ(r.base, r.results) : {}) }))),
  sweep: (names, values, at) => sweepTables(names, values, (n, v) => summarize(at(n, v))),
};
