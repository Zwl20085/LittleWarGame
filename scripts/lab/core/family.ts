import type { GameData } from '../../../src/data/types';
import { numberOf, obj, type Obj } from './parse';

/**
 * A lab family: one kind of short experiment (combat: two sides fight; movement: columns cross a map).
 * The runner (../main.ts) knows only this interface: it reads the scenario files, shares the runs out to the
 * worker threads, times them, and checks every scenario's wall-clock budget and metric bands.
 *
 * Rule of the lab: nothing here may need a long run. A scenario that cannot fit its `budgetS` is to be made
 * smaller, not given more time; the only long run is `npm run release:check`.
 */
export interface BaseScenario {
  readonly id: string;
  readonly group: string;
  readonly note: string;
  readonly family: string;
  /** Wall-clock budget (s) for the family's default number of runs of this scenario, on this machine's worker threads. */
  readonly budgetS: number;
  /** Metric name -> [lowest, highest] accepted value on the shipped data (checked without --set / --ab). */
  readonly expect: Readonly<Record<string, readonly [number, number]>>;
}

export interface FamilyRow<R> { readonly name: string; readonly variant: string; readonly results: readonly R[]; /** The same seeds on the first variant (absent on the first variant itself). */ readonly base?: readonly R[] }

export interface Family<Sc extends BaseScenario = BaseScenario, R = unknown> {
  readonly name: string;
  /** Runs (seeds 0..n-1) of a scenario when --n is not given. */
  readonly defaultN: number;
  /** A scenario from its JSON; throws with the place of the mistake. */
  parse(raw: unknown, data: GameData, group: string): Sc;
  /** One realisation. The same scenario, data and seed give the same result, on any worker. */
  run(sc: Sc, data: GameData, seed: number): R;
  /** The numbers of a scenario over its runs: what `expect` bands, sweeps and --json name. */
  metrics(rs: readonly R[]): Readonly<Record<string, number>>;
  /** A richer record of the runs for --json (optional; the metrics are always written). */
  summary?(rs: readonly R[]): unknown;
  /** The result table of `lab run`. */
  table(rows: readonly FamilyRow<R>[]): string;
  /** The tables of `lab sweep`: scenarios down, the swept values across. */
  sweep(names: readonly string[], values: readonly string[], at: (name: string, value: string) => readonly R[]): string;
}

export const DEFAULT_BUDGET_S = 5;
export const BASE_KEYS: readonly string[] = ['id', 'group', 'note', 'family', 'budgetS', 'expect'];

/** The fields every family's scenario has. `group`: the file's name when the scenario names none. */
export function baseOf(o: Obj, family: string, group: string): BaseScenario {
  if (typeof o.id !== 'string' || !/^[\w.-]+$/.test(o.id)) throw new Error('scenario: "id" must be a word (letters, digits, - _ .)');
  if ((o.family ?? family) !== family) throw new Error(`${o.id}: family "${String(o.family)}" read as "${family}"`);
  const bands = obj(o.expect ?? {}, `${o.id}.expect`);
  const expect: Record<string, readonly [number, number]> = {};
  for (const [k, v] of Object.entries(bands)) {
    if (!Array.isArray(v) || v.length !== 2 || typeof v[0] !== 'number' || typeof v[1] !== 'number' || !(v[0] <= v[1])) throw new Error(`${o.id}.expect.${k}: expected [lowest, highest]`);
    expect[k] = [v[0], v[1]];
  }
  return { id: o.id, group: String(o.group ?? group), note: String(o.note ?? ''), family, budgetS: numberOf(o, 'budgetS', DEFAULT_BUDGET_S, 0.1, 30, o.id), expect };
}

/** The family a raw scenario asks for (`family`, else the default of its file). */
export function familyName(raw: unknown, def: string): string {
  const o = obj(raw, 'scenario');
  return typeof o.family === 'string' ? o.family : def;
}

/** One line per broken band: "metric 0.82 outside 0.3..0.7". An unknown metric name is a mistake in the file. */
export function bandBreaks(expect: BaseScenario['expect'], metrics: Readonly<Record<string, number>>): string[] {
  return Object.entries(expect).flatMap(([k, [lo, hi]]) => {
    if (!(k in metrics)) return [`expect names "${k}", the metrics are ${Object.keys(metrics).join(', ')}`];
    const v = metrics[k];
    return v >= lo && v <= hi ? [] : [`${k} ${Number.isFinite(v) ? Number(v.toPrecision(4)) : v} outside ${lo}..${hi}`];
  });
}
