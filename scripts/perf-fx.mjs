// 5.0 effects rewrite: what the effects cost in a live battle. One browser session per run:
// fast-forwards to ffSeconds, tracks 30 s more in 0.5 s chunks to find the densest shell
// landings (as visual-clips.mjs), then measures live at 1x for `seconds` real seconds per view:
// the barrage clip's camera (ppm ~6, zoom 2.5) and a busy-front overview (zoom 0.4).
// Reports GPU time per frame (EXT_disjoint_timer_query_webgl2), renderer.frame CPU, the draw
// calls of the whole frame and of the effects alone, and live particles per pool.
// FX=off loads `?fx=off` (nothing spawned): the "before" of an A/B. Run ABBA in one sitting:
//   FX=off node scripts/perf-fx.mjs; node scripts/perf-fx.mjs; node scripts/perf-fx.mjs; FX=off node scripts/perf-fx.mjs
// Usage: PERF_URL=http://localhost:4174 BROWSER_EXE=<chrome> node scripts/perf-fx.mjs [seed=7] [ff=900] [seconds=12]
import { chromium } from 'playwright-core';

const [, , seedArg = '7', ffArg = '900', secArg = '12'] = process.argv;
const W = Number(process.env.WIDTH ?? 1600);
const H = Number(process.env.HEIGHT ?? 900);
const browser = await chromium.launch({
  executablePath: process.env.BROWSER_EXE ?? 'C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe',
  args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'],
});
const page = await browser.newPage({ viewport: { width: W, height: H }, deviceScaleFactor: 1 });
const errors = [];
page.on('pageerror', (e) => errors.push(e.message));
const base = process.env.PERF_URL ?? 'http://localhost:5173';
const fx = process.env.FX ? `&fx=${process.env.FX}` : '';
const quality = process.env.QUALITY ?? 'high';
await page.goto(`${base}/?quick&map=gen&seed=${seedArg}&spectate${fx}`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 120000 });
await page.evaluate((q) => { const g = window.__game; g.renderer.setQualityMode(q); g.ctx.paused = true; g.ctx.hudHidden = true; }, quality);
await page.evaluate((s) => window.__game.fastForward(s, 900000), Number(ffArg));
const target = await page.evaluate(async () => {
  const g = window.__game;
  const seen = new Set();
  const land = [];
  for (let t = 0; t < 30; t += 0.5) {
    await g.fastForward(0.5, 900000);
    const w = g.match.world;
    for (const p of w.projectiles) {
      if (p.kind !== 'shell' || seen.has(p.id)) continue;
      seen.add(p.id);
      const gy = w.terrain.heightAt(p.pos.x, p.pos.z);
      const tt = (p.vel.y + Math.sqrt(Math.max(0, p.vel.y * p.vel.y + 2 * 9.81 * (p.pos.y - gy)))) / 9.81;
      land.push({ x: p.pos.x + p.vel.x * tt, z: p.pos.z + p.vel.z * tt });
    }
  }
  const cells = new Map();
  for (const p of land) {
    const k = `${Math.floor(p.x / 120)},${Math.floor(p.z / 120)}`;
    const c = cells.get(k) ?? { n: 0, x: 0, z: 0 };
    c.n++; c.x += p.x; c.z += p.z; cells.set(k, c);
  }
  let best = null;
  for (const c of cells.values()) if (!best || c.n > best.n) best = { x: c.x / c.n, z: c.z / c.n, n: c.n };
  return best;
});
console.log(`fx ${process.env.FX ?? 'on'} | ${W}x${H} ${quality} | barrage target ${JSON.stringify(target)}`);

const VIEWS = [['barrage', 2.5, 42], ['overview', 0.4, 45]];
for (const [name, zoom, elev] of VIEWS) {
  await page.evaluate(([t, z, e]) => {
    const g = window.__game; const rig = g.renderer.rig;
    rig.lookAt(t.x, t.z); rig.setZoom(z); rig.setElevation(e);
    g.host.unranTicks = 0; g.acc = 0; g.ctx.speed = 1; g.ctx.paused = false;
  }, [target, zoom, elev]);
  await page.waitForTimeout(3000);
  const out = await page.evaluate(async (seconds) => {
    const r = window.__game.renderer;
    const fxs = r.effects.sys;
    const gl = r.renderer.getContext();
    const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const info = r.renderer.info;
    info.autoReset = false;
    const frame = []; const gpu = []; const calls = []; const fxCalls = []; const pending = []; const live = [];
    const poll = () => {
      while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) {
        const q = pending.shift();
        if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6);
        gl.deleteQuery(q);
      }
    };
    // Effect draws: the translucent pass plus the debris and decal meshes in the scene pass.
    let fxN = 0;
    const pass = fxs.pass;
    const passRender = pass ? pass.render.bind(pass) : null;
    if (pass) pass.render = (...a) => { const c0 = info.render.calls; const res = passRender(...a); fxN += info.render.calls - c0; return res; };
    const meshes = [fxs.debris.mesh, fxs.decals.mesh];
    const hooks = meshes.map((m) => { const o = m.onAfterRender; m.onAfterRender = (...a) => { fxN++; o.apply(m, a); }; return o; });
    const of = r.frame;
    r.frame = function (...a) {
      info.reset(); fxN = 0;
      let q = null;
      if (tq) { poll(); q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); }
      const t = performance.now();
      const res = of.apply(this, a);
      frame.push(performance.now() - t);
      if (q) { gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); }
      calls.push(info.render.calls); fxCalls.push(fxN);
      return res;
    };
    const t0 = performance.now();
    let k = 0;
    while (performance.now() - t0 < seconds * 1000) {
      await new Promise((res) => requestAnimationFrame(res));
      if (++k % 60 === 0) live.push(fxs.liveCounts());
    }
    for (let i = 0; i < 10 && pending.length; i++) { await new Promise((res) => requestAnimationFrame(res)); if (tq) poll(); }
    r.frame = of; info.autoReset = true;
    if (pass) pass.render = passRender;
    meshes.forEach((m, i) => { m.onAfterRender = hooks[i]; });
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const p95 = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.min(s.length - 1, Math.floor(0.95 * s.length))] ?? 0; };
    const lv = {};
    for (const key of ['smoke', 'fire', 'streak', 'debris']) lv[key] = Math.max(0, ...live.map((l) => l[key]));
    // Band pressure since the match started: refused spawns ('drop' bands) and slots recycled while alive.
    const bands = {};
    for (const [key, pool] of [['smoke', fxs.smoke], ['fire', fxs.fire], ['streak', fxs.streak], ['debris', fxs.debris.pool]]) bands[key] = pool.ring.stats();
    return { frame: avg(frame), frameP95: p95(frame), gpu: avg(gpu), gpuP95: p95(gpu), gpuN: gpu.length, calls: avg(calls), fxCalls: avg(fxCalls), fxCallsMax: Math.max(0, ...fxCalls), n: frame.length, ppm: r.pixelsPerMetre(), live: lv, bands };
  }, Number(secArg));
  await page.evaluate(() => { window.__game.ctx.paused = true; });
  const f = (x) => x.toFixed(2);
  if (process.env.FX !== 'off') console.log(`[${name}] bands ${JSON.stringify(out.bands)}`);
  console.log(`[${name}] ppm ${f(out.ppm)} | GPU avg ${f(out.gpu)} p95 ${f(out.gpuP95)} (n ${out.gpuN}) | renderer.frame avg ${f(out.frame)} p95 ${f(out.frameP95)} | calls ${out.calls.toFixed(0)} | fx calls avg ${out.fxCalls.toFixed(1)} max ${out.fxCallsMax} | peak live ${JSON.stringify(out.live)} | frames ${out.n}`);
}
if (errors.length) console.log('page errors:\n' + errors.slice(0, 10).join('\n'));
await browser.close();
