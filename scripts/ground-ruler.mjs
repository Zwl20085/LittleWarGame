// 5.0 winter ground: snow pass on vs off under the rules' amendment-8 ruler (uncapped browser,
// --disable-gpu-vsync --disable-frame-rate-limit; launch flags and segment logic after
// scripts/perceptual-ruler.mjs). Per view (overview, mid, close; paused war, seed 7, ff 900,
// 2560x1440): A B A B A B A B A with A = snow off, B = snow on (terrainView.setSnowPass), N frames
// each; per segment whole-frame GPU ms (mean, median), rAF interval and renderer CPU frame ms; each B
// against the mean of its neighbouring A segments; verdict REAL only if the sign holds in every pair
// and the mean delta exceeds 2x the A-segment spread. Timing lane only.
// Usage: node scripts/ground-ruler.mjs [baseUrl=http://localhost:4180] [frames=300]
import { chromium } from 'playwright-core';

const [, , base = 'http://localhost:4180', framesArg = '300'] = process.argv;
const FRAMES = Math.max(240, Number(framesArg));
const STOP_MIN = Number(process.env.STOP_MIN ?? 9);
setTimeout(() => { console.log(`STOP: ${STOP_MIN} min reached`); process.exit(3); }, STOP_MIN * 60000).unref();
const log = (s) => process.stdout.write(`${s}\n`);
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE,
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist', '--disable-gpu-vsync', '--disable-frame-rate-limit'],
});
const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
const warn = [];
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') warn.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => warn.push(`pageerror ${e.message}`));
await page.route(/fonts\.(googleapis|gstatic)\.com/, (r) => r.abort());
await page.goto(`${base}/?quick&map=gen&seed=7&spectate&season=winter`, { waitUntil: 'domcontentloaded' });
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
await page.waitForFunction(() => {
  const r = window.__game.renderer; const ok = (a) => !a || a.loaded || a.failed;
  return ok(r.units.art) && ok(r.buildingArt) && ok(r.terrainView.water?.bridges) && ok(r.railField.art) && ok(r.structureViews.art) && ok(r.terrainView.vegetation);
}, null, { timeout: 240000 });
if (warn.some((w) => /4\.x.*kept/i.test(w))) { log(`SMOKE FAILED ${warn.join(' | ')}`); process.exit(4); }
await page.evaluate(() => window.__game.fastForward(900, 900000));
await page.waitForTimeout(500);
await page.evaluate(() => { const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true; });
log(`browser ${browser.version()} | ${await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'n/a'; })}`);

const VIEWS = {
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

async function segment(n) {
  return page.evaluate(async (n) => {
    const r = window.__game.renderer; const gl = r.renderer.getContext(); const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const gpu = []; const pending = []; const cpu = []; const raf = [];
    const poll = () => { while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) { const q = pending.shift(); if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } };
    const of = r.frame; r.frame = function (...a) { const t = performance.now(); poll(); const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); const res = of.apply(this, a); gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); cpu.push(performance.now() - t); return res; };
    let last = 0;
    for (let k = 0; k < n; k++) { const t = await new Promise((res) => requestAnimationFrame(res)); if (last) raf.push(t - last); last = t; }
    for (let k = 0; k < 10 && pending.length; k++) { await new Promise((res) => requestAnimationFrame(res)); poll(); }
    r.frame = of;
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
    return { gpu: avg(gpu), med: med(gpu), interval: avg(raf), cpu: avg(cpu), n: gpu.length };
  }, n);
}

const set = (on) => page.evaluate((on) => window.__game.renderer.terrainView.setSnowPass(on), on);
const f = (x) => (x >= 0 ? '+' : '') + x.toFixed(2);
for (const [name, setup] of Object.entries(VIEWS)) {
  await page.evaluate(setup);
  await page.waitForTimeout(1500);
  for (const on of [true, false]) { await set(on); await segment(120); }
  const seq = [false, true, false, true, false, true, false, true, false];
  const rows = [];
  for (const on of seq) {
    await set(on); await page.waitForTimeout(300);
    const o = await segment(FRAMES); rows.push({ on, ...o });
    log(`[${name}] ${on ? 'B snow on ' : 'A snow off'} GPU ${o.gpu.toFixed(2)} med ${o.med.toFixed(2)} | interval ${o.interval.toFixed(2)} | cpu ${o.cpu.toFixed(2)} (n ${o.n})`);
  }
  const A = rows.filter((r) => !r.on);
  const spread = Math.max(...A.map((r) => r.gpu)) - Math.min(...A.map((r) => r.gpu));
  const pairs = [];
  for (let k = 1; k < rows.length; k += 2) {
    const ref = (key) => (rows[k - 1][key] + rows[k + 1][key]) / 2;
    pairs.push({ gpu: rows[k].gpu - ref('gpu'), interval: rows[k].interval - ref('interval'), cpu: rows[k].cpu - ref('cpu') });
  }
  const mean = (key) => pairs.reduce((x, p) => x + p[key], 0) / pairs.length;
  const sameSign = (key) => pairs.every((p) => Math.sign(p[key]) === Math.sign(pairs[0][key]));
  const real = sameSign('gpu') && Math.abs(mean('gpu')) > 2 * spread;
  log(`[${name}] pairs GPU ${pairs.map((p) => f(p.gpu)).join(' ')} | mean ${f(mean('gpu'))} | A spread ${spread.toFixed(2)} | ${real ? 'REAL' : 'not measurable'} | interval ${pairs.map((p) => f(p.interval)).join(' ')} (mean ${f(mean('interval'))}) | cpu ${pairs.map((p) => f(p.cpu)).join(' ')} (mean ${f(mean('cpu'))})`);
}
if (warn.length) log(`warnings: ${warn.slice(0, 5).join(' | ')}`);
await browser.close();
