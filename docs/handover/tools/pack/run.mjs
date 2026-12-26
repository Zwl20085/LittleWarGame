// Runs the jobs of jobs.json side by side and puts every output into one file. Node.js 20 or newer: node run.mjs [--jobs N]
// Stopped half way? Start it again: finished jobs are not repeated. Nothing goes over the network.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';

const here = dirname(fileURLToPath(import.meta.url));
const jobs = JSON.parse(readFileSync(join(here, 'jobs.json'), 'utf8'));
const i = process.argv.indexOf('--jobs');
const lanes = Math.max(1, i > 0 ? Number(process.argv[i + 1]) || 1 : Math.min(5, Math.floor(availableParallelism() / 2) - 1));
const out = join(here, 'out');
const work = join(here, 'work');
mkdirSync(out, { recursive: true });
mkdirSync(work, { recursive: true });
const RESULT = join(here, 'littlewar-pack2-result.json.gz');
const failed = {};
const took = {};
const save = () => {
  const files = {};
  for (const j of jobs) if (existsSync(join(out, j.out))) files[j.out] = readFileSync(join(out, j.out), 'utf8');
  writeFileSync(RESULT, gzipSync(JSON.stringify({ v: 1, pack: 2, lanes, took, failed, files })));
};
const todo = jobs.filter((j) => !existsSync(join(out, j.out)));
let done = jobs.length - todo.length;
console.log(`第二包：共 ${jobs.length} 个任务，已完成 ${done} 个，同时跑 ${lanes} 个。随时可以按 Ctrl+C 停，下次再运行会接着跑没完成的。`);
const kids = new Set();
process.on('SIGINT', () => { for (const k of kids) k.kill(); save(); console.log('\n已停止，完成的部分已保存。'); process.exit(0); });
const run = (j) => new Promise((ok) => {
  const t = Date.now();
  rmSync(join(work, j.out), { force: true });
  const k = spawn(process.execPath, ['--max-old-space-size=4096', join(here, 'bundles', j.file), ...j.args], { cwd: work, stdio: ['ignore', 'ignore', 'pipe'] });
  kids.add(k);
  let err = '';
  k.stderr.on('data', (d) => { err = (err + d).slice(-1500); });
  k.on('close', (code) => {
    kids.delete(k);
    const min = Math.round((Date.now() - t) / 6000) / 10;
    done++;
    if (code === 0 && existsSync(join(work, j.out))) { renameSync(join(work, j.out), join(out, j.out)); took[j.out] = min; console.log(`[${done}/${jobs.length}] 完成 ${j.out}，${min} 分钟`); }
    else { failed[j.out] = `exit ${code} ${(err.split('\n').find((l) => /Error/.test(l)) ?? '').replace(/\S*[\\/]\S*/g, '').slice(0, 300)}`; console.log(`[${done}/${jobs.length}] 失败 ${j.out}（已记进结果文件）`); }
    save();
    ok();
  });
});
await Promise.all(Array.from({ length: Math.min(lanes, todo.length) }, async () => { for (let j = todo.shift(); j; j = todo.shift()) await run(j); }));
save();
console.log('\n全部结束，请把这个文件发回来：littlewar-pack2-result.json.gz');
