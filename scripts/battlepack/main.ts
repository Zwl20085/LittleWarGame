import { fork } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gzipSync } from 'node:zlib';
import { buildGameData } from '../../src/data/loader';
import { playWar, type Job } from './war';

/**
 * THE BATTLE PACK: whole wars without a picture on somebody else's computer, one file back (docs/LABS.md). `pack.mjs` bundles this
 * with the data tables into ONE file that needs nothing but Node.js 20 or newer: node littlewar-battles.mjs [--minutes 30] [--jobs N] [--quick]
 * Nothing goes over the network. The result holds the wars, the processor's name, its cores and memory; no names, no paths.
 */
declare const UNITS_CSV: string;
declare const WEAPONS_CSV: string;
declare const RULES_JSON: string;
declare const BUILD: string;

const num = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const clock = (): number => performance.now();
type Said = { at: number } | { war: unknown };

if (process.send) {
  process.once('message', (job: Job) => {
    const war = playWar(buildGameData(UNITS_CSV, WEAPONS_CSV, RULES_JSON), job, clock, (s) => process.send!({ at: s } satisfies Said));
    process.send!({ war } satisfies Said, () => process.exit(0));
  });
} else void main();

async function main(): Promise<void> {
  const quick = process.argv.includes('--quick');
  const minutes = num('minutes', quick ? 5 : 30);
  const cores = availableParallelism();
  const lanes = Math.max(1, num('jobs', Math.max(1, Math.min(4, Math.floor(cores / 2) - 1))));
  if (!(minutes > 0) || !Number.isFinite(lanes)) { console.log('参数不对：--minutes 和 --jobs 后面要跟正数'); process.exitCode = 1; return; }
  const untilS = minutes * 60;
  // The first war runs alone: its tick times are the measure of this computer.
  const alone: Job = { id: '4方-单独测速', config: { factions: 4, seed: 5 }, untilS: Math.min(600, untilS) };
  const rest: Job[] = quick
    ? [{ id: '1v1-种子7', config: { factions: 2, seed: 7 }, untilS }, { id: '2v2-种子7', config: { factions: 4, teams: '2v2', seed: 7 }, untilS }, { id: '4方-种子7', config: { factions: 4, seed: 7 }, untilS }]
    : [
      { id: '4方-种子7', config: { factions: 4, seed: 7 }, untilS },
      { id: '4方-迷雾-种子11', config: { factions: 4, seed: 11, infoMode: 'fog' }, untilS },
      { id: '2v2-种子7', config: { factions: 4, teams: '2v2', seed: 7 }, untilS },
      { id: '4方-种子3', config: { factions: 4, seed: 3 }, untilS },
      { id: '1v1-种子7', config: { factions: 2, seed: 7 }, untilS },
      { id: '1v1-迷雾-种子3', config: { factions: 2, seed: 3, infoMode: 'fog' }, untilS },
      { id: '1v1-固定地图-种子11', config: { factions: 2, seed: 11, mapId: 'greystone_pinecreek' }, untilS },
    ];
  const jobs = [alone, ...rest];
  const wars: unknown[] = [];
  const failed: string[] = [];
  const begun = new Date();
  const p2 = (n: number): string => String(n).padStart(2, '0');
  const file = `littlewar-result-${begun.getFullYear()}${p2(begun.getMonth() + 1)}${p2(begun.getDate())}-${p2(begun.getHours())}${p2(begun.getMinutes())}.json.gz`;
  const save = (): void => {
    writeFileSync(file, gzipSync(JSON.stringify({ v: 1, build: BUILD, node: process.version, os: process.platform, cpu: cpus()[0]?.model ?? '?', cores, memGB: Math.round(totalmem() / 2 ** 30), lanes, planned: jobs.map((j) => j.id), failed, wars })));
  };
  const self = fileURLToPath(import.meta.url);
  const now = new Map<string, string>();
  const tty = !!process.stdout.isTTY;
  const show = (): void => { if (tty) process.stdout.write(`\r\x1b[K已完成 ${wars.length}/${jobs.length} | ${[...now].map(([k, v]) => `${k} ${v}`).join(' | ')}`.slice(0, (process.stdout.columns ?? 120) + 3)); };
  const line = (s: string): void => { if (tty) process.stdout.write('\r\x1b[K'); console.log(s); };
  const run = (job: Job): Promise<void> => new Promise((done) => {
    const child = fork(self, [], { stdio: ['ignore', 'ignore', 'pipe', 'ipc'], execArgv: ['--max-old-space-size=4096'] });
    let err = '';
    let got = false;
    now.set(job.id, '0%');
    show();
    child.stderr?.on('data', (d: Buffer) => { err = (err + d.toString()).slice(-2000); });
    child.on('message', (x: Said) => {
      if ('at' in x) { now.set(job.id, `${Math.floor((100 * x.at) / job.untilS)}%`); show(); return; }
      got = true;
      wars.push(x.war);
      const o = x.war as { wallS: number; speed: number; error: string; endS: number };
      line(`完成：${job.id}，对局 ${Math.round(o.endS / 60)} 分钟，用时 ${Math.round(o.wallS)} 秒，相当于 ${o.speed} 倍速${o.error ? '（中途出错，错误已写进文件）' : ''}`);
      save();
    });
    child.on('close', (code) => {
      now.delete(job.id);
      if (!got) { failed.push(`${job.id}: exit ${code} ${err.split('\n').find((l) => /Error/.test(l))?.slice(0, 300) ?? ''}`); line(`失败：${job.id}（已记进文件）`); save(); }
      show();
      done();
    });
    child.send(job);
  });
  console.log(`Little War 无画面对战：共 ${jobs.length} 局，每局 ${minutes} 分钟，先单独跑 1 局测速，再同时跑 ${lanes} 局。`);
  console.log(`结果文件：${file}（每打完一局就更新，随时可以按 Ctrl+C 停，已完成的都在里面）\n`);
  await run(alone);
  const queue = [...rest];
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => { for (let j = queue.shift(); j; j = queue.shift()) await run(j); }));
  save();
  line(`\n全部结束，用时 ${Math.round((Date.now() - begun.getTime()) / 60000)} 分钟。请把这个文件发回来：${file}`);
}
