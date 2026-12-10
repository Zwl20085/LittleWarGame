// Perceptual rendering scripts: the two-lane protocol of .perf.queue/RULES.txt (v2 + amendments),
// shared by perceptual-frame.mjs (timing lane) and perceptual-shots.mjs (stills lane).
import { execSync, spawn } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, rmSync, statSync, unlinkSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

export const ROOT = process.cwd();
const LOCK = join(ROOT, '.perf.lock.d');
const STILLS = join(ROOT, '.stills.d');
const QUEUE = join(ROOT, '.perf.queue');
/** GPU busy limit at the start and end of a timing hold (amendment 2026-12-08T03:10Z). */
export const GPU_BUSY_MAX = 12;

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stamp = () => new Date().toISOString().replace(/\.\d+Z$/, 'Z');
const log = (...a) => process.stdout.write(`[lanes ${stamp()}] ${a.join(' ')}\n`);

const stillsFiles = () => (existsSync(STILLS) ? readdirSync(STILLS).filter((f) => f.endsWith('.txt')) : []);

/** Stills lane: wait for a free slot (no timing lock, fewer than 2 holders), take it. */
// One file per process (`<name>-<pid>.txt`): two of my runs in the lane at once must not release each other's slot.
const stillsFile = (name) => join(STILLS, `${name}-${process.pid}.txt`);

const WAIT = join(ROOT, '.stills.wait');
const TURN = join(QUEUE, 'STILLS_TURN');

/** .stills.wait entries, oldest first (by modification time). */
function waitOrder() {
  if (!existsSync(WAIT)) return [];
  return readdirSync(WAIT).filter((f) => f.endsWith('.txt')).map((f) => ({ f, t: statSync(join(WAIT, f)).mtimeMs })).sort((a, b) => a.t - b.t).map((x) => x.f);
}

/**
 * RULES 02:15Z / 03:55Z: register in .stills.wait (one file per process); take a slot only when no timing
 * lock exists, no ticket's turn is due (STILLS_TURN present, or no ticket waiting), fewer than 2 holders
 * run, and this waiter is among the two oldest. The wait file is removed on entry.
 */
export async function takeStills(name, what) {
  mkdirSync(STILLS, { recursive: true });
  mkdirSync(WAIT, { recursive: true });
  const mine = stillsFile(name);
  const waitName = `${name}-${process.pid}.txt`;
  const waitFile = join(WAIT, waitName);
  writeFileSync(waitFile, `${name}: waiting for ${what}, pid ${process.pid}, since ${stamp()}\n`);

  let freeSince = 0;
  for (;;) {
    const turnOk = existsSync(TURN) || tickets().length === 0;
    // RULE 04:05Z: a free slot not taken by the older waiters within 2 min may go to the next waiter.
    const free = !existsSync(LOCK) && turnOk && stillsFiles().length < 2;
    freeSince = free ? freeSince || Date.now() : 0;
    // One place per OWNER (file name without -<pid>), ranked by its oldest file; an owner already
    // holding a slot waits until it is released (lead, 04:50Z).
    const owner = (f) => f.replace(/\.txt$/, '').replace(/-\d+$/, '');
    const owners = [...new Set(waitOrder().map(owner))];
    const holding = stillsFiles().some((f) => owner(f) === name);
    const rank = owners.indexOf(name);
    const myTurn = !holding && (rank >= 0 && rank < 2 || (free && Date.now() - freeSince > 120000 && rank === 2));
    if (!existsSync(LOCK) && turnOk && myTurn && stillsFiles().length < 2) {
      writeFileSync(mine, `${name}: ${what}, pid ${process.pid}, started ${stamp()}\n`);
      if (!existsSync(LOCK) && stillsFiles().length <= 2) {
        if (existsSync(waitFile)) unlinkSync(waitFile);
        log(`stills lane taken (${what})`);
        return;
      }
      unlinkSync(mine);
      await sleep(60000);
      continue;
    }
    logRamEveryMinute();
    await sleep(10000);
  }
}

export function releaseStills(name) {
  const mine = stillsFile(name);
  if (existsSync(mine)) unlinkSync(mine);
  // RULE 03:55Z: the stills holder who finishes last ends the stills turn.
  if (stillsFiles().length === 0 && existsSync(TURN)) { unlinkSync(TURN); log('STILLS_TURN removed (last stills holder)'); }
  log('stills lane released');
}

/** True when a timing lock appeared: a stills holder finishes the current shot and yields. */
export const timingLockPresent = () => existsSync(LOCK);

export function gpuBusy() {
  const out = execSync('nvidia-smi --query-gpu=utilization.gpu --format=csv,noheader,nounits').toString().trim();
  return Number(out.split(/\r?\n/)[0]);
}

const tickets = () => readdirSync(QUEUE).filter((f) => /^\d{8}T\d{6}-.+\.txt$/.test(f)).sort();

/** New ticket at the back of the timing queue. */
export function queueTicket(name, what) {
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\.\d+Z$/, '');
  const file = `${ts}-${name}.txt`;
  writeFileSync(join(QUEUE, file), `${name}: ${what} queued ${stamp()}\n`);
  log(`queued ${file}`);
  return file;
}

/**
 * Timing lane: wait until this ticket is the oldest, no lock exists and the stills lane is empty,
 * take the lock, then require GPU busy <= GPU_BUSY_MAX (re-read for up to 2 min). Returns the
 * GPU reading, or null after releasing the lock if the GPU never settled (caller requeues).
 */
export async function takeTiming(ticket, owner) {
  for (;;) {
    const q = tickets();
    if (!q.includes(ticket)) throw new Error(`ticket ${ticket} is no longer in the queue`);
    // RULE 03:55Z: tickets wait during a stills turn; a STILLS_TURN older than 16 min may be removed.
    if (existsSync(TURN) && ageMin(TURN) > 16) { unlinkSync(TURN); log('stale STILLS_TURN removed'); }
    if (q[0] === ticket && !existsSync(LOCK) && !existsSync(TURN) && stillsFiles().length === 0) {
      try { mkdirSync(LOCK); } catch { await sleep(5000); continue; }
      writeFileSync(join(LOCK, 'owner.txt'), `${owner}, started ${stamp()}\n`);
      log(`timing lock taken (${ticket})`);
      for (let k = 0; k < 9; k++) {
        const g = gpuBusy();
        log(`GPU busy ${g} % (start check ${k + 1})`);
        if (g <= GPU_BUSY_MAX) return g;
        await sleep(15000);
      }
      releaseTiming(ticket, false);
      return null;
    }
    logRamEveryMinute();
    // 2 s poll: a 20 s poll lost a 20 s free window to another owner (09:18Z).
    await sleep(2000);
  }
}

let lastRamLog = 0;
/** Lead's request: waiters log free RAM each minute, so a silent exit can be matched to memory. */
function logRamEveryMinute() {
  if (Date.now() - lastRamLog < 60000) return;
  lastRamLog = Date.now();
  try { log(`waiting; free RAM ${freeRamGb().toFixed(2)} GB`); } catch { /* transient */ }
}

/** Release the timing lock; `done` also removes the ticket. */
export function releaseTiming(ticket, done = true) {
  rmSync(LOCK, { recursive: true, force: true });
  if (done && existsSync(join(QUEUE, ticket))) unlinkSync(join(QUEUE, ticket));
  // RULE 03:55Z: after a finished timing hold it is the stills lane's turn.
  if (done) writeFileSync(TURN, `${stamp()}\n`);
  log(`timing lock released${done ? ', ticket removed, STILLS_TURN written' : ''}`);
}

/** Age of a file in minutes (stale checks). */
export const ageMin = (f) => (Date.now() - statSync(f).mtimeMs) / 60000;

/**
 * Read-only GPU telemetry while a timed run measures: `nvidia-smi -lms 500` core clock (MHz), board
 * power (W) and utilisation (%), each sample stamped on arrival; `between` averages a time window.
 */
export function startGpuSampler() {
  // Also temperature and the clock-event (throttle) reason bitmask: 0x20 = SW thermal slowdown,
  // 0x4 = SW power cap, 0x8 = HW slowdown (nvidia-smi documentation).
  const proc = spawn('nvidia-smi', ['--query-gpu=clocks.gr,power.draw,utilization.gpu,temperature.gpu,clocks_throttle_reasons.active', '--format=csv,noheader,nounits', '-lms', '500']);
  const samples = [];
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const parts = buf.slice(0, i).split(',').map((x) => x.trim());
      buf = buf.slice(i + 1);
      const [clock, power, util, temp] = parts.slice(0, 4).map(Number);
      const reasons = parseInt(parts[4] ?? '0', 16) || 0;
      if (Number.isFinite(clock)) samples.push({ t: Date.now(), clock, power, util, temp, thermal: reasons & 0x20 ? 1 : 0, powerCap: reasons & 0x4 ? 1 : 0 });
    }
  });
  const mean = (a, k) => a.reduce((x, o) => x + o[k], 0) / Math.max(1, a.length);
  return {
    between(t0, t1) {
      const s = samples.filter((o) => o.t >= t0 && o.t <= t1);
      return { n: s.length, clock: mean(s, 'clock'), power: mean(s, 'power'), util: mean(s, 'util'), temp: mean(s, 'temp'), thermalShare: mean(s, 'thermal'), powerCapShare: mean(s, 'powerCap') };
    },
    stop() { proc.kill(); },
  };
}

/** Free physical memory (GB), Windows. */
export function freeRamGb() {
  const kb = Number(execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_OperatingSystem).FreePhysicalMemory"').toString().trim());
  return kb / 1048576;
}

/** AMENDMENT 7: wait until at least 6 GB of RAM is free before a page launch, logging every reading. */
export async function waitForRam(minGb = 6) {
  for (;;) {
    const gb = freeRamGb();
    log(`free RAM ${gb.toFixed(2)} GB`);
    if (gb >= minGb) return gb;
    await sleep(60000);
  }
}

/**
 * Read-only Windows performance counter sampled every 2 s via Get-Counter (AMENDMENT 10: paging;
 * the lead's (a): total CPU). `path` uses "|" for the backslashes, e.g. "|Memory|Pages/sec".
 */
export function startCounterSampler(path) {
  const bs = String.fromCharCode(92);
  const ps = `Get-Counter -Counter "${path.split('|').join(bs)}" -SampleInterval 2 -Continuous | ForEach-Object { [Console]::Out.WriteLine([math]::Round($_.CounterSamples[0].CookedValue, 1)) }`;
  const proc = spawn('powershell', ['-NoProfile', '-Command', ps]);
  const samples = [];
  let buf = '';
  proc.stdout.on('data', (d) => {
    buf += d.toString();
    for (let i = buf.indexOf('\n'); i >= 0; i = buf.indexOf('\n')) {
      const v = Number(buf.slice(0, i).trim());
      buf = buf.slice(i + 1);
      if (Number.isFinite(v)) samples.push({ t: Date.now(), v });
    }
  });
  return {
    between(t0, t1) {
      const s = samples.filter((o) => o.t >= t0 && o.t <= t1).map((o) => o.v);
      return { n: s.length, mean: s.reduce((a, b) => a + b, 0) / Math.max(1, s.length), max: s.length ? Math.max(...s) : 0 };
    },
    stop() { proc.kill(); },
  };
}

/** Paging (hard faults, pages/s). */
export const startPagingSampler = () => startCounterSampler("|Memory|Pages/sec");
/** Total CPU busy % over all logical cores. */
export const startCpuSampler = () => startCounterSampler("|Processor(_Total)|% Processor Time");

/** CPU seconds per process (read-only Get-Process snapshot): Map pid -> { name, cpu }. */
export function cpuSnapshot() {
  const json = execSync('powershell -NoProfile -Command "Get-Process | Where-Object { $_.CPU -ne $null } | Select-Object Id, ProcessName, CPU | ConvertTo-Json -Compress"', { maxBuffer: 8 << 20 }).toString();
  const list = JSON.parse(json);
  return new Map(list.map((p) => [p.Id, { name: p.ProcessName, cpu: p.CPU }]));
}

/** Top `n` processes by CPU between two snapshots, in % of one logical core. */
export function topCpu(a, b, seconds, n = 5) {
  const rows = [];
  for (const [pid, e] of b) {
    const d = e.cpu - (a.get(pid)?.cpu ?? e.cpu);
    if (d > 0) rows.push({ pid, name: e.name, pctCore: (d / seconds) * 100 });
  }
  return rows.sort((x, y) => y.pctCore - x.pctCore).slice(0, n);
}

/** PIDs of the browser launched with `marker` in its command line and all its descendants (WMI, read-only). */
export function browserPids(marker) {
  const json = execSync('powershell -NoProfile -Command "Get-CimInstance Win32_Process -Filter \\"Name=\'chrome.exe\'\\" | Select-Object ProcessId, ParentProcessId, CommandLine | ConvertTo-Json -Compress"', { maxBuffer: 16 << 20 }).toString();
  const list = [].concat(JSON.parse(json || '[]'));
  const roots = list.filter((p) => (p.CommandLine ?? '').includes(marker) && !(p.CommandLine ?? '').includes('--type=')).map((p) => p.ProcessId);
  const mine = new Set(roots);
  for (let grew = true; grew;) {
    grew = false;
    for (const p of list) if (!mine.has(p.ProcessId) && mine.has(p.ParentProcessId)) { mine.add(p.ProcessId); grew = true; }
  }
  return mine;
}

/** Kernel paged pool (GB), read-only: the leak the lead tracks at the start of each hold. */
export function pagedPoolGb() {
  const v = Number(execSync('powershell -NoProfile -Command "(Get-CimInstance Win32_PerfRawData_PerfOS_Memory).PoolPagedBytes"').toString().trim());
  return v / 1073741824;
}

/**
 * RULE 03:35Z, self-defending holds: every 5 s, CPU per process; a process that is not ours
 * (`isMine(pid)`) above `maxPct` % of one core on two consecutive samples is an offender (pid,
 * name, command line, parent are recorded once). Read-only.
 */
export function startForeignWatch(isMine, maxPct = 30, everyMs = 5000) {
  let prev = cpuSnapshot();
  let prevT = Date.now();
  const strikes = new Map();
  const offenders = [];
  const timer = setInterval(() => {
    try {
      const snap = cpuSnapshot();
      const now = Date.now();
      const secs = (now - prevT) / 1000;
      const hot = new Set();
      for (const r of topCpu(prev, snap, secs, 12)) {
        if (r.pid === process.pid || isMine(r.pid) || /^(Idle|System)$/i.test(r.name) || r.pctCore <= maxPct) continue;
        hot.add(r.pid);
        const n = (strikes.get(r.pid) ?? 0) + 1;
        strikes.set(r.pid, n);
        if (n === 2) {
          let cmd = '';
          try { cmd = execSync(`powershell -NoProfile -Command "(Get-CimInstance Win32_Process -Filter 'ProcessId=${r.pid}' | ForEach-Object { [string]$_.ParentProcessId + ' ' + $_.CommandLine })"`).toString().trim(); } catch { /* gone */ }
          offenders.push({ t: now, pid: r.pid, name: r.name, pctCore: r.pctCore, parentAndCmd: cmd.slice(0, 300) });
        }
      }
      for (const pid of [...strikes.keys()]) if (!hot.has(pid)) strikes.delete(pid);
      prev = snap; prevT = now;
    } catch { /* transient */ }
  }, everyMs);
  return {
    /** Offenders seen since `t0` (ms). */
    since: (t0) => offenders.filter((o) => o.t >= t0),
    /** Any foreign process currently over the threshold (one strike or more). */
    active: () => strikes.size > 0,
    stop: () => clearInterval(timer),
  };
}
