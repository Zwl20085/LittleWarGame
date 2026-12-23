import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { basename } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { TABLES } from 'lab-tables';
import { buildGameData } from '../../../src/data/loader';
import type { GameData } from '../../../src/data/types';
import { countOpt, parseArgs, type Args } from '../args';
import type { DataText } from '../overrides';
import { defaultJobs, runPool, serve } from '../pool';
import { fight, type FightResult } from './fight';
import { parseScenario, parseScenarios, type Scenario } from './scenario';
import { pairedZ, summarize, type Summary } from './summary';
import { resultTable, sweepTables, type Row } from './table';
import { applyTables, parseTweaks, tweakData } from './tweaks';

/** Battle lab command line: `npm run lab`, `npm run lab:sweep` (see .probe/5.2/lab/README.md). */
const SCENARIO_DIR = 'scripts/lab/scenarios';
const DEFAULT_N = 24;

interface Setup { readonly text: DataText; readonly raw: readonly unknown[]; readonly variants: readonly (readonly string[])[] }
interface Task { readonly sc: number; readonly variant: number; readonly seed: number }
interface Variant { readonly name: string; readonly tweaks: readonly string[] }

const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const readText = (): DataText => ({ units: readFileSync('docs/data/units.csv', 'utf8'), weapons: readFileSync('docs/data/weapons.csv', 'utf8'), rules: readFileSync('docs/data/rules.json', 'utf8') });
const dataOf = (t: DataText): GameData => buildGameData(t.units, t.weapons, t.rules);

/** Tables are module state: a worker writes a variant's values, builds the data and fights, then puts the old values back. */
function worker(setup: Setup): (t: Task) => FightResult {
  const parsed = setup.variants.map((v) => parseTweaks(v, TABLES));
  const cache = new Map<number, GameData>();
  return (t) => {
    const undo = applyTables(parsed[t.variant], TABLES);
    try {
      let data = cache.get(t.variant);
      if (!data) cache.set(t.variant, (data = dataOf(tweakData(setup.text, parsed[t.variant]))));
      return fight(parseScenario(setup.raw[t.sc], data), data, t.seed);
    } finally {
      undo();
    }
  };
}

interface Loaded { readonly list: readonly Scenario[]; readonly raw: readonly unknown[] }

function load(words: readonly string[], data: GameData): Loaded {
  const files = readdirSync(SCENARIO_DIR).filter((f) => f.endsWith('.json')).sort().map((f) => `${SCENARIO_DIR}/${f}`);
  const read = (file: string): Loaded => {
    const json = readFileSync(file, 'utf8');
    const group = basename(file, '.json');
    const raw = JSON.parse(json) as unknown;
    try {
      return { list: parseScenarios(json, data, group), raw: Array.isArray(raw) ? raw : [raw] };
    } catch (e: unknown) {
      throw new Error(`${file}: ${e instanceof Error ? e.message : String(e)}`);
    }
  };
  const shipped = files.map(read);
  const all = shipped.flatMap((l) => l.list.map((sc, i) => ({ sc, raw: l.raw[i] })));
  if (words.length === 0) return { list: all.map((x) => x.sc), raw: all.map((x) => x.raw) };
  const picked = words.flatMap((w) => {
    if (w.endsWith('.json') && existsSync(w)) { const l = read(w); return l.list.map((sc, i) => ({ sc, raw: l.raw[i] })); }
    const hit = all.filter((x) => x.sc.id === w || x.sc.group === w);
    if (hit.length === 0) throw new Error(`no scenario, group or file "${w}". Groups: ${[...new Set(all.map((x) => x.sc.group))].join(', ')}. Scenarios: ${all.map((x) => x.sc.id).join(', ')}`);
    return hit;
  });
  return { list: picked.map((x) => x.sc), raw: picked.map((x) => x.raw) };
}

/** Results by [scenario][variant], fights in seed order. */
async function runAll(l: Loaded, text: DataText, variants: readonly Variant[], n: number, jobs: number): Promise<FightResult[][][]> {
  const tasks: Task[] = l.list.flatMap((_, sc) => variants.flatMap((__, variant) => Array.from({ length: n }, (___, seed) => ({ sc, variant, seed }))));
  const setup: Setup = { text, raw: l.raw, variants: variants.map((v) => v.tweaks) };
  const res = await runPool<Setup, Task, FightResult>(fileURLToPath(import.meta.url), setup, tasks, jobs);
  return l.list.map((_, s) => variants.map((__, v) => res.slice((s * variants.length + v) * n, (s * variants.length + v + 1) * n)));
}

function variantsOf(a: Args): Variant[] {
  const set = a.opts.get('set') ?? [];
  const ab = a.opts.get('ab') ?? [];
  if (ab.length === 0) return [{ name: '', tweaks: set }];
  return [{ name: 'as is', tweaks: set }, ...ab.map((x) => ({ name: x, tweaks: [...set, x] }))];
}

const sweepValues = (a: Args): string[] => (a.opts.get('values') ?? []).flatMap((v) => v.split(',')).map((v) => v.trim()).filter(Boolean);

function sweepVariants(a: Args, key: string): Variant[] {
  const values = sweepValues(a);
  if (values.length < 2) throw new Error('lab:sweep KEY --values v1,v2[,...] [scenario ...]: at least two values');
  // `KEY*` sweeps a factor: "weapon.rifle.damage*" --values 0.8,1,1.2
  return values.map((v) => ({ name: v, tweaks: [...(a.opts.get('set') ?? []), `${key}=${v}`] }));
}

function report(l: Loaded, res: readonly FightResult[][][], variants: readonly Variant[], sweep: boolean): Summary[][] {
  const sums = res.map((byVariant) => byVariant.map(summarize));
  if (sweep) {
    const at = (name: string, value: string): Summary => sums[l.list.findIndex((s) => s.id === name)][variants.findIndex((v) => v.name === value)];
    say(sweepTables(l.list.map((s) => s.id), variants.map((v) => v.name), at));
    return sums;
  }
  const rows = sums.flatMap((byVariant, s) => byVariant.map((sum, v): Row => ({ name: v === 0 ? l.list[s].id : '', variant: variants[v].name, s: sum, ...(v > 0 ? pairedZ(res[s][0], res[s][v]) : {}) })));
  say(resultTable(rows));
  return sums;
}

async function main(argv: readonly string[]): Promise<void> {
  const t0 = performance.now();
  const sweep = argv[0] === 'sweep';
  const a = parseArgs(argv.slice(1), ['n', 'set', 'ab', 'jobs', 'json', 'values'], ['list']);
  const text = readText();
  const words = sweep ? a.words.slice(1) : a.words;
  if (sweep && !a.words[0]) throw new Error('lab:sweep KEY --values v1,v2[,...] [scenario ...]');
  const variants = sweep ? sweepVariants(a, a.words[0]) : variantsOf(a);
  for (const v of variants) tweakData(text, parseTweaks(v.tweaks, TABLES)); // a typo stops here, not in a worker
  const l = load(words, dataOf(text));
  if (a.opts.has('list')) { say(l.list.map((s) => `${s.group.padEnd(12)} ${s.id.padEnd(30)} ${s.note}`).join('\n')); return; }
  const n = countOpt(a, 'n', DEFAULT_N);
  const res = await runAll(l, text, variants, n, countOpt(a, 'jobs', defaultJobs()));
  const set = a.opts.get('set') ?? [];
  if (sweep) say(`sweep of ${a.words[0]}${set.length ? `, with ${set.join('; ')}` : ''}\n`);
  else if (set.length) say(`with ${set.join('; ')}\n`);
  const sums = report(l, res, variants, sweep);
  const file = a.opts.get('json')?.at(-1);
  if (file) writeFileSync(file, JSON.stringify(l.list.map((s, i) => ({ scenario: s, variants: variants.map((v, k) => ({ name: v.name, tweaks: v.tweaks, summary: sums[i][k], fights: res[i][k] })) })), null, 1));
  process.stderr.write(`${l.list.length} scenarios x ${variants.length} variants x ${n} fights in ${((performance.now() - t0) / 1000).toFixed(1)} s\n`);
}

if (isMainThread) main(process.argv.slice(2)).catch((e: unknown) => { process.stderr.write(`lab: ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; });
else serve(worker);
