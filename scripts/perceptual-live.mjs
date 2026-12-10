// Perceptual rendering: the LIVE worst case (worker sim running), 2560x1440, uncapped (launch flags as
// scripts/perceptual-ruler.mjs, AMENDMENT 8), seed 7 after ff 900. Page side: perceptual-liveprobe.mjs.
// MODE=art (default): the 5.0 art at 8x (overview, mid, close) and at 1x (mid, overview); worker
//   snapshot sizes and rate at both speeds; visible objects per view.
// MODE=baseline: new art (A) and every art flag old (B: BASELINE_FLAGS) as alternating single-page
//   loads in one hold (ORDER=AB|BA), each settled 20 s, then mid and overview at 8x (one indicative pair).
// Segment validity (AMENDMENT 12): free RAM >= 3.5 GB and Pages/sec <= 150 during the segment, else it is
//   re-measured (up to 3 attempts); RAM and paging are reported per segment.
// Per segment: rAF interval mean/p50/p95/p99/max and histogram, main-thread sections, worker message
// deserialise + apply, slow-frame share with/without a worker message, GL uploads/compiles, draws per
// pass, renderer.info, GPU timer (upper bound), long tasks. One timing hold (load and ff included).
// The summer art hold of 11:25 used the first version of this script (.probe/perceptual/perceptual-live.v1.mjs).
// Usage: BROWSER_EXE=<chromium> [MODE=art|baseline] [SMOKE=1] node scripts/perceptual-live.mjs <season> <ticket> [frames=1200]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { installLiveProbe } from './perceptual-liveprobe.mjs';
import { analyseTrace, formatTrace } from './perceptual-trace.mjs';
import { startHeapSampling, topAllocators } from './perceptual-heap.mjs';
import { browserPids, cpuSnapshot, pagedPoolGb, startForeignWatch, topCpu, freeRamGb, gpuBusy, queueTicket, releaseStills, releaseTiming, startCpuSampler, startGpuSampler, startPagingSampler, takeStills, takeTiming, waitForRam } from './perceptual-lanes.mjs';

const [, , season = 'summer', ticketArg, framesArg = '1200'] = process.argv;
const MODE = process.env.MODE ?? 'art';
const SMOKE = process.env.SMOKE === '1';
// FRAMES for the smoke is short; the full run keeps 1200 (freeze test segments too).
const FRAMES = SMOKE ? 90 : Number(framesArg);
const FF = SMOKE ? 120 : 900;
/** Every flag that restores 4.x drawing (the 5.0 effects, camera and diet have no old switch). */
const BASELINE_FLAGS = '&units=old&buildings=old&veg=old&water=old&trains=old&forts=old&ground=off&post=off&chimneys=off';
const base = process.env.PERF_URL ?? 'http://localhost:4197';
const log = (s) => process.stdout.write(`${s}\n`);
// RAM_MIN env: the lead allowed 5 GB for the single-page holds (AMENDMENT 10 note); a hold under 3.5 GB is invalid.
const RAM_MIN = Number(process.env.RAM_MIN ?? 6);

let ticket = ticketArg;
let gpuStart = null;
if (SMOKE) { await waitForRam(RAM_MIN); await takeStills('perceptual', `perceptual-live smoke ${MODE} ${season}`); }
else for (;;) {
  gpuStart = await takeTiming(ticket, `perceptual (perceptual engineer) LIVE ${MODE} ${season}: load + ff 900 + live measurement, <= 10 min`);
  if (gpuStart !== null) {
    if (freeRamGb() >= RAM_MIN) { log(`free RAM ${freeRamGb().toFixed(2)} GB`); break; }
    log(`free RAM ${freeRamGb().toFixed(2)} GB below ${RAM_MIN}: lock released, ticket kept, re-check in 60 s`);
    releaseTiming(ticket, false);
    await waitForRam(RAM_MIN);
    continue;
  }
  releaseTiming(ticket, true);
  ticket = queueTicket('perceptual', `LIVE ${MODE} ${season} (requeued: GPU busy above limit)`);
}
const holdStart = Date.now();
log(`hold start: free RAM ${freeRamGb().toFixed(2)} GB, kernel paged pool ${pagedPoolGb().toFixed(2)} GB`);
const sampler = startGpuSampler();
const paging = startPagingSampler();
const cpuAll = startCpuSampler();
const ramStart = freeRamGb();
let ramMin = ramStart;
const ramLog = [];
const ramTimer = setInterval(() => { try { const v = freeRamGb(); ramMin = Math.min(ramMin, v); ramLog.push({ t: Date.now(), v }); } catch { /* transient */ } }, 3000);
/** AMENDMENT 12: per measured segment, free RAM >= 3.5 GB and paging near idle (40-70 pages/s); else re-measure. */
const RAM_FLOOR = 3.5;
const PAGING_MAX = 150;
/** Before a segment: wait (up to 60 s) for paging under 100 pages/s and no foreign CPU load. */
async function quiet(tag, view) {
  const t0 = Date.now();
  for (;;) {
    const p = paging.between(Date.now() - 6000, Date.now());
    if ((p.n === 0 || p.mean < 100) && !watch.active()) return;
    if (Date.now() - t0 > 60000) { log(`  [${tag} ${view}] not quiet after 60 s (paging ${p.mean.toFixed(0)} pages/s, foreign load ${watch.active()}): measuring anyway`); return; }
    await new Promise((r) => setTimeout(r, 2000));
  }
}
const SETTLE_MS = 20000;
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE,
  // --enable-precise-memory-info: exact performance.memory (GC detection); it does not change rendering.
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-precise-memory-info'],
});
const errors = [];
const tracePaths = [];
// Self-defending hold (RULE 03:35Z): foreign CPU load is watched every 5 s; this run's own processes
// (its browser tree, this node, the samplers) are excluded. The browser set is refreshed every 15 s.
let mine = new Set(); let mineAt = 0;
const isMine = (pid) => {
  if (Date.now() - mineAt > 15000) { try { mine = browserPids('--enable-precise-memory-info'); } catch { /* keep */ } mineAt = Date.now(); }
  return mine.has(pid);
};
const watch = startForeignWatch(isMine);
const results = { season, mode: MODE, frames: FRAMES, ff: FF, gpuStart, baselineFlags: MODE === 'baseline' ? BASELINE_FLAGS : null, runs: [] };
try {
  if (MODE === 'baseline') await baseline(); else await art();
} finally {
  await browser.close().catch(() => {});
  sampler.stop();
  watch.stop();
  paging.stop();
  cpuAll.stop();
  clearInterval(ramTimer);
  await new Promise((r) => setTimeout(r, 3000));
  results.ram = { start: ramStart, min: ramMin, end: freeRamGb() };
  log(`free RAM over the hold: start ${ramStart.toFixed(2)} GB, min ${ramMin.toFixed(2)} GB (load/ff dips are logged, not disqualifying: AMENDMENT 12), end ${results.ram.end.toFixed(2)} GB`);
  results.gpuEnd = gpuBusy();
  results.hold = { start: new Date(holdStart).toISOString(), end: new Date().toISOString() };
  log(`GPU busy at start ${gpuStart} %, at end ${results.gpuEnd} %; hold ${results.hold.start} - ${results.hold.end}`);
  if (SMOKE) releaseStills('perceptual'); else releaseTiming(ticket, true);
}
// Trace analysis runs after the lock is released (parsing is CPU-heavy and not part of the measurement).
for (const [key, path] of tracePaths) {
  const r = analyseTrace(path);
  results.traces = { ...(results.traces ?? {}), [key]: r };
  log(`
[${season} trace ${key}] ${path}`);
  for (const line of formatTrace(r)) log(line);
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const out = `.probe/perceptual/results/live-${MODE}-${season}-${results.hold.start.replace(/[:.]/g, '')}${SMOKE ? '-smoke' : ''}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);
if (errors.length) log('page errors:\n' + errors.slice(0, 10).join('\n'));

async function openWar(extra) {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => errors.push(e.message));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}${extra}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  // Absolute game time (g.fastForwardTo): the same state on every load; the tick reached is logged.
  const tick = await page.evaluate((s) => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(s); }, FF);
  log(`  fastForwardTo(${FF}) reached tick ${tick}`);
  results.ffTicks = [...(results.ffTicks ?? []), tick];
  await page.evaluate(() => window.__game.renderer.setQualityMode('high'));
  await page.evaluate(installLiveProbe);
  return page;
}

async function info(page) {
  results.browser = `${process.env.BROWSER_EXE} ${browser.version()}`;
  results.gpuString = await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e.UNMASKED_RENDERER_WEBGL); });
  log(`browser ${results.browser}; WebGL renderer: ${results.gpuString}`);
}


async function segment(page, tag, view, speed) {
  await page.evaluate((sp) => { const g = window.__game; if (sp > 0) { g.ctx.speed = sp; g.ctx.paused = false; } else g.ctx.paused = true; }, speed);
  await page.evaluate(views()[view]);
  await page.waitForTimeout(1500);
  for (let attempt = 1; ; attempt++) {
    await quiet(tag, view);
    const snapA = cpuSnapshot();
    const t0 = Date.now();
    const o = await page.evaluate((n) => window.__live.measure(n), FRAMES);
    const t1 = Date.now();
    o.topCpu = cpuTop(snapA, t0);
    o.tel = sampler.between(t0, t1);
    o.paging = paging.between(t0, t1);
    o.cpuAll = cpuAll.between(t0, t1);
    const ram = ramLog.filter((x) => x.t >= t0 && x.t <= t1).map((x) => x.v);
    o.ram = { min: ram.length ? Math.min(...ram) : freeRamGb(), n: ram.length };
    o.attempt = attempt;
    // A10: a foreign process using more than half a core during the segment (vitest, build, another browser) spoils it.
    o.foreign = watch.since(t0).map((x) => ({ ...x, pctCore: x.pctCore }));
    const bad = o.ram.min < RAM_FLOOR || o.paging.mean > PAGING_MAX || o.foreign.length > 0;
    // Re-measure only while the hold has time for it (B1 overran to 12:50 on re-measures).
    const timeLeft = 9.6 * 60000 - (Date.now() - holdStart);
    if (!bad || attempt >= 3 || timeLeft < 60000) { if (bad) o.invalid = true; return finish(page, tag, view, o); }
    log(`  [${tag} ${view}] segment dropped (RAM min ${o.ram.min.toFixed(2)} GB, paging ${o.paging.mean.toFixed(0)} pages/s, foreign CPU ${o.foreign.map((x) => `${x.name} ${x.pid} ${x.pctCore.toFixed(0)} % [${x.parentAndCmd}]`).join(', ') || 'none'}): re-measuring`);
  }
}

async function finish(page, tag, view, o) {
  o.visible = await page.evaluate(() => window.__live.visibleObjects());
  results.runs.push({ tag, view, ...o });
  report(tag, view, o);
  return o;
}

async function art() {
  const page = await openWar('');
  await info(page);
  log(`[${season}] art: loaded + ff ${FF} s in ${((Date.now() - holdStart) / 1000).toFixed(0)} s; settling ${SETTLE_MS / 1000} s live at 8x`);
  await page.evaluate(() => { const g = window.__game; g.ctx.speed = 8; g.ctx.paused = false; });
  await page.waitForTimeout(SMOKE ? 3000 : SETTLE_MS);
  // speed 0 = paused at the same view and unit count (rendering only, no sim messages).
  // PLAN=short: the 8x mid / overview re-profile (lead, 2026-12-09) with heap profiles afterwards.
  const plan = SMOKE ? [[8, 'mid'], [0, 'mid'], [1, 'mid']] : process.env.PLAN === 'short' ? [[8, 'mid'], [8, 'overview']] : [[8, 'overview'], [8, 'mid'], [8, 'close'], [0, 'mid'], [1, 'mid'], [1, 'overview']];
  // SMOKE_TRACE=1 (with SMOKE=1): only the trace step, for checking it alone.
  for (const [speed, view] of process.env.SMOKE_TRACE === '1' ? [] : plan) {
    await segment(page, speed === 0 ? 'art paused' : `art ${speed}x`, view, speed);
    if (view !== 'mid' || speed === 0) continue;
    const sizes = await page.evaluate((n) => window.__live.snapshotSizes(n), 12);
    results.runs.at(-1).snapshotSizes = sizes;
    const m = (k) => sizes.reduce((a, s) => a + s[k], 0) / sizes.length;
    log(`  snapshots at ${speed}x: units ${(m('unitsBytes') / 1024).toFixed(0)} KB transferred, typed total ${(m('typedBytes') / 1024).toFixed(0)} KB, cloned rest ~${(m('clonedJsonChars') / 1024).toFixed(0)} K JSON chars; largest cloned: ${sizes[0].top.map(([k, v]) => `${k} ${(v / 1024).toFixed(0)}K`).join(', ')}`);
  }
  const left = () => 9.6 * 60000 - (Date.now() - holdStart);
  if (process.env.PLAN === 'short') { await heapProfiles(page); return; }
  if (process.env.SMOKE_TRACE !== '1') await uploadsAndFreeze(page);
  if (process.env.SMOKE_TRACE === '1' && left() > 100000) await heapProfiles(page);
  if (left() > 75000) await traces(page); else log(`[${season}] traces skipped: ${(left() / 1000).toFixed(0)} s left in the hold`);
}

/** ~5 s Chrome trace per view at 8x (and mid paused), analysed for what each thread does in slow gaps. */
async function traces(page) {
  // 'v8', 'cc' and 'disabled-by-default-gpu.service' made a 2 s trace 262 MB (too large to parse in node);
  // GC stays visible through v8.gc, GPU-process work through gpu / viz.
  const cats = ['toplevel', 'v8.gc', 'gpu', 'viz', 'benchmark', 'blink.user_timing'];
  const plan = SMOKE ? [['mid', 8]] : [['overview', 8], ['mid', 8], ['close', 8], ['mid', 0]];
  for (const [view, speed] of plan) {
    if (9.6 * 60000 - (Date.now() - holdStart) < 30000) { log(`[${season}] remaining traces skipped: hold budget`); break; }
    await page.evaluate((sp) => { const g = window.__game; if (sp > 0) { g.ctx.speed = sp; g.ctx.paused = false; } else g.ctx.paused = true; }, speed);
    await page.evaluate(views()[view]);
    await page.waitForTimeout(1500);
    const path = `.probe/perceptual/trace-${season}-${view}-${speed ? `${speed}x` : 'paused'}.json`;
    await browser.startTracing(page, { path, categories: cats });
    // The frame marks (lwgF / lwgE) exist only while the probe measures: measure during the trace.
    const snapA = cpuSnapshot();
    const t0 = Date.now();
    const o = await page.evaluate((n) => window.__live.measure(n), SMOKE ? 150 : 350);
    await browser.stopTracing();
    const top = cpuTop(snapA, t0);
    log(`
[${season} traced segment ${view} ${speed ? `${speed}x` : 'paused'}] ${o.n} frames, ${((o.over16 / o.n) * 100).toFixed(1)} % over 16.7 ms, p99 ${o.interval.p99.toFixed(1)} ms; top CPU: ${top.map((p) => `${p.name} ${p.pid}${p.mine ? ' [this run]' : ''} ${p.pctCore.toFixed(0)}`).join(', ')}`);
    if (o.programsCreated?.length) log(`  programs created: ${o.programsCreated.map((c) => `#${c.frame} ${c.type}/${c.name || '?'} (frame ${c.interval?.toFixed(1) ?? '?'} ms)`).join('; ')}`);
    tracePaths.push([`${view} ${speed ? `${speed}x` : 'paused'}`, path]);
  }
}

/** Upload attribution per view (untimed: it scans the scene every frame), then the freeze refutation test at mid. */
async function uploadsAndFreeze(page) {
  let top = null;
  for (const view of SMOKE ? ['mid'] : ['overview', 'mid']) {
    await page.evaluate(() => { const g = window.__game; g.ctx.speed = 8; g.ctx.paused = false; });
    await page.evaluate(views()[view]);
    await page.waitForTimeout(1500);
    const u = await page.evaluate((n) => window.__live.uploads(n), SMOKE ? 30 : 120);
    results.uploads = { ...(results.uploads ?? {}), [view]: u };
    log(`
[${season} uploads 8x ${view}] attributed ${u.totalMBPerFrame.toFixed(2)} MB/frame (attribute/texture versions that changed; compare the GL-hooked bytes above)`);
    for (const x of u.rows.slice(0, 10)) log(`  ${x.mbPerFrame.toFixed(3).padStart(7)} MB/frame  ${x.uploadsPerFrame.toFixed(2)} uploads/frame  full ${x.full} sub ${x.sub} new ${x.created}  ${x.tex ? 'TEXTURE ' : ''}${x.sizeKB.toFixed(0)} KB  ${x.key}`);
    if (view === 'mid') top = u.rows.find((x) => !x.tex)?.key ?? null;
  }
  if (!top) return;
  log(`
[${season} freeze test 8x mid] frozen uploader: ${top}`);
  const segs = [];
  for (const freeze of [false, true, false]) {
    if (freeze) log(`  froze ${await page.evaluate((k) => window.__live.freeze(k), top)} attribute(s)`);
    segs.push(await segment(page, `freeze ${freeze ? 'ON' : 'off'} 8x`, 'mid', 8));
    if (freeze) await page.evaluate(() => window.__live.unfreeze());
  }
  const share = (o) => (o.over16 / o.n) * 100;
  log(`  share > 16.7 ms: off ${share(segs[0]).toFixed(1)} %, frozen ${share(segs[1]).toFixed(1)} %, off ${share(segs[2]).toFixed(1)} %`);
}

/**
 * Baseline as alternating single-page loads (AMENDMENT 9 memory; lead's call): one page at a time,
 * ORDER=AB or BA (alternate between holds), each settled 20 s live at 8x, then mid and overview at 8x.
 * One pair per hold: indicative, not an 8b verdict.
 */
async function baseline() {
  const order = (process.env.ORDER ?? 'AB').split('');
  for (const k of order) {
    if (k !== order[0] && Date.now() - holdStart > 5 * 60000) { log(`[${season}] baseline ${k}: skipped, ${((Date.now() - holdStart) / 60000).toFixed(1)} min into the hold`); break; }
    const page = await openWar(k === 'A' ? '' : BASELINE_FLAGS);
    if (k === order[0]) await info(page);
    log(`[${season}] baseline ${k === 'A' ? 'new art' : 'old art'}: loaded + ff ${FF} s at ${((Date.now() - holdStart) / 1000).toFixed(0)} s into the hold; settling`);
    await page.evaluate(() => { const g = window.__game; g.ctx.speed = 8; g.ctx.paused = false; });
    await page.waitForTimeout(SMOKE ? 3000 : SETTLE_MS);
    for (const view of SMOKE ? ['mid'] : ['mid', 'overview']) await segment(page, `baseline ${k === 'A' ? 'new art' : 'old art'} 8x`, view, 8);
    await page.close();
  }
}

function report(tag, view, o) {
  const f = (x) => x.toFixed(2);
  const i = o.interval;
  const c = (k) => o.counters[k]?.mean ?? 0;
  log(`\n[${season} ${tag} ${view}] ${o.n} frames, ppm ${o.ppm.toFixed(2)}, ${o.units} units, ${o.visible} visible objects | interval mean ${f(i.mean)} p50 ${f(i.p50)} p95 ${f(i.p95)} p99 ${f(i.p99)} max ${f(i.max)} | over 16.7 ms: ${o.over16} (${((o.over16 / o.n) * 100).toFixed(1)} %) | hist ${o.hist.map(([b, n]) => `${b}:${n}`).join(' ')}`);
  log(`  GPU ${f(o.gpu.mean)} p95 ${f(o.gpu.p95)} | clock ${o.tel.clock.toFixed(0)} MHz util ${o.tel.util.toFixed(0)} % | system CPU ${o.cpuAll.mean.toFixed(0)} % (16 logical) | free RAM min ${o.ram.min.toFixed(2)} GB | paging ${o.paging.mean.toFixed(0)} pages/s mean, ${o.paging.max.toFixed(0)} max (n ${o.paging.n})${o.invalid ? ' | INVALID after 3 attempts' : o.attempt > 1 ? ` | attempt ${o.attempt}` : ''} | sim lag ${o.lag.toFixed(1)} | worker msgs ${o.msgPerSec.toFixed(1)}/s | long tasks ${o.longTasks.length} (${o.longTasks.map((t) => t.toFixed(0)).join(',')})`);
  log(`  info/frame: calls ${c('info.calls').toFixed(0)} tris ${(c('info.triangles') / 1e3).toFixed(0)}k programs ${c('info.programs').toFixed(0)} geometries ${c('info.geometries').toFixed(0)} textures ${c('info.textures').toFixed(0)} | draws main ${c('draws: main').toFixed(0)} shadow ${c('draws: shadow').toFixed(0)} post/fx ${c('draws: post/fx').toFixed(0)} | per frame: texture uploads ${c('texture upload calls').toFixed(2)} (${(c('texture upload bytes') / 1024).toFixed(0)} KB, ${f(c('texture upload ms'))} ms) buffer uploads ${c('buffer upload calls').toFixed(1)} (${(c('buffer upload bytes') / 1024).toFixed(0)} KB, ${f(c('buffer upload ms'))} ms) compiles ${c('shader compile calls').toFixed(3)} links ${c('program link calls').toFixed(3)}`);
  log(`  main thread per frame (mean / p99 ms): ${Object.entries(o.sections).sort((a, b) => b[1].mean - a[1].mean).filter(([, v]) => v.mean >= 0.02 || v.p99 >= 1).map(([k, v]) => `${k} ${f(v.mean)}/${f(v.p99)}`).join(' | ')}`);
  const sp = o.snapSplit;
  log(`  frames with a worker message: ${sp.withMsg} (${(sp.slowWithMsg * 100).toFixed(1)} % over 16.7) | without: ${sp.noMsg} (${(sp.slowNoMsg * 100).toFixed(1)} % over 16.7)`);
  if (o.topCpu) log(`  top CPU (% of one core): ${o.topCpu.map((p) => `${p.name} ${p.pid}${p.mine ? ' [this run]' : ''} ${p.pctCore.toFixed(0)}`).join(', ')}`);
  if (o.programsCreated?.length) log(`  programs created: ${o.programsCreated.map((c) => `#${c.frame} ${c.type}/${c.name || '?'} (frame ${c.interval?.toFixed(1) ?? '?'} ms)`).join('; ')}`);
  if (o.slowVsFast) log(`  slow vs fast frames (ms, share of the extra game.frame time): ${o.slowVsFast.filter((x) => x.slow - x.fast >= 0.1).slice(0, 8).map((x) => `${x.k} ${x.slow.toFixed(1)} vs ${x.fast.toFixed(1)} (${(x.share * 100).toFixed(0)} %)`).join(' | ')}`);
  if (o.gapHist) log(`  frames between consecutive slow frames: ${Object.entries(o.gapHist).map(([d, n]) => `${d === '12' ? '>=12' : d}:${n}`).join(' ')} | slow share by frames since a worker message: ${Object.entries(o.sinceMsg).map(([d, e]) => `${d === '6' ? '>=6' : d}:${((e.slow / e.n) * 100).toFixed(0)}% (n ${e.n})`).join(' ')}`);
  const qn = o.quant;
  log(`  quantisation: slow median ${f(qn.slowMedian)} ms vs fast median ${f(qn.fastMedian)} ms (x${(qn.slowMedian / Math.max(0.01, qn.fastMedian)).toFixed(2)}) | GPU timer slow frames ${f(qn.gpuSlow.mean)} ms (n ${qn.gpuSlow.n}) vs fast ${f(qn.gpuFast.mean)} ms (n ${qn.gpuFast.n})`);
  const gc = o.gcSplit;
  log(`  frames after a JS heap drop > 0.5 MB (GC): ${gc.withGc} (${(gc.slowWithGc * 100).toFixed(1)} % over 16.7) | without: ${gc.noGc} (${(gc.slowNoGc * 100).toFixed(1)} % over 16.7) | heap freed ${gc.gcMBPerSec.toFixed(1)} MB/s`);
  for (const s of o.slow.slice(0, 5)) log(`  slow ${f(s.interval)} ms${s.msg ? ' [msg]' : ''}${s.gcMB > 0.5 ? ` [GC ${s.gcMB.toFixed(1)} MB]` : ''}: ${s.top}`);
}

/** Camera setups (page functions, no closures); a hoisted function so the top-level run can use it. */
function views() {
  return {
    overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
    mid: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
      let best = null; let bn = -1;
      for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
      if (best) rig.lookAt(best.pos.x, best.pos.z);
      rig.setZoom(0.7); rig.setElevation(45);
    },
    close: () => { window.__game.renderer.rig.setZoom(1.75); },
  };
}

/** Top 5 processes by CPU over a segment (% of one logical core), marking this run's browser processes. */
function cpuTop(snapA, t0) {
  const snapB = cpuSnapshot();
  const mine = browserPids('--enable-precise-memory-info');
  return topCpu(snapA, snapB, (Date.now() - t0) / 1000, 5).map((r) => ({ ...r, mine: mine.has(r.pid) }));
}

/** Sampling heap profiles (separate, untimed segments): mid paused and mid 8x, ~300 frames each. */
async function heapProfiles(page) {
  for (const speed of [0, 8]) {
    await page.evaluate((sp) => { const g = window.__game; if (sp > 0) { g.ctx.speed = sp; g.ctx.paused = false; } else g.ctx.paused = true; }, speed);
    await page.evaluate(views().mid);
    await page.waitForTimeout(1500);
    const cdp = await page.context().newCDPSession(page);
    const stop = await startHeapSampling(cdp);
    const t0 = Date.now();
    await page.evaluate((n) => window.__live.measure(n), SMOKE ? 100 : 300);
    const profile = await stop();
    const r = topAllocators(profile, (Date.now() - t0) / 1000, process.env.DIST_DIR ?? '.probe/perceptual/dist');
    results.heap = { ...(results.heap ?? {}), [speed ? `${speed}x` : 'paused']: r };
    log(`
[${season} heap mid ${speed ? `${speed}x` : 'paused'}] sampled allocation ${r.totalMBPerSec.toFixed(1)} MB/s (32 KB sampling, collected objects included)`);
    for (const x of r.top) log(`  ${x.mbPerSec.toFixed(2).padStart(6)} MB/s  ${x.fn}`);
    await cdp.detach();
  }
}
