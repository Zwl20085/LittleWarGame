// 5.0 winter ground: same-page A/B of the snow pass (terrainView.setSnowPass) on the paused war, ABBA
// per view; views and GPU timing as scripts/perf-paused.mjs (overview / mid / close, 45 deg, 2560x1440).
// Timing lane only (.perf.queue/RULES.txt). Usage: node scripts/ground-ab.mjs [baseUrl=http://localhost:4180] [reps=5] [frames=300]
import { chromium } from 'playwright-core';

const [, , base = 'http://localhost:4180', repsArg = '5', framesArg = '300'] = process.argv;
const STOP_MIN = Number(process.env.STOP_MIN ?? 20);
setTimeout(() => { console.log(`STOP: ${STOP_MIN} min reached`); process.exit(3); }, STOP_MIN * 60000).unref();
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
// VIEWPORT=WxH (default 2560x1440): a half-resolution run tells fragment cost from per-draw cost.
const [vpW, vpH] = (process.env.VIEWPORT ?? '2560x1440').split('x').map(Number);
const page = await browser.newPage({ viewport: { width: vpW, height: vpH }, deviceScaleFactor: 1 });
const warn = [];
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') warn.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => warn.push(`pageerror ${e.message}`));
await page.goto(`${base}/?quick&map=gen&seed=7&spectate&season=${process.env.SEASON ?? 'winter'}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
await page.waitForFunction(() => { const r = window.__game.renderer; const v = r.terrainView.vegetation; const b = r.terrainView.water?.bridges; const u = r.units.art; const ba = r.buildingArt; return (!v || v.loaded) && (!b || b.loaded || b.failed) && (!u || u.loaded) && (!ba || ba.loaded); }, null, { timeout: 180000 });
if (warn.some((w) => /4\.x.*kept/i.test(w))) { console.log('SMOKE FAILED', warn.join(' | ')); process.exit(4); }
// Rules amendment 6: log the browser and the GPU it renders on.
console.log(`browser ${browser.version()} | ${await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'n/a'; })}`);
await page.evaluate(() => window.__game.fastForward(900, 900000));
await page.waitForTimeout(500);
await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; });

const VIEWS = {
  overview: () => { const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45); },
  mid: () => {
    const g = window.__game; const w = g.match.world; const rig = g.renderer.rig; let best = null; let bn = -1;
    for (const u of w.units.values()) { let n = 0; for (const o of w.spatial.query(u.pos.x, u.pos.z, 150)) if (o.owner !== u.owner) n++; if (n > bn) { bn = n; best = u; } }
    if (best) rig.lookAt(best.pos.x, best.pos.z); rig.setZoom(0.7); rig.setElevation(45);
  },
  close: () => { window.__game.renderer.rig.setZoom(1.75); },
};

async function measure(n) {
  return page.evaluate(async (n) => {
    const r = window.__game.renderer; const gl = r.renderer.getContext(); const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const gpu = []; const pending = []; const frame = [];
    const poll = () => { while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) { const q = pending.shift(); if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } };
    const of = r.frame; r.frame = function (...a) { const t = performance.now(); poll(); const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); const res = of.apply(this, a); gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); frame.push(performance.now() - t); return res; };
    for (let k = 0; k < n; k++) await new Promise((res) => requestAnimationFrame(res));
    for (let k = 0; k < 10 && pending.length; k++) { await new Promise((res) => requestAnimationFrame(res)); poll(); }
    r.frame = of;
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
    return { gpu: avg(gpu), gpuMed: med(gpu), frame: avg(frame), n: gpu.length };
  }, n);
}

// FULL_PPM=n: camera ppm from which the winter ground keeps its textured near path (terrainView.snowFullPpm).
if (process.env.FULL_PPM) await page.evaluate((v) => { window.__game.renderer.terrainView.snowFullPpm = v; }, Number(process.env.FULL_PPM));
const set = (on) => page.evaluate((on) => window.__game.renderer.terrainView.setSnowPass(on), on);
const reps = Number(repsArg);
for (const [name, setup] of Object.entries(VIEWS)) {
  await page.evaluate(setup);
  await page.waitForTimeout(1500);
  for (const on of [false, true]) { await set(on); await measure(180); }
  const acc = { off: [], on: [] };
  for (let r = 0; r < reps; r++) {
    for (const on of r % 2 === 0 ? [false, true] : [true, false]) {
      await set(on); await page.waitForTimeout(300);
      const o = await measure(Number(framesArg));
      acc[on ? 'on' : 'off'].push(o);
      console.log(`[${name}] rep ${r} snow ${on ? 'on ' : 'off'} GPU avg ${o.gpu.toFixed(2)} median ${o.gpuMed.toFixed(2)} frame ${o.frame.toFixed(2)} (n ${o.n})`);
    }
  }
  const m = (l, k) => l.reduce((x, o) => x + o[k], 0) / l.length;
  const md = (l, k) => { const s = l.map((o) => o[k]).sort((x, y) => x - y); return s[Math.floor(s.length / 2)]; };
  const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
  console.log(`[${name}] snow on - off x${reps}: GPU mean ${f(m(acc.on, 'gpu') - m(acc.off, 'gpu'))} | median of run medians ${f(md(acc.on, 'gpuMed') - md(acc.off, 'gpuMed'))} | renderer.frame ${f(m(acc.on, 'frame') - m(acc.off, 'frame'))} | off ${m(acc.off, 'gpu').toFixed(2)} on ${m(acc.on, 'gpu').toFixed(2)}`);
}
if (warn.length) console.log('warnings:', warn.slice(0, 5).join(' | '));
await browser.close();
