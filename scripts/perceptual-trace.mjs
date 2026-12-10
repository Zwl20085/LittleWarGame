// Perceptual rendering: reads a Chrome trace captured by perceptual-live.mjs (Playwright
// browser.startTracing) and explains the slow frames. The page marks every game frame with
// performance.mark('lwgF') at its start and 'lwgE' at its end. A slow frame's gap is
// [previous lwgE, next lwgF]; for each thread of interest (renderer main, the sim worker, GPU main,
// viz compositor) it reports how busy the thread was in the gap and its top events by overlap.
import { readFileSync } from 'node:fs';

const THREADS = [
  ['renderer main', (n) => n === 'CrRendererMain'],
  ['sim worker', (n) => /DedicatedWorker/.test(n)],
  ['GPU main', (n) => n === 'CrGpuMain'],
  ['viz compositor', (n) => /VizCompositor/.test(n)],
];
const TOP_LEVEL = new Set(['ThreadControllerImpl::RunTask', 'RunTask', 'ThreadPool_RunTask']);

function loadEvents(path) {
  const raw = JSON.parse(readFileSync(path, 'utf8'));
  return Array.isArray(raw) ? raw : raw.traceEvents;
}

/** Thread ids by role; the renderer and worker are those that carry the lwg marks' pid. */
function threadsOf(events, pagePid) {
  const out = new Map();
  for (const e of events) {
    if (e.ph !== 'M' || e.name !== 'thread_name') continue;
    const name = e.args?.name ?? '';
    for (const [role, test] of THREADS) {
      if (!test(name)) continue;
      if ((role === 'renderer main' || role === 'sim worker') && e.pid !== pagePid) continue;
      // Every dedicated worker of the page (the sim worker and the nav pool) gets its own row.
      out.set(`${e.pid}:${e.tid}`, role === 'sim worker' ? `worker ${e.tid}` : role);
    }
  }
  return out;
}

const overlap = (a0, a1, b0, b1) => Math.max(0, Math.min(a1, b1) - Math.max(a0, b0));

/** Slow-frame gaps (ms) with per-thread busy share and top events; `slowMs` defaults to 16.7. */
export function analyseTrace(path, slowMs = 16.7) {
  const events = loadEvents(path);
  const marks = events.filter((e) => e.name === 'lwgF' || e.name === 'lwgE').sort((a, b) => a.ts - b.ts);
  if (marks.length < 4) return { error: `only ${marks.length} lwg marks in the trace` };
  const pagePid = marks[0].pid;
  const roles = threadsOf(events, pagePid);
  const byRole = new Map();
  for (const e of events) {
    if (e.ph !== 'X' || !e.dur) continue;
    const role = roles.get(`${e.pid}:${e.tid}`);
    if (!role) continue;
    if (!byRole.has(role)) byRole.set(role, []);
    byRole.get(role).push(e);
  }
  const starts = marks.filter((m) => m.name === 'lwgF');
  const ends = marks.filter((m) => m.name === 'lwgE');
  const gaps = [];
  for (let i = 1; i < starts.length; i++) {
    const interval = (starts[i].ts - starts[i - 1].ts) / 1000;
    if (interval <= slowMs) continue;
    const prevEnd = ends.filter((m) => m.ts > starts[i - 1].ts && m.ts < starts[i].ts).pop();
    if (!prevEnd) continue;
    gaps.push({ interval, t0: prevEnd.ts, t1: starts[i].ts });
  }
  const workers = [...new Set(roles.values())].filter((r) => r.startsWith('worker'));
  const report = { frames: starts.length, slow: gaps.length, roles: [...new Set(roles.values())], workers: workers.length, gaps: [] };
  for (const g of gaps.slice(0, 12)) {
    const gapMs = (g.t1 - g.t0) / 1000;
    const threads = {};
    for (const [role, list] of byRole) {
      let busy = 0;
      let cpu = 0;
      const names = new Map();
      for (const e of list) {
        const o = overlap(g.t0, g.t1, e.ts, e.ts + e.dur);
        if (!o) continue;
        // tdur = thread (on-core) time; wall minus on-core inside a task = runnable but descheduled, or blocked.
        if (TOP_LEVEL.has(e.name)) { busy += o; if (e.tdur !== undefined) cpu += (e.tdur * o) / e.dur; }
        else names.set(e.name, (names.get(e.name) ?? 0) + o);
      }
      const top = [...names.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4).map(([n, v]) => `${n} ${(v / 1000).toFixed(1)}`);
      threads[role] = { busyMs: busy / 1000, cpuMs: cpu / 1000, top };
    }
    report.gaps.push({ interval: g.interval, gapMs, threads });
  }
  return report;
}

/** One line per thread for each slow gap (for the run log). */
export function formatTrace(r) {
  if (r.error) return [`  trace: ${r.error}`];
  const lines = [`  trace: ${r.frames} frames, ${r.slow} slow; ${r.workers} dedicated worker threads in the page; threads: ${r.roles.join(', ')}`];
  for (const g of r.gaps.slice(0, 6)) {
    lines.push(`  slow ${g.interval.toFixed(1)} ms, gap after game.frame ${g.gapMs.toFixed(1)} ms:`);
    for (const [role, t] of Object.entries(g.threads)) lines.push(`    ${role.padEnd(15)} in tasks ${t.busyMs.toFixed(1)} ms (on core ${t.cpuMs.toFixed(1)} ms) | ${t.top.join(', ')}`);
  }
  return lines;
}
