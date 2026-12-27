import { fork } from 'node:child_process';
import { existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { availableParallelism, cpus, totalmem } from 'node:os';
import { fileURLToPath } from 'node:url';
import { gunzipSync, gzipSync } from 'node:zlib';
import { buildGameData } from '../../src/data/loader';
import { playWar, type Job } from './war';

/**
 * THE BATTLE PACK: whole wars without a picture on somebody else's computer, one file back (docs/LABS.md). `pack.mjs` bundles this
 * with the data tables into ONE file that needs nothing but Node.js 20 or newer: node littlewar-battles.mjs [--pack long|short] [--jobs N] [--scale 0.1: a tenth of the length]
 * Nothing goes over the network. The result holds the wars, the processor's name, its cores and memory; no names, no paths.
 */
declare const UNITS_CSV: string;
declare const WEAPONS_CSV: string;
declare const RULES_JSON: string;
declare const BUILD: string;

const num = (k: string, d: number): number => { const i = process.argv.indexOf(`--${k}`); return i >= 0 ? Number(process.argv[i + 1]) : d; };
const clock = (): number => performance.now();
type Said = { at: number } | { war: unknown };

const MIN = 60;
const PACKS: Readonly<Record<string, readonly Job[]>> = {
  /** Before a release, on the owner's computer: every number of sides, open and in fog, on the maps by hand and generated ones. The longest first. */
  long: [
    { id: '4方-单独测速', config: { factions: 4, seed: 5 }, untilS: 10 * MIN },
    { id: '4方-种子7', config: { factions: 4, seed: 7 }, untilS: 60 * MIN },
    { id: '4方-迷雾-种子11', config: { factions: 4, seed: 11, infoMode: 'fog' }, untilS: 60 * MIN },
    { id: '4方-固定地图-种子3', config: { factions: 4, seed: 3, mapId: 'four_cities' }, untilS: 45 * MIN },
    { id: '2v2-种子7', config: { factions: 4, teams: '2v2', seed: 7 }, untilS: 45 * MIN },
    { id: '2v2-迷雾-种子13', config: { factions: 4, teams: '2v2', seed: 13, infoMode: 'fog' }, untilS: 45 * MIN },
    { id: '3方-种子9', config: { factions: 3, seed: 9 }, untilS: 45 * MIN },
    { id: '3方-迷雾-种子21', config: { factions: 3, seed: 21, infoMode: 'fog' }, untilS: 45 * MIN },
    { id: '1v1-种子3', config: { factions: 2, seed: 3 }, untilS: 45 * MIN },
    { id: '1v1-种子7', config: { factions: 2, seed: 7 }, untilS: 45 * MIN },
    { id: '1v1-迷雾-种子9', config: { factions: 2, seed: 9, infoMode: 'fog' }, untilS: 45 * MIN },
    { id: '1v1-双翼-种子5', config: { factions: 2, seed: 5, mapId: 'two_wings' }, untilS: 45 * MIN },
    { id: '1v1-灰石镇-迷雾-种子11', config: { factions: 2, seed: 11, mapId: 'greystone_pinecreek', infoMode: 'fog' }, untilS: 30 * MIN },
  ],
  /** Before a commit that touches the command: three short wars (check.mjs), and one with room for raids. */
  short: [
    { id: '1v1-two_wings-5', config: { factions: 2, seed: 5, mapId: 'two_wings' }, untilS: 600 },
    { id: '1v1-greystone-7', config: { factions: 2, seed: 7, mapId: 'greystone_pinecreek' }, untilS: 480 },
    { id: '1v1-greystone-8', config: { factions: 2, seed: 8, mapId: 'greystone_pinecreek' }, untilS: 480 },
    { id: '4-four_cities-7', config: { factions: 4, seed: 7, mapId: 'four_cities' }, untilS: 300 },
  ],
};

if (process.send) {
  process.once('message', (job: Job) => {
    const war = playWar(buildGameData(UNITS_CSV, WEAPONS_CSV, RULES_JSON), job, clock, (s) => process.send!({ at: s } satisfies Said));
    process.send!({ war } satisfies Said, () => process.exit(0));
  });
} else void main();

async function main(): Promise<void> {
  const at = process.argv.indexOf('--pack');
  const pack = at >= 0 ? process.argv[at + 1] : 'long';
  const cores = availableParallelism();
  const lanes = Math.max(1, num('jobs', Math.max(1, Math.min(6, Math.floor(cores / 2) - 1))));
  const scale = num('scale', 1);
  if (!PACKS[pack] || !(scale > 0) || !Number.isFinite(lanes)) { console.log(`参数不对：--pack 是 ${Object.keys(PACKS).join(' / ')} 之一，--jobs 和 --scale 后面要跟正数`); process.exitCode = 1; return; }
  // (the first war of the long pack runs alone: its tick times are the measure of this computer)
  const jobs = PACKS[pack].map((j) => ({ ...j, untilS: Math.max(10, Math.round(j.untilS * scale)) }));
  const begun = new Date();
  // ONE FILE, named after the build: started again after a stop it goes on with what is missing.
  const file = `littlewar-result-${BUILD}${pack === 'long' ? '' : `-${pack}`}.json.gz`;
  type War = { id: string; untilS: number; wallS: number; speed: number; error: string; endS: number };
  let wars: War[] = [];
  // (the .part is there when the last write was cut off, or could not take the file's place: whichever holds more)
  for (const from of [file, `${file}.part`]) if (existsSync(from)) try {
    const old = JSON.parse(gunzipSync(readFileSync(from)).toString()) as { build: string; wars: War[] };
    const has = old.wars.filter((w) => jobs.some((j) => j.id === w.id && j.untilS === w.untilS));
    if (old.build === BUILD && has.length > wars.length) wars = has;
  } catch { /* (cut off while it was written) */ }
  const failed: string[] = [];
  // (Windows: a virus scanner or another program may hold the file at that moment. What is not written now is written with the next war, and at the end)
  const save = (): boolean => { try { write(); return true; } catch { return false; } };
  const write = (): void => {
    writeFileSync(`${file}.part`, gzipSync(JSON.stringify({ v: 2, build: BUILD, node: process.version, os: process.platform, cpu: cpus()[0]?.model ?? '?', cores, memGB: Math.round(totalmem() / 2 ** 30), lanes, planned: jobs.map((j) => j.id), failed, wars })));
    renameSync(`${file}.part`, file);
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
      const o = x.war as War;
      wars.push(o);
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
  const queue = jobs.filter((j) => !wars.some((w) => w.id === j.id));
  console.log(`Little War 无画面对战：共 ${jobs.length} 局${wars.length ? `，已完成 ${wars.length} 局，接着跑其余的` : ''}。同时跑 ${lanes} 局。`);
  console.log('随时可以关掉窗口或按 Ctrl+C 停，已打完的都保存着，再次运行会接着跑。\n');
  if (pack === 'long' && queue[0]?.id === jobs[0].id) await run(queue.shift()!);
  await Promise.all(Array.from({ length: Math.min(lanes, queue.length) }, async () => { for (let j = queue.shift(); j; j = queue.shift()) await run(j); }));
  for (let k = 0; k < 20 && !save(); k++) await new Promise((ok) => setTimeout(ok, 500));
  if (!save()) { line(`结果文件写不进去（${file}），请关掉正在打开它的程序，再双击一次 run.bat。`); process.exitCode = 1; return; }
  line(`\n全部结束，用时 ${Math.round((Date.now() - begun.getTime()) / 60000)} 分钟。请把这个文件发回来：${file}`);
}
