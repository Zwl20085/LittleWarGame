import { existsSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { TABLES } from 'lab-tables';
import { buildGameData } from '../../src/data/loader';
import type { GameData } from '../../src/data/types';
import { countOpt, parseArgs, type Args } from './core/args';
import { bandBreaks, familyName, type BaseScenario, type Family, type FamilyRow } from './core/family';
import type { DataText } from './core/overrides';
import { compareText, outDir, shownOf, warText, writeWars } from './record/files';
import type { WarRecord } from './record/record';
import { defaultJobs, runPool, serve } from './core/pool';
import { layout } from './core/table';
import { applyTables, parseTweaks, tweakData } from './core/tweaks';
import { DEFAULT_FAMILY, FAMILIES, familyOf } from './families';

/**
 * The lab: `npm run lab`, `npm run lab:sweep`, `node scripts/lab/start.mjs <run|sweep|list>`.
 *
 *   run   [scenario | group | family | file.json ...] [--n N] [--seed0 K (first seed: long sets in pieces)] [--set X] [--ab X] [--jobs J] [--json FILE] [--list] [--nocheck]
 *         [--record [--show TABLES] [--side N] [--out DIR]] (combat and command: the war recorder, record/)
 *   sweep KEY --values v1,v2[,...] [scenario ...]
 *   list  [scenario ...]
 *
 * Every scenario is a short experiment of one family (core/family.ts) with a wall-clock budget; the lab stops
 * with an error code when a scenario is over its budget or (on the shipped data) outside its `expect` bands.
 * Whole wars are not run here: see `npm run quickwar` and, before a release only, `npm run release:check`.
 */
const SCENARIO_DIR = 'scripts/lab/scenarios';

interface Setup { readonly text: DataText; readonly raw: readonly unknown[]; readonly families: readonly string[]; readonly variants: readonly (readonly string[])[] }
interface Task { readonly sc: number; readonly variant: number; readonly seed: number }
interface Reply { readonly r: unknown; readonly ms: number }
interface Variant { readonly name: string; readonly tweaks: readonly string[] }
interface Item { readonly sc: BaseScenario; readonly raw: unknown; readonly family: Family }

const say = (s: string): void => { process.stdout.write(`${s}\n`); };
const readText = (): DataText => ({ units: readFileSync('docs/data/units.csv', 'utf8'), weapons: readFileSync('docs/data/weapons.csv', 'utf8'), rules: readFileSync('docs/data/rules.json', 'utf8') });
const dataOf = (t: DataText): GameData => buildGameData(t.units, t.weapons, t.rules);

/** Tables are module state: a worker writes a variant's values, builds the data and runs, then puts the old values back. */
function worker(setup: Setup): (t: Task) => Reply {
  const parsed = setup.variants.map((v) => parseTweaks(v, TABLES));
  const cache = new Map<number, GameData>();
  return (t) => {
    const undo = applyTables(parsed[t.variant], TABLES);
    try {
      let data = cache.get(t.variant);
      if (!data) cache.set(t.variant, (data = dataOf(tweakData(setup.text, parsed[t.variant]))));
      const family = familyOf(setup.families[t.sc]);
      const sc = family.parse(setup.raw[t.sc], data, 'file');
      const t0 = performance.now();
      const r = family.run(sc, data, t.seed);
      return { r, ms: performance.now() - t0 };
    } finally {
      undo();
    }
  };
}

/** A file's scenarios: one object or a list; `def`: the family of those that name none. */
function readFile(file: string, def: string, data: GameData): Item[] {
  try {
    const raw = JSON.parse(readFileSync(file, 'utf8')) as unknown;
    return (Array.isArray(raw) ? raw : [raw]).map((r) => {
      const family = familyOf(familyName(r, def));
      return { sc: family.parse(r, data, basename(file, '.json')), raw: r, family };
    });
  } catch (e: unknown) {
    throw new Error(`${file}: ${e instanceof Error ? e.message : String(e)}`);
  }
}

/** scenarios/*.json are combat, scenarios/<family>/*.json that family's. */
function shipped(data: GameData): Item[] {
  const jsons = (dir: string): string[] => readdirSync(dir).filter((f) => f.endsWith('.json')).sort().map((f) => `${dir}/${f}`);
  const dirs = readdirSync(SCENARIO_DIR).filter((d) => statSync(`${SCENARIO_DIR}/${d}`).isDirectory()).sort();
  for (const d of dirs) familyOf(d);
  const all = [...jsons(SCENARIO_DIR).flatMap((f) => readFile(f, DEFAULT_FAMILY, data)), ...dirs.flatMap((d) => jsons(`${SCENARIO_DIR}/${d}`).flatMap((f) => readFile(f, d, data)))];
  const seen = new Set<string>();
  for (const x of all) {
    if (seen.has(x.sc.id)) throw new Error(`scenario "${x.sc.id}" appears twice in ${SCENARIO_DIR}`);
    seen.add(x.sc.id);
  }
  return all;
}

function load(words: readonly string[], data: GameData): Item[] {
  const all = shipped(data);
  if (words.length === 0) return all;
  return words.flatMap((w) => {
    if (w.endsWith('.json') && existsSync(w)) return readFile(w, basename(dirname(w)) in FAMILIES ? basename(dirname(w)) : DEFAULT_FAMILY, data);
    const hit = all.filter((x) => x.sc.id === w || x.sc.group === w || x.sc.family === w);
    if (hit.length === 0) throw new Error(`no scenario, group, family or file "${w}". Families: ${Object.keys(FAMILIES).join(', ')}. Groups: ${[...new Set(all.map((x) => x.sc.group))].join(', ')}. Scenarios: ${all.map((x) => x.sc.id).join(', ')}`);
    return hit;
  });
}

interface Ran { /** [scenario][variant] -> runs in seed order */ readonly res: unknown[][][]; /** [scenario][variant] -> summed run time of the worker threads (s) */ readonly busy: number[][]; readonly workers: number; readonly n: readonly number[] }

/** --seed0 K: the first seed of a piece; 0 is the first piece and is accepted like any other. */
function seed0Of(a: { readonly opts: ReadonlyMap<string, readonly string[]> }): number {
  const v = a.opts.get('seed0')?.at(-1);
  if (v === undefined) return 0;
  const n = Number(v);
  if (!Number.isInteger(n) || n < 0) throw new Error(`--seed0 needs a whole number from 0 up, not "${v}"`);
  return n;
}

async function runAll(items: readonly Item[], text: DataText, variants: readonly Variant[], nOpt: number | null, jobs: number, seed0 = 0): Promise<Ran> {
  const n = items.map((x) => nOpt ?? x.family.defaultN);
  const tasks: Task[] = items.flatMap((_, sc) => variants.flatMap((__, variant) => Array.from({ length: n[sc] }, (___, k) => ({ sc, variant, seed: seed0 + k }))));
  const setup: Setup = { text, raw: items.map((x) => x.raw), families: items.map((x) => x.family.name), variants: variants.map((v) => v.tweaks) };
  const out = await runPool<Setup, Task, Reply>(fileURLToPath(import.meta.url), setup, tasks, jobs);
  let k = 0;
  const cut = items.map((_, s) => variants.map(() => out.slice(k, (k += n[s]))));
  return { res: cut.map((v) => v.map((rs) => rs.map((x) => x.r))), busy: cut.map((v) => v.map((rs) => rs.reduce((a, x) => a + x.ms, 0) / 1000)), workers: Math.max(1, jobs), n };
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

/** The families' own tables, one block per family that has scenarios in this run. */
function report(items: readonly Item[], ran: Ran, variants: readonly Variant[], sweep: boolean): void {
  const families = [...new Set(items.map((x) => x.family))];
  const blocks = families.map((family) => {
    const idx = items.flatMap((x, i) => (x.family === family ? [i] : []));
    const title = families.length > 1 ? `== ${family.name} ==\n` : '';
    if (sweep) return title + family.sweep(idx.map((i) => items[i].sc.id), variants.map((v) => v.name), (name, value) => ran.res[idx.find((i) => items[i].sc.id === name)!][variants.findIndex((v) => v.name === value)]);
    const rows = idx.flatMap((i) => variants.map((v, k): FamilyRow<unknown> => ({ name: k === 0 ? items[i].sc.id : '', variant: v.name, results: ran.res[i][k], ...(k > 0 ? { base: ran.res[i][0] } : {}) })));
    return title + family.table(rows);
  });
  say(blocks.join('\n\n'));
}

/**
 * Time and bands. A scenario's wall time is the run time of its slowest variant shared over the worker threads (--jobs),
 * for the family's default number of runs (so --n 200 does not break a budget made for 24, and --n 1 measures the same thing).
 * Bands are for the shipped data: they are checked on the first variant when nothing is --set, and not in a sweep.
 */
function check(items: readonly Item[], ran: Ran, shippedData: boolean): number {
  let bad = 0;
  const rows = items.map((x, i) => {
    const wall = (Math.max(...ran.busy[i]) / Math.min(ran.workers, x.family.defaultN)) * (x.family.defaultN / ran.n[i]);
    const breaks = [...(wall > x.sc.budgetS ? [`OVER BUDGET by ${(wall - x.sc.budgetS).toFixed(1)} s`] : []), ...(shippedData ? bandBreaks(x.sc.expect, x.family.metrics(ran.res[i][0])) : [])];
    if (breaks.length) bad++;
    const bands = Object.keys(x.sc.expect).length;
    return [x.sc.id, x.family.name, String(ran.n[i]), wall.toFixed(2), String(x.sc.budgetS), breaks.length ? breaks.join('; ') : bands && shippedData ? `ok (${bands} band${bands > 1 ? 's' : ''})` : 'ok'];
  });
  say(`\nwall time per scenario (s, for the family's default number of runs on ${ran.workers} threads) and checks\n${layout(['scenario', 'family', 'runs', 'wall s', 'budget s', 'check'], rows, [true, true, false, false, false, true])}`);
  return bad;
}

/** Families whose runs can be recorded (--record). */
const RECORDED: readonly string[] = ['combat', 'command'];

/** --record: the war recorder's tables and files of every scenario that kept a record (record/files.ts). */
function records(items: readonly Item[], ran: Ran, variants: readonly Variant[], shown: ReturnType<typeof shownOf>, out: string | undefined): void {
  items.forEach((x, i) => {
    const sets = variants.map((v, k) => ({ name: v.name || 'as is', rs: ran.res[i][k].flatMap((r) => { const w = (r as { record?: WarRecord }).record; return w ? [w] : []; }) }));
    if (sets.some((s) => s.rs.length === 0)) return;
    const dir = outDir(out && items.length > 1 ? `${out}/${x.sc.id}` : out, x.sc.id);
    writeWars(dir, `实验记录：${x.sc.id}`, sets);
    say(`\n== ${x.sc.id} ==\n${warText(sets.slice(0, 1), shown)}`);
    for (const s of sets.slice(1)) say(`\n${compareText(sets[0], s, shown)}`);
    say(`written: ${dir}/report.html`);
  });
}

async function main(argv: readonly string[]): Promise<void> {
  const t0 = performance.now();
  const cmd = argv[0];
  if (cmd !== 'run' && cmd !== 'sweep' && cmd !== 'list') throw new Error('lab <run|sweep|list> ... (npm run lab, npm run lab:sweep)');
  const sweep = cmd === 'sweep';
  const a = parseArgs(argv.slice(1), ['n', 'set', 'ab', 'jobs', 'json', 'values', 'seed0', 'show', 'side', 'out'], ['list', 'nocheck', 'record']);
  const text = readText();
  const words = sweep ? a.words.slice(1) : a.words;
  if (sweep && !a.words[0]) throw new Error('lab:sweep KEY --values v1,v2[,...] [scenario ...]');
  const variants = sweep ? sweepVariants(a, a.words[0]) : variantsOf(a);
  for (const v of variants) tweakData(text, parseTweaks(v.tweaks, TABLES)); // a typo stops here, not in a worker
  const recorded = a.opts.has('record');
  const shown = shownOf(a.opts);
  const items = load(words, dataOf(text)).map((x) => (recorded && RECORDED.includes(x.family.name) ? { ...x, raw: { ...(x.raw as object), record: true } } : x));
  if (cmd === 'list' || a.opts.has('list')) { say(items.map((x) => `${x.sc.family.padEnd(9)} ${x.sc.group.padEnd(12)} ${x.sc.id.padEnd(30)} ${x.sc.note}`).join('\n')); return; }
  const ran = await runAll(items, text, variants, a.opts.has('n') ? countOpt(a, 'n', 1) : null, countOpt(a, 'jobs', defaultJobs()), seed0Of(a));
  const set = a.opts.get('set') ?? [];
  if (sweep) say(`sweep of ${a.words[0]}${set.length ? `, with ${set.join('; ')}` : ''}\n`);
  else if (set.length) say(`with ${set.join('; ')}\n`);
  report(items, ran, variants, sweep);
  if (recorded) records(items, ran, variants, shown, a.opts.get('out')?.at(-1));
  const bad = check(items, ran, !sweep && set.length === 0);
  const file = a.opts.get('json')?.at(-1);
  if (file) {
    writeFileSync(file, JSON.stringify(items.map((x, i) => ({
      scenario: x.sc,
      variants: variants.map((v, k) => ({ name: v.name, tweaks: v.tweaks, metrics: x.family.metrics(ran.res[i][k]), ...(x.family.summary ? { summary: x.family.summary(ran.res[i][k]) } : {}), busyS: ran.busy[i][k], results: ran.res[i][k] })),
    })), null, 1));
  }
  const runs = ran.n.reduce((s, n) => s + n * variants.length, 0);
  // (a piece that wrote no results is a failure whatever --nocheck says: a caller that only reads the table must not take silence for a run)
  const empty = items.filter((_, i) => ran.res[i].some((v) => v.length === 0)).map((x) => x.sc.id);
  if (runs === 0 || empty.length > 0) { process.stderr.write(`lab: no results for ${empty.join(', ') || 'any scenario'}\n`); process.exitCode = 2; }
  process.stderr.write(`${items.length} scenarios x ${variants.length} variants, ${runs} runs in ${((performance.now() - t0) / 1000).toFixed(1)} s\n`);
  if (bad > 0) {
    process.stderr.write(`lab: ${bad} scenario${bad > 1 ? 's' : ''} over budget or outside the expected band${a.opts.has('nocheck') ? ' (--nocheck: not an error)' : ''}\n`);
    if (!a.opts.has('nocheck')) process.exitCode = 1;
  }
}

if (isMainThread) main(process.argv.slice(2)).catch((e: unknown) => { process.stderr.write(`lab: ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; });
else serve(worker);
