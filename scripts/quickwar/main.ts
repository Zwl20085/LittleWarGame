import { readFileSync, writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { TABLES } from 'lab-tables';
import { buildGameData } from '../../src/data/loader';
import { countOpt, parseArgs, type Args } from '../lab/core/args';
import { applyTables, parseTweaks, tweakData } from '../lab/core/tweaks';
import type { DataText } from '../lab/core/overrides';
import { defaultJobs, runPool, serve } from '../lab/core/pool';
import { PRESETS, type Preset } from './presets';
import type { WarResult } from './probe';
import { withProfile, type ProfileReport } from './profile';
import { homeTable, typeTable, warTable } from './report';
import { runWar } from './war';

/** Quick war command line: `npm run quickwar` (see .probe/5.2/lab/README.md). */
interface Setup { readonly text: DataText; readonly variants: readonly (readonly string[])[]; readonly preset: Preset; readonly profile: boolean }
interface Task { readonly variant: number; readonly seed: number }
interface Reply { readonly war: WarResult; readonly profile: ProfileReport | null }

const say = (s: string): void => { process.stdout.write(`${s}\n`); };

/** A war's memos live in module state keyed by its world, but switches are module-wide: each worker runs one war at a time and puts the tables back. */
function worker(setup: Setup): (t: Task) => Reply {
  return (t) => {
    const tweaks = parseTweaks(setup.variants[t.variant], TABLES);
    const undo = applyTables(tweaks, TABLES);
    try {
      const text = tweakData(setup.text, tweaks);
      const go = (): WarResult => runWar(buildGameData(text.units, text.weapons, text.rules), setup.preset, t.seed, () => performance.now());
      if (!setup.profile) return { war: go(), profile: null };
      const { out, profile } = withProfile(go);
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
  if (scale !== undefined && !(Number(scale) > 0)) throw new Error(`--scale needs a number above 0, not "${scale}"`);
  if (map !== undefined && map !== 'medium' && map !== 'large') throw new Error(`--map is medium or large, not "${map}"`);
  return { ...p, untilS: countOpt(a, 'until', p.untilS), ...(scale ? { armyScale: Number(scale) } : {}), ...(map ? { mapSize: map } : {}) };
}

function printProfile(p: ProfileReport): void {
  const show = (title: string, rows: ProfileReport['own']): void => say(`${title}\n${rows.map((r) => `${(100 * r.share).toFixed(1).padStart(6)} %  ${r.name}`).join('\n')}\n`);
  say(`\nprofile over ${p.seconds.toFixed(0)} s of wall time`);
  show('called from the tick, with everything below', p.inTick);
  show('own time by function', p.own);
}

async function main(argv: readonly string[]): Promise<void> {
  const t0 = performance.now();
  const a = parseArgs(argv, ['seeds', 'set', 'ab', 'jobs', 'until', 'scale', 'map', 'json'], ['profile', 'home']);
  const preset = presetOf(a);
  const text: DataText = { units: readFileSync('docs/data/units.csv', 'utf8'), weapons: readFileSync('docs/data/weapons.csv', 'utf8'), rules: readFileSync('docs/data/rules.json', 'utf8') };
  const set = a.opts.get('set') ?? [];
  const variants = [{ name: set.length ? set.join(';') : 'as is', tweaks: set }, ...(a.opts.get('ab') ?? []).map((x) => ({ name: x, tweaks: [...set, x] }))];
  for (const v of variants) tweakData(text, parseTweaks(v.tweaks, TABLES));
  const seeds = a.opts.has('seeds') ? a.opts.get('seeds')!.flatMap((s) => s.split(',')).map(Number) : preset.seeds;
  if (seeds.some((s) => !Number.isInteger(s))) throw new Error('--seeds takes whole numbers, comma separated');
  const tasks: Task[] = variants.flatMap((_, variant) => seeds.map((seed) => ({ variant, seed })));
  const setup: Setup = { text, variants: variants.map((v) => v.tweaks), preset, profile: a.opts.has('profile') };
  const jobs = countOpt(a, 'jobs', Math.min(defaultJobs(), 10));
  process.stderr.write(`${tasks.length} wars (${preset.mapSize} map, army scale ${preset.armyScale ?? 'as shipped'}, to ${preset.untilS} s), ${jobs} at a time\n`);
  const res = await runPool<Setup, Task, Reply>(fileURLToPath(import.meta.url), setup, tasks, jobs, (n) => process.stderr.write(`  ${n}/${tasks.length} done, ${((performance.now() - t0) / 1000).toFixed(0)} s\n`));
  const by = variants.map((v, k) => ({ name: v.name, rs: res.slice(k * seeds.length, (k + 1) * seeds.length).map((r) => r.war) }));
  say(`${warTable(by)}\n\n${typeTable(by)}`);
  if (a.opts.has('home')) for (const v of by) say(`\n${homeTable(v.name, v.rs)}`);
  for (const r of res) if (r.profile) printProfile(r.profile);
  const file = a.opts.get('json')?.at(-1);
  if (file) writeFileSync(file, JSON.stringify({ preset, seeds, variants: by }, null, 1));
  process.stderr.write(`${((performance.now() - t0) / 1000).toFixed(0)} s\n`);
}

if (isMainThread) main(process.argv.slice(2)).catch((e: unknown) => { process.stderr.write(`quickwar: ${e instanceof Error ? e.message : String(e)}\n`); process.exitCode = 1; });
else serve(worker);
