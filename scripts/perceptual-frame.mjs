// Perceptual rendering, Part A: where the GPU frame goes, and how much of it scales with pixels.
// Paused war (seed 7, ff 900), the perf scripts' overview / mid / close views, 2560x1440, one season
// per run. Per view, in one timing hold:
//   1. lap attribution at rs 1 and rs 0.75: sequential GPU timer queries, a new lap whenever the
//      draw's source changes (shadow / main pass x scene root, each post pass, fx, ink, clears and
//      resolves), summed per label over N frames. Sum of laps is checked against a plain total.
//   2. render-scale sweep: rs 1, .85, 1, .75, 1, .67, 1 (plain whole-frame GPU time, as
//      perf-paused.mjs), each scaled segment reported against the mean of its rs-1 neighbours.
// Lanes (.perf.queue/RULES.txt): the whole run (load, ff 900, measurement) is one timing hold of at
// most 10 minutes; views that would overrun it are skipped and reported.
// Usage: PERF_URL=http://localhost:4197 node scripts/perceptual-frame.mjs <season summer|winter> <ticket file> [frames=180]
import { mkdirSync, writeFileSync } from 'node:fs';
import { chromium } from 'playwright-core';
import { installProbe } from './perceptual-probe.mjs';
import { gpuBusy, queueTicket, releaseStills, releaseTiming, takeStills, takeTiming } from './perceptual-lanes.mjs';

const [, , season = 'summer', ticketArg, framesArg = '180'] = process.argv;
const FRAMES = process.env.SMOKE === '1' ? 30 : Number(framesArg);
const LAP_FRAMES = Math.round(FRAMES * 0.67);
const NAME = 'perceptual';
const base = process.env.PERF_URL ?? 'http://localhost:4197';
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  // UNCAPPED=1: no vsync / frame-rate cap, so the GPU runs flat out (no clock drop at a light load)
  // and the frame interval is the real throughput (max of CPU and GPU per frame).
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', ...(process.env.UNCAPPED === '1' ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])],
});
const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());

const log = (s) => process.stdout.write(`${s}\n`);

// SMOKE=1: stills lane, ff 120, mid view only, short segments (checks the script, times nothing).
const SMOKE = process.env.SMOKE === '1';
const FF = SMOKE ? 120 : 900;
/** Hold budget (RULES: at most 10 minutes per timing hold); views that would overrun are skipped. */
const HOLD_MS = 9.5 * 60000;
let ticket = ticketArg;
let gpuStart = null;
if (SMOKE) await takeStills(NAME, `perceptual-frame smoke ${season}`);
else {
  for (;;) {
    gpuStart = await takeTiming(ticket, `${NAME} (perceptual engineer) Part A ${season}: load + ff 900 + lap attribution + rs sweep, <= 10 min`);
    if (gpuStart !== null) break;
    releaseTiming(ticket, true);
    ticket = queueTicket(NAME, `Part A ${season} (requeued: GPU busy above limit)`);
  }
}
const holdStart = new Date();
const release = () => (SMOKE ? releaseStills(NAME) : releaseTiming(ticket, true));
try {
  await page.goto(`${base}/?quick&map=gen&seed=7&spectate${season === 'winter' ? '&season=winter' : ''}`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
  await page.waitForFunction(() => {
    const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
    return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
  }, null, { timeout: 240000 });
  await page.evaluate((s) => window.__game.fastForward(s, 900000), FF);
  await page.waitForTimeout(500);
  await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; });
  log(`[${season}] loaded and fast-forwarded ${FF} s in ${((Date.now() - holdStart) / 1000).toFixed(0)} s`);
} catch (e) {
  release();
  throw e;
}

const VIEWS = {
  overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  mid: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig;
    let best = null; let bn = -1;
    for (const u of w.units.values()) {
      let n = 0;
      for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++;
      if (n > bn) { bn = n; best = u; }
    }
    if (best) rig.lookAt(best.pos.x, best.pos.z);
    rig.setZoom(0.7); rig.setElevation(45);
  },
  close: () => { window.__game.renderer.rig.setZoom(1.75); },
};

const results = { season, smoke: SMOKE, ff: FF, uncapped: process.env.UNCAPPED === '1', viewport: '2560x1440', frames: FRAMES, lapFrames: LAP_FRAMES, gpuStart, views: {} };
try {
  results.browser = `${process.env.BROWSER_EXE ?? 'msedge'} ${browser.version()}`;
  results.gpuString = await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const e = gl.getExtension('WEBGL_debug_renderer_info'); return e ? gl.getParameter(e.UNMASKED_RENDERER_WEBGL) : gl.getParameter(gl.RENDERER); });
  log(`browser ${results.browser}; WebGL renderer: ${results.gpuString}`);
  await page.evaluate(installProbe);
  for (const [name, setup] of Object.entries(VIEWS)) {
    if (SMOKE && name !== 'mid') continue;
    if (Date.now() - holdStart.getTime() + 45000 > HOLD_MS) { log(`[${season} ${name}] skipped: hold budget`); continue; }
    await page.evaluate(setup);
    await page.waitForTimeout(1500);
    const v = { laps: {}, sweep: [] };
    for (const rs of [1, 0.75]) {
      await setScale(rs);
      v.laps[rs] = await page.evaluate((n) => window.__pp.laps(n), LAP_FRAMES);
      log(`[${season} ${name}] laps rs ${rs}: sum ${v.laps[rs].sum.toFixed(2)} ms over ${v.laps[rs].n} frames, ${v.laps[rs].lapsPerFrame.toFixed(0)} laps/frame, ppm ${v.laps[rs].ppm.toFixed(2)}`);
    }
    for (const rs of [1, 0.85, 1, 0.75, 1, 0.67, 1]) {
      await setScale(rs);
      const o = await page.evaluate((n) => window.__pp.total(n), FRAMES);
      v.sweep.push({ rs, ...o });
      log(`[${season} ${name}] rs ${rs} GPU avg ${o.gpu.toFixed(2)} med ${o.med.toFixed(2)} p95 ${o.p95.toFixed(2)} (n ${o.n}) cpu frame ${o.cpu.toFixed(2)} | frame interval ${o.interval.toFixed(2)} ms`);
    }
    results.views[name] = v;
  }
} finally {
  // Close the page first: its render loop would otherwise be the GPU load the end check reads.
  await browser.close().catch(() => {});
  await new Promise((r) => setTimeout(r, 3000));
  results.gpuEnd = gpuBusy();
  results.hold = { start: holdStart.toISOString(), end: new Date().toISOString() };
  log(`GPU busy at end ${results.gpuEnd} %; hold ${results.hold.start} - ${results.hold.end}`);
  release();
}
mkdirSync('.probe/perceptual/results', { recursive: true });
const out = `.probe/perceptual/results/frame-${season}-${results.hold.start.replace(/[:.]/g, '')}.json`;
writeFileSync(out, JSON.stringify(results, null, 1));
log(`wrote ${out}`);
printSummary(results);
if (errors.length) log('page errors:\n' + errors.slice(0, 10).join('\n'));

async function setScale(rs) {
  await page.evaluate((s) => { window.__game.renderer.pipeline.renderScale = s; }, rs);
  // Targets are rebuilt and the upscale program compiled on the next frame: let it settle.
  await page.evaluate(() => new Promise((res) => { let k = 0; const f = () => (++k >= 30 ? res() : requestAnimationFrame(f)); requestAnimationFrame(f); }));
}

function printSummary(r) {
  for (const [name, v] of Object.entries(r.views)) {
    log(`\n== ${r.season} ${name}: lap attribution (GPU ms per frame), rs 1 | rs 0.75`);
    const a = v.laps[1].rows; const b = v.laps[0.75].rows;
    const keys = [...new Set([...Object.keys(a), ...Object.keys(b)])].sort((x, y) => (a[y] ?? 0) - (a[x] ?? 0));
    for (const k of keys) if ((a[k] ?? 0) >= 0.02 || (b[k] ?? 0) >= 0.02) log(`  ${k.padEnd(52)} ${(a[k] ?? 0).toFixed(3).padStart(7)} | ${(b[k] ?? 0).toFixed(3).padStart(7)}`);
    log(`  ${'SUM of laps'.padEnd(52)} ${v.laps[1].sum.toFixed(3).padStart(7)} | ${v.laps[0.75].sum.toFixed(3).padStart(7)}`);
    const s = v.sweep;
    for (let i = 1; i < s.length; i += 2) {
      const ref = (s[i - 1].gpu + s[i + 1].gpu) / 2;
      log(`  rs ${s[i].rs}: ${s[i].gpu.toFixed(2)} vs neighbours' rs 1 mean ${ref.toFixed(2)} -> ${(s[i].gpu - ref).toFixed(2)} ms (${(((s[i].gpu - ref) / ref) * 100).toFixed(1)} %)`);
    }
  }
}
