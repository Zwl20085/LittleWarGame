// 5.0 overlay lines: the uncapped ruler (RULES AMENDMENT 8 + 8b, one game page per hold by AMENDMENT 16).
// One page of the new build on the frozen seed-7 900 s overview; A = the 5.0 map ink not drawn (its
// meshes moved to an unrendered layer; their per-frame sync still runs), B = drawn. Sequence
// A B A B A B A B A (240 frames each); each B against the mean of its neighbouring As. The cost of
// the new overlay itself is what is measured. Launch flags and probe as scripts/perceptual-ruler.mjs.
// Usage: BROWSER_EXE=<chromium 1243> node scripts/overlay-ruler.mjs <newUrl> <ticket> [season=summer] [frames=240]
import { execSync } from 'node:child_process';
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { installProbe } from './perceptual-probe.mjs';
import { freeRamGb, gpuBusy, queueTicket, releaseTiming, startGpuSampler, takeTiming, waitForRam } from './perceptual-lanes.mjs';

const [, , newUrl, ticketArg, season = 'summer', framesArg = '240'] = process.argv;
const FRAMES = Number(framesArg);
const PAIRS = 4;
/** DEMO=x,z: measure on the ink specimen sheet (`?inkdemo`) centred there instead of the battle's own ink. */
const DEMO = process.env.DEMO ? process.env.DEMO.split(',').map(Number) : null;
const NAME = 'overlay';
const log = (s) => process.stdout.write(`${s}\n`);

/** Free RAM (GB), kernel paged pool (GB) and pages/s (RULES A12 and the 2026-12-09 note). */
function memStats() {
  const ps = 'powershell -NoProfile -Command "$o=Get-CimInstance Win32_OperatingSystem; $m=Get-CimInstance Win32_PerfFormattedData_PerfOS_Memory; Write-Output ($o.FreePhysicalMemory/1MB); Write-Output ($m.PoolPagedBytes/1GB); Write-Output $m.PagesPersec"';
  const [free, pool, pages] = execSync(ps).toString().trim().split(/\r?\n/).map(Number);
  return { free, pool, pages };
}
const memText = (m) => `free RAM ${m.free.toFixed(2)} GB, paged pool ${m.pool.toFixed(2)} GB, ${m.pages.toFixed(0)} pages/s`;

/** Page side: rAF through one pump that can be suspended (window.__suspend). */
const PUMP = () => {
  const realRaf = window.requestAnimationFrame.bind(window);
  window.__suspend = false;
  let pending = [];
  let scheduled = false;
  const schedule = () => { if (!scheduled) { scheduled = true; realRaf(pump); } };
  function pump(t) {
    scheduled = false;
    if (window.__suspend) { setTimeout(schedule, 50); return; }
    const q = pending;
    pending = [];
    for (const e of q) e.cb(t);
  }
  let ids = 0;
  window.requestAnimationFrame = (cb) => { pending.push({ id: ++ids, cb }); schedule(); return ids; };
  window.cancelAnimationFrame = (id) => { pending = pending.filter((e) => e.id !== id); };
};

async function load(browser, base) {
  const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
  page.on('pageerror', (e) => log(`page error (${base}): ${e.message}`));
  await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
  await page.addInitScript(PUMP);
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}${DEMO ? '&inkdemo' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 240000 });
  // Pause at once: live play while the assets load would make the t900 state depend on load time.
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  await page.waitForFunction(() => { const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed; return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation); }, null, { timeout: 300000 });
  // Fast-forward to the absolute time (same tick on every load).
  await page.evaluate((s) => window.__game.fastForwardTo(s), 900);
  await page.waitForTimeout(500);
  await page.evaluate((demo) => {
    const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; const w = g.match.world; const rig = g.renderer.rig;
    if (demo) { window.__inkDemo(demo[0], demo[1], demo[2] ?? 1); rig.lookAt(demo[0], demo[1]); rig.setZoom(0.33); } else { rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); }
    rig.setElevation(45);
  }, DEMO);
  await page.evaluate(installProbe);
  await page.evaluate(() => { window.__suspend = true; });
  return page;
}

/** Draw (true) or hide (false) the 5.0 map ink: opArrows, orderLines, frontLines, routeInk. */
function setInk(on) {
  const r = window.__game.renderer;
  for (const o of [r.opArrows.mesh, ...r.orderLines.group.children, r.frontLines.mesh, r.routeInk?.mesh]) if (o) o.layers.set(on ? 0 : 31);
}

async function segment(page, label, sampler) {
  await page.evaluate(setInk, label === 'B');
  await page.evaluate(() => new Promise((res) => { let k = 0; const f = () => (++k >= 45 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
  const t0 = Date.now();
  const o = await page.evaluate((n) => window.__pp.total(n), FRAMES);
  const tel = sampler.between(t0, Date.now());
  const mem = memStats();
  log(`${label} GPU avg ${o.gpu.toFixed(3)} med ${o.med.toFixed(3)} | interval ${o.interval.toFixed(3)} | cpu ${o.cpu.toFixed(3)} | n ${o.n} | util ${tel.util.toFixed(0)} % clock ${tel.clock.toFixed(0)} MHz | ${memText(mem)}${mem.free < 3.5 ? ' | INVALID (A12)' : ''}`);
  return { label, ...o, tel, mem };
}

function judge(rows, key) {
  const a = rows.filter((r) => r.label === 'A').map((r) => r[key]);
  const b = rows.filter((r) => r.label === 'B').map((r) => r[key]);
  const diffs = b.map((v, i) => v - (a[i] + a[i + 1]) / 2);
  const mean = diffs.reduce((x, y) => x + y, 0) / diffs.length;
  const sd = Math.sqrt(diffs.reduce((x, y) => x + (y - mean) ** 2, 0) / Math.max(1, diffs.length - 1));
  const sameSign = diffs.every((d) => Math.sign(d) === Math.sign(diffs[0]));
  const real = sameSign && Math.abs(mean) > sd;
  return { key, diffs: diffs.map((d) => Number(d.toFixed(3))), mean: Number(mean.toFixed(3)), sd: Number(sd.toFixed(3)), aSpread: Number((Math.max(...a) - Math.min(...a)).toFixed(3)), verdict: real ? (mean > 0 ? 'REAL regression' : 'REAL saving') : 'not measurable' };
}

const results0 = {};
let ticket = ticketArg ?? queueTicket(NAME, `overlay ruler ${season}: ink off vs on overview, ABABABABA`);
let gpuStart = null;
for (;;) {
  gpuStart = await takeTiming(ticket, `${NAME} (overlay lines engineer) ruler ${season}: ink off vs on, one page, load + 9 segments, <= 10 min`);
  if (gpuStart !== null) {
    // One game page (A16): >= 6 GB at the start; free RAM, paged pool and pages/s logged.
    if (freeRamGb() >= 6) { results0.memStart = memStats(); log(`at start: ${memText(results0.memStart)}`); break; }
    log(`free RAM ${freeRamGb().toFixed(2)} GB < 6: lock released, ticket kept, re-check in 60 s`);
    releaseTiming(ticket, false);
    await waitForRam(6);
    continue;
  }
  releaseTiming(ticket, true);
  ticket = queueTicket(NAME, `overlay ruler ${season} (requeued: GPU busy above limit)`);
}
const holdStart = Date.now();
const sampler = startGpuSampler();
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'] });
const results = { season, frames: FRAMES, gpuStart, rows: [], memStart: results0.memStart };
try {
  const page = await load(browser, newUrl);
  await page.evaluate(() => { window.__suspend = false; });
  log(`loaded in ${((Date.now() - holdStart) / 1000).toFixed(0)} s; settling 20 s`);
  await page.waitForTimeout(20000);
  results.browser = `${process.env.BROWSER_EXE} ${browser.version()}`;
  results.gpuString = await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const e = gl.getExtension('WEBGL_debug_renderer_info'); return gl.getParameter(e.UNMASKED_RENDERER_WEBGL); });
  log(`browser ${results.browser}; WebGL renderer ${results.gpuString}`);
  for (let i = 0; i < PAIRS; i++) {
    results.rows.push(await segment(page, 'A', sampler));
    results.rows.push(await segment(page, 'B', sampler));
  }
  results.rows.push(await segment(page, 'A', sampler));
  results.judge = ['gpu', 'med', 'interval', 'cpu'].map((k) => judge(results.rows, k));
  for (const j of results.judge) log(`${j.key}: pair diffs (B - mean of neighbouring A) ${j.diffs.join(', ')} | mean ${j.mean} sd ${j.sd} | A spread ${j.aSpread} => ${j.verdict}`);
} finally {
  await browser.close().catch(() => {});
  sampler.stop();
  await new Promise((r) => setTimeout(r, 3000));
  results.gpuEnd = gpuBusy();
  results.memEnd = memStats();
  log(`at end: ${memText(results.memEnd)}`);
  results.hold = { start: new Date(holdStart).toISOString(), end: new Date().toISOString() };
  log(`GPU busy at start ${gpuStart} %, at end ${results.gpuEnd} %; hold ${results.hold.start} - ${results.hold.end}`);
  releaseTiming(ticket, true);
}
mkdirSync('.probe/overlay/results', { recursive: true });
const out = `.probe/overlay/results/ruler-${season}-${results.hold.start.replace(/[:.]/g, '')}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);
