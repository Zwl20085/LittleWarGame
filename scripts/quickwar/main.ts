import { readFileSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { fileURLToPath } from 'node:url';
import { isMainThread, workerData } from 'node:worker_threads';
import { TABLES } from 'lab-tables';
import { buildGameData } from '../../src/data/loader';
import { TEMPLATE_SETS } from '../../src/data/templateRules';
import { countOpt, parseArgs, type Args } from '../lab/core/args';
import { applyTables, parseTweaks, tweakData } from '../lab/core/tweaks';
import type { DataText } from '../lab/core/overrides';
import { firesTable } from '../lab/core/fires';
import type { WarSet } from '../lab/record/html';
import { compareRuns, compareText, outDir, shownOf, warText, writeWars } from '../lab/record/files';
import { defaultJobs, runPool, serve } from '../lab/core/pool';
import { PRESETS, type Preset } from './presets';
import type { WarResult } from './probe';
import { withProfile, type ProfileReport } from './profile';
import type { MatchConfig } from '../../src/sim/types';
import { homeTable, typeTable, warTable } from './report';
import { serveStaff, startStaff } from './staffThread';
import { runWar } from './war';

/** Quick war command line: `npm run quickwar` (docs/LABS.md, "Whole wars and the war recorder"). */
interface Setup { readonly text: DataText; readonly variants: readonly (readonly string[])[]; readonly preset: Preset; readonly profile: boolean; readonly staff: boolean; readonly fires: boolean; readonly record: { readonly binS?: number } | null }
interface Task { readonly variant: number; readonly seed: number }
/** A thread that is the staff of one war (staffThread.ts), with the switches and tables of that war. */
interface StaffSetup { readonly staffOf: { readonly setup: Setup; readonly variant: number } }
interface Reply { readonly war: WarResult; readonly profile: ProfileReport | null }

const say = (s: string): void => { process.stdout.write(`${s}\n`); };

/** A war's memos live in module state keyed by its world, but switches are module-wide: each worker runs one war at a time and puts the tables back. */
function worker(setup: Setup): (t: Task) => Promise<Reply> {
  return async (t) => {
    const tweaks = parseTweaks(setup.variants[t.variant], TABLES);
    const undo = applyTables(tweaks, TABLES);
    try {
      const text = tweakData(setup.text, tweaks);
      const staff = setup.staff ? (c: MatchConfig) => startStaff(fileURLToPath(import.meta.url), { staffOf: { setup, variant: t.variant } } satisfies StaffSetup, c) : null;
      const go = (): Promise<WarResult> => runWar(buildGameData(text.units, text.weapons, text.rules), setup.preset, t.seed, () => performance.now(), undefined, setup.fires, setup.record, staff);
      if (!setup.profile) return { war: await go(), profile: null };
      const { out, profile } = await withProfile(go);
      return { war: out, profile };
    } finally {
      undo();
    }
  };
}

function presetOf(a: Args): Preset {
  const name = a.words[0] ?? 'quick';
  const p = PRESETS[name];
  if (!p) throw new Error(`no preset "${name}" (${Object.entries(PRESETS).map(([k, v]) => `${k}: ${v.note}`).join('; ')})`);
  const scale = a.opts.get('scale')?.at(-1);
  const map = a.opts.get('map')?.at(-1);
  const sides = Number(a.opts.get('sides')?.at(-1) ?? p.factions);
  if (scale !== undefined && !(Number(scale) > 0)) throw new Error(`--scale needs a number above 0, not "${scale}"`);
  if (map !== undefined && map !== 'medium' && map !== 'large') throw new Error(`--map is medium or large, not "${map}"`);
  if (sides !== 2 && sides !== 3 && sides !== 4) throw new Error(`--sides is 2, 3 or 4, not "${a.opts.get('sides')?.at(-1)}"`);
  const templates = a.opts.get('templates')?.at(-1)?.split(',').map((x) => (x === 'random' ? x : Number(x)));
  if (templates?.some((x) => x !== 'random' && !(Number.isInteger(x) && x >= 1 && x <= TEMPLATE_SETS))) throw new Error(`--templates takes a configuration (1 to ${TEMPLATE_SETS}, or random) for each side, comma separated`);
  return { ...p, ...(templates ? { templates } : {}), factions: sides, untilS: countOpt(a, 'until', p.untilS), ...(scale ? { armyScale: Number(scale) } : {}), ...(map ? { mapSize: map } : {}) };
}

function printProfile(p: ProfileReport): void {
  const show = (title: string, rows: ProfileReport['own']): void => say(`${title}\n${rows.map((r) => `${(100 * r.share).toFixed(1).padStart(6)} %  ${r.name}`).join('\n')}\n`);
  say(`\nprofile over ${p.seconds.toFixed(0)} s of wall time`);
  show('called from the tick, with everything below', p.inTick);
  show('own time by function', p.own);
}

async function main(argv: readonly string[]): Promise<void> {
  const t0 = performance.now();
  const a = parseArgs(argv, ['seeds', 'set', 'ab', 'jobs', 'until', 'scale', 'map', 'sides', 'templates', 'json', 'show', 'side', 'bin', 'out'], ['profile', 'home', 'fires', 'norecord']);
  if (a.words[0] === 'compare') { say(compareRuns(a.words.slice(1), a.opts)); return; }
  const preset = presetOf(a);
  const shown = shownOf(a.opts);
  const text: DataText = { units: readFileSync('docs/data/units.csv', 'utf8'), weapons: readFileSync('docs/data/weapons.csv', 'utf8'), rules: readFileSync('docs/data/rules.json', 'utf8') };
  const set = a.opts.get('set') ?? [];
  const variants = [{ name: set.length ? set.join(';') : 'as is', tweaks: set }, ...(a.opts.get('ab') ?? []).map((x) => ({ name: x, tweaks: [...set, x] }))];
  for (const v of variants) tweakData(text, parseTweaks(v.tweaks, TABLES));
  const seeds = a.opts.has('seeds') ? a.opts.get('seeds')!.flatMap((s) => s.split(',')).map(Number) : preset.seeds;
  if (seeds.some((s) => !Number.isInteger(s))) throw new Error('--seeds takes whole numbers, comma separated');
  const tasks: Task[] = variants.flatMap((_, variant) => seeds.map((seed) => ({ variant, seed })));
  const jobs = countOpt(a, 'jobs', Math.min(defaultJobs(), 10));
  // (a thread more for each war where cores would stand idle; under the profiler everything stays in one)
  const staff = !a.opts.has('profile') && Math.min(jobs, tasks.length) * 2 <= availableParallelism();
  const setup: Setup = { text, variants: variants.map((v) => v.tweaks), preset, profile: a.opts.has('profile'), staff, fires: a.opts.has('fires'), record: a.opts.has('norecord') ? null : a.opts.has('bin') ? { binS: countOpt(a, 'bin', 30) } : {} };
  process.stderr.write(`${tasks.length} wars (${preset.factions} sides, ${preset.mapSize} map, army scale ${preset.armyScale ?? 'as shipped'}, to ${preset.untilS} s), ${jobs} at a time\n`);
  const res = await runPool<Setup, Task, Reply>(fileURLToPath(import.meta.url), setup, tasks, jobs, (n) => process.stderr.write(`  ${n}/${tasks.length} done, ${((performance.now() - t0) / 1000).toFixed(0)} s\n`));
  const by = variants.map((v, k) => ({ name: v.name, rs: res.slice(k * seeds.length, (k + 1) * seeds.length).map((r) => r.war) }));
  say(`${warTable(by)}\n\n${typeTable(by)}`);
  const sets: WarSet[] = by.map((v) => ({ name: v.name, rs: v.rs.flatMap((r) => (r.record ? [r.record] : [])) }));
  if (setup.record) {
    const dir = outDir(a.opts.get('out')?.at(-1), a.words[0] ?? 'quick');
    writeWars(dir, `战争记录：${a.words[0] ?? 'quick'}`, sets);
    say(`\n${warText(sets.slice(0, 1), shown)}`);
    for (const s of sets.slice(1)) say(`\n${compareText(sets[0], s, shown)}`);
    say(`\nwritten: ${dir}/report.html, records.json, csv${sets.length > 1 ? '-*/, compare-*/compare.html' : '/'}`);
  }
  if (a.opts.has('home')) for (const v of by) say(`\n${homeTable(v.name, v.rs)}`);
  if (setup.fires) say(`\n${firesTable(by.map((v) => ({ name: v.name, variant: '', rs: v.rs.flatMap((r) => (r.fires ? [r.fires] : [])) })))}`);
  for (const r of res) if (r.profile) printProfile(r.profile);
  const file = a.opts.get('json')?.at(-1);
  if (file) writeFileSync(file, JSON.stringify({ preset, seeds, variants: by.map((v) => ({ name: v.name, rs: v.rs.map(({ record: _, ...r }) => r) })) }, null, 1));
  process.stderr.write(`${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
}

if (isMainThread) main(process.argv.slice(2)).catch((e: unknown) => { process.stderr.write(`quickwar: ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; });
else if ((workerData as Partial<StaffSetup>).staffOf) {
  const { setup, variant } = (workerData as StaffSetup).staffOf;
  const tweaks = parseTweaks(setup.variants[variant], TABLES);
  applyTables(tweaks, TABLES);
  const text = tweakData(setup.text, tweaks);
  serveStaff(buildGameData(text.units, text.weapons, text.rules));
} else serve(worker);
