import { fileURLToPath } from 'node:url';
import { isMainThread } from 'node:worker_threads';
import { countOpt, parseArgs } from '../core/args';
import { defaultJobs, runPool, serve } from '../core/pool';
import { CELLS } from './cells';
import { Report } from './field';

/** `npm run lab:production -- [cell ...] [--jobs J] [--list]`: one line a cell; the exit code is 1 when one fails. */
const say = (s: string): void => { process.stdout.write(`${s}\n`); };

/** `10` names 10a to 10c, `1` only 1-income. */
const names = (word: string, id: string): boolean => id.startsWith(word) && !/^\d/.test(id.slice(word.length));

/** The cell that measures time runs alone, after the others. */
const ALONE = '11-speed';

function cell(id: string): boolean {
  const r = new Report();
  const t0 = performance.now();
  try {
    CELLS[id](r);
  } catch (e: unknown) {
    r.check(`stopped: ${e instanceof Error ? (e.stack ?? e.message) : String(e)}`, false);
  }
  say(`${r.ok ? 'PASS' : 'FAIL'} ${id} ${((performance.now() - t0) / 1000).toFixed(1)}s | ${r.notes.join('; ')}`);
  return r.ok;
}

async function main(): Promise<void> {
  const a = parseArgs(process.argv.slice(2), ['jobs'], ['list']);
  const all = Object.keys(CELLS);
  if (a.opts.has('list')) { say(all.join('\n')); return; }
  for (const w of a.words) if (!all.some((id) => names(w, id))) throw new Error(`no production cell "${w}" (${all.join(', ')})`);
  const ids = a.words.length > 0 ? all.filter((id) => a.words.some((w) => names(w, id))) : all;
  const file = fileURLToPath(import.meta.url);
  const queue = ids.filter((id) => id !== ALONE);
  const good: boolean[] = [];
  // (a worker of its own for each cell: nothing one leaves behind reaches the next)
  const line = async (): Promise<void> => {
    for (let id = queue.shift(); id !== undefined; id = queue.shift()) good.push(...await runPool<null, string, boolean>(file, null, [id], 1));
  };
  await Promise.all(Array.from({ length: countOpt(a, 'jobs', defaultJobs()) }, line));
  if (ids.includes(ALONE)) good.push(...await runPool<null, string, boolean>(file, null, [ALONE], 1));
  const bad = good.filter((x) => !x).length;
  say(bad > 0 ? `${bad} of ${good.length} cells fail` : `all ${good.length} cells pass`);
  if (bad > 0) process.exitCode = 1;
}

if (isMainThread) await main();
else serve<null, string, boolean>(() => cell);
