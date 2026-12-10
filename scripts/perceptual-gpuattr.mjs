// Perceptual rendering: per-pass GPU attribution of the live battle, now that the GPU is the limit.
// One timing hold, one page (A16), launch flags as scripts/perceptual-ruler.mjs (AMENDMENT 8) plus a 60 Hz
// cap emulated in the page for one comparison segment. Seed 7, g.fastForwardTo(900), settled 20 s live
// at 8x. Per view (mid, overview): whole-frame GPU total uncapped, per-pass laps twice (does the clock
// move between runs?), and a 60 Hz capped total (does the 99 % util reading depend on running uncapped?).
// Logged per segment: GPU clock, power, temperature, share of samples with SW thermal slowdown / power
// cap; canvas size, devicePixelRatio and drawing-buffer size; self-defending (RULE 03:35Z).
// Usage: BROWSER_EXE=<chromium> PERF_URL=http://localhost:4197 node scripts/perceptual-gpuattr.mjs <ticket> [SMOKE=1]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { installProbe } from './perceptual-probe.mjs';
import {
  browserPids, freeRamGb, gpuBusy, pagedPoolGb, queueTicket, releaseStills, releaseTiming, startCounterSampler,
  startForeignWatch, startGpuSampler, takeStills, takeTiming, waitForRam,
} from './perceptual-lanes.mjs';

const [, , ticketArg] = process.argv;
const SMOKE = process.env.SMOKE === '1';
const TOTAL = SMOKE ? 60 : 300;
const LAPS = SMOKE ? 40 : 120;
const FF = SMOKE ? 120 : 900;
const RAMP = SMOKE ? 2 : 4;
const base = process.env.PERF_URL ?? 'http://localhost:4197';
const log = (s) => process.stdout.write(`${s}\n`);

/** 60 Hz cap emulation (as perceptual-ruler.mjs): one shared rAF slot per 16.67 ms while window.__capMs > 0. */
const CAP = () => {
  const realRaf = window.requestAnimationFrame.bind(window);
  window.__capMs = 0;
  let pending = []; let scheduled = false; let next = 0; let ids = 0;
  const schedule = () => { if (!scheduled) { scheduled = true; realRaf(pump); } };
  function pump(t) {
    scheduled = false;
    const cap = window.__capMs; const now = performance.now();
    if (cap && now + 0.5 < next) { schedule(); return; }
    if (cap) next = now > next + cap ? now + cap : next + cap;
    const q = pending; pending = [];
    for (const e of q) e.cb(t);
  }
  window.requestAnimationFrame = (cb) => { pending.push({ id: ++ids, cb }); schedule(); return ids; };
  window.cancelAnimationFrame = (id) => { pending = pending.filter((e) => e.id !== id); };
};

let ticket = ticketArg;
let gpuStart = null;
if (SMOKE) { await waitForRam(6); await takeStills('perceptual', 'perceptual-gpuattr smoke'); }
else for (;;) {
  gpuStart = await takeTiming(ticket, 'perceptual (perceptual engineer) GPU attribution: load + fastForwardTo(900) + laps mid/overview, <= 10 min');
  if (gpuStart !== null) { if (freeRamGb() >= 6) break; releaseTiming(ticket, false); await waitForRam(6); continue; }
  releaseTiming(ticket, true);
  ticket = queueTicket('perceptual', 'GPU attribution (requeued: GPU busy above limit)');
}
const holdStart = Date.now();
log(`hold start: free RAM ${freeRamGb().toFixed(2)} GB, kernel paged pool ${pagedPoolGb().toFixed(2)} GB, GPU busy ${gpuStart} %`);
const gpu = startGpuSampler();
const paging = startCounterSampler('|Memory|Pages/sec');
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit', '--enable-precise-memory-info'],
});
let mine = new Set(); let mineAt = 0;
const isMine = (pid) => {
  if (Date.now() - mineAt > 15000) { try { mine = browserPids('--enable-precise-memory-info'); } catch { /* keep */ } mineAt = Date.now(); }
  return mine.has(pid);
};
const watch = startForeignWatch(isMine);
const results = { gpuStart, ff: FF, views: {} };
try {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(CAP);
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 300000 });
  results.ffTick = await page.evaluate((s) => { const g = window.__game; g.ctx.paused = true; return g.fastForwardTo(s); }, FF);
  results.canvas = await page.evaluate(() => {
    const r = window.__game.renderer; const c = r.renderer.domElement; const gl = r.renderer.getContext();
    return { css: [c.clientWidth, c.clientHeight], attr: [c.width, c.height], dpr: window.devicePixelRatio, pixelRatio: r.renderer.getPixelRatio(), buffer: [gl.drawingBufferWidth, gl.drawingBufferHeight], renderScale: r.pipeline?.renderScale ?? null };
  });
  log(`fastForwardTo(${FF}) reached tick ${results.ffTick}; canvas ${JSON.stringify(results.canvas)}`);
  await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.speed = 8; g.ctx.paused = false; });
  await page.waitForTimeout(SMOKE ? 3000 : 20000);
  await page.evaluate(installProbe);
  const views = {
    mid: () => {
      const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
      for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
      if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
    },
    overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  };
  for (const [name, setup] of Object.entries(views)) {
    await page.evaluate(setup);
    await page.waitForTimeout(1500);
    const v = { ramp: [] };
    // Cool card first (lead 05:00Z): the page idles at 1 fps until the GPU is below 75 C (max 150 s),
    // then a heat ramp of RAMP chunks uncapped gives GPU ms against the clock the card actually ran at.
    v.coolStart = await coolDown(page, name);
    for (let c = 0; c < RAMP; c++) v.ramp.push(await seg(page, name, `ramp chunk ${c + 1}/${RAMP} uncapped`, (n) => window.__pp.total(n), TOTAL / 2, 0));
    v.capped = await seg(page, name, 'total 60 Hz capped', (n) => window.__pp.total(n), TOTAL, 1000 / 60);
    v.laps1 = await seg(page, name, 'laps uncapped', (n) => window.__pp.laps(n), LAPS, 0);
    v.laps2 = await seg(page, name, 'laps 60 Hz capped', (n) => window.__pp.laps(n), LAPS, 1000 / 60);
    results.views[name] = v;
    const timed = v.ramp.filter((o) => o.n > 0);
    const uncappedTotal = timed.length ? timed.reduce((x, o) => x + o.gpu * o.n, 0) / timed.reduce((x, o) => x + o.n, 0) : NaN;
    printLaps(name, v.laps1, v.laps2, uncappedTotal, v.capped.gpu);
    printScaling(name, v.ramp);
  }
} finally {
  await browser.close().catch(() => {});
  gpu.stop(); paging.stop(); watch.stop();
  await new Promise((r) => setTimeout(r, 3000));
  results.gpuEnd = gpuBusy();
  results.hold = { start: new Date(holdStart).toISOString(), end: new Date().toISOString() };
  log(`GPU busy at end ${results.gpuEnd} %; free RAM ${freeRamGb().toFixed(2)} GB; hold ${results.hold.start} - ${results.hold.end}`);
  if (SMOKE) releaseStills('perceptual'); else releaseTiming(ticket, true);
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const out = `.probe/perceptual/results/gpuattr-${results.hold.start.replace(/[:.]/g, '')}${SMOKE ? '-smoke' : ''}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);

/** One segment with quiet-wait, foreign-load check (up to 3 attempts) and GPU telemetry. */
async function seg(page, view, label, fn, n, capMs) {
  for (let attempt = 1; ; attempt++) {
    const t0q = Date.now();
    while (Date.now() - t0q < 60000 && (paging.between(Date.now() - 6000, Date.now()).mean >= 100 || watch.active())) await new Promise((r) => setTimeout(r, 2000));
    await page.evaluate((c) => { window.__capMs = c; }, capMs);
    await page.evaluate(() => new Promise((res) => { let k = 0; const f = () => (++k >= 30 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
    const t0 = Date.now();
    const o = await page.evaluate(fn, n);
    const t1 = Date.now();
    await page.evaluate(() => { window.__capMs = 0; });
    o.tel = gpu.between(t0, t1);
    o.paging = paging.between(t0, t1);
    o.foreign = watch.since(t0);
    const tel = o.tel;
    log(`[${view}] ${label}${o.gpu !== undefined ? `: GPU ${o.gpu.toFixed(2)} med ${o.med.toFixed(2)} (${o.n} timed, ${o.disjoint} disjoint) | interval ${o.interval.toFixed(2)}` : `: laps sum ${o.sum.toFixed(2)} ms (${o.lapsPerFrame.toFixed(0)} laps/frame, ${o.frames} frames for ${o.n} rAF, ${o.disjoint} disjoint laps)`} | clock ${tel.clock.toFixed(0)} MHz power ${tel.power.toFixed(0)} W temp ${tel.temp.toFixed(0)} C util ${tel.util.toFixed(0)} % thermal-slowdown ${(tel.thermalShare * 100).toFixed(0)} % power-cap ${(tel.powerCapShare * 100).toFixed(0)} % | paging ${o.paging.mean.toFixed(0)}/s${o.foreign.length ? ` | FOREIGN ${o.foreign.map((x) => `${x.name} ${x.pid} ${x.pctCore.toFixed(0)} %`).join(', ')}` : ''}`);
    if (!o.foreign.length || attempt >= 3 || 14 * 60000 - (Date.now() - holdStart) < 60000) return o;
  }
}

/** Page idles at 1 fps (cap 1000 ms) until the GPU reads below 75 C, at most 150 s; returns the temperature reached. */
async function coolDown(page, view) {
  await page.evaluate(() => { window.__capMs = 1000; });
  const t0 = Date.now(); let tel = gpu.between(Date.now() - 2000, Date.now());
  while (Date.now() - t0 < 150000) {
    await new Promise((r) => setTimeout(r, 3000));
    tel = gpu.between(Date.now() - 2000, Date.now());
    if (tel.n && tel.temp < 75) break;
  }
  await page.evaluate(() => { window.__capMs = 0; });
  log(`[${view}] cool-down ${((Date.now() - t0) / 1000).toFixed(0)} s: ${tel.temp.toFixed(0)} C, idle clock ${tel.clock.toFixed(0)} MHz`);
  return { secs: (Date.now() - t0) / 1000, temp: tel.temp };
}

/** GPU ms against core clock over the heat ramp: least-squares fit of ms = a + b * (1000 / MHz). */
function printScaling(view, ramp) {
  const pts = ramp.filter((o) => o.n > 0).map((o) => [1000 / o.tel.clock, o.gpu, o.tel.clock, o.tel.temp]);
  const n = pts.length; const mx = pts.reduce((s, p) => s + p[0], 0) / n; const my = pts.reduce((s, p) => s + p[1], 0) / n;
  const sxx = pts.reduce((s, p) => s + (p[0] - mx) ** 2, 0); const b = sxx > 0 ? pts.reduce((s, p) => s + (p[0] - mx) * (p[1] - my), 0) / sxx : NaN; const a = my - b * mx;
  log(`== ${view} GPU ms vs clock: ${pts.map((p) => `${p[2].toFixed(0)} MHz ${p[3].toFixed(0)} C -> ${p[1].toFixed(2)} ms`).join(' | ')}`);
  for (const mhz of [1200, 1500, 1800, 1905]) log(`  fit ms = ${a.toFixed(2)} + ${b.toFixed(0)}/MHz*1000 -> at ${mhz} MHz: ${(a + b * 1000 / mhz).toFixed(2)} ms`);
}

/** Laps as SHARES of their own sum (timer boundaries inflate raw laps), scaled to the whole-frame GPU total. */
function printLaps(view, a, b, totalA, totalB) {
  const keys = [...new Set([...Object.keys(a.rows), ...Object.keys(b.rows)])].sort((x, y) => (a.rows[y] ?? 0) - (a.rows[x] ?? 0));
  log(`\n== ${view} 8x live: per-pass GPU ms per rendered frame (uncapped | 60 Hz capped)`);
  log(`  (raw lap ms uncapped | capped || share of lap sum uncapped | capped || scaled to whole-frame GPU ${totalA.toFixed(2)} | ${totalB.toFixed(2)} ms)`);
  for (const k of keys) {
    if (k === 'between frames') continue;
    const ra = a.rows[k] ?? 0; const rb = b.rows[k] ?? 0;
    if (ra < 0.03 && rb < 0.03) continue;
    const sa = ra / a.sum; const sb = rb / b.sum;
    log(`  ${k.padEnd(40)} ${ra.toFixed(2).padStart(6)} | ${rb.toFixed(2).padStart(6)} || ${(sa * 100).toFixed(1).padStart(5)} % | ${(sb * 100).toFixed(1).padStart(5)} % || ${(sa * totalA).toFixed(2).padStart(6)} | ${(sb * totalB).toFixed(2).padStart(6)} ms`);
  }
  log(`  ${'SUM of laps'.padEnd(48)} ${a.sum.toFixed(3).padStart(7)} | ${b.sum.toFixed(3).padStart(7)}`);
}
