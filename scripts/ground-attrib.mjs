// 5.0 winter ground: where the overview cost of the snow pass goes. One winter page, overview view,
// paused war; segments of N frames under named configurations, GPU time per frame
// (EXT_disjoint_timer_query_webgl2), draw calls, ground draws per frame, program switches.
// Timing lane only (.perf.queue/RULES.txt).
// Usage: node scripts/ground-attrib.mjs [baseUrl=http://localhost:4180] [plan=stability|attrib|bisect]
//   bisect: on vs the snow pass with one piece compiled out (groundSnowShader.ts SNOW_DBG_*), ABBA x2, 300 frames.
//   stability: off / on alternating ABBA x8, 600 frames each.
//   attrib: on vs rg (2-channel map), on vs rgba-nomip, on vs nomap (constant cover), on vs frozen
//           (no per-frame variant pick), off vs empty (winter program without snow code); ABBA x2, 300 frames.
import { chromium } from 'playwright-core';

const [, , base = 'http://localhost:4180', plan = 'stability'] = process.argv;
const STOP_MIN = Number(process.env.STOP_MIN ?? 9);
setTimeout(() => { console.log(`STOP: ${STOP_MIN} min reached`); process.exit(3); }, STOP_MIN * 60000).unref();
const browser = await chromium.launch({ executablePath: process.env.BROWSER_EXE, args: ['--use-angle=d3d11', '--enable-gpu', '--ignore-gpu-blocklist'] });
const page = await browser.newPage({ viewport: { width: 2560, height: 1440 }, deviceScaleFactor: 1 });
const warn = [];
page.on('console', (m) => { if (m.type() === 'warning' || m.type() === 'error') warn.push(m.text().slice(0, 300)); });
page.on('pageerror', (e) => warn.push(`pageerror ${e.message}`));
await page.goto(`${base}/?quick&map=gen&seed=7&spectate&season=winter`);
await page.waitForFunction(() => window.__game && window.__game.host && window.__game.host.ready, null, { timeout: 180000 });
await page.waitForFunction(() => { const r = window.__game.renderer; const v = r.terrainView.vegetation; const b = r.terrainView.water?.bridges; const u = r.units.art; const ba = r.buildingArt; return (!v || v.loaded) && (!b || b.loaded || b.failed) && (!u || u.loaded) && (!ba || ba.loaded); }, null, { timeout: 180000 });
if (warn.some((w) => /4\.x.*kept/i.test(w))) { console.log('SMOKE FAILED', warn.join(' | ')); process.exit(4); }
// Rules amendment 6: log the browser and the GPU it renders on.
console.log(`browser ${browser.version()} | ${await page.evaluate(() => { const gl = window.__game.renderer.renderer.getContext(); const x = gl.getExtension('WEBGL_debug_renderer_info'); return x ? gl.getParameter(x.UNMASKED_RENDERER_WEBGL) : 'n/a'; })}`);
await page.evaluate(() => window.__game.fastForward(900, 900000));
await page.waitForTimeout(500);
await page.evaluate(() => {
  const g = window.__game; g.renderer.setQualityMode('high'); g.ctx.paused = true;
  const w = g.match.world; const rig = g.renderer.rig; rig.lookAt(w.terrain.width / 2, w.terrain.depth / 2); rig.setZoom(0.25); rig.setElevation(45);
  // Snow map variants for (a): the shipped RGBA mipmapped map, RGBA without mips, RG without mips.
  const tv = g.renderer.terrainView; const orig = tv.snowMap.uSnowMap.value; const T = orig.constructor;
  const src = orig.image.data; const n = orig.image.width * orig.image.height;
  const make = (data, format) => { const t = new T(data, orig.image.width, orig.image.height, format, 1009); t.magFilter = 1006; t.minFilter = 1006; t.wrapS = t.wrapT = 1001; t.generateMipmaps = false; t.unpackAlignment = 1; t.needsUpdate = true; return t; };
  const rg = new Uint8Array(n * 2); for (let k = 0; k < n; k++) { rg[k * 2] = src[k * 4]; rg[k * 2 + 1] = src[k * 4 + 1]; }
  window.__maps = { rgba: orig, rgbaNoMip: make(src, 1023), rg: make(rg, 1030) };
});

const MODES = {
  off: { snow: false },
  on: { snow: true },
  rg: { snow: true, map: 'rg' },
  'rgba-nomip': { snow: true, map: 'rgbaNoMip' },
  nomap: { snow: true, debug: 'NO_MAP' },
  // "frozen": thresholds set so the zoom pick never changes the program (lite everywhere).
  frozen: { snow: true, frozen: true },
  empty: { snow: true, debug: 'EMPTY' },
  'no-relief': { snow: true, debug: 'NO_RELIEF' },
  'no-light': { snow: true, debug: 'NO_LIGHT' },
  'no-mixes': { snow: true, debug: 'NO_MIXES' },
  'no-thaw': { snow: true, debug: 'NO_THAW' },
  'no-early': { snow: true, debug: 'NO_EARLY' },
  'no-dead': { snow: true, debug: 'NO_DEAD' },
  'minimal': { snow: true, debug: 'MINIMAL' },
};

async function setMode(name) {
  await page.evaluate((m) => {
    const tv = window.__game.renderer.terrainView;
    tv.setSnowDebug(m.debug ?? '');
    tv.snowMap.uSnowMap.value = window.__maps[m.map ?? 'rgba'];
    tv.snowFarPpm = m.frozen ? -1 : 2; tv.snowFullPpm = m.frozen ? 1e9 : 10;
    tv.setSnowPass(m.snow);
  }, MODES[name]);
}

async function measure(n) {
  return page.evaluate(async (n) => {
    const r = window.__game.renderer; const gl = r.renderer.getContext(); const tq = gl.getExtension('EXT_disjoint_timer_query_webgl2');
    const tv = r.terrainView; const mat = tv.tiles.children[0].material; const v0 = mat.version; const s0 = tv.snowVariant;
    const gpu = []; const pending = []; const calls = []; let groundDraws = 0;
    const rbd0 = r.renderer.renderBufferDirect; const rbd = rbd0.bind(r.renderer);
    r.renderer.renderBufferDirect = function (cam, scene, geo, material, obj, group) { if (material === mat) groundDraws++; return rbd(cam, scene, geo, material, obj, group); };
    const info = r.renderer.info; info.autoReset = false;
    const poll = () => { while (pending.length && gl.getQueryParameter(pending[0], gl.QUERY_RESULT_AVAILABLE)) { const q = pending.shift(); if (!gl.getParameter(tq.GPU_DISJOINT_EXT)) gpu.push(gl.getQueryParameter(q, gl.QUERY_RESULT) / 1e6); gl.deleteQuery(q); } };
    const of = r.frame; r.frame = function (...a) { info.reset(); poll(); const q = gl.createQuery(); gl.beginQuery(tq.TIME_ELAPSED_EXT, q); const res = of.apply(this, a); gl.endQuery(tq.TIME_ELAPSED_EXT); pending.push(q); calls.push(info.render.calls); return res; };
    for (let k = 0; k < n; k++) await new Promise((res) => requestAnimationFrame(res));
    for (let k = 0; k < 10 && pending.length; k++) { await new Promise((res) => requestAnimationFrame(res)); poll(); }
    r.frame = of; info.autoReset = true; r.renderer.renderBufferDirect = rbd0;
    const avg = (a) => a.reduce((x, y) => x + y, 0) / Math.max(1, a.length);
    const med = (a) => { const s = [...a].sort((x, y) => x - y); return s[Math.floor(s.length / 2)] ?? 0; };
    return { gpu: avg(gpu), gpuMed: med(gpu), n: gpu.length, calls: avg(calls), groundPerFrame: groundDraws / Math.max(1, calls.length), matVersions: mat.version - v0, switches: tv.snowVariant === s0 ? 0 : 1, ppm: r.pixelsPerMetre() };
  }, n);
}

const plans = {
  stability: { pairs: [['off', 'on']], reps: 8, frames: 600 },
  bisect: { pairs: [['off', 'on'], ['on', 'no-relief'], ['on', 'no-light'], ['on', 'no-mixes'], ['on', 'no-thaw'], ['on', 'no-early'], ['on', 'no-dead'], ['on', 'minimal']], reps: 2, frames: 300 },
  attrib: { pairs: [['on', 'rg'], ['on', 'rgba-nomip'], ['on', 'nomap'], ['on', 'frozen'], ['off', 'empty']], reps: 2, frames: 300 },
};
const P = plans[plan];
const f = (x) => x.toFixed(2);
for (const [a, b] of P.pairs) {
  for (const m of [a, b]) { await setMode(m); await page.waitForTimeout(300); await measure(180); }
  const acc = { [a]: [], [b]: [] };
  for (let r = 0; r < P.reps; r++) {
    for (const m of r % 2 === 0 ? [a, b] : [b, a]) {
      await setMode(m); await page.waitForTimeout(300);
      const o = await measure(P.frames); acc[m].push(o);
      console.log(`seg ${a}/${b} rep ${r} ${m.padEnd(10)} GPU mean ${f(o.gpu)} median ${f(o.gpuMed)} (n ${o.n}) calls ${o.calls.toFixed(0)} groundDraws/frame ${o.groundPerFrame.toFixed(1)} matVersions ${o.matVersions} switches ${o.switches} ppm ${f(o.ppm)}`);
    }
  }
  const stat = (l) => { const v = l.map((o) => o.gpu); const mean = v.reduce((x, y) => x + y, 0) / v.length; return { mean, min: Math.min(...v), max: Math.max(...v) }; };
  const sa = stat(acc[a]); const sb = stat(acc[b]);
  console.log(`[${a} vs ${b}] ${a}: mean ${f(sa.mean)} range ${f(sa.min)}-${f(sa.max)} (spread ${f(sa.max - sa.min)}) | ${b}: mean ${f(sb.mean)} range ${f(sb.min)}-${f(sb.max)} (spread ${f(sb.max - sb.min)}) | ${b} - ${a} ${sb.mean - sa.mean >= 0 ? '+' : ''}${f(sb.mean - sa.mean)} ms`);
}
if (warn.length) console.log('warnings:', warn.slice(0, 5).join(' | '));
await browser.close();
